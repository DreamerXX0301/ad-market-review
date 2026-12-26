"""Explicit per-stock requests and immutable, rechecked, non-strategy evidence."""

from __future__ import annotations

from datetime import datetime
import json
import re
from zoneinfo import ZoneInfo

from app.adapters import stock_tape as source, baostock_access, baostock_public, free_turnover, stock_extended
from app.adapters.providers import ProviderError
from app.hosted import hosted_site
from app.services.stock_tape_history import (
    VERSION,
    POLICY,
    RECOVERY_POLICY,
    OPEN_POLICY,
    recovery_plan,
    SINA_POLICIES,
    GAP_POLICIES,
    RECONNECT_POLICIES,
    BAO_DAILY_POLICIES,
    LABELS,
    DEPTH,
    FIELDS,
    SCOPES,
    ERRORS,
    records,
    merge,
    minute_fallback,
)
from app.services.stock_turnover import check_owner
from app.analytics.stock_tape import (
    CHIP_DAYS, ROLLING_FORMAT, _raw_ok, _rows, chip_dates, minute_detail, minute_window, needs_turnover,
    notice_window, rate_window, slots, suspended_dates,
)
from app.services.market_suspensions import suspensions_for_symbol
from app.core import connect, digest, get_market
from app.services.stock_tape_objects import object_path as _object_path, read_object as _read_object, store as _store
from app.services import task_service as tasks
from app.services.market_source_proof import verified_price_source


def _check(market, symbol, day):
    if not isinstance(symbol, str) or not re.fullmatch(r'[0-9]{6}\.(?:SH|SZ|BJ)', symbol):
        raise ValueError('请选择含交易所后缀的个股代码')
    status = market.status()
    if (
        not status.get('snapshot_id')
        or not isinstance(day, str)
        or day > status['data_end']
        or day not in market.calendar()
    ):
        raise ValueError('仅支持已发布的收盘交易日')
    identity = market.instrument(symbol)
    master = market.reference().get('master') if hasattr(market, 'reference') else None
    if (
        identity.get('kind') != 'stock'
        or identity.get('instrument_id', symbol) != symbol
        or (isinstance(master, dict) and symbol not in master)
    ):
        raise ValueError('分时与筹码只支持已发布的个股，不接受指数或板块')
    return status


def _can_recover_open(symbol, day, calendar):
    return symbol.endswith(('.SH', '.SZ')) and day in calendar[-5:]


def _plan(market, symbol, day, scope, *, policy=POLICY, trigger=None, open_id=None, turnover_policy=None):
    status = _check(market, symbol, day)
    if not isinstance(scope, str) or scope not in SCOPES:
        raise ValueError('个股资料范围无效')
    if not market.bars(symbol, day):
        raise ValueError('观察日及以前没有可核验的本地日线')
    extra = {}
    if turnover_policy is not None:
        if (turnover_policy != free_turnover.HISTORY or policy not in (POLICY, RECOVERY_POLICY, OPEN_POLICY)
                or 'chips' not in SCOPES[scope] or not symbol.endswith(('.SH', '.SZ')) or hosted_site()):
            raise ValueError('历史换手仅用于本机沪深单股任务')
        extra['turnover_policy'] = turnover_policy
    if policy in (RECOVERY_POLICY, OPEN_POLICY):
        extra['distance'] = sum(day <= d <= status['data_end'] for d in market.calendar())
    plan = {
        'operation': 'stock_tape',
        **extra,
        'version': VERSION,
        'source_id': source.SOURCE,
        **({'policy': policy} if policy in GAP_POLICIES else {}),
        **({'trigger': trigger} if trigger else {}),
        **({'open_id': open_id} if trigger == 'open' and open_id else {}),
        'scope': scope,
        'instrument_id': symbol,
        'as_of': day,
        'snapshot_id': status['snapshot_id'],
        'requests': {field: source.request_spec(symbol, day, field) for field in SCOPES[scope]},
    }
    if 'distance' in extra and not recovery_plan(plan):
        raise ValueError('分钟备用来源仅用于沪深股票的手动补齐或近期单股打开任务')
    return plan


