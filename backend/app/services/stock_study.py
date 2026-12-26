"""Bounded, optional lookback for closing minute charts. No signals or synthetic bars."""
from __future__ import annotations

import json

from fastapi import HTTPException

from app.adapters import stock_extended as source
from app.analytics.stock_tape import _raw_ok, minute_window
from app.core import connect, digest, get_market, now_ms
from app.hosted import hosted_site
from app.services import stock_tape as tape, stock_view_cache as cache, task_service as tasks
from app.services.stock_prepare import options
from app.services.stock_tape_history import ERRORS, public_task
from app.services.stock_turnover import check_owner

OPERATION = 'stock_study'
VERSION = 'stock-study-v1'
VISIBLE = 20
_MANUAL = object()


def _local():
    if hosted_site():
        raise HTTPException(403, '分钟指标补算仅限本机')


def _plan(calendar, symbol, day, end, snapshot, dates, opening=_MANUAL):
    """Freeze only eligible gaps. A subsequent read can narrow, never widen, this set."""
    if (not symbol.endswith(('.SH', '.SZ')) or day > end or day not in calendar or end not in calendar
            or not snapshot or not dates or sorted(set(dates)) != dates
            or not set(dates) <= set([d for d in calendar if d <= day][-source.STUDY_DAYS:])
            or not set(dates) <= set([d for d in calendar if d <= end][-source.SESSION_DAYS:])):
        raise ValueError('分钟指标补算日期或来源不符')
    distance = calendar.index(end) - calendar.index(dates[0]) + 1
    return {
        'version': VERSION,
        'operation': OPERATION,
        'source_id': source.SOURCE,
        'instrument_id': symbol,
        'as_of': day,
        'data_end': end,
        'snapshot_id': snapshot,
        'dates': dates,
        'request': source.spec(symbol, (distance + 1) * 48, study=True),
        # Older installations can have an explicit on_open switch without
        # a separate opening id. Freeze that null and still recheck the switch.
        **({'open_id': opening} if opening is not _MANUAL else {}),
    }


def _key(dates):
    # Share the history budget, without replacing a user's single-day lookup.
    return VERSION + ':' + digest(dates)


def _subset(obj, dates):
    keep = set(dates)
    return {**obj, 'dates': dates, 'rows': [r for r in obj['rows'] if r['day'][:10] in keep]}


def _checked(symbol, context, body):
    daily, dates = context
    checked = minute_window(body, symbol, dates[-1], 'm5', daily, dates, sina=True, study=True)
    return {s['date']: s for s in checked['sessions']}


def cached(market, symbol, context, missing):
    """Read only intersecting receipts. Revalidate each used date against the current raw daily."""
    if not missing:
        return {}
    with connect() as db:
        rows = db.execute(
            """SELECT j.parameters_json,j.parameters_hash,j.target_date,e.details_json
            FROM job j JOIN job_event e ON e.job_id=j.job_id AND e.stage=?
            WHERE j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')='stock_study'
              AND j.created_at_ms>=? AND j.target_date>=? AND j.status IN ('partial','succeeded')
              AND json_extract(j.parameters_json,'$.instrument_id')=?
            ORDER BY j.created_at_ms DESC,j.rowid DESC LIMIT 64""",
            (VERSION, now_ms() - cache.LIMITS['history'][2] - cache.HOUR, min(missing), symbol),
        ).fetchall()
    valid = {}
    calendar = market.calendar() if rows else ()
    for row in rows:
        if not missing - valid.keys():
            break
        try:
            proof = json.loads(row['details_json'])
            dates = proof['dates']
            needed = sorted((missing - valid.keys()).intersection(dates))
            if not needed:
                continue
            p = json.loads(row['parameters_json'])
            if (p != _plan(calendar, symbol, row['target_date'], p['data_end'], p['snapshot_id'],
                           p['dates'], p.get('open_id', _MANUAL)) or digest(p) != row['parameters_hash']
                    or not set(dates) <= set(p['dates']) or sorted(set(dates)) != dates):
                continue
            body = cache.read('history', symbol, _key(dates), proof)
            if body['query'] != p['request'] or body['dates'] != dates:
                continue
            sessions = _checked(symbol, context, _subset(body, needed))
            for d, session in sessions.items():
                valid[d] = {**session, 'source': '新浪财经', 'sha256': proof['sha256'],
                            'expires_ms': proof['stored_ms'] + cache.LIMITS['history'][2]}
        except ERRORS:
            continue
    return valid


