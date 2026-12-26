"""Read one explicitly selected session, with an optional exchange-time ceiling."""

from __future__ import annotations

import json
import re

from fastapi import HTTPException

from app.adapters import baostock_public, stock_extended, stock_recovery, stock_tape as source
from app.analytics.stock_tape import _raw_ok, minute_window
from app.core import connect, digest, get_market, now_ms
from app.hosted import hosted_site
from app.services import stock_tape as tape, stock_today as today, stock_view_cache as cache, task_service as tasks
from app.services.stock_tape_history import ERRORS, merge, public_task, records
from app.services.stock_turnover import check_owner

OPERATION = 'stock_session'
CLEAR = 'stock_cache_clear'
VERSION = 'stock-session-v1'
HISTORY_POLICY = 'stock-session-history-v2'
FIELDS = ('intraday', 'm1', 'm5')
NAMES = {source.SOURCE: '东方财富', stock_extended.SOURCE: '新浪财经', baostock_public.SOURCE: 'BaoStock'}


def _local():
    if hosted_site():
        raise HTTPException(403, '单日分时与临时文件仅限本机')


def _plan(market, symbol, day, *, policy=HISTORY_POLICY):
    status = tape._check(market, symbol, day)
    dates = [d for d in market.calendar() if d <= status['data_end']]
    distance = len(dates) - dates.index(day)
    return _frozen(symbol, day, status['snapshot_id'], distance, policy=policy)


def _frozen(symbol, day, snapshot, distance, *, policy):
    if (not isinstance(snapshot, str) or not snapshot or type(distance) is not int or distance < 1
            or policy not in (None, HISTORY_POLICY)):
        raise ValueError('单日来源冻结参数无效')
    hs = symbol.endswith(('.SH', '.SZ'))
    choices = []
    # The trend source cannot set an end date. Allow one extra rolling date
    # for today's session. Only the selected day's rows reach disk.
    if distance <= 5:
        choices.append(source.SOURCE)
    if hs and distance <= (stock_extended.SESSION_DAYS if policy else 20):
        choices.append(stock_extended.SOURCE)
    elif hs and not policy:
        # Only legacy jobs explicitly froze this source. Keep their proofs readable.
        choices.append(baostock_public.SOURCE)
    return {
        'operation': OPERATION,
        'version': VERSION,
        **({'policy': policy} if policy else {}),
        'snapshot_id': snapshot,
        'instrument_id': symbol,
        'as_of': day,
        'distance': distance,
        'source_id': choices[0] if choices else None,
        'sources': choices,
    }


def _archive(market, symbol, day, context):
    """Stop as soon as the best exact-date session passes its original checks."""
    end = market.status()['data_end']
    calendar = [d for d in market.calendar() if d <= end]
    with connect() as db:
        found, problems, _, _ = records(db, symbol, day, calendar, FIELDS)
        for field in FIELDS:
            if not found[field]:
                continue
            result = merge(db, market, symbol, day, field, found[field], problems.get(field), context,
                           tape._read_object, one_day=True)
            if result.get('sessions'):
                return result['sessions'][0], field
    return None, None


def _sina_count(plan):
    return (plan['distance'] + 1 if plan.get('policy') else min(plan['distance'] + 1, 20)) * 48


def _verify(plan, context, provider, body):
    symbol, day = plan['instrument_id'], plan['as_of']
    daily, calendar = context
    field = 'intraday' if provider == source.SOURCE else 'm5'
    if (provider not in NAMES or field == 'intraday' and
            any(not line.startswith(day + ' ') for line in body['data']['trends'])):
        raise ValueError('单日分时来源或日期不符')
    if provider == stock_extended.SOURCE and body['query']['datalen'] != _sina_count(plan):
        raise ValueError('单日 5 分钟请求与原窗口不符')
    result = minute_window(body, symbol, day, field, daily, calendar, first=day, anchor=day, single=True,
                           baostock=provider == baostock_public.SOURCE, sina=provider == stock_extended.SOURCE)
    session, = result['sessions']
    if session['date'] != day:
        raise ValueError('单日分时不能使用其他交易日')
    return {**session, 'source': NAMES[provider]}, field


