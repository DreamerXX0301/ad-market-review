"""Latest close only. Freeze the roster before network access and yield after every batch."""
from __future__ import annotations

from collections import Counter
from functools import lru_cache
import json

from fastapi import HTTPException

from app.adapters import day_turnover as upstream, free_turnover as feed
from app.adapters.providers import ProviderError
from app.analytics import day_turnover as check, free_turnover as verify
from app.analytics.stock_tape import rate_days
from app.core import connect, digest, now_ms
from app.hosted import hosted_site
from app.services import stock_market_ledger as legacy, stock_market_turnover as history
from app.services import stock_day_ledger as ledger, stock_day_screen as screen, stock_tape_objects as objects
from app.services import stock_prepare as prep, stock_turnover as primary, task_service as tasks
from app.services.stock_tape_history import merge, records, ERRORS

GAP_MS = 1_000
ACTIVE = ('queued', 'running', 'paused')


def _backoff(error):
    denied = error.status in (401, 403, 412, 429, 451) or error.failure_kind in ('denied', 'challenge')
    return max(900 if denied else 60, getattr(error, 'wait_seconds', 0)) * 1000


def _completed(db, p):
    return db.execute("""SELECT 1 FROM job j JOIN job_event e USING(job_id)
            WHERE j.kind='source_check' AND j.target_date=? AND json_extract(j.parameters_json,'$.operation')=?
            AND json_extract(j.parameters_json,'$.snapshot_id')=? AND e.stage=?
            AND json_extract(j.parameters_json,'$.mode')='audit'""",
                      (p['as_of'], ledger.OPERATION, p['snapshot_id'], ledger.DONE)).fetchone()


def _audit_basis(db, day):
    # Only the manually closed historical supplement has a submittable comparison.
    # Never initiate a repeat of a successful batch or of a verified primary day.
    for identifier, p in legacy._jobs(db, [day]):
        for row in db.execute('SELECT details_json FROM job_event WHERE job_id=? AND stage=?',
                              (identifier, legacy.DAY)):
            item = json.loads(row[0])
            if (item.get('day') == day and item.get('covered') is True and legacy._intact(item, p, {})):
                return {k: item[k] for k in ('sha256', 'object_id') if k in item}
    return None


def _plan(market, grant=None):
    if hosted_site():
        raise HTTPException(403, '当日批量核对仅限本机')
    calendar = primary.window(market)
    day, snapshot = calendar[-1], market.status()['snapshot_id']
    if day in primary.checked([day]):
        return None
    with connect() as db:
        if ledger.coverage(db, [day], verify=True):
            return None
        basis = _audit_basis(db, day)
        if basis and (grant is not None or _completed(db, dict(as_of=day, snapshot_id=snapshot))):
            return None
        priority = tuple(s for s in prep._roster(db, day)[:prep.LIMIT] if legacy.SYMBOL.fullmatch(s))
    primary._source_proof(market)
    u = history._universe(market, snapshot, tuple(calendar), (day,), priority)
    p = dict(operation=ledger.OPERATION, source_id=ledger.SOURCE, version=ledger.VERSION,
             as_of=day, snapshot_id=snapshot, days=[day], counts={day: len(u.symbols)},
             priority=[s for s in priority if s in u.by_day[day]], total=len(u.symbols), universe_hash=u.fingerprint,
             grant=grant, mode='audit' if basis else 'fill', basis=basis)
    if not ledger.valid(p, day):
        raise ValueError('当日沪深核对范围异常')
    return p


def preview(market):
    p = _plan(market)
    if not p:
        return {'cache_hit': True}
    return dict(plan_hash=digest(p), as_of=p['as_of'], total=p['total'], mode=p['mode'],
                priority=len(p['priority']), batch=feed.BATCH, exceptions=ledger.EXCEPTIONS)


def _hold(db):
    row = db.execute("""SELECT max(json_extract(details_json,'$.retry_at_ms')) FROM job_event e
                        JOIN job j USING(job_id) WHERE j.kind='source_check'
                        AND json_extract(j.parameters_json,'$.operation')=? AND e.stage=?""",
                     (ledger.OPERATION, ledger.STOP)).fetchone()
    return row[0] or 0


