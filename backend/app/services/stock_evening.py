"""Worker-only slots for a verified, opted-in closing increment. No network in the scheduler."""

from __future__ import annotations

from datetime import datetime, timedelta
import json
import time

from fastapi import HTTPException

from app.adapters import baostock_access, free_turnover
from app.core import connect, get_market
from app.hosted import hosted_site
from app.services import stock_close_turnover as backup, stock_prepare as prep, stock_turnover as rates, task_service as tasks
from app.services.stock_tape_history import SCOPES, ERRORS
from app.services.queue_admission import DAY_REPAIR, MARKET_REPAIR

SCHEDULE = 'stock-evening-v1'
HOURS = {'daily': '17:45', 'retry': '18:15', 'backup': '18:45', 'batch': '18:50', 'focus': '20:15', 'review': '21:00'}
LABELS = {'daily': '沪深日换手', 'retry': '日换手补查', 'backup': '重点股收盘换手', 'batch': '当日批量核对', 'focus': '重点股分钟图', 'review': '本地核对'}
ACTIVE = ('queued', 'running')
STOPPED = ('paused', 'cancelled', 'failed')


def valid_slot(slot, operation, now):
    if not operation:
        return slot is None
    allowed = {rates.OPERATION: ('daily', 'retry'), backup.OPERATION: ('backup',), DAY_REPAIR: ('batch',),
               'stock_focus': ('focus',)}.get(operation, ())
    return slot in allowed and now.strftime('%H:%M') >= HOURS[slot]


def _key(day, slot):
    # One allocation per trading date even if the user initiates a second increment.
    return f'{SCHEDULE}:{day}:{slot}'


def _registration(db, day, snapshot, options):
    if not options['after_close'] or hosted_site() or not options['grant_id']:
        return None
    row = db.execute(
        """SELECT j.job_id, json_extract(j.parameters_json,'$.stock_chart_preparation.backup') FROM job j
           WHERE j.kind='increment' AND j.status IN ('succeeded','partial','no_change')
           AND json_extract(j.parameters_json,'$.sync_completion_date')=?
           AND json_extract(j.parameters_json,'$.stock_chart_preparation.grant_id')=?
           AND EXISTS(SELECT 1 FROM job_event e WHERE e.job_id=j.job_id
               AND e.stage=? AND json_extract(e.details_json,'$.schedule')=?
               AND json_extract(e.details_json,'$.target_date')=?
               AND json_extract(e.details_json,'$.snapshot_id')=?)
           ORDER BY j.created_at_ms DESC,j.rowid DESC LIMIT 1""",
        (day, options['grant_id'], prep.DELIVERED, SCHEDULE, day, snapshot),
    ).fetchone()
    if not row:
        return None
    grant = {'version': prep.FOCUS, 'grant_id': options['grant_id'], 'schedule': SCHEDULE, 'root': row[0]}
    if row[1] in (free_turnover.CLOSE, free_turnover.DAY):
        grant['backup'] = row[1]
    try:
        prep.require_grant(db, grant, day)
    except ValueError:
        return None
    return grant


def _event(db, day, slot):
    row = db.execute(
        """SELECT details_json FROM job_event WHERE job_id IN
           (SELECT job_id FROM job WHERE kind='increment' AND json_extract(parameters_json,'$.sync_completion_date')=?)
           AND stage=? LIMIT 1""", (day, _key(day, slot)),
    ).fetchone()
    return json.loads(row[0]) if row else None


def _job(db, day, slot):
    return db.execute('SELECT job_id,status FROM job WHERE request_key=?', (_key(day, slot),)).fetchone()


def _retry_after(db, first):
    if not first or first['status'] != 'partial':
        return None
    record = db.execute(
        'SELECT details_json FROM job_event WHERE job_id=? AND stage=? ORDER BY seq DESC LIMIT 1',
        (first['job_id'], rates.REJECTED),
    ).fetchone()
    if not record:
        return None
    result = json.loads(record[0])
    if result.get('failure_kind') in ('not_ready', 'incomplete'):
        # An unusually late first query must not hit the source again seconds later.
        return datetime.fromisoformat(result['checked_at']) + timedelta(minutes=15)
    return None