def _recent(symbol, day, snapshot):
    with connect() as db:
        return db.execute(
            """SELECT j.job_id,j.status,j.phase,j.accepted_batches,j.error_summary,
            j.parameters_json,j.parameters_hash,j.target_date,e.details_json
            FROM job j LEFT JOIN job_event e ON e.job_id=j.job_id AND e.stage=?
            WHERE j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')='stock_session'
            AND j.target_date=? AND json_extract(j.parameters_json,'$.instrument_id')=?
            AND (json_extract(j.parameters_json,'$.snapshot_id')=? OR j.status='succeeded')
            ORDER BY j.created_at_ms DESC,j.rowid DESC LIMIT 1""",
            (VERSION, day, symbol, snapshot),
        ).fetchone()


def _clip(session, through, kind, origin):
    bars = [r for r in session['bars'] if not through or r['time'] <= through]
    step = 5 if kind == 'm5' else 1
    return {
        'origin': origin,
        'source': session['source'],
        'resolution': step,
        'series': kind,
        **({'format': session['format']} if session.get('format') in stock_recovery.NAMES else {}),
        'previous_close': session.get('previous_close'),
        'points': bars,
        'through': bars[-1]['time'] if bars else None,
        'reason': None if bars else f'截至 {through} 尚无已结束的 {step} 分钟数据',
    }


def _saved(row, symbol, day, context):
    # Revalidate the original frozen plan, then the day against the current close.
    proof = json.loads(row['details_json'])
    stored = json.loads(row['parameters_json'])
    frozen = _frozen(symbol, day, stored['snapshot_id'], stored['distance'], policy=stored.get('policy'))
    if (stored != frozen or row['parameters_hash'] != digest(frozen)
            or proof['provider'] not in frozen['sources'] or row['target_date'] != day):
        raise ValueError('单日分时凭证无效')
    body = cache.read('history', symbol, day, proof)
    session, field = _verify(frozen, context, proof['provider'], body)
    return session, field, proof['stored_ms'] + cache.LIMITS['history'][2]


def _study_day(market, symbol, day, context):
    from app.services import stock_study
    return stock_study.cached(market, symbol, context, {day}).get(day)


def _history(market, symbol, day, through):
    plan = _plan(market, symbol, day)
    result = {'snapshot_id': plan['snapshot_id'], 'date': day, 'can_lookup': False, 'task': None,
              'points': [], 'origin': 'missing'}
    context = tape._context(market, symbol, day)
    if not _raw_ok(context[0].get(day)):
        return {**result, 'reason': '这天没有可核对的未复权日线，无法展示分时'}
    archived, field = _archive(market, symbol, day, context)
    if archived:
        return {**result, **_clip(archived, through, field, 'archive')}
    result.update(can_lookup=bool(plan['sources']), reason='本机未留存这天的分时' if plan['sources']
                  else '本机没有这天的留档，已超出该市场可核验的分时范围')
    row = _recent(symbol, day, plan['snapshot_id'])
    if row:
        result['task'] = public_task(row)
        if row['status'] in ('queued', 'running', 'paused'):
            result.update(can_lookup=False, reason='单日资料已暂停' if row['status'] == 'paused' else '正在核验单日分时')
            return result
        if row['status'] == 'succeeded':
            try:
                session, field, expires = _saved(row, symbol, day, context)
                return {**result, **_clip(session, through, field, 'history'), 'can_lookup': False,
                        'expires_ms': expires}
            except ERRORS:
                if plan['sources']:
                    result['reason'] = '单日临时资料已回收或未通过复核，可重新查询'
        elif row['status'] in ('partial', 'failed'):
            result.update(reason=row['error_summary'] or '来源未提供可与日线核对的完整分时')
    # A successful receipt can outlive the file. A later study may have
    # independently recovered this date and passed the current daily checks.
    temporary = _study_day(market, symbol, day, context)
    if temporary:
        return {**result, **_clip(temporary, through, 'm5', 'history'), 'can_lookup': False,
                'task': None, 'expires_ms': temporary['expires_ms']}
    return result