def _individual(symbol, context, missing):
    """Share already verified single-day five-minute lookups, including earlier generations."""
    from app.services import stock_session
    if not missing:
        return {}
    with connect() as db:
        rows = db.execute(
            """SELECT j.parameters_json,j.parameters_hash,j.target_date,e.details_json
            FROM job j JOIN job_event e ON e.job_id=j.job_id AND e.stage=?
            WHERE j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')='stock_session'
              AND j.created_at_ms>=? AND j.target_date BETWEEN ? AND ? AND j.status='succeeded'
              AND json_extract(j.parameters_json,'$.instrument_id')=?
            ORDER BY j.created_at_ms DESC,j.rowid DESC LIMIT 64""",
            (stock_session.VERSION, now_ms() - cache.LIMITS['history'][2] - cache.HOUR,
             min(missing), max(missing), symbol),
        ).fetchall()
    daily, calendar = context
    valid = {}
    for row in rows:
        day = row['target_date']
        if day not in missing or day in valid:
            continue
        try:
            prior = (daily, calendar[:calendar.index(day) + 1])
            value, kind, expires = stock_session._saved(row, symbol, day, prior)
            if kind == 'm5':
                valid[day] = {**value, 'expires_ms': expires, 'sha256': json.loads(row['details_json'])['sha256']}
        except ERRORS:
            continue
    return valid


def _coverage(market, symbol, day, end):
    context = tape._context(market, symbol, day)
    daily, calendar = context
    dates = calendar[-source.STUDY_DAYS:]
    prior = dates[:-VISIBLE]
    # Visible archive bars are already on screen. Only send extra dates.
    with connect() as db:
        current, _, _ = tape._view(market, symbol, day, tape.SCOPES['minutes'], db=db)
        known = {s['date'] for k in ('m5', 'm1') for s in current[k].get('sessions', ())}
        extra = {}
        if prior:
            old, _, _ = tape._view(market, symbol, prior[-1], ('m5',), db=db)
            extra = {s['date']: s for s in old['m5'].get('sessions', ()) if s['date'] in prior}
    missing = set(dates) - known - extra.keys()
    extra.update(cached(market, symbol, context, missing))
    extra.update(_individual(symbol, context, missing - extra.keys()))
    missing -= extra.keys()
    recent = set([d for d in market.calendar() if d <= end][-source.SESSION_DAYS:])
    eligible = [d for d in dates if d in missing and d in recent and _raw_ok(daily.get(d))
                and symbol.endswith(('.SH', '.SZ'))]
    return context, dates, extra, eligible


def read(market, symbol, day):
    _local()
    status = tape._check(market, symbol, day)
    snapshot = status['snapshot_id']
    _, dates, extra, eligible = _coverage(market, symbol, day, status['data_end'])
    with connect() as db:
        row = db.execute(
            """SELECT job_id,status,phase,accepted_batches,error_summary FROM job
            WHERE kind='source_check' AND json_extract(parameters_json,'$.operation')='stock_study'
              AND target_date=? AND json_extract(parameters_json,'$.instrument_id')=?
              AND json_extract(parameters_json,'$.snapshot_id')=?
            ORDER BY created_at_ms DESC,rowid DESC LIMIT 1""", (day, symbol, snapshot)
        ).fetchone()
        enabled = options(db)['on_open']
    if market.status()['snapshot_id'] != snapshot:
        raise ValueError('主行情已切换，请重新核对分钟资料')
    return {
        'version': VERSION, 'instrument_id': symbol, 'as_of': day, 'snapshot_id': snapshot,
        'dates': dates, 'sessions': [extra[d] for d in sorted(extra)], 'eligible': eligible,
        'can_auto': bool(enabled and eligible and not row), 'task': public_task(row) if row else None,
    }


