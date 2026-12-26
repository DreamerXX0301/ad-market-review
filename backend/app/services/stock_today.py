"""One explicitly requested, foreground stock trend. No scheduler or standing grant."""

from __future__ import annotations

from datetime import datetime
import json

from fastapi import HTTPException

from app.adapters import baostock_public, stock_tape as source
from app.analytics.stock_today import TIMES, trading_days, trend
from app.core import connect, digest, get_market, now_ms
from app.hosted import hosted_site
from app.services import stock_tape as tape, stock_view_cache as cache, task_service as tasks
from app.services.core_observation_sampling import _calendar
from app.services.stock_tape_history import ERRORS, public_task
from app.services.stock_turnover import check_owner
from app.services.sync_clock import now_china, CHINA

OPERATION = 'stock_today'
VERSION = 'stock-today-v1'
CALENDAR = VERSION + '-calendar'


def _plan(symbol, anchor, snapshot, today, minute, *, storage=cache.FORMAT):
    return {
        'operation': OPERATION,
        'version': VERSION,
        **({'storage': cache.FORMAT} if storage else {}),
        'source_id': source.SOURCE,
        'instrument_id': symbol,
        'as_of': anchor,
        'snapshot_id': snapshot,
        'trade_date': today,
        'minute': minute,
        'request': source.slice_spec(symbol, today, 'intraday', [today, today, 1]),
    }


def _clock(anchor, now):
    today = now.date().isoformat()
    if anchor >= today:
        return '已发布当天收盘数据，请查看收盘回放'
    if now.weekday() >= 5:
        return '周末休市'
    if now.strftime('%H:%M') not in TIMES and now.strftime('%H:%M') != '13:00':
        return '盘中查看时段为交易日 09:30–11:30、13:00–15:00'
    return None


def _current(market, symbol, anchor):
    if hosted_site():
        raise HTTPException(403, '公开站仅提供收盘留档')
    status = tape._check(market, symbol, anchor)
    if status['data_end'] != anchor:
        raise ValueError('盘中查看只支持本地最新收盘日，不在历史回看中展示')
    return status['snapshot_id']


def _receipt(row):
    params = json.loads(row['parameters_json'])
    if digest(params) != row['parameters_hash'] or params != _plan(
        params['instrument_id'], params['as_of'], params['snapshot_id'], row['target_date'], params['minute'],
        storage=params.get('storage'),
    ):
        raise ValueError('盘中请求与来源回执不符')
    return json.loads(row['details_json'])


def _calendar_days(proof, today):
    raw = tape._read_object(proof['sha256'], proof.get('object_id'))
    if proof['date'] != today or proof['source'] != 'BaoStock':
        raise ValueError('本机交易日历日期或来源不符')
    return trading_days(raw, today)


def _cached_calendar(today):
    # Only current-day jobs can supply a live calendar or quote. Bound both
    # searches on job_operation_created even on the first visit to a stock.
    with connect() as db:
        receipt = db.execute(
            """SELECT j.parameters_json,j.parameters_hash,j.target_date,e.details_json
            FROM job j JOIN job_event e ON j.job_id=e.job_id
            WHERE j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')='stock_today'
            AND j.created_at_ms>=? AND j.target_date=? AND e.stage=? AND j.status IN ('succeeded','partial')
            ORDER BY j.created_at_ms DESC,j.rowid DESC,e.seq DESC LIMIT 1""",
            (now_ms() - 24 * cache.HOUR, today, CALENDAR),
        ).fetchone()
    if receipt:
        try:
            proof = _receipt(receipt)
            return _calendar_days(proof, today), proof
        except ERRORS:
            pass
    return None, None


def _calendar_issue(today, anchor, days):
    if today not in days:
        return '交易日历已核验，今日休市'
    if len(days) < 2 or days[-2:] != [anchor, today]:
        return '请先将主行情更新到前一交易日，再查看今日分时'
    with connect() as db:
        official = _calendar(db, today, include_closed=True)
    if official and [d for d in official['days'] if d <= today][-2:] != [anchor, today]:
        return '本地来源与公开交易日历不一致，暂不取盘中行情'
    return None