def guard_start(db, p, *, resume=False):
    if hosted_site() or not ledger.valid(p, p.get('as_of')):
        raise HTTPException(403, '请在本机核对当日计划')
    if _hold(db) > now_ms():
        raise HTTPException(409, '当日批量来源保护中，请稍后按实际缺口核对')
    row = db.execute("""SELECT json_extract(s.lineage_json,'$.market_snapshot_id') FROM published_head h
                        JOIN dataset_snapshot s USING(snapshot_id) WHERE h.module='daily_raw'
                        ORDER BY h.changed_at_ms DESC LIMIT 1""").fetchone()
    if not row or row[0] != p['snapshot_id']:
        raise HTTPException(409, '收盘行情已切换，请按新日期核对')
    if resume and p.get('grant'):
        try:
            prep.require_grant(db, p['grant'], p['as_of'], operation=ledger.OPERATION)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None
    for op in (legacy.OPERATION, ledger.OPERATION):
        active = prep._latest(db, op)
        if active and active['status'] in ACTIVE and not (op == ledger.OPERATION and resume):
            raise HTTPException(409, '已有沪深核对任务，请先查看进度')
    if p['mode'] == 'audit' and _completed(db, p):
        raise HTTPException(409, '本日对照已经完成')


def create(market, key, plan_hash=None, *, grant=None):
    if hosted_site():
        raise HTTPException(403, '当日批量核对仅限本机')
    with connect() as db:
        old = db.execute('SELECT * FROM job WHERE request_key=?', (key,)).fetchone()
        if old:
            p = json.loads(old['parameters_json'])
            if (old['kind'] != 'source_check' or not ledger.valid(p, old['target_date'])
                    or digest(p) != old['parameters_hash'] or p['grant'] != grant
                    or grant is None and digest(p) != plan_hash):
                raise HTTPException(409, '请求标识已用于其他任务')
            return tasks.task_view(old['job_id'], view='workbench')
    p = _plan(market, grant)
    if not p:
        return {'cache_hit': True}
    if grant is None and digest(p) != plan_hash:
        raise HTTPException(409, '当日核对范围已变，请重新查看')
    return tasks.create_task('source_check', p, target_date=p['as_of'], request_key=key)


def _stats():
    return dict(checked=0, candidates=0, matched=0, reused=0, added=0, compared=0,
                reviewed=0, conflicts=0, batches=0, queued_reviews=[], review_end_ms=0)


