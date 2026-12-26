"""A snapshot-bound check of annual reports and dated issuer disclosures.

Only the worker contacts sources. Each successful source has a separate immutable
receipt so a retry does not have to download a valid part again.
"""
from __future__ import annotations

from datetime import datetime
import json
import re

from fastapi import HTTPException

from app.adapters import company_verification as public
from app.core import connect, digest, get_market, now_ms
from app.hosted import hosted_site
from app.services import stock_prepare, stock_tape, stock_tape_objects as objects, task_service as tasks
from app.services.stock_tape_history import ERRORS, public_task
from app.services.stock_turnover import check_owner
from app.services.sync_clock import CHINA

OPERATION = 'company_verification'
VERSION = 'company-verification-v1'
ANNUAL_READY = 'company_annual_ready'
LABELS = {public.ANNUAL: '年报归母净利润', '立案': '立案标题', '结案': '结案标题'}


def _plan(symbol, day, snapshot):
    return {'operation': OPERATION, 'version': VERSION, 'instrument_id': symbol,
            'as_of': day, 'snapshot_id': snapshot, 'request': public.spec(day)}


def _local():
    if hosted_site():
        raise HTTPException(403, '公司资料核对仅可在本机发起')


def _current(market, symbol, day, snapshot):
    _local()
    status = stock_tape._check(market, symbol, day)
    if day != status['data_end'] or status['snapshot_id'] != snapshot:
        raise HTTPException(409, '只允许核对最新的已发布收盘日，请重新读取个股')


def _prefix(symbol):
    return VERSION + ':' + symbol + ':'


def is_automatic(request_key, symbol, day):
    return request_key.startswith(_prefix(symbol) + day + ':open-')


def _open_key(db, symbol, day, snapshot):
    # Keep the data plan identical to the manual check. This coalesces in-flight
    # requests and lets a manual retry reuse verified parts of an automatic job.
    grant = stock_prepare.company_grant(db)
    if not grant:
        raise HTTPException(403, '打开个股时核对财报与立案尚未开启')
    return _prefix(symbol) + day + ':open-' + digest([grant, snapshot])


def _matches(row, plan):
    key = _prefix(plan['instrument_id']) + plan['as_of'] + ':'
    return (row['kind'] == 'source_check' and row['target_date'] == plan['as_of']
            and row['parameters_hash'] == digest(plan) and json.loads(row['parameters_json']) == plan
            and row['request_key'].startswith(key)
            and re.fullmatch(r'(?:open-)?[0-9a-f]{64}', row['request_key'][len(key):]))


def _live_annual(db, row, symbol, day, snapshot):
    """A partial read of the current job cannot authorize a new task or a retry."""
    if (hosted_site() or row['target_date'] != day or row['phase'] != ANNUAL_READY
            or not row['lease_owner'] or (row['lease_expires_at_ms'] or 0) <= now_ms()):
        return False
    if is_automatic(row['request_key'], symbol, day):
        try:
            return row['request_key'] == _open_key(db, symbol, day, snapshot)
        except HTTPException:
            return False
    return True