def _live(status, through):
    quote = status['quote']
    result = {'date': status['trade_date'], 'snapshot_id': status['snapshot_id'], 'origin': 'live',
              'minute': status['minute'], 'next_ms': status['next_ms'], 'calendar_checked': status['calendar_checked'],
              'can_request': status['can_request'], 'reason': status['reason'], 'points': [], 'task': status['task']}
    if quote:
        result.update(_clip({'bars': quote['points'], 'source': quote['source']}, through, 'intraday', 'live'))
        if through and quote['through'] >= through:
            result['can_request'] = False
            # A later refresh elsewhere is immaterial once the selected
            # session prefix is complete. Do not poll it or expose its time.
            result['task'] = None
        elif through and not status['can_request'] and status['reason']:
            result['reason'] = status['reason']
        if not through:
            result.update(lag=quote['lag'], fetched_at=quote['fetched_at'], reason=status['reason'])
    return result


def read(market, symbol, day=None, through=None):
    _local()
    if through is not None and (not day or not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', through)):
        raise ValueError('请为指定交易日选择北京时间 HH:MM')
    status = market.status()
    anchor = status['data_end']
    result = None
    if day is None or day > anchor:
        live = today.read(market, symbol, anchor)
        if day is not None and day != live['trade_date']:
            raise ValueError('该交易日尚无本机收盘留档，不能代用其他日期')
        if day is not None or live['can_request'] or live['quote']:
            result = _live(live, through)
    if result is None:
        result = _history(market, symbol, day if day is not None else anchor, through)
    if result['snapshot_id'] != status['snapshot_id'] or market.status()['snapshot_id'] != status['snapshot_id']:
        raise HTTPException(409, '主行情已切换，请重新打开分时')
    return {'version': VERSION, 'instrument_id': symbol, 'as_of': anchor, 'cutoff': through, **result}


def create(market, payload):
    _local()
    if set(payload) != {'instrument_id', 'date', 'snapshot_id'}:
        raise ValueError('单日查询只接受证券、指定收盘日和行情代际')
    symbol, day = payload['instrument_id'], payload['date']
    plan = _plan(market, symbol, day)
    if plan['snapshot_id'] != payload['snapshot_id']:
        raise HTTPException(409, '主行情已切换，请重新打开分时')
    view = _history(market, symbol, day, None)
    if view['origin'] != 'missing':
        return {'cache_hit': True, 'instrument_id': symbol, 'date': day}
    if not view['can_lookup']:
        if view.get('task') and view['task']['status'] in ('queued', 'running', 'paused'):
            return view['task']
        raise ValueError(view['reason'])
    return tasks.create_task('source_check', plan, target_date=day)


def _get(plan, provider, guard):
    symbol, day, distance = plan['instrument_id'], plan['as_of'], plan['distance']
    guard()
    if provider == source.SOURCE:
        count = min(5, distance + 1)
        obj = source.collect(symbol, day, 'intraday', guard=guard, window=[day, day, count])
        obj, evidence = tape.closed_trend_window(obj, symbol, day, day, count)
        if evidence:
            return {**obj, **evidence}
        data = obj['data']
        trends = data['trends']
        if (not isinstance(trends, list) or len(trends) > count * 241 or data['trendsTotal'] != len(trends)
                or any(not isinstance(r, str) for r in trends)):
            raise ValueError('分时窗口或点数不符')
        rows = [r for r in trends if r.startswith(day + ' ')]
        return {'rc': obj['rc'], 'data': {'code': data['code'], 'market': data['market'],
                                          'trendsTotal': len(rows), 'trends': rows}}
    if provider == stock_extended.SOURCE:
        return stock_extended.collect(symbol, [day], _sina_count(plan), guard=guard, single=True)
    if provider == baostock_public.SOURCE:
        return baostock_public.single_day(day, symbol)
    raise ValueError('不支持该单日来源')


def _clear_plan(market, stamp, include_notices=False):
    status = market.status()
    return {'operation': CLEAR, 'version': VERSION, 'source_id': 'local-files',
            'snapshot_id': status['snapshot_id'], 'as_of': status['data_end'], 'through_ms': stamp,
            **({'include_notices': True} if include_notices else {})}


def request_clear(market, payload):
    _local()
    if (set(payload) - {'include_notices'} != {'checked_at_ms'} or type(payload['checked_at_ms']) is not int
            or type(payload.get('include_notices', False)) is not bool):
        raise ValueError('请先查看临时文件占用')
    stamp = payload['checked_at_ms']
    if not 0 <= now_ms() - stamp <= 360_000:
        raise HTTPException(409, '文件统计已过期，请重新查看后再清理')
    plan = _clear_plan(market, stamp, payload.get('include_notices'))
    return tasks.create_task('source_check', plan, target_date=plan['as_of'], request_key=CLEAR + ':' + digest(plan))


def execute(job):
    _local()
    params = json.loads(job['parameters_json'])
    market = get_market()
    clear = params['operation'] == CLEAR
    plan = (_clear_plan(market, params['through_ms'], params.get('include_notices') is True) if clear
            else _plan(market, params['instrument_id'], params['as_of'], policy=params.get('policy')))
    if (job['kind'] != 'source_check' or job['parameters_hash'] != digest(params)
            or job['target_date'] != plan['as_of'] or params != plan):
        raise ValueError('单日请求或主行情代际不符')
    identifier, owner = job['job_id'], job['lease_owner']

    def guard(db=None):
        _local()
        if db is not None:
            check_owner(db, job, plan['snapshot_id'])
        else:
            with connect() as connection:
                check_owner(connection, job, plan['snapshot_id'])

    guard()
    if clear:
        if type(plan['through_ms']) is not int or not 0 < plan['through_ms'] <= job['created_at_ms']:
            raise ValueError('清理范围无效')
        kinds = ('history', 'live', 'notices') if plan.get('include_notices') else ('history', 'live')
        count = sum(cache.trim(k, through=plan['through_ms'], guard=guard) for k in kinds)
        guard()
        tasks.finish(identifier, 'succeeded', f'已清理 {count} 份临时资料，收盘留档未改动', lease_owner=owner)
        return
    symbol, day = plan['instrument_id'], plan['as_of']
    context = tape._context(market, symbol, day)
    if not _raw_ok(context[0].get(day)):
        raise ValueError('指定日期缺少可核验的日线')
    if _archive(market, symbol, day, context)[0]:
        tasks.finish(identifier, 'succeeded', '已有收盘原件，未重复查询', lease_owner=owner)
        return
    if _study_day(market, symbol, day, context):
        guard()
        tasks.finish(identifier, 'succeeded', '已有核验过的指标历史，未重复查询', lease_owner=owner)
        return
    problem = '指定日无可核对的分时'
    for provider in plan['sources']:
        guard()
        tasks.progress(identifier, '核验单日分时', 40, NAMES[provider] + ' · ' + day, lease_owner=owner)
        try:
            body = _get(plan, provider, guard)
            guard()
            _verify(plan, context, provider, body)
        except ERRORS as error:
            guard()
            problem = str(error)[:150] if isinstance(error, ValueError) else NAMES[provider] + ' 格式不符'
            continue
        guard()
        proof = {**cache.store('history', symbol, day, body), 'provider': provider}
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            guard(db)
            tasks.append_event(db, identifier, VERSION, day + ' 单日分时已核验', details=proof)
        tasks.finish(identifier, 'succeeded', '单日查询已临时保留，未写入收盘档案', lease_owner=owner)
        return
    tasks.finish(identifier, 'partial', problem, problem, lease_owner=owner)