def status(db, snapshot, day, covered, manual):
    job = prep._latest(db, ledger.OPERATION)
    retry_at = _hold(db)
    result = dict(job=job, mode='audit' if manual else 'fill', retry_at_ms=retry_at if retry_at > now_ms() else None,
                  available=bool(day and (not covered or manual) and not hosted_site()))
    if not job:
        return result
    row = db.execute('SELECT parameters_json,parameters_hash FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
    p = json.loads(row[0])
    if (not ledger.valid(p, job['date']) or digest(p) != row[1] or p['snapshot_id'] != snapshot or job['date'] != day):
        return {**result, 'stale': True}
    state = ledger.last(db, job['job_id'])
    final = db.execute('SELECT details_json FROM job_event WHERE job_id=? AND stage=?',
                       (job['job_id'], ledger.DONE)).fetchone()
    stats = state.get('stats', _stats())
    complete = bool(final)
    if complete:
        record = json.loads(final[0])
        result.update(elapsed_ms=record['elapsed_ms'], covered=record['covered'],
                      review_note=record.get('review_note'))
        if p['mode'] == 'audit':
            result['available'] = not covered
    return {**result, **{k: v for k, v in stats.items() if k not in ('queued_reviews', 'review_end_ms')},
            'remaining': len(stats['queued_reviews']) if not complete else 0,
            'pending': stats['checked'] - stats['compared'], 'total': p['total'], 'priority': len(p['priority']),
            'mode': p['mode'], 'complete': complete}


def gap_rows(identifier, after):
    if hosted_site():
        raise HTTPException(403, '当日批量核对仅限本机')
    with connect() as db:
        task = db.execute('SELECT * FROM job WHERE job_id=?', (identifier,)).fetchone()
        p = json.loads(task['parameters_json']) if task else None
        if (not task or task['kind'] != 'source_check' or not ledger.valid(p, task['target_date'])
                or digest(p) != task['parameters_hash']):
            raise HTTPException(404, '找不到当日核对记录')
        gaps = {}
        for _, step in ledger.steps(db, identifier):
            gaps.update(step['gaps'])
            for symbol in step['accepted']:
                gaps.pop(symbol, None)
    items = list(gaps.items())[after:after + 21]
    return dict(job_id=identifier, next=after + 20 if len(items) > 20 else None,
                rows=[dict(symbol=s, reason=r) for s, r in items[:20]])


@lru_cache(maxsize=1)
def _baseline(sha, key, stamp, day):
    body = objects.read_object(sha, key)
    if body['day'] != day or body['version'] != legacy.VERSION:
        raise ValueError('已有日换手证据日期不匹配')
    return body['references']


def _compare_saved(p, u, symbols, caps, accept):
    day, basis = p['as_of'], p['basis']
    sha, key = basis['sha256'], basis.get('object_id')
    saved = _baseline(sha, key, ledger._stamp(sha, key), day)
    gaps, matched = {}, 0
    for s in symbols:
        raw = u.bars[s][day]
        try:
            row = screen.historical(saved[s], s, day, raw)
            accept(s, row)
        except ERRORS:
            gaps[s] = check.NO_ORIGINAL
            continue
        matched += 1
        try:
            check.compare(row['turnover_pct'], check.candidate(ledger.lookup(caps, s), raw))
        except ValueError as exc:
            gaps[s] = str(exc)
    return matched, gaps


def _saved(db, symbols, market, u, calendar, identifier):
    # The relevant history can be located without 5,000 full-table lookups.
    day = calendar[-1]
    candidates = set()
    for r in db.execute("""SELECT parameters_json FROM job WHERE kind='source_check' AND target_date=?
                            AND json_extract(parameters_json,'$.operation') IN
                               ('stock_tape','stock_focus','stock_close_turnover')""", (day,)):
        item = json.loads(r[0])
        candidates.add(item.get('instrument_id'))
        candidates.update(item.get('symbols', []))
    for other, _ in legacy._jobs(db, [day]):
        candidates.update(row[0][len(legacy.STEP):] for row in db.execute(
            'SELECT stage FROM job_event WHERE job_id=? AND stage LIKE ?', (other, legacy.STEP + '%')))
    for other, _, _, _ in ledger._jobs(db, [day], identifier):
        for _, step in ledger.steps(db, other):
            candidates.update(step['accepted'])
    refs, gaps = {}, {}
    for s in symbols:
        if s not in candidates:
            continue
        audit = dict(job_id=identifier, dates=[day])
        matches, problems, _, _ = records(db, s, day, calendar, ('chips',))
        result = merge(db, market, s, day, 'chips', matches['chips'], problems.get('chips'),
                       (u.bars[s], calendar[-2:]), objects.read_object, rate_audit=audit)
        if day in audit.get('conflicts', ()):
            gaps[s] = verify.CONFLICT
        elif day in audit.get('proofs', {}):
            refs[s] = history._reference(audit['proofs'][day])
            refs[s]['rate'] = result['days'][-1]['turnover_pct']
    return refs, gaps


def _inputs(day, symbols, review, guard):
    if review:
        s = symbols[0]
        data = feed.sina(s, [day], guard=guard)
        return {s: {'history': dict(provider=feed.HISTORY, dates=[day], instrument_id=s, sina=data)}}
    quotes = feed.tencent(symbols, guard=guard)
    return {s: {'quote': dict(**quote, provider=feed.CLOSE, dates=[day], instrument_id=s)}
            for s, quote in quotes.items() if s in symbols}


def _collect(market, p, u, calendar, state, identifier, guard):
    day, stats = p['as_of'], state['stats']
    values = ledger.capitals(state['valuation'], day)
    start = stats['checked']
    review = start == len(u.symbols)
    if review:
        pending = stats['queued_reviews'].pop(0)
        symbols = [pending['symbol']]
    else:
        size = 200 if p['mode'] == 'audit' else feed.BATCH
        symbols = list(u.symbols[start:start + size])
        stats['checked'] += len(symbols)

    def accept(symbol, row):
        checked = rate_days({day: row}, symbol, day, u.bars[symbol], calendar[-2:],
                            market.actions(symbol, start=day, end=day))
        if checked['days'][-1].get('reason'):
            raise ValueError(check.NO_LOCAL)

    details = dict(stats=stats, valuation=state['valuation'], started=state['started'], symbols=symbols,
                   accepted={}, reused={}, gaps={}, proof=None, next_at_ms=0)
    if p['mode'] == 'audit':
        matched, gaps = _compare_saved(p, u, symbols, values, accept)
        stats['reused'] += matched
        stats['matched'] += matched
        stats['compared'] += len(symbols) - len(gaps)
        stats['conflicts'] += sum(v == check.CONFLICT for v in gaps.values())
        details['gaps'] = gaps
        return details, None

    with connect() as db:
        refs, gaps = _saved(db, symbols, market, u, calendar, identifier)
    wanted, accepted = [], {}
    for s in symbols:
        try:
            estimate = check.candidate(ledger.lookup(values, s), u.bars[s][day])
            if s in refs:
                check.compare(refs[s]['rate'], estimate)
            elif s not in gaps:
                wanted.append(s)
        except ValueError as exc:
            gaps.setdefault(s, str(exc))
    for ref in refs.values():
        ref.pop('rate')
    problem = None
    if wanted:
        guard()
        started = now_ms()
        if review:
            if not stats['review_end_ms']:
                stats['review_end_ms'] = started + ledger.REVIEW_MS
            stats['reviewed'] += 1
        else:
            stats['batches'] += 1
        try:
            inputs = _inputs(day, wanted, review, guard)
        except ProviderError as exc:
            if not review:
                raise
            guard()
            item_only = (exc.failure_kind in ('absent', 'format') and exc.status not in (401, 403, 412, 429, 451)
                         and not getattr(exc, 'wait_seconds', 0))
            # The main pass has already completed. Preserve it and acknowledge
            # the hold in the very same transaction, even on a worker restart.
            if not item_only:
                stats['queued_reviews'] = []
                details['hold_until'] = now_ms() + _backoff(exc)
                details['review_note'] = '新浪复核暂停，保留已通过的当日记录'
            details['gaps'] = {symbols[0]: pending['reason'] + ' · 新浪资料待核'}
            details['next_at_ms'] = now_ms() + 3000 if item_only else 0
            return details, None
        if review and pending['reason'] in check.REVIEW:
            # Retain both raw sources; a review can never erase a conflict.
            proof = pending['input']
            group = objects.read_object(proof['sha256'], proof.get('object_id'))
            if group['plan'] != digest(p) or group['day'] != day or group['valuation'] != state['valuation']:
                raise ValueError('复核引用的收盘快照已失效')
            inputs[wanted[0]]['quote'] = group['inputs'][wanted[0]]['quote']
        guard()
        primary._source_proof(market)
        for s in wanted:
            raw = u.bars[s][day]
            try:
                candidate = inputs.get(s, {})
                if review and pending['reason'] == check.CONFLICT:
                    # Third-source evidence can explain a discrepancy. It cannot erase it.
                    review_row = verify.history(candidate['history'], s, [day], {day: raw})[0].get(day)
                    note = '新浪仍待核'
                    if review_row:
                        accept(s, review_row)
                        estimate = check.candidate(ledger.lookup(values, s), raw)
                        note = ('新浪与估值一致' if abs(review_row['turnover_pct'] - estimate) <= check.LIMIT
                                else '新浪与估值也有差异')
                    gaps[s] = check.CONFLICT + ' · ' + note
                    continue
                row = check.verified(candidate, s, day, raw, ledger.lookup(values, s), ledger.screening(values, s))
                accept(s, row)
                accepted[s] = row['source']
            except ValueError as exc:
                if review and str(exc) != check.CONFLICT:
                    gaps[s] = pending['reason'] + ' · 新浪资料待核'
                else:
                    gaps[s] = str(exc) if str(exc) in (check.NO_QUOTE, check.CONFLICT, *check.REVIEW) else check.NO_LOCAL
            if (not review and gaps.get(s) in (check.NO_QUOTE, check.CONFLICT, *check.REVIEW)
                    and len(stats['queued_reviews']) < ledger.EXCEPTIONS):
                stats['queued_reviews'].append({'symbol': s, 'reason': gaps[s]})
        body = dict(provider=ledger.VERSION, day=day, plan=digest(p), valuation=state['valuation'],
                    inputs=inputs, accepted=list(accepted))
        details['proof'] = {**objects.store(body, identifier), 'valuation': state['valuation'],
                            'accepted': list(accepted), 'fetched_at': prep.now_china().isoformat(timespec='seconds')}
        if not review:
            for queued in stats['queued_reviews']:
                if 'input' not in queued and queued['reason'] in check.REVIEW:
                    queued['input'] = history._reference(details['proof'])
        details['next_at_ms'] = started + GAP_MS
        if not review and all(gaps.get(s) == check.NO_QUOTE for s in wanted):
            problem = '整批没有同日有效收盘快照，已停止继续访问腾讯'
    stats['matched'] += len(accepted) + len(refs)
    stats['reused'] += len(refs)
    stats['added'] += len(accepted)
    stats['compared'] += len(symbols) - len(gaps)
    stats['conflicts'] += sum(r.startswith(check.CONFLICT) for r in gaps.values())
    if review and pending['reason'] == check.CONFLICT:
        stats['conflicts'] -= 1
    details.update(accepted=accepted, reused=refs, gaps=gaps)
    return details, problem


def _result(db, identifier, p, u, state):
    stats, day = state['stats'], p['as_of']
    record = dict(day=day, snapshot_id=p['snapshot_id'], elapsed_ms=max(0, now_ms() - state['started']),
                  matched=stats['matched'], local_count=p['total'], covered=False)
    ledger.capitals(state['valuation'], day)
    if p['mode'] == 'audit':
        return record
    groups, refs, verified, offset = [], {}, {}, 0
    for stage, step in ledger.steps(db, identifier):
        symbols = step['symbols']
        if stage == ledger.GROUP:
            if not symbols or tuple(symbols) != u.symbols[offset:offset + len(symbols)]:
                raise ValueError('当日换手批次与冻结名单不一致')
            offset += len(symbols)
        if step['valuation'] != state['valuation'] or set(refs).intersection(step['reused'].keys() | step['accepted'].keys()):
            raise ValueError('换手批次来源不一致或重复')
        refs.update(step['reused'])
        if step['accepted']:
            proof = step['proof']
            body = objects.read_object(proof['sha256'], proof.get('object_id'))
            if (body['provider'] != ledger.VERSION or body['plan'] != digest(p) or body['day'] != day
                    or body['accepted'] != proof['accepted'] or set(body['accepted']) != set(step['accepted'])
                    or proof['valuation'] != body['valuation'] or body['valuation'] != state['valuation']):
                raise ValueError('当日收盘原件与回执不一致')
            groups.append(proof)
            for s, source in step['accepted'].items():
                value = ledger.row(body, body, s, day, u.bars[s][day])
                if source != value['source']:
                    raise ValueError('收盘来源发生变化')
                refs[s] = {**history._reference(proof), 'source': source}
    if (offset != p['total'] or len(refs) != stats['matched'] or not refs.keys() <= u.by_day[day]
            or not all(legacy._file_ok(verified, ref['sha256'], ref.get('object_id')) for ref in refs.values())):
        raise ValueError('当日换手原件或名单未能完整复核')
    venues, required = {s[-2:] for s in refs}, {s[-2:] for s in u.symbols}
    record.update(covered=legacy._enough(p['total'], len(refs), venues, required),
                  venues=sorted(venues), required=sorted(required),
                  sources=dict(Counter(item['source'] for item in refs.values())))
    body = dict(day=day, version=ledger.VERSION, plan=digest(p), references=refs, groups=groups)
    record.update(objects.store(body, identifier))
    return record


def execute(job):
    p = json.loads(job['parameters_json'])
    day, identifier = job['target_date'], job['job_id']
    market = prep.get_market()
    calendar = primary.window(market)
    if (hosted_site() or job['kind'] != 'source_check' or not ledger.valid(p, day)
            or digest(p) != job['parameters_hash'] or market.status()['snapshot_id'] != p['snapshot_id']
            or calendar[-1] != day):
        raise ValueError('当日核对任务、收盘日或主行情已变化')

    def check_owner(db):
        primary.check_owner(db, job, p['snapshot_id'])
        if p['grant'] is not None:
            prep.require_grant(db, p['grant'], day, operation=ledger.OPERATION)

    def guard():
        with connect() as db:
            check_owner(db)

    def event(stage, message, details, *, warning=False, progress=None, halt=None):
        primary._source_proof(market)
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            check_owner(db)
            tasks.append_event(db, identifier, stage, message, 'warning' if warning else 'info', details=details)
            if details.get('hold_until'):
                tasks.append_event(db, identifier, ledger.SINA_HOLD, details['review_note'], 'warning',
                                   details=dict(retry_at_ms=details['hold_until']))
            if halt:
                tasks.append_event(db, identifier, ledger.STOP, halt, 'warning',
                                   details=dict(retry_at_ms=now_ms() + 60_000))
            if progress is not None:
                db.execute("""UPDATE job SET status='queued',lease_owner=NULL,lease_expires_at_ms=NULL,
                              phase=?,accepted_batches=? WHERE job_id=?""", (message, progress, identifier))

    def stop(reason, cooldown=0):
        event(ledger.STOP, reason, dict(retry_at_ms=now_ms() + cooldown), warning=True)
        tasks.finish(identifier, 'partial', reason, lease_owner=job['lease_owner'])

    with connect() as db:
        check_owner(db)
        terminal = db.execute('SELECT stage,message,level FROM job_event WHERE job_id=? AND stage IN (?,?) LIMIT 1',
                              (identifier, ledger.DONE, ledger.STOP)).fetchone()
        state = ledger.last(db, identifier)
        held = legacy.hold_until(db) > now_ms()
    if terminal:
        tasks.finish(identifier, 'partial' if terminal['level'] == 'warning' else 'succeeded',
                     terminal['message'], lease_owner=job['lease_owner'])
        return
    if day in primary.checked([day]):
        tasks.finish(identifier, 'no_change', '主源已覆盖当日，停止补缺', lease_owner=job['lease_owner'])
        return
    primary._source_proof(market)
    u = history._universe(market, p['snapshot_id'], tuple(calendar), (day,), tuple(p['priority']))
    if len(u.symbols) != p['total'] or u.fingerprint != p['universe_hash']:
        raise ValueError('当日证券名单发生变化')
    stats = state.get('stats', _stats())
    total = p['total']
    try:
        if not state:
            started = now_ms()
            raw = upstream.fetch(day, guard=guard)
            guard()
            if p['mode'] == 'fill':
                upstream.rows(raw, day)
                raw = {**raw, 'screen': screen.collect(u, calendar, guard)}
                guard()
            proof = objects.store(raw, identifier)
            values = ledger.capitals(proof, day)
            venues = set()
            for s in u.symbols:
                try:
                    check.candidate(ledger.lookup(values, s), u.bars[s][day])
                except ValueError:
                    continue
                stats['candidates'] += 1
                venues.add(s[-2:])
            if not legacy._enough(total, stats['candidates'], venues, {s[-2:] for s in u.symbols}):
                stop(f"估值仅核对 {stats['candidates']}/{total} 只，覆盖不足，未请求个股")
                return
            event(ledger.OPEN, f"已生成 {stats['candidates']:,} 只候选，待核对同日换手",
                  dict(stats=stats, started=started, valuation=proof, next_at_ms=0), progress=1)
            return
        review = stats['checked'] == total
        if not review or (stats['queued_reviews'] and not held
                          and (not stats['review_end_ms'] or now_ms() < stats['review_end_ms'])):
            details, problem = _collect(market, p, u, calendar, state, identifier, guard)
            message = (f"例外复核 · 已查 {stats['reviewed']} 只" if review else
                       f"当日换手 · 已核对 {stats['checked']:,}/{total:,} 只")
            if problem and stats['checked'] == total:
                # The last short group can consist of a single suspended or
                # stale quote. Do not discard a completed, qualifying roster.
                details['review_note'] = problem
                stats['queued_reviews'] = []
                problem = None
            event(ledger.REVIEW if review else ledger.GROUP, message, details, warning=bool(details['gaps']), halt=problem,
                  progress=None if problem else max(1, min(99, stats['checked'] * 100 // total)))
            if problem:
                tasks.finish(identifier, 'partial', problem, lease_owner=job['lease_owner'])
            return
    except ProviderError as exc:
        guard()
        stop(str(exc)[:120] + '，已保留核验通过的资料', _backoff(exc))
        return
    with connect() as db:
        final = _result(db, identifier, p, u, state)
    if p['mode'] == 'audit':
        message = f"仅对照 · 一致 {stats['compared']:,} 只 · 待核 {total - stats['compared']} 只，原留存不变"
    else:
        message = (f"当日换手 · 新增 {stats['added']:,} 只 · 复用 {stats['reused']} 只"
                   f" · 待核 {total - stats['matched']} 只")
    if state.get('review_note'):
        final['review_note'] = state['review_note']
    elif stats['queued_reviews']:
        final['review_note'] = '新浪来源保护中' if held else '本轮复核时间已到'
    if final.get('review_note'):
        message += ' · ' + final['review_note']
    partial = stats['compared'] != total
    event(ledger.DONE, message, final, warning=partial)
    tasks.finish(identifier, 'partial' if partial else 'succeeded', message, lease_owner=job['lease_owner'])