def _context(market, symbol, day):
    status = market.status()
    # Validate modern manifests before admitting stored provider evidence.
    if isinstance(status.get('files'), list) and not verified_price_source(market, status):
        raise ValueError('本地主行情来源无法核验')
    calendar = [d for d in market.calendar() if d <= day]
    rows = market.bars(symbol, day)[-421:]
    daily = {r['date']: r for r in rows}
    if (
        len(daily) != len(rows)
        or any(r.get('instrument_id') != symbol or r['date'] > day for r in rows)
        or not daily
        or list(daily) != sorted(daily)
    ):
        raise ValueError('本地日线证券或时间序列不完整')
    return daily, calendar


def _normalize(market, symbol, day, field, body, context, *, window=None, bao=False):
    if field == 'notices':
        return notice_window(body, symbol, source.request_spec(symbol, day, field))
    daily, calendar = context
    if field == 'chips':
        actions = market.actions(symbol, start=calendar[-420:][0], end=day)
        return rate_window(body, symbol, day, daily, calendar, actions, window=window, baostock=bao,
                           suspensions=suspensions_for_symbol(symbol, calendar[-DEPTH[field]:]))
    return minute_window(
        body,
        symbol,
        day,
        field,
        daily,
        calendar,
        first=window[0] if window else None,
        anchor=window[1] if window else None,
        baostock=bao,
    )


def _view(market, symbol, day, fields, *, db=None, preview_snapshot=None, opening=False):
    if db is None:
        with connect() as connection:
            return _view(market, symbol, day, fields, db=connection, preview_snapshot=preview_snapshot,
                         opening=opening)
    end = market.status()['data_end']
    calendar = [d for d in market.calendar() if d <= end]
    found, problems, task, attempted = records(
        db, symbol, day, calendar, fields,
        allow_open_recovery=opening and _can_recover_open(symbol, day, calendar),
    )
    context = None
    result = {}
    for field in fields:
        if field != 'notices' and not context and (found[field] or field == 'chips'):
            context = _context(market, symbol, day)
        result[field] = merge(
            db, market, symbol, day, field, found[field], problems.get(field), context, _read_object
        )
    if context and 'intraday' in result and 'm1' in result and not result['m1']['complete']:
        fallback = minute_fallback(symbol, day, context[0].get(day), found['intraday'], result, _read_object)
        if fallback:
            result['m1'] = fallback
    # A suspended stock can still have earlier history. Nothing fetched for
    # the requested close can pass verification without that day's raw quote.
    missing = []
    if fields in (FIELDS, SCOPES['chart']) and context and _raw_ok(context[0].get(day)):
        missing = _needs(calendar, day, result, attempted)
        if (preview_snapshot and fields == FIELDS and not hosted_site() and day == end
                and not result['notices']['available']):
            from app.services.stock_notices import chart_preview
            result['recent_notices'] = chart_preview(db, symbol, day, preview_snapshot)
    return result, task, missing


def _needs(dates, day, values, attempted):
    """One automatic attempt for a missing day. Older leading gaps stay manual."""
    result = []
    for field in SCOPES['chart']:
        value = values[field]
        if field in attempted or value['complete']:
            continue
        if field == 'm1' and day != dates[-1]:
            continue
        if field == 'intraday' and day not in dates[-5:]:
            continue
        if field == 'chips':
            rows = value.get('days', [])
            selected = set(chip_dates([r['date'] for r in rows], suspended_dates(rows)))
            if rows and not any(needs_turnover(r) for r in rows if r['date'] in selected):
                continue
        elif any(s['date'] == day for s in value.get('sessions', [])):
            continue
        result.append(field)
    return result