def _latest(symbol, today, snapshot, *, successful=False):
    with connect() as db:
        return db.execute(
            """SELECT j.job_id,j.status,j.phase,j.accepted_batches,j.error_summary,
            j.parameters_json,j.parameters_hash,j.target_date,e.details_json,
            (SELECT message FROM job_event WHERE job_id=j.job_id ORDER BY seq DESC LIMIT 1) AS message
            FROM job j LEFT JOIN job_event e ON e.job_id=j.job_id AND e.stage=?
            WHERE j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')='stock_today'
            AND j.created_at_ms>=? AND j.target_date=? AND json_extract(j.parameters_json,'$.instrument_id')=?
            AND json_extract(j.parameters_json,'$.snapshot_id')=?
            AND (?=0 OR j.status='succeeded')
            ORDER BY j.created_at_ms DESC,j.rowid DESC LIMIT 1""",
            (VERSION, now_ms() - 24 * cache.HOUR, today, symbol, snapshot, successful),
        ).fetchone()


def read(market, symbol, anchor):
    snapshot = _current(market, symbol, anchor)
    now = now_china()
    today, minute = now.date().isoformat(), now.strftime('%H:%M')
    reason = _clock(anchor, now)
    days, _ = _cached_calendar(today)
    if days is not None:
        reason = reason or _calendar_issue(today, anchor, days)
    result = {
        'version': VERSION,
        'instrument_id': symbol,
        'as_of': anchor,
        'snapshot_id': snapshot,
        'trade_date': today,
        'minute': minute,
        'calendar_checked': days is not None,
        'can_request': not reason,
        'reason': reason,
        'task': None,
        'quote': None,
        'next_ms': (63 - now.second) * 1000,
    }
    row = _latest(symbol, today, snapshot)
    if row:
        result['task'] = {
            **public_task(row),
            'minute': json.loads(row['parameters_json'])['minute'],
            'message': row['message'],
        }
    # Opening another view while the worker is busy should reuse the verified
    # prefix. The in-flight (or interrupted) minute stays visible as a task,
    # never as the endpoint of the earlier quote.
    fallback_at = None
    pending = row is not None and row['status'] in ('queued', 'running')
    interrupted = row is not None and row['status'] == 'failed' and row['error_summary'] == source.INTERRUPTED
    try:
        if (pending or interrupted) and days is not None and not reason:
            fallback_at = result['task']['minute']
            params = json.loads(row['parameters_json'])
            if (params != _plan(symbol, anchor, snapshot, today, fallback_at, storage=params.get('storage'))
                    or digest(params) != row['parameters_hash'] or fallback_at > minute
                    or (fallback_at not in TIMES and fallback_at != '13:00')):
                raise ValueError('上次盘中请求与当前交易时段不符')
            row = _latest(symbol, today, snapshot, successful=True)
        if not row or row['status'] != 'succeeded' or not row['details_json']:
            return result
        proof = _receipt(row)
        params = json.loads(row['parameters_json'])
        at = datetime.fromisoformat(proof['fetched_at'])
        if (
            params['as_of'] != anchor
            or at.tzinfo is None
            or at.utcoffset() != now.utcoffset()
            or at > now
            or at.date() != now.date()
            or _clock(anchor, at)
            or (fallback_at is not None and (params['minute'] >= fallback_at or at.strftime('%H:%M') > fallback_at))
        ):
            raise ValueError('盘中报价时刻不符')
        days = _calendar_days(proof['calendar'], today)
        if _calendar_issue(today, anchor, days):
            raise ValueError('当日历回执与报价日期不符')
        if params.get('storage') == cache.FORMAT:
            try:
                body = cache.read('live', symbol, today, proof)
            except ERRORS:
                # Losing a disposable body must not lock out the whole
                # session. Never relax the calendar, request or clock checks.
                can_refresh = bool(
                    not reason and result['calendar_checked']
                    and result['task']['minute'] < minute and at.strftime('%H:%M') < minute
                )
                result.update(
                    can_request=can_refresh,
                    reason=reason or ('上次盘中暂存未通过复核，可重新查看' if can_refresh
                                      else '盘中暂存已回收或未通过复核，请在新一分钟查看'),
                )
                return result
        else:
            body = tape._read_object(proof['sha256'], proof.get('object_id'))
        points = trend(body, symbol, today, at.strftime('%H:%M'))
        last = points[-1]['time']
        lag = sum(last < t <= minute for t in TIMES)
        result['quote'] = {
            'points': points,
            'source': '东方财富',
            'through': last,
            'fetched_at': proof['fetched_at'],
            'sha256': proof['sha256'],
            'lag': lag,
        }
        if fallback_at is not None:
            if pending:
                result['reason'] = f'分时更新中，当前已核验至 {last}'
            else:
                result.update(can_request=fallback_at < minute, reason=f'上次连接中断，仅保留至 {last}')
    except ERRORS:
        result.update(reason='盘中原件或交易时段未通过复核', can_request=False)
    return result