def status(db, market, options, now):
    """Read-only, derived from the same registration and receipts used for admission."""
    if not options['after_close'] or hosted_site():
        return None
    day = now.date().isoformat()
    result = {'date': day, 'state': 'waiting', 'next': None, 'review': None}
    clock = now.strftime('%H:%M')
    grant = _registration(db, day, market.get('snapshot_id'), options) if market.get('data_end') == day else None
    if not grant:
        if clock >= HOURS['review']:
            result['state'] = 'closed'
        return result
    review = _event(db, day, 'review')
    if review:
        return {**result, 'state': 'reviewed', 'review': review}
    if clock >= HOURS['review']:
        return {**result, 'state': 'reviewing'}
    slot, at = 'review', HOURS['review']
    if not _event(db, day, 'focus') and not _job(db, day, 'focus'):
        slot, at = 'focus', HOURS['focus']
    if _can_batch(db, day, grant):
        slot, at = 'batch', HOURS['batch']
    if (grant.get('backup') and not _event(db, day, 'backup') and not _job(db, day, 'backup')
            and day not in rates.receipts([day], db=db) and _can_backup(db, day)):
        slot, at = 'backup', HOURS['backup']
    if not baostock_access.restriction():
        first = _job(db, day, 'daily')
        if not first and not _event(db, day, 'daily'):
            slot, at = 'daily', HOURS['daily']
        elif not _event(db, day, 'retry') and not _job(db, day, 'retry'):
            retry = _retry_after(db, first)
            if retry:
                # A late first read can move the retry behind the focus slot.
                # Display the actual lower bound, including seconds if needed.
                earliest = max(HOURS['retry'] + ':00', retry.strftime('%H:%M:%S'))
                if earliest < at + ':00':
                    slot = 'retry'
                    at = earliest[:5] if earliest.endswith(':00') else earliest
                    return {**result, 'state': 'scheduled', 'next': {
                        'slot': slot, 'time': at, 'due': clock >= HOURS[slot] and now >= retry}}
    return {**result, 'state': 'scheduled', 'next': {'slot': slot, 'time': at, 'due': clock >= at}}


def _record(day, grant, slot, message, details):
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        prep.require_grant(db, grant, day)
        if _event(db, day, slot) is None:
            tasks.append_event(db, grant['root'], _key(day, slot), message, details=details)


def _active(db, day, operation):
    row = db.execute(
        """SELECT status FROM job WHERE kind='source_check' AND target_date=?
           AND json_extract(parameters_json,'$.operation')=?
           ORDER BY (status IN ('running','queued','paused')) DESC,created_at_ms DESC,rowid DESC LIMIT 1""",
        (day, operation),
    ).fetchone()
    return row['status'] if row else None


def _can_backup(db, day):
    # No duplicate fallback while the primary is in flight, waiting for its
    # one delayed recheck, or explicitly stopped. An access denial is partial.
    if _active(db, day, rates.OPERATION) in (*ACTIVE, *STOPPED):
        return False
    if _active(db, day, backup.OPERATION) in (*ACTIVE, *STOPPED):
        return False
    if baostock_access.restriction() or _event(db, day, 'retry') or _job(db, day, 'retry'):
        return True
    return _retry_after(db, _job(db, day, 'daily')) is None


def _can_batch(db, day, grant):
    # A v1 focus-only receipt cannot authorise a broader batch. Respect an
    # explicit stop, an exhausted close feed, or a competing manual repair.
    if (grant.get('backup') != free_turnover.DAY or _event(db, day, 'batch') or _job(db, day, 'batch')
            or _active(db, day, DAY_REPAIR) or not _can_backup(db, day)
            or _active(db, day, MARKET_REPAIR) in (*ACTIVE, *STOPPED)
            or day in rates.receipts([day], db=db)):
        return False
    earlier = _job(db, day, 'backup')
    if not earlier:
        return (_event(db, day, 'backup') or {}).get('outcome') == 'empty'
    return (earlier['status'] in ('succeeded', 'partial') and not db.execute(
        'SELECT 1 FROM job_event WHERE job_id=? AND stage=?', (earlier['job_id'], backup.STOPPED)).fetchone())


def guard_creation(db, parameters, day, request_key):
    """Final opt-in, stop and time checks in the same short transaction as INSERT."""
    grant = parameters['grant']
    operation = parameters['operation']
    slot = grant.get('slot')
    prep.require_grant(db, grant, day, operation=operation)
    if (request_key != _key(day, slot) or prep.now_china().strftime('%H:%M') >= HOURS['review']
            or _event(db, day, slot) or _active(db, day, operation) in (*ACTIVE, *STOPPED)
            or slot == 'backup' and not _can_backup(db, day)
            or slot == 'batch' and not _can_batch(db, day, grant)):
        raise HTTPException(409, '本档已结束、暂停或已核对，未重复排队')
    if slot == 'retry':
        retry = _retry_after(db, _job(db, day, 'daily'))
        if not retry or prep.now_china() < retry:
            raise HTTPException(409, '首查未返回待补数据，或尚未到补查时间')