def _receipts(db, symbol, day, snapshot, *, current_only=False):
    # request_key is indexed. Do not scan unrelated task parameters or files on a watchlist read.
    prefix = _prefix(symbol)
    jobs = db.execute(
        """SELECT j.job_id,j.kind,j.request_key,j.target_date,j.parameters_json,j.parameters_hash,
                  j.status,j.phase,j.accepted_batches,j.error_summary,j.finished_at_ms,j.created_at_ms,
                  j.lease_owner,j.lease_expires_at_ms,
                  (SELECT details_json FROM job_event e WHERE e.job_id=j.job_id
                   AND e.stage=CASE WHEN j.status='running' THEN ? ELSE ? END
                   ORDER BY seq DESC LIMIT 1) AS receipt
             FROM job j WHERE j.request_key>=? AND j.request_key<? AND j.kind='source_check'
             ORDER BY j.created_at_ms DESC, j.rowid DESC LIMIT 12""",
        (ANNUAL_READY, VERSION, prefix + day if current_only else prefix, prefix + day + ';'))
    task = None
    for row in jobs:
        try:
            stamp = row['target_date']
            generation = json.loads(row['parameters_json'])['snapshot_id']
            if stamp > day or (stamp == day and generation != snapshot):
                continue
            plan = _plan(symbol, stamp, generation)
            if not _matches(row, plan):
                continue
            if not task and stamp == day:
                task = public_task(row)
            preview = (not current_only and row['status'] == 'running' and task
                       and task['job_id'] == row['job_id'] and _live_annual(db, row, symbol, day, snapshot))
            if (not preview and row['status'] not in ('succeeded', 'partial')) or not row['receipt']:
                continue
            parts = json.loads(row['receipt'])['parts']
            if not isinstance(parts, dict):
                continue
        except ERRORS:
            continue
        accepted = {}
        for key in (public.ANNUAL,) if preview else public.PARTS:
            if key not in parts:
                continue
            try:
                ref = parts[key]
                body = objects.read_object(ref['sha256'], ref.get('object_id'))
                at = body['at']
                if (body['plan'] != row['parameters_hash'] or body['part'] != key
                        or type(at) is not int or at <= 0 or at > now_ms()
                        or (at < row['created_at_ms'] if preview else at > row['finished_at_ms'])):
                    continue
                items, complete = public.parse(key, body['raw'], symbol, plan['request'])
                accepted[key] = (ref, items, complete, at)
            except ERRORS:
                continue
        if accepted:
            yield task, plan, accepted
    yield task, _plan(symbol, day, snapshot), {}


def _load(db, symbol, day, snapshot, *, current_only=False):
    return next(_receipts(db, symbol, day, snapshot, current_only=current_only))


def _iso(ms):
    return datetime.fromtimestamp(ms / 1000, CHINA).isoformat(timespec='milliseconds')


def _missing(parts):
    return [key for key in public.PARTS if key not in parts or not parts[key][2]]


def _previous(receipts, parts, day):
    """Keep an earlier verified category visible while its replacement is missing.

    Never combine years, count these parts as current, or use them for a retry.
    The cursor is the same bounded, indexed read as the primary receipt.
    """
    if not parts:
        return None
    annual_missing = public.ANNUAL not in parts
    titles_missing = not any(k in parts for k in public.KEYWORDS)
    if not annual_missing and not titles_missing:
        return None
    for _, plan, prior in receipts:
        identity = {k: plan[k] for k in ('instrument_id', 'snapshot_id', 'as_of')}
        if annual_missing and public.ANNUAL in prior:
            _, rows, _, at = prior[public.ANNUAL]
            return {**identity, 'fetched_at': _iso(at), 'annual': rows}
        keywords = [k for k in public.KEYWORDS if k in prior]
        if titles_missing and keywords:
            start = max(plan['request']['start'], public.spec(day)['start'])
            if start > plan['as_of']:
                continue
            return {**identity, 'fetched_at': _iso(max(prior[k][3] for k in keywords)),
                    'notice_start': start, 'notice_end': plan['as_of'],
                    'notice_complete': not set(_missing(prior)).intersection(public.KEYWORDS),
                    'notices': [row for k in keywords for row in prior[k][1] if row['published_date'] >= start]}
    return None


def read_many(db, symbols, day, snapshot):
    results = {}
    for symbol in symbols:
        receipts = _receipts(db, symbol, day, snapshot)
        task, plan, parts = next(receipts)
        current = plan['as_of'] == day
        busy = task and task['status'] in ('queued', 'running', 'paused')
        if not parts and not task:
            continue
        missing = _missing(parts)
        # The task can belong to today while the latest usable material is older.
        # A previously successful job with a corrupted object is no longer a
        # valid completion receipt. Keep its audit trail in the task list.
        if task and task['status'] == 'succeeded' and (not current or missing):
            task = None
        reason = '尚未完整核验' + '、'.join(LABELS[x] for x in missing) if missing else None
        annual = parts.get(public.ANNUAL)
        keywords = [k for k in public.KEYWORDS if k in parts]
        results[symbol] = {
            'instrument_id': symbol, 'as_of': plan['as_of'], 'snapshot_id': plan['snapshot_id'],
            'task': task, 'task_as_of': day, 'task_snapshot_id': snapshot,
            'can_verify': not busy and (not current or bool(missing)),
            'fetched_at': _iso(max(p[3] for p in parts.values())) if parts else None,
            'annual': [{**item, 'fetched_at': _iso(annual[3])} for item in annual[1]] if annual else [],
            'notices': [item for key in keywords for item in parts[key][1]],
            'notice_start': plan['request']['start'] if keywords else None,
            'notice_end': plan['as_of'] if keywords else None,
            'notice_complete': not set(missing).intersection(public.KEYWORDS),
            'reason': reason,
        }
        previous = _previous(receipts, parts, day)
        if previous:
            results[symbol]['previous'] = previous
    return results