def _opening(task, missing, *, db=None):
    from app.services.stock_prepare import options

    if hosted_site() or not options(db)['on_open']:
        return {'enabled': False, 'missing': []}
    # A manual notice-only or minute-only job can finish partially. It must
    # neither block unrelated chart fields nor cause retries for attempted ones.
    may_start = not task or task['status'] in ('succeeded', 'partial')
    return {'enabled': True, 'missing': missing if may_start else []}


def read(market, symbol, day):
    status = _check(market, symbol, day)
    minute_dates = [d for d in market.calendar() if d <= day][-DEPTH['m5']:]
    # Share the handle for this read only. SELECT cursors are exhausted before
    # file verification. No transaction spans Parquet reads or a source fetch.
    with connect() as db:
        values, task, missing = _view(market, symbol, day, FIELDS, db=db, preview_snapshot=status['snapshot_id'],
                                      opening=True)
        opening = _opening(task, missing, db=db)
    if market.status()['snapshot_id'] != status['snapshot_id']:
        raise ValueError('主行情已变化，请刷新后核验')
    return {
        'version': VERSION,
        'instrument_id': symbol,
        'as_of': day,
        'snapshot_id': status['snapshot_id'],
        'task': task,
        'opening': opening,
        **({'baostock_paused': True} if not hosted_site() and symbol.endswith(('.SH', '.SZ'))
           and baostock_access.restriction() else {}),
        'latest': day == status['data_end'],
        'minute_dates': minute_dates,
        **values,
    }


def read_minutes(market, symbol, day):
    """Read only verified closing sessions. No turnover, notices, jobs or live fallback."""
    snapshot = _check(market, symbol, day)['snapshot_id']
    values, _, _ = _view(market, symbol, day, ('intraday', 'm1', 'm5'))
    if market.status()['snapshot_id'] != snapshot:
        raise ValueError('主行情已变化，请刷新后核验')
    return {'instrument_id': symbol, 'as_of': day, 'snapshot_id': snapshot, **values}


def create(market, symbol, day, scope='all', request_key=None, *, trigger=None, snapshot=None):
    from fastapi import HTTPException

    manual = (not trigger and scope in ('minutes', 'all') and isinstance(symbol, str)
              and symbol.endswith(('.SH', '.SZ')) and not hosted_site())
    policy = RECOVERY_POLICY if manual else POLICY
    if trigger == 'open' and scope == 'chart' and isinstance(symbol, str):
        status = market.status()
        if status.get('data_end') and _can_recover_open(symbol, day, [d for d in market.calendar()
                                                                    if d <= status['data_end']]):
            policy = OPEN_POLICY
    history = (isinstance(symbol, str) and symbol.endswith(('.SH', '.SZ'))
               and scope in ('chips', 'chart', 'all') and not hosted_site())
    plan = _plan(market, symbol, day, scope, trigger=trigger, policy=policy,
                 turnover_policy=free_turnover.HISTORY if history else None)
    if trigger is not None:
        if trigger != 'open' or scope != 'chart' or snapshot != plan['snapshot_id']:
            raise ValueError('打开时补齐须使用当前个股和行情代际')
        from app.services.stock_prepare import options

        consent = options()
        if hosted_site() or not consent['on_open']:
            raise HTTPException(403, '请先开启本机的打开个股时自动补齐')
        if consent['open_id']:
            plan['open_id'] = consent['open_id']
        # Concurrent drawers, a StrictMode remount and a lost HTTP response
        # share one request. A new grant must not revive a cancelled request.
        key_version = 'v3' if history else 'v2' if policy == OPEN_POLICY else 'v1'
        request_key = f'stock-open-{key_version}:{symbol}:{day}:{snapshot}'
    elif scope == 'chart' or snapshot is not None:
        raise ValueError('手动补齐请选择具体资料或全部')
    if request_key and not trigger:
        with connect() as db:
            replay = db.execute(
                'SELECT parameters_json FROM job WHERE request_key=?', (request_key,)
            ).fetchone()
        if replay:
            earlier = json.loads(replay[0])
            if 'turnover_policy' not in earlier:
                plan.pop('turnover_policy', None)
            if earlier.get('policy') != RECOVERY_POLICY:
                plan.pop('distance', None)
            if 'policy' not in earlier:
                plan.pop('policy')
            elif earlier['policy'] in GAP_POLICIES:
                plan['policy'] = earlier['policy']
            return tasks.create_task('source_check', plan, target_date=day, request_key=request_key)
    values, task, missing = _view(market, symbol, day, SCOPES[scope], opening=policy == OPEN_POLICY)
    cached = all(v['complete'] for v in values.values())
    if trigger:
        opening = _opening(task, missing)
        if not opening['enabled']:
            raise HTTPException(403, '请先开启本机的打开个股时自动补齐')
        cached = not opening['missing']
    if cached:
        return {'cache_hit': True, 'instrument_id': symbol, 'as_of': day}
    return tasks.create_task('source_check', plan, target_date=day, request_key=request_key)