def _admit(market, day, grant, slot, now):
    from app.services import stock_day_turnover
    operation = {'focus': 'stock_focus', 'backup': backup.OPERATION, 'batch': DAY_REPAIR}.get(slot, rates.OPERATION)
    with connect() as db:
        if _event(db, day, slot) is not None or _job(db, day, slot):
            return
        if slot == 'retry':
            retry = _retry_after(db, _job(db, day, 'daily'))
            if not retry or now < retry:
                return
        if slot == 'batch' and not _can_batch(db, day, grant):
            return
        if slot == 'backup' and (not grant.get('backup') or not _can_backup(db, day)):
            return
        active = _active(db, day, operation)
        if active in ACTIVE:
            return
        scoped = {**grant, 'slot': slot}
        prep.require_grant(db, scoped, day, operation=operation)
    if active in STOPPED:
        outcome = 'stopped'
    elif operation == rates.OPERATION and baostock_access.restriction():
        outcome = 'restricted'
    else:
        prepare = {'focus': prep.focus, 'backup': backup.create, 'batch': stock_day_turnover.create}.get(slot, rates.create)
        try:
            task = prepare(market, _key(day, slot), grant=scoped)
        except HTTPException as exc:
            if operation != rates.OPERATION or exc.status_code != 409 or not baostock_access.restriction():
                raise
            outcome = 'restricted'
        else:
            outcome = 'empty' if task.get('empty') else 'cached' if task.get('cache_hit') else 'queued'
    text = {'stopped': '任务已停止，未自动继续', 'restricted': 'BaoStock 受限，已跳过',
            'empty': '暂无重点股', 'cached': '已核对，未重复请求', 'queued': '已排队'}
    _record(day, grant, slot, LABELS[slot] + ' · ' + text[outcome], {'outcome': outcome})


def _today_gaps(market, symbol, day):
    from app.services.stock_tape import _view

    values, _, _ = _view(market, symbol, day, SCOPES['chart'])
    gaps = []
    for field in SCOPES['minutes']:
        rows = values[field].get('sessions', [])
        if not any(row['date'] == day and not row.get('missing_times') for row in rows):
            gaps.append(field)
    if not any(row['date'] == day and 'reason' not in row for row in values['chips'].get('days', [])):
        gaps.append('chips')
    return gaps


class EveningChecks:
    """Only the existing worker drives this. Local review yields between small batches."""

    def __init__(self):
        self.next_check = 0
        self.review = None

    def tick(self):
        if time.monotonic() < self.next_check:
            return
        self.next_check = time.monotonic() + 20
        now = prep.now_china()
        day, clock = now.date().isoformat(), now.strftime('%H:%M')
        if clock < HOURS['daily'] or hosted_site():
            return
        options = prep.options()
        if not options['after_close']:
            return
        market = get_market()
        current = market.status()
        if not current.get('ready') or current.get('data_end') != day:
            return
        with connect() as db:
            grant = _registration(db, day, current['snapshot_id'], options)
            if not grant or _event(db, day, 'review'):
                return
        if rates.window(market)[-1] != day:
            return
        if clock >= HOURS['review']:
            self._review(market, day, current['snapshot_id'], grant)
            return
        for slot in ('daily', 'retry', 'backup', 'batch', 'focus'):
            if clock >= HOURS[slot]:
                _admit(market, day, grant, slot, now)

    def _review(self, market, day, snapshot, grant):
        scope = (day, snapshot, grant['root'])
        with connect() as db:
            if any(_active(db, day, op) in ACTIVE for op in ('stock_focus', rates.OPERATION, backup.OPERATION, DAY_REPAIR)):
                return
            if not self.review or self.review['scope'] != scope:
                symbols = prep._roster(db, day)[:prep.LIMIT]
                self.review = {'scope': scope, 'symbols': symbols, 'done': 0, 'gaps': {}}
        review = self.review
        for symbol in review['symbols'][review['done']:review['done'] + 3]:
            try:
                missing = _today_gaps(market, symbol, day)
            except ERRORS:
                missing = ['unknown']
            if missing:
                review['gaps'][symbol] = missing
            review['done'] += 1
        if review['done'] < len(review['symbols']):
            self.next_check = 0
            return
        turnover = rates.day_covered(day)
        if market.status().get('snapshot_id') != snapshot:
            self.review = None
            return
        gaps = review['gaps']
        summary = {'turnover': turnover, 'count': review['done'], 'missing': len(gaps),
                   'fields': {k: sum(k in v for v in gaps.values()) for k in (*SCOPES['chart'], 'unknown')}}
        msg = '当日沪深换手' + ('已核验' if turnover else '缺档') + f' · 重点股 {review["done"]} 只，{len(gaps)} 只有缺项'
        _record(day, grant, 'review', msg, summary)
        self.review = None
