"""Explicit, local backfill of missing market sessions. Each dispatch handles one stock."""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
import json

from fastapi import HTTPException

from app.adapters import free_turnover as feed
from app.adapters.providers import ProviderError
from app.analytics import free_turnover as verify
from app.analytics.stock_tape import _raw_ok, rate_days
from app.core import connect, digest, now_ms
from app.hosted import hosted_site
from app.services import stock_market_ledger as ledger, stock_tape_objects as objects
from app.services import stock_prepare as prep, stock_turnover as primary, task_service as tasks
from app.services.stock_tape_history import merge, records

# Rate limits are lower bounds, not promises about upstream availability.
GAP_MS = 1_000
RECOVERY_GAP_MS = 3_000
HOLD_MS = 15 * 60_000
NO_MATCH_LIMIT = 3
_RETRYABLE = {'connect_timeout': '连接超时', 'read_timeout': '读取超时',
              'network': '连接中断', 'temporary': '服务暂不可用'}
_PART = {'daily': '日线', 'shares': '股本'}


@dataclass(frozen=True)
class Universe:
    symbols: tuple
    by_day: dict
    bars: dict
    fingerprint: str


@lru_cache(maxsize=1)
def _universe(market, snapshot, calendar, days, priority):
    # Keep only the missing dates and one predecessor per date for ex-right checks.
    sessions = set(days)
    for d in days:
        pos = calendar.index(d)
        if pos:
            sessions.add(calendar[pos - 1])
    by_day = {d: set() for d in days}
    bars = defaultdict(dict)
    for row in market.stock_turnover_sessions(sorted(sessions)):
        symbol, day = row['instrument_id'], row['date']
        if (not ledger.SYMBOL.fullmatch(symbol) or day not in sessions or day in bars[symbol]
                or row.get('price_basis') != 'none'):
            raise ValueError('本地沪深未复权日线缺少唯一的证券和日期')
        bars[symbol][day] = row
        if day in by_day:
            by_day[day].add(symbol)
    if not all(by_day.values()) or market.status()['snapshot_id'] != snapshot:
        raise ValueError('收盘行情发生变化或指定日无本机价格，请刷新后核对')
    all_symbols = set.union(*by_day.values())
    symbols = tuple(dict.fromkeys([s for s in priority if s in all_symbols] + sorted(all_symbols)))
    fingerprint = digest({d: sorted(ss) for d, ss in by_day.items()})
    return Universe(symbols, by_day, dict(bars), fingerprint)


def _plan(market):
    if hosted_site():
        raise HTTPException(403, '沪深批量补缺仅限本机使用')
    calendar = primary.window(market)
    day, snapshot = calendar[-1], market.status()['snapshot_id']
    base = primary.checked(calendar)
    with connect() as db:
        extra = ledger.coverage(db, [d for d in calendar if d not in base], verify=True)
        priority = tuple(s for s in prep._roster(db, day)[:prep.LIMIT] if ledger.SYMBOL.fullmatch(s))
    days = tuple(d for d in calendar if d not in base and d not in extra)[-ledger.LIMIT:]
    if not days:
        return None
    primary._source_proof(market)
    u = _universe(market, snapshot, tuple(calendar), days, priority)
    p = dict(operation=ledger.OPERATION, version=ledger.VERSION, source_id=ledger.SOURCE,
             as_of=day, snapshot_id=snapshot, days=list(days), priority=list(priority), total=len(u.symbols),
             counts={d: len(u.by_day[d]) for d in days}, universe_hash=u.fingerprint)
    if not ledger.valid(p, day):
        raise ValueError('本地沪深换手待核范围异常')
    return p


def preview(market):
    p = _plan(market)
    if not p:
        return {'cache_hit': True}
    return dict(plan_hash=digest(p), as_of=p['as_of'], days=p['days'], total=p['total'], counts=p['counts'],
                gap_seconds=GAP_MS / 1000)


def guard_start(db, p, *, resume=False):
    if hosted_site() or not ledger.valid(p, p.get('as_of')):
        raise HTTPException(403, '请在本机个股图表资料中重新核对范围')
    if ledger.hold_until(db) > now_ms():
        raise HTTPException(409, '新浪换手已暂停，请等待保护期结束并确认来源恢复')
    row = db.execute(
        """SELECT json_extract(s.lineage_json,'$.market_snapshot_id') FROM published_head h
           JOIN dataset_snapshot s USING(snapshot_id) WHERE h.module='daily_raw'
           ORDER BY h.changed_at_ms DESC LIMIT 1""",
    ).fetchone()
    if not row or row[0] != p['snapshot_id']:
        raise HTTPException(409, '行情日期已切换，请结束旧任务后按最新缺口核对')
    from app.services.queue_admission import DAY_REPAIR
    daily = prep._latest(db, DAY_REPAIR)
    if daily and daily['status'] in ('queued', 'running', 'paused'):
        raise HTTPException(409, '请先查看当日批量核对进度')
    if not resume:
        active = prep._latest(db, ledger.OPERATION)
        if active and active['status'] in ('queued', 'running', 'paused'):
            raise HTTPException(409, '已有沪深补缺任务，请查看原进度')