def create(market, payload):
    _local()
    if set(payload) != {'instrument_id', 'date', 'snapshot_id', 'trigger'} or payload['trigger'] not in ('open', 'manual'):
        raise ValueError('请按当前个股、收盘日和行情代际补算分钟指标')
    symbol, day = payload['instrument_id'], payload['date']
    view = read(market, symbol, day)
    if view['snapshot_id'] != payload['snapshot_id']:
        raise HTTPException(409, '主行情已切换，请重新核对分钟资料')
    task = view['task']
    if task and task['status'] in ('queued', 'running', 'paused'):
        return task
    if not view['eligible']:
        return {'cache_hit': True, 'as_of': day, 'instrument_id': symbol}
    opening = _MANUAL
    if payload['trigger'] == 'open':
        current = options()
        if not view['can_auto'] or not current['on_open']:
            raise HTTPException(409, '自动补齐未开启或本次已尝试过，请手动核对')
        opening = current['open_id']
    plan = _plan(market.calendar(), symbol, day, market.status()['data_end'], view['snapshot_id'],
                 view['eligible'], opening)
    return tasks.create_task('source_check', plan, target_date=day)


def execute(job):
    _local()
    market = get_market()
    p = json.loads(job['parameters_json'])
    symbol, day = p['instrument_id'], p['as_of']
    status = tape._check(market, symbol, day)
    if (job['kind'] != 'source_check' or job['target_date'] != day or job['parameters_hash'] != digest(p)
            or p != _plan(market.calendar(), symbol, day, status['data_end'], status['snapshot_id'],
                          p['dates'], p.get('open_id', _MANUAL))):
        raise ValueError('分钟指标任务与当前行情不符')

    def guard(db=None):
        _local()
        if db is None:
            with connect() as connection:
                guard(connection)
            return
        check_owner(db, job, p['snapshot_id'])
        if 'open_id' in p:
            current = options(db)
            if not current['on_open'] or current['open_id'] != p['open_id']:
                raise ValueError('自动补齐授权已变更，未继续请求分钟指标资料')

    guard()
    context, _, _, eligible = _coverage(market, symbol, day, status['data_end'])
    need = [d for d in p['dates'] if d in eligible]
    identifier, owner = job['job_id'], job['lease_owner']
    if not need:
        guard()
        tasks.finish(identifier, 'succeeded', '本机已有分钟资料，无需重复下载', lease_owner=owner)
        return
    tasks.progress(identifier, '核验分钟指标历史', 35, f'{symbol} · {len(need)} 个交易日', lease_owner=owner)
    try:
        body = source.collect(symbol, need, p['request']['datalen'], study=True, guard=guard)
        guard()
        if body['dates'] != need or body['query'] != p['request']:
            raise ValueError('分钟历史与冻结范围不符')
        accepted = _checked(symbol, context, body)
    except ERRORS as error:
        guard()
        issue = str(error)[:150] if isinstance(error, ValueError) else '分钟指标历史未通过核验'
        tasks.finish(identifier, 'partial', issue, issue, lease_owner=owner)
        return
    guard()
    dates = sorted(accepted)
    proof = {**cache.store('history', symbol, _key(dates), _subset(body, dates)), 'dates': dates}
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        guard(db)
        tasks.append_event(db, identifier, VERSION, '核验指标历史，按日暂存有效分钟资料', details=proof)
    ok = len(need) == len(dates)
    note = f'分钟指标已暂存 {len(dates)}/{len(need)} 日' + ('' if ok else '，其余未通过核验')
    tasks.finish(identifier, 'succeeded' if ok else 'partial', note, None if ok else note, lease_owner=owner)