def _windows(field, value, context, market, day):
    """Build disjoint uncovered intervals. Never widen a partial K-line request."""
    if field not in ('m5', 'chips', 'intraday'):
        return [None]
    daily, calendar = context
    dates = calendar[-DEPTH[field] :]
    if field == 'chips':
        existing = {row['date'] for row in value.get('days', [])
                    if 'reason' not in row or row.get('suspended') is True}
    else:
        existing = {row['date'] for row in value.get('sessions', [])}
    if not existing:
        return [None]
    if field == 'intraday':
        # The endpoint accepts only a suffix of the most recent trading days.
        # Ask for the shortest possible suffix and trim to the frozen dates.
        if day == market.status()['data_end'] and day not in existing:
            count = next((i for i, d in enumerate(reversed(dates)) if d in existing), len(dates))
            return [[dates[-count], day, count]]
        return [None]
    spans = []
    for d in dates:
        if d in existing or d not in daily:
            continue
        if spans and spans[-1][1] == calendar[calendar.index(d) - 1]:
            spans[-1][1] = d
            spans[-1][2] += 1
        else:
            spans.append([d, d, 1])
    return list(reversed(spans[-4:]))


def closed_trend_window(body, symbol, first, last, count):
    """Separate completed dates from an open tail in a rolling response.

    Some intraday replies count the capacity of all requested days. A size
    mismatch is only valid for a strict prefix of the *later* final date.
    Never give that date, or its current quote metadata, to the EOD store.
    """
    data = body.get('data') if isinstance(body, dict) else None
    if not isinstance(data, dict) or not data.get('trends'):
        raise ValueError('东方财富未返回该窗口的分时行情')
    lines, total = data['trends'], data.get('trendsTotal')
    if (not isinstance(lines, list) or type(total) is not int or type(count) is not int
            or not 1 <= count <= 5 or len(lines) > count * 241
            or body.get('format') == ROLLING_FORMAT or 'rolling_source' in body):
        raise ValueError('分时窗口或点数不符')
    if total == len(lines) and isinstance(lines[-1], str) and lines[-1][:10] <= last:
        return body, {}
    rows = _rows(body, symbol, 'intraday', capacity=count * 241)
    times = ['09:30', *slots(1)]
    selected = []
    previous = ''
    for start in range(0, len(rows), 241):
        batch = rows[start:start + 241]
        stamp = batch[0]['date']
        datetime.fromisoformat(stamp)
        if (stamp <= previous or any(r['date'] != stamp for r in batch)
                or [r['time'] for r in batch] != times[:len(batch)]):
            raise ValueError('滚动分时交易日或时点不连续')
        if len(batch) < 241 and stamp <= last:
            raise ValueError('所需交易日分时尚不完整')
        if first <= stamp <= last:
            selected.extend(lines[start:start + 241])
        previous = stamp
    if not selected:
        raise ValueError('滚动分时没有覆盖所需的完整收盘日')
    # Different quotes on the open day must not duplicate the same closed
    # rows on disk. Keep the changing source digest on the receipt.
    return {
        'rc': body['rc'],
        'format': ROLLING_FORMAT,
        'data': {'code': data['code'], 'market': data['market'],
                 'trendsTotal': len(selected), 'trends': selected},
    }, {'rolling_source': {'sha256': digest(body), 'reported': total, 'count': len(lines)}}