def create(market, key, plan_hash):
    if hosted_site():
        raise HTTPException(403, '沪深批量补缺仅限本机使用')
    with connect() as db:
        old = db.execute('SELECT * FROM job WHERE request_key=?', (key,)).fetchone()
        if old:
            p = json.loads(old['parameters_json'])
            if (old['kind'] != 'source_check' or not ledger.valid(p, old['target_date'])
                    or digest(p) != old['parameters_hash'] or digest(p) != plan_hash):
                raise HTTPException(409, '请求标识已用于其他任务')
            return tasks.task_view(old['job_id'], view='workbench')
    p = _plan(market)
    if not p:
        return {'cache_hit': True}
    if digest(p) != plan_hash:
        raise HTTPException(409, '收盘行情、优先名单或缺口已变化，请重新查看范围')
    return tasks.create_task('source_check', p, target_date=p['as_of'], request_key=key)


def status(db, snapshot):
    job = prep._latest(db, ledger.OPERATION)
    hold_until = ledger.hold_until(db)
    result = {'job': job, 'retry_at_ms': hold_until if hold_until > now_ms() else None, 'limit': ledger.LIMIT}
    if not job:
        return result
    row = db.execute('SELECT parameters_json,parameters_hash FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
    p = json.loads(row[0])
    if not ledger.valid(p, job['date']) or digest(p) != row[1]:
        return {**result, 'stale': True}
    step = ledger.last_step(db, job['job_id'])
    stats = step.get('stats', _empty_stats(p))
    if job['status'] in ('queued', 'running'):
        retry = ledger.pending_retry(db, job['job_id'])
        if retry:
            result['retry_at_ms'] = None
            result['recovery'] = {k: retry[k] for k in ('symbol', 'reason', 'attempt', 'retry_at_ms')}
        elif stats['checked'] < p['total']:
            result['pace_ms'] = ledger.recent_pace(db, job['job_id'], now_ms())
    return {**result, **stats, 'stale': p['snapshot_id'] != snapshot,
            'days': p['days'], 'counts': p['counts'], 'total': p['total']}


def gap_rows(identifier, after):
    """Read the issues from this pass only. A later primary receipt may supersede them."""
    if hosted_site():
        raise HTTPException(403, '沪深批量补缺仅限本机使用')
    with connect() as db:
        row = db.execute('SELECT * FROM job WHERE job_id=?', (identifier,)).fetchone()
        p = json.loads(row['parameters_json']) if row else None
        if not row or row['kind'] != 'source_check' or not ledger.valid(p, row['target_date']) or digest(p) != row['parameters_hash']:
            raise HTTPException(404, '没有该批沪深换手核对记录')
        rows = db.execute("""SELECT seq,stage,details_json FROM job_event WHERE job_id=? AND seq>?
                             AND level='warning' AND stage LIKE ? ORDER BY seq LIMIT 21""",
                          (identifier, after, ledger.STEP + '%')).fetchall()
    return {'job_id': identifier, 'next': rows[19]['seq'] if len(rows) > 20 else None,
            'rows': [{'symbol': r['stage'][len(ledger.STEP):], 'gaps': json.loads(r['details_json'])['gaps']}
                     for r in rows[:20]]}


def _empty_stats(p):
    return dict(checked=0, added=0, reused=0, missing=0, consecutive=0,
                matched=dict.fromkeys(p['days'], 0), reviewed=dict.fromkeys(p['days'], 0))


def _reference(proof):
    return {k: proof[k] for k in ('sha256', 'object_id', 'source') if k in proof}


def _collect(market, job, u, symbol, days, calendar, guard):
    """Replay previous receipts first. Never overwrite a conflicting historical observation."""
    day = job['target_date']
    daily = u.bars[symbol]
    audit = dict(dates=days, job_id=job['job_id'])
    with connect() as db:
        found, issues, _, _ = records(db, symbol, day, calendar, ('chips',))
        merge(db, market, symbol, day, 'chips', found['chips'], issues.get('chips'),
              (daily, calendar), objects.read_object, rate_audit=audit)
    refs = {d: _reference(v) for d, v in audit.get('proofs', {}).items()}
    wanted = [d for d in days if d not in refs and d not in audit.get('conflicts', ())
              and _raw_ok(daily[d]) and daily[d].get('corporate_action_coverage_known') is True]
    gaps = {d: verify.CONFLICT if d in audit.get('conflicts', ()) else '本地报价或公司行动覆盖不足'
            for d in days if d not in refs and d not in wanted}
    if not wanted:
        return refs, None, gaps, None
    guard()
    started = now_ms()
    try:
        data = feed.sina(symbol, wanted, guard=guard)
    except ProviderError as error:
        if error.failure_kind not in ('absent', 'format') or error.status in (401, 403, 412, 429, 451):
            raise
        label = '未提供该股资料' if error.failure_kind == 'absent' else '数据格式异常'
        reason = '新浪' + _PART.get(error.code, '资料') + label
        gaps.update(dict.fromkeys(wanted, reason))
        return refs, None, gaps, started
    guard()
    primary._source_proof(market)
    body = {'provider': feed.HISTORY, 'instrument_id': symbol, 'dates': wanted, 'sina': data}
    rows, rejected = verify.history(body, symbol, wanted, daily)
    gaps.update(rejected)
    accepted = []
    if rows:
        try:
            checked = rate_days(rows, symbol, day, daily, calendar,
                                market.actions(symbol, start=calendar[0], end=day))
        except ValueError:
            checked = {'days': []}
        accepted = [r['date'] for r in checked['days'] if not r.get('reason')]
        for d in rows.keys() - set(accepted):
            gaps[d] = '换手率、成交均价或公司行动待核'
    proof = {**objects.store(body, job['job_id']), 'instrument_id': symbol, 'provider': feed.HISTORY,
             'fetched_at': prep.now_china().isoformat(timespec='seconds'), 'dates': wanted,
             'accepted': accepted, 'source': feed.SINA, 'snapshot_id': market.status()['snapshot_id']}
    refs.update({d: _reference(proof) for d in accepted})
    return refs, proof, gaps, started


def _on_failure(db, job, symbol, error, previous):
    # Never turn an explicit refusal, challenge or unclassified error into an automatic retry.
    part = _PART.get(error.code, '')
    code = error.status if type(error.status) is int and 100 <= error.status <= 599 else None
    denied = code in (401, 403, 412, 429, 451) or error.failure_kind == 'denied'
    label = '访问受限' if denied else _RETRYABLE.get(error.failure_kind, '连接或资料暂不可用')
    if error.failure_kind == 'challenge' and not denied:
        label = '返回网页，无法核验'
    reason = '新浪' + part + label + (f'（HTTP {code}）' if code else '')
    attempt = previous['attempt'] if previous and previous['symbol'] == symbol else 0
    delays = feed.SINA_RETRY_SECONDS
    source_wait = error.wait_seconds if isinstance(error, feed.SinaError) else 0
    if denied or error.failure_kind not in _RETRYABLE or attempt >= len(delays):
        suffix = '，重试后仍未恢复' if attempt and not denied else ''
        _pause(db, job, f'{reason} · {symbol}{suffix}', source_wait)
        return
    seconds = max(delays[attempt], source_wait)
    deadline = now_ms() + seconds * 1000
    message = f'{reason} · {symbol}，{seconds} 秒后自动重试（{attempt + 1}/{len(delays)}）'
    db.execute("""UPDATE job SET status='queued',phase=?,lease_owner=NULL,lease_expires_at_ms=NULL
                  WHERE job_id=?""", (message, job['job_id']))
    tasks.append_event(db, job['job_id'], ledger.RETRY, message, 'warning',
                       details=dict(symbol=symbol, reason=reason, attempt=attempt + 1,
                                    next_at_ms=deadline, retry_at_ms=deadline))


def _pause(db, job, reason, source_wait=0):
    # A durable hold also applies to explicit cancellation followed by a fresh submission.
    identifier = job['job_id']
    db.execute("""UPDATE job SET status='paused',phase=?,lease_owner=NULL,lease_expires_at_ms=NULL
                  WHERE job_id=?""", (reason, identifier))
    tasks.append_event(db, identifier, ledger.HOLD, reason + '，已暂停。请确认来源恢复后继续',
                       'warning', details={'retry_at_ms': now_ms() + max(HOLD_MS, source_wait * 1000)})


def _commit(db, job, u, symbol, dates, stats, refs, proof, gaps, started, recovering):
    identifier = job['job_id']
    added = len(proof['accepted']) if proof else 0
    missing = len(dates) - len(refs)
    stats['checked'] += 1
    stats['added'] += added
    stats['reused'] += len(refs) - added
    stats['missing'] += missing
    if started is not None:
        stats['consecutive'] = 0 if added else stats['consecutive'] + 1
        # Keep five groups spaced out after a transient failure. Local hits do not count.
        stats['slow_left'] = 5 if recovering or not added else max(0, stats.get('slow_left', 0) - 1)
    for d in dates:
        stats['reviewed'][d] += 1
    for d in refs:
        stats['matched'][d] += 1
    n = stats['checked']
    next_at = 0
    if started is not None and n < len(u.symbols):
        # Healthy requests are paced start-to-start. The transport also enforces
        # the one-second limit using a monotonic clock, even across different jobs.
        next_at = started + GAP_MS
        if GAP_MS and stats.get('slow_left'):
            next_at = max(next_at, now_ms() + RECOVERY_GAP_MS)
    message = f'{symbol} · 新增 {added} 日，复用 {len(refs) - added} 日'
    if missing:
        message += f'，待核 {missing} 日'
    if not dates:
        message = f'{symbol} · 主源已覆盖，跳过'
    tasks.append_event(db, identifier, ledger.STEP + symbol, message, 'warning' if missing else 'info',
                       details=dict(stats=stats, proof=proof, references=refs, gaps=gaps, next_at_ms=next_at))
    db.execute('UPDATE job SET accepted_batches=? WHERE job_id=?', (min(99, n * 100 // len(u.symbols)), identifier))
    if stats['consecutive'] >= NO_MATCH_LIMIT and n < len(u.symbols):
        last_reason = next(iter(gaps.values()), '资料待核')
        _pause(db, job, f'新浪连续三只股票没有可核验的换手 · {symbol} {last_reason}')
    else:
        db.execute("""UPDATE job SET status='queued',lease_owner=NULL,lease_expires_at_ms=NULL,
                   phase=? WHERE job_id=?""", (f'沪深换手 · 已核对 {n}/{len(u.symbols)} 只', identifier))


def _finish(market, job, p, u, stats, primary_days):
    identifier = job['job_id']
    with connect() as db:
        receipts = ledger.publishable(db, identifier, p, u, primary_days)
    primary._source_proof(market)
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        primary.check_owner(db, job, p['snapshot_id'])
        if not db.execute('SELECT 1 FROM job_event WHERE job_id=? AND stage=? LIMIT 1',
                          (identifier, ledger.DAY)).fetchone():
            for d, item in receipts.items():
                level = 'info' if item['covered'] else 'warning'
                note = '整日已核验' if item['covered'] else '整日待核'
                tasks.append_event(db, identifier, ledger.DAY,
                                   f"{d} · {note} · {item['matched']}/{item['local_count']} 只", level, details=item)
    passed = sum(r['covered'] for r in receipts.values()) + len(primary_days)
    message = (f"沪深换手 · 整日通过 {passed}/{len(p['days'])} 日 · 新增 {stats['added']} 条"
               f" · 复用 {stats['reused']} 条")
    if stats['missing']:
        message += f" · 个股待核 {stats['missing']} 条"
    tasks.finish(identifier, 'succeeded' if passed == len(p['days']) and not stats['missing'] else 'partial',
                 message, lease_owner=job['lease_owner'])


def execute(job):
    market = prep.get_market()
    p = json.loads(job['parameters_json'])
    day, identifier = job['target_date'], job['job_id']
    if (hosted_site() or job['kind'] != 'source_check' or not ledger.valid(p, day)
            or digest(p) != job['parameters_hash'] or market.status().get('snapshot_id') != p['snapshot_id']):
        raise ValueError('沪深换手任务或收盘行情已变化，已有个股资料保留')
    calendar = primary.window(market)
    if calendar[-1] != day or not set(p['days']).issubset(calendar):
        raise ValueError('收盘日或补缺日期已变化，请重新核对范围')

    def guard():
        with connect() as db:
            primary.check_owner(db, job, p['snapshot_id'])

    with connect() as db:
        primary.check_owner(db, job, p['snapshot_id'])
        last = ledger.last_step(db, identifier)
        previous = ledger.pending_retry(db, identifier)
    primary._source_proof(market)
    u = _universe(market, p['snapshot_id'], tuple(calendar), tuple(p['days']), tuple(p['priority']))
    if (len(u.symbols) != p['total'] or p['universe_hash'] != u.fingerprint
            or any(p['counts'][d] != len(ss) for d, ss in u.by_day.items())):
        raise ValueError('沪深名单或本机报价发生变化')
    stats = last.get('stats', _empty_stats(p))
    index = stats['checked']
    primary_days = set(primary.checked(p['days']))
    if index == p['total'] or len(primary_days) == len(p['days']):
        _finish(market, job, p, u, stats, primary_days)
        return
    symbol = u.symbols[index]
    dates = [d for d in p['days'] if d not in primary_days and symbol in u.by_day[d]]
    try:
        refs, proof, gaps, started = (_collect(market, job, u, symbol, dates, calendar, guard)
                                      if dates else ({}, None, {}, None))
    except ProviderError as exc:
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            primary.check_owner(db, job, p['snapshot_id'])
            _on_failure(db, job, symbol, exc, previous)
        return
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        primary.check_owner(db, job, p['snapshot_id'])
        _commit(db, job, u, symbol, dates, stats, refs, proof, gaps, started, bool(previous))
