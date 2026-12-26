"""Bounded worker collections. Public read paths only open acknowledged local files."""
from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from . import close_plan, source_service, task_service as tasks
from .sync_clock import local_now, CHINA
from app.core import atomic_json, connect, digest, dumps, get_market, hash_file, published_dir, work_dir

MONITOR = 'close_supplier_monitor'
NOTICES = 'close_notice_batch'
MAX_BYTES = 1024 * 1024
INTERRUPTED = (close_plan.Expired, tasks.TaskCancelled, tasks.TaskPaused)


def _receipts(db, day, stage, event):
    keys = [close_plan.key(day, stage, slot) for slot in close_plan.SLOTS[stage]]
    return db.execute(
        """SELECT j.request_key,e.details_json,j.parameters_json,j.parameters_hash,e.occurred_at_ms
        FROM job j JOIN job_event e USING(job_id) WHERE j.kind='source_check' AND j.request_key IN ("""
        + ','.join('?' for _ in keys) + """) AND j.target_date=? AND e.stage=?
        ORDER BY j.request_key DESC,e.seq DESC LIMIT 3""", [*keys, day, event]).fetchall()


def _accepted(db, day, stage, event):
    for row in _receipts(db, day, stage, event):
        params = json.loads(row['parameters_json'])
        if (params.get('operation') == close_plan.OPERATION and params.get('version') == close_plan.PLAN
                and params.get('stage') == stage and params.get('slot') in close_plan.SLOTS[stage]
                and row['request_key'] == close_plan.key(day, stage, params['slot'])
                and digest(params) == row['parameters_hash']):
            yield params, json.loads(row['details_json'])


def _save(job, stage, details, guard):
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        guard(db)
        tasks.append_event(db, job['job_id'], stage, '已核验本批来源与观察日', details=details)


def probe(job, params, guard):
    """Observe missing parts only. No Collector, accepted sync_batch, head or strategy side effects."""
    import duckdb
    from .sync_service import INDEX_NAMES, index_dates, midnight_ms, safe_payload, validate_raw
    day = job['target_date']
    with connect() as db:
        previous = next((r for p, r in _accepted(db, day, 'probe', close_plan.RESULT)
                         if p['snapshot_id'] == params['snapshot_id']), {})
    indices = dict(previous.get('indices', {}))
    venues = previous.get('venues', {})
    source_hash = previous.get('daily_sha256')
    source = source_service.client('fuyao')
    start = midnight_ms(day)
    for symbol in INDEX_NAMES:
        if symbol in indices:
            continue
        guard()
        result = source.request('/api/a-share-index/prices/historical',
                                {'thscode': symbol, 'start': start, 'end': start + 86400000 - 1, 'interval': '1d'},
                                max_attempts=1, before_attempt=guard)
        if result.get('data', {}).get('item') == []:
            continue
        if index_dates(result, symbol, day, day) == [day]:
            indices[symbol] = digest(safe_payload(result))
    if len(indices) == len(INDEX_NAMES) and not source_hash:
        # Never pull a full historical dump just because the tail is not ready.
        guard()
        with TemporaryDirectory(prefix='close-probe-', dir=work_dir()) as root:
            path = Path(root) / 'tail.parquet'
            source.download('daily-k-10d', path)
            guard()
            with duckdb.connect(':memory:') as con:
                con.execute('CREATE TEMP TABLE sample AS SELECT * FROM read_parquet(?) WHERE date_ms=?',
                            [str(path), start])
                validate_raw(con, 'sample')
                venues = dict(con.execute("""SELECT right(thscode,2),count(*) FROM sample
                    WHERE volume>0 AND turnover>0 GROUP BY 1""").fetchall())
            if all(venues.get(venue) for venue in ('SH', 'SZ', 'BJ')):
                source_hash = hash_file(path)
    message = (f'当日指数 {len(indices)}/{len(INDEX_NAMES)} · ' +
               ('沪深京日线已观察到，成交终值待核' if source_hash else '当日完整日线待核') +
               '，继续显示上次收盘')
    return {'ready': False, 'observed_only': True, 'indices': indices, 'venues': venues,
            'daily_sha256': source_hash, 'message': message}


def dragon(job, params, guard):
    from .dragon_tiger import collect_for_market
    day, market = job['target_date'], get_market()
    if market.status()['snapshot_id'] != params['generation']:
        raise close_plan.Expired()
    result = collect_for_market(market, day, dates=[day], guard=guard,
                                job_id=job['job_id'], scheduled=True)
    ready = result['accepted_days'] == 1
    if result.get('blocked'):
        raise ValueError('龙虎榜来源暂不可用')
    return {'ready': ready, 'requested': result['requested_components'], 'reused': result['cached_components'],
            'message': '龙虎榜已核验，可查看' if ready else '部分榜单或席位待核，已发布行情可继续使用'}