def create(market, payload):
    _local()
    opening = set(payload) == {'instrument_id', 'date', 'snapshot_id', 'trigger'} and payload['trigger'] == 'open'
    if not opening and (set(payload) != {'instrument_id', 'date', 'snapshot_id', 'request_key'}
            or not isinstance(payload['request_key'], str)
            or not 1 <= len(payload['request_key'].strip()) <= 200):
        raise ValueError('公司核对需要个股、行情日期、代际和明确的发起方式')
    symbol, day, snapshot = payload['instrument_id'], payload['date'], payload['snapshot_id']
    _current(market, symbol, day, snapshot)
    with connect() as db:
        key = (_open_key(db, symbol, day, snapshot) if opening
               else _prefix(symbol) + day + ':' + digest(payload['request_key']))
        previous, _, parts = _load(db, symbol, day, snapshot, current_only=True)
    if not _missing(parts):
        return {'cache_hit': True, 'instrument_id': symbol, 'as_of': day, 'snapshot_id': snapshot}
    if opening and previous:
        # A page revisit must not resubmit a cancelled or partial check.
        return tasks.task_view(previous['job_id'])
    return tasks.create_task('source_check', _plan(symbol, day, snapshot), target_date=day, request_key=key)


def execute(job):
    params = json.loads(job['parameters_json'])
    symbol, day, snapshot = params['instrument_id'], params['as_of'], params['snapshot_id']
    _current(get_market(), symbol, day, snapshot)
    if not _matches(job, _plan(symbol, day, snapshot)):
        raise ValueError('公司核对与原始请求不符')
    identifier, owner = job['job_id'], job['lease_owner']
    automatic = is_automatic(job['request_key'], symbol, day)

    def check(db):
        _local()
        check_owner(db, job, snapshot)
        if automatic and job['request_key'] != _open_key(db, symbol, day, snapshot):
            raise ValueError('个股财报与立案的自动核对设置已变更')

    def guard():
        with connect() as db:
            check(db)

    guard()
    with connect() as db:
        _, _, parts = _load(db, symbol, day, snapshot, current_only=True)
    for key, raw in public.collect(symbol, params['request'], _missing(parts), guard=guard):
        guard()
        try:
            items, complete = public.parse(key, raw, symbol, params['request'])
        except ERRORS:
            continue
        at = now_ms()
        ref = objects.store({'plan': job['parameters_hash'], 'part': key, 'raw': raw, 'at': at}, identifier)
        parts[key] = ref, items, complete, at
        # Do not make an accepted annual report wait for two unrelated title
        # searches. Only this live lease may expose the checked original. The
        # final task receipt remains the sole input for subsequent retries.
        if key == public.ANNUAL and _missing(parts):
            with connect() as db:
                db.execute('BEGIN IMMEDIATE')
                check(db)
                db.execute('UPDATE job SET phase=?,accepted_batches=33 WHERE job_id=?',
                           (ANNUAL_READY, identifier))
                tasks.append_event(db, identifier, ANNUAL_READY, '年报已核验，继续核对立案与结案公告',
                                   details={'parts': {public.ANNUAL: ref}})
    missing = _missing(parts)
    note = f"{symbol} 已核验 {len(public.PARTS)-len(missing)}/{len(public.PARTS)} 项公司资料"
    reason = '未完整取得' + '、'.join(LABELS[k] for k in missing) if missing else None
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        check(db)
        tasks.append_event(db, identifier, VERSION, note, 'warning' if missing else 'info',
                           details={'parts': {k: p[0] for k, p in parts.items()}})
    tasks.finish(identifier, 'partial' if missing else 'succeeded', note, reason, lease_owner=owner)