def _capture(market, symbol, day, field, context, window, guard, *, bao=False, reconnect=False):
    guard()
    if bao:
        args = {'daily': True} if field == 'chips' else {}
        body = baostock_public.collect(window[0], symbol=symbol, end=window[1], **args)
    else:
        args = {'window': window} if window else {}
        fetch = source.collect_chart if reconnect and field != 'notices' else source.collect
        body = fetch(symbol, day, field, guard=guard, **args)
    guard()
    evidence = {}
    if field == 'intraday':
        first, last, count = window or (context[1][-5:][0], day, 5)
        body, evidence = closed_trend_window(body, symbol, first, last, count)
    value = _normalize(market, symbol, day, field, body, context, window=window, bao=bao)
    return body, value, evidence


def _sina_five(identifier, params, market, context, windows, known, guard):
    """One rolling request for remaining holes, never a bulk focus request."""
    symbol, day = params['instrument_id'], params['as_of']
    if (params.get('policy') not in SINA_POLICIES
            or not (params['scope'] in ('minutes', 'all') or recovery_plan(params))
            or not symbol.endswith(('.SH', '.SZ'))):
        return None
    daily, calendar = context
    latest = market.status()['data_end']
    recent = [d for d in market.calendar() if d <= latest][-20:]
    missing = [d for d in calendar[-20:] if d in recent and d not in known and _raw_ok(daily.get(d))
               and any(not win or win[0] <= d <= win[1] for win in windows)]
    if not missing:
        return None
    trailing = recovery_plan(params)
    count = (len(recent) - recent.index(missing[0]) + int(trailing)) * 48
    body = stock_extended.collect(symbol, missing, count, guard=guard, **({'trailing': True} if trailing else {}))
    guard()
    result = minute_window(body, symbol, day, 'm5', daily, calendar, sina=True, trailing=trailing)
    start, end = missing[0], missing[-1]
    part = {
        **_store(body, identifier),
        'provider': stock_extended.SOURCE,
        'snapshot_id': params['snapshot_id'],
        'fetched_at': datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds'),
        'window': [start, end, calendar.index(end) - calendar.index(start) + 1],
    }
    known.update(s['date'] for s in result['sessions'])
    return part