def _monitor(job, params, guard):
    from .dragon_tiger import _sanitize
    from .sync_service import paged
    from .stock_prepare import SYMBOL
    source = source_service.client('fuyao')
    pages = []

    class CheckedPages:
        def request(self, name, path, args, pct):
            guard()
            if args['page'] > 20:
                raise ValueError('名单超过本次核验上限')
            value = _sanitize(source.request(path, args, max_attempts=1, before_attempt=guard), source.key)
            pages.append(digest(value))
            return value

        def canonical_json(self, name, payload):
            pass

    data = paged(CheckedPages(), 'current', '/api/a-share/special-data/abnormal-monitor-list',
                 {'state': 'current'}, size=30)['data']['item']
    # No dated or verified empty evidence is exposed by this current-list endpoint.
    if not data or len(data) > 600 or any(
            not isinstance(item, dict) or not isinstance(item.get('thscode'), str)
            or not SYMBOL.fullmatch(item['thscode']) or not isinstance(item.get('monitor_label'), str)
            or not item['monitor_label'].strip() for item in data):
        raise ValueError('名单来源缺少可核验的证券或标签')
    if len({digest(row) for row in data}) != len(data):
        raise ValueError('名单分页存在重复记录')
    fetched = local_now().isoformat()
    body = {'version': close_plan.PLAN, 'source': 'fuyao', 'observed_date': job['target_date'],
            'fetched_at': fetched, 'page_sha256': pages, 'items': data}
    if len(dumps(body).encode()) > MAX_BYTES:
        raise ValueError('名单响应超过当次上限')
    sha = digest(body)
    guard()
    atomic_json(published_dir() / close_plan.PLAN / (sha + '.json'), body)
    _save(job, MONITOR, {'sha256': sha, 'fetched_at': fetched, 'count': len(data)}, guard)
    return len(data)


def monitor_dates():
    """List bounded receipt dates via the unique request key, without scanning observation files."""
    with connect() as db:
        rows = db.execute("""SELECT j.target_date,j.request_key FROM job j
            WHERE j.request_key GLOB ? AND j.kind='source_check'
            AND EXISTS (SELECT 1 FROM job_event e WHERE e.job_id=j.job_id AND e.stage=?)
            ORDER BY j.request_key DESC LIMIT 4096""",
            (close_plan.PLAN + ':????-??-??:evening:*', MONITOR)).fetchall()
    return list(dict.fromkeys(day for day, key in rows
                              if day and re.fullmatch(r'\d{4}-\d{2}-\d{2}', day)
                              and key[-5:] in close_plan.EVENING and close_plan.key(day, 'evening', key[-5:]) == key))


def monitor(day):
    """Resolve a specific day, never fill an older view with a current list."""
    return monitors((day,)).get(day)


def monitors(days):
    """Read the requested close receipts together, then verify their files outside SQLite."""
    with connect() as db:
        db.execute('BEGIN')
        receipts = {day: list(_accepted(db, day, 'evening', MONITOR)) for day in days}
    return {day: record for day, rows in receipts.items() if (record := _verified_monitor(day, rows))}


def _verified_monitor(day, receipts):
    for params, proof in receipts:
        try:
            sha = proof['sha256']
            if not re.fullmatch('[a-f0-9]{64}', sha):
                continue
            path = published_dir() / close_plan.PLAN / (sha + '.json')
            if path.is_symlink() or path.stat().st_size > MAX_BYTES + 1:
                continue
            body = json.loads(path.read_bytes())
            if (digest(body) != sha or body.get('version') != close_plan.PLAN or body.get('source') != 'fuyao'
                    or body.get('observed_date') != day or body.get('fetched_at') != proof['fetched_at']
                    or str(proof['fetched_at'])[:10] != day or len(body['items']) != proof['count']):
                continue
            return {'abnormal': body['items'], 'abnormal_observed_date': day,
                    'abnormal_fetched_at': proof['fetched_at'], 'generation': params['generation'], 'sha256': sha}
        except (KeyError, ValueError, TypeError, OSError):
            continue
    return None