def create(market, payload):
    if set(payload) != {'instrument_id', 'date', 'trade_date', 'minute', 'snapshot_id'}:
        raise ValueError('盘中请求须指定当前证券、收盘日、行情代际和本次实际分钟')
    symbol, anchor = payload['instrument_id'], payload['date']
    snapshot = _current(market, symbol, anchor)
    now = now_china()
    today, minute = now.date().isoformat(), now.strftime('%H:%M')
    if (
        payload['trade_date'] != today
        or payload['minute'] != minute
        or payload['snapshot_id'] != snapshot
        or _clock(anchor, now)
    ):
        raise HTTPException(409, '盘中查看时段或行情代际已变化，请重新进入')
    recent = _latest(symbol, today, snapshot)
    if recent and (
        recent['status'] in ('running', 'queued', 'paused')
        or json.loads(recent['parameters_json'])['minute'] == minute
    ):
        return public_task(recent)
    days, _ = _cached_calendar(today)
    if days is not None and (problem := _calendar_issue(today, anchor, days)):
        raise HTTPException(409, problem)
    plan = _plan(symbol, anchor, snapshot, today, minute)
    return tasks.create_task('source_check', plan, target_date=today, request_key=VERSION + ':' + digest(plan))


def execute(job):
    p = json.loads(job['parameters_json'])
    symbol, today = p['instrument_id'], p['trade_date']
    anchor, snapshot = p['as_of'], p['snapshot_id']
    market = get_market()
    identifier, owner = job['job_id'], job['lease_owner']
    if (
        job['kind'] != 'source_check'
        or digest(p) != job['parameters_hash']
        or job['target_date'] != today
        or _current(market, symbol, anchor) != snapshot
        or p != _plan(symbol, anchor, snapshot, today, p['minute'], storage=p.get('storage'))
    ):
        raise ValueError('当日个股资料请求不符')
    slot = datetime.fromisoformat(today + 'T' + p['minute']).replace(tzinfo=CHINA)

    def guard(db=None):
        now = now_china()
        if (
            hosted_site()
            or _clock(anchor, now)
            or _clock(anchor, slot)
            or today != now.date().isoformat()
            or not 0 <= (now - slot).total_seconds() < 75
        ):
            raise ValueError('已错过本次查询时间，未补采旧分钟')
        if db is not None:
            check_owner(db, job, snapshot)
        else:
            with connect() as connection:
                check_owner(connection, job, snapshot)

    guard()
    days, calendar = _cached_calendar(today)
    if days is None:
        tasks.progress(identifier, '核对今日交易日历', 15, lease_owner=owner)
        guard()
        raw = baostock_public.trading_calendar(today)
        guard()
        days = trading_days(raw, today)
        calendar = {**tape._store(raw, identifier), 'source': 'BaoStock', 'date': today}
    problem = _calendar_issue(today, anchor, days)
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        guard(db)
        tasks.append_event(db, identifier, CALENDAR, '今日交易日历已核验', details=calendar)
    if problem:
        tasks.finish(identifier, 'partial', problem, lease_owner=owner)
        return
    tasks.progress(identifier, '读取当前个股分时', 60, lease_owner=owner)
    guard()
    body = source.collect_chart(symbol, today, 'intraday', guard=guard, window=[today, today, 1])
    guard()
    at = now_china()
    points = trend(body, symbol, today, at.strftime('%H:%M'))
    stored = (cache.store('live', symbol, today, body) if p.get('storage') == cache.FORMAT
              else tape._store(body, identifier))
    proof = {
        **stored,
        'fetched_at': at.isoformat(timespec='seconds'),
        'calendar': calendar,
    }
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        guard(db)
        tasks.append_event(db, identifier, VERSION, '留存盘中分时至 ' + points[-1]['time'], details=proof)
    tasks.finish(identifier, 'succeeded', '已留存盘中分时，尚未收盘对账', lease_owner=owner)