def collect_fields(identifier, params, market, cached, missing, guard, progress, *, today_only=False):
    """One stock, under either a dedicated chart job or a frozen focus roster."""
    symbol, day, scope = (params[k] for k in ('instrument_id', 'as_of', 'scope'))
    fields = SCOPES[scope]
    context = _context(market, symbol, day) if scope != 'notices' else None
    automatic = scope == 'chart'
    required = missing if automatic else fields
    modern = params.get('policy') in GAP_POLICIES
    recovery = recovery_plan(params)
    trends = set()
    evidence, complete = {}, 0
    for index, field in enumerate(fields):
        guard()
        if cached[field]['complete']:
            complete += 1
            continue
        if field not in required:
            continue
        progress('核验个股' + LABELS[field], 5 + index * 85 // len(fields), f'{symbol} · {day}')
        windows = _windows(field, cached[field], context, market, day) if modern else [None]
        if today_only and field in ('chips', 'm5', 'intraday'):
            windows = [[day, day, 1]]
        parts, problem = [], None
        known = {s['date'] for s in cached[field].get('sessions', [])}
        if field == 'intraday':
            trends = known
        if field == 'm1':
            # A retained sparse session remains usable but does not satisfy
            # a later explicit attempt to recover a full 240-bar primary.
            known.clear()
        if field == 'chips':
            chip_rows = cached[field].get('days', [])
            known = {r['date'] for r in chip_rows if 'reason' not in r}
            suspended = suspended_dates(chip_rows)
            if params.get('turnover_policy') == free_turnover.HISTORY:
                from app.services.stock_rate_history import capture

                extra = capture(identifier, params, market, context, cached[field], guard)
                if extra:
                    proof, accepted, problem = extra
                    known.update(accepted)
                    parts.append(proof)
                    # A conflict stays unknown. Do not let another response
                    # hide it, or issue another full-history request.
                    windows = []
        # A single rolling request can span more than four disjoint holes.
        # Keep the old bounded requests for anything it cannot substantiate.
        rolling_first = (
            field == 'm5'
            and (recovery or (params.get('policy') == POLICY and scope in ('minutes', 'all')))
            and symbol.endswith(('.SH', '.SZ'))
            and any(window and window[0] < day for window in windows)
        )
        if rolling_first:
            try:
                extra = _sina_five(identifier, params, market, context, [None], known, guard)
            except ERRORS as error:
                guard()
                problem = str(error)[:180] if isinstance(error, ValueError) else '补充来源未通过核验'
            else:
                if extra:
                    parts.append(extra)
                    covered = {'sessions': [{'date': d} for d in known]}
                    windows = _windows(field, covered, context, market, day)
        requests = [(window, False) for window in windows]
        for window, bao in requests:
            try:
                try:
                    body, value, source_proof = _capture(
                        market,
                        symbol,
                        day,
                        field,
                        context,
                        window,
                        guard,
                        bao=bao,
                        reconnect=(params.get('policy') in RECONNECT_POLICIES
                                   and not (recovery and params['distance'] <= 5
                                            and field in ('intraday', 'm1'))),
                    )
                except (ValueError, TypeError, KeyError, RecursionError, AttributeError, OverflowError):
                    supported = (
                        modern
                        and field == 'm5'
                        or params.get('policy') in BAO_DAILY_POLICIES
                        and field == 'chips'
                    )
                    if bao or not supported or not symbol.endswith(('.SH', '.SZ')):
                        raise
                    dates = context[1][-DEPTH[field] :]
                    window = window or [dates[0], dates[-1], len(dates)]
                    body, value, source_proof = _capture(market, symbol, day, field, context, window, guard, bao=True)
                    bao = True
            except ERRORS as error:
                guard()
                problem = (
                    str(error)
                    if isinstance(error, ProviderError) or type(error) is ValueError
                    else LABELS[field] + '来源格式异常'
                )[:180]
                continue
            guard()
            part = {
                **source_proof,
                **_store(body, identifier),
                'snapshot_id': params['snapshot_id'],
                'fetched_at': datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds'),
            }
            if window:
                part['window'] = window
            if bao:
                part['provider'] = baostock_public.SOURCE
            parts.append(part)
            if field == 'chips':
                suspended.update(d for d in suspended_dates(value['days'])
                                 if not window or window[0] <= d <= window[1])
                known.update(
                    r['date']
                    for r in value['days']
                    if 'reason' not in r and (not window or window[0] <= r['date'] <= window[1])
                )
            elif field != 'notices':
                known.update(s['date'] for s in value['sessions'])
                if field == 'intraday' and day in known and 'm1' in evidence and not evidence['m1']['complete']:
                    # The actual original stays with the intraday receipt.
                    # Record no new raw K-line object or synthetic observations.
                    try:
                        detail = minute_detail(body, symbol, day, context[0].get(day))
                    except ERRORS:
                        pass
                    else:
                        evidence['m1'].update(
                            complete=True, format=detail['format'], detail_sha256=part['sha256']
                        )
                        complete += 1
                # A partial primary response can have 19 good days and still
                # omit the requested close. Keep those days and try only the
                # missing close once, including when that second source fails.
                if (
                    modern
                    and field == 'm5'
                    and not bao
                    and symbol.endswith(('.SH', '.SZ'))
                    and (window is None or window[1] == day)
                    and day in context[0]
                    and day not in known
                ):
                    requests.append(([day, day, 1], True))
            elif value['complete']:
                known.add(day)
            problem = problem or value['reason']
        if field == 'm5' and not rolling_first:
            try:
                extra = _sina_five(identifier, params, market, context, windows, known, guard)
                if extra:
                    parts.append(extra)
            except ERRORS as error:
                guard()
                problem = problem or (str(error)[:180] if isinstance(error, ValueError) else '补充来源未通过核验')
        if field == 'notices':
            done = day in known
        elif field == 'chips':
            expected = chip_dates(context[1], suspended)
            done = len(expected) == CHIP_DAYS and known.issuperset(expected)
        else:
            done = day in known if automatic else known.issuperset(context[1][-DEPTH[field]:])
        evidence[field] = {
            **(parts[0] if len(parts) == 1 else {'parts': parts}),
            'complete': done,
            'reason': None if done else problem or '当前窗口没有更多可核验的资料',
        }
        complete += int(done)
    guard()
    if recovery:
        from app.services.stock_tape_recovery import supplement
        complete += supplement(identifier, params, context, cached, evidence, trends, guard, progress)
        guard()
    if context:
        _context(market, symbol, day)
    return evidence, complete


def execute(job, progress):
    identifier = job['job_id']
    params = json.loads(job['parameters_json'])
    market = get_market()
    symbol, day, scope = (params.get(key) for key in ('instrument_id', 'as_of', 'scope'))
    trigger = params.get('trigger')
    if (
        job['kind'] != 'source_check'
        or job['target_date'] != day
        or not job['lease_owner']
        or trigger not in (None, 'open')
        or (scope == 'chart') != (trigger == 'open')
        or params
        != _plan(
            market,
            symbol,
            day,
            scope,
            policy=params.get('policy'),
            trigger=trigger,
            open_id=params.get('open_id'),
            turnover_policy=params.get('turnover_policy'),
        )
        or digest(params) != job['parameters_hash']
    ):
        raise ValueError('个股资料任务或主行情已改变，请按新观察日重新提交')

    def check(db):
        check_owner(db, job, params['snapshot_id'])
        if trigger:
            from app.services.stock_prepare import options

            current = options(db)
            if hosted_site() or not current['on_open'] or current['open_id'] != params.get('open_id'):
                raise ValueError('本机打开时自动补齐已关闭或授权已更换，未继续取数')

    def guard():
        with connect() as db:
            check(db)

    guard()
    cached, _, missing = _view(market, symbol, day, SCOPES[scope], opening=params.get('policy') == OPEN_POLICY)
    evidence, complete = collect_fields(identifier, params, market, cached, missing, guard, progress)
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        check(db)
        tasks.append_event(db, identifier, VERSION, '个股原始证据与逐项覆盖回执', details=evidence)
    fields = SCOPES[scope]
    info = evidence.get('chips', {})
    if info.get('provider') == free_turnover.HISTORY:
        # A successful turnover repair can accompany an older gap in minute
        # data. Keep the overall result and say exactly which field is missing.
        chunks = [f"{symbol} 换手{'已齐' if info['complete'] else '仍有缺口'}，新增 {len(info['accepted'])} 日"]
        if info['cross_checked']:
            chunks.append(f"搜狐交叉核对通过 {info['cross_checked']} 日")
        if info['conflicts']:
            chunks.append(f"{info['conflicts']} 日来源不一致，保留待核")
        remaining = [LABELS[k] for k in fields if k != 'chips'
                     and not evidence.get(k, cached[k]).get('complete')]
        if remaining:
            chunks.append('、'.join(remaining) + '资料仍有缺项')
        return {'quality': 'complete' if complete == len(fields) else 'partial', 'message': ' · '.join(chunks)}
    return {
        'quality': 'complete' if complete == len(fields) else 'partial',
        'message': f'{symbol} 已核验 {complete}/{len(fields)} 项。缺口及实际来源见个股图表。',
    }