def notice_preview(db, symbol, day, snapshot):
    from . import stock_notices as notices
    for params, batch in _accepted(db, day, 'evening', NOTICES):
        if params['generation'] != snapshot or symbol not in params.get('symbols', []):
            continue
        proof = batch.get('proofs', {}).get(symbol)
        if not proof:
            continue
        try:
            body = notices.cache.read('notices', symbol, day + ':' + params['slot'], proof)
            return {**notices._checked(body, symbol, day), 'sha256': proof['sha256'], 'can_auto': False,
                    'fetched_at': datetime.fromtimestamp(proof['stored_ms'] / 1000, CHINA).isoformat(),
                    'expires_ms': proof['stored_ms'] + notices.cache.LIMITS['notices'][2]}
        except notices.ERRORS:
            continue
    return None


def evening(job, params, guard):
    from . import notice_fallback, stock_notices as notices
    from app.adapters.providers import ProviderError
    from app.adapters.research_public import AnnouncementDataError
    from .stock_prepare import SYMBOL
    day = job['target_date']
    roster = params['symbols']
    if (len(roster) > close_plan.NOTICE_LIMIT or len(roster) != len(set(roster))
            or not all(SYMBOL.fullmatch(symbol) for symbol in roster)):
        raise ValueError('公告范围不符')
    try:
        count = _monitor(job, params, guard)
    except INTERRUPTED:
        raise
    except Exception:
        count = None
    guard()
    proofs, changed, partial = {}, 0, 0
    with connect() as db:
        resolvable = set(close_plan._symbols(db, day))
        cooldown = notices._cooldown(db)
    invalid = 0
    issue = None
    missing = []
    for index, symbol in enumerate(roster):
        if cooldown:
            issue = '巨潮公告来源冷却中，本批未请求巨潮'
            missing.extend(roster[index:])
            break
        if symbol not in resolvable:
            issue = '部分股票已移出核验名单'
            continue
        guard()
        try:
            body = notices.source.collect(symbol, day, guard=guard)
        except INTERRUPTED:
            raise
        except AnnouncementDataError:
            invalid += 1
            missing.append(symbol)
            continue
        except ProviderError as error:
            # Never put provider messages, headers or URLs in task activity.
            issue = ('巨潮公告来源拒绝访问或限流，已停止请求巨潮' if error.status in (401, 403, 429)
                     else '巨潮公告来源暂不可用或返回异常，已停止请求巨潮')
            missing.extend(roster[index:])
            break
        except notices.ERRORS:
            issue = '巨潮公告来源响应异常，已停止请求巨潮'
            missing.extend(roster[index:])
            break
        try:
            view = notices._checked(body, symbol, day)
        except notices.ERRORS:
            invalid += 1
            missing.append(symbol)
            continue
        try:
            with connect() as db:
                prior = notices.preview(db, symbol, day, params['generation'])
            known = {item['announcement_id']: item for item in prior.get('items', [])}
            guard()
            proofs[symbol] = notices.cache.store('notices', symbol, day + ':' + params['slot'], body)
        except INTERRUPTED:
            raise
        except notices.ERRORS:
            issue = '公告暂存未通过核验，本批已停止'
            break
        changed += sum(known.get(item['announcement_id']) != item for item in view['items'])
        partial += int(not view['complete'])
    guard()
    if proofs:
        _save(job, NOTICES, {'proofs': proofs}, guard)
    supplied, problem = 0, None
    if missing and notice_fallback.MARKER in params:
        from .company_materials import verified_notice_symbols
        with connect() as db:
            guard(db)
            known = verified_notice_symbols(db, missing, day, params['generation'], notices.now_ms())
            eligible = set(close_plan._symbols(db, day)) & resolvable
        candidates = [s for s in missing if s in eligible and s not in known]
        supplied, problem = notice_fallback.supplement(job, params, candidates, guard)
    if invalid:
        issue = f'{invalid} 只证券或公告未通过核验' + (' · ' + issue if issue else '')
    message = (('供应商名单已核验' if count is not None else '供应商名单待核')
               + f' · 公告已核验 {len(proofs)}/{len(roster)} 只'
               + (f' · 同花顺备用标题 {supplied} 只' if supplied else '')
               + (' · ' + issue if issue else '') + (' · ' + problem if problem else '')
               + ' · 交易所原文未接入')
    return {'ready': count is not None and len(proofs) == len(roster) and not partial,
            'supplier_count': count, 'official': 'unavailable', 'notices_planned': len(roster),
            'notices_checked': len(proofs), 'incomplete_windows': partial, 'notice_issue': issue,
            'notices_fallback': supplied, 'fallback_issue': problem,
            'new_or_changed': changed, 'message': message}
