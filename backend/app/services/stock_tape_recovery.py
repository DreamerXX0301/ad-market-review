"""One optional request per missing chart for an eligible, frozen single-stock job."""

from datetime import datetime
from zoneinfo import ZoneInfo

from app.adapters import stock_recovery as source
from app.analytics.stock_recovery import recover
from app.analytics.stock_tape import _raw_ok
from app.services.stock_tape_history import ERRORS, OPEN_POLICY, recovery_plan
from app.services.stock_tape_objects import store


def _capture(identifier, params, context, provider, dates, guard):
    daily, calendar = context
    symbol, day = params['instrument_id'], params['as_of']
    body = source.collect(symbol, provider, dates, params['distance'], guard=guard)
    guard()
    result = recover(body, symbol, provider, day, daily, calendar)
    sessions = result['sessions']
    # Keep only accepted exchange dates. Do not persist a live tail, an
    # unrelated date, or an unusable previous-day indicator input.
    if provider == source.TENCENT:
        body['rows'] = {
            s['date']: [point for point in body['rows'][s['date']] if point[:4] <= '1500' and point[:4] != '1300']
            for s in sessions
        }
    elif not sessions[0].get('seed'):
        body['dates'] = [day]
        body['rows'] = [r for r in body['rows'] if r['day'][:10] == day]
    guard()
    return {
        **store(body, identifier),
        'provider': provider,
        'snapshot_id': params['snapshot_id'],
        'fetched_at': datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds'),
    }, sessions


def _failure(initial, provider, error):
    msg = str(error)[:100] if isinstance(error, ValueError) else '资料未通过核验'
    if not msg.startswith(source.NAMES[provider]):
        msg = source.NAMES[provider] + ' ' + msg
    first = (initial or '').removesuffix('，请稍后手动重试')
    return ' · '.join(filter(None, [first, msg]))[:180]


def supplement(identifier, params, context, cached, evidence, trends, guard, progress):
    """The primary 241-point detail can already prove all 240 candles."""
    if (
        not recovery_plan(params)
        or not 1 <= params.get('distance', 0) <= 5
    ):
        return 0
    day = params['as_of']
    daily, calendar = context
    if not _raw_ok(daily.get(day)):
        return 0
    complete = 0
    line = evidence.get('intraday')
    if line and day not in trends:
        dates = [d for d in calendar[-5:] if d not in trends and _raw_ok(daily.get(d))]
        progress('核对腾讯证券分时', 90, day)
        try:
            part, sessions = _capture(identifier, params, context, source.TENCENT, dates, guard)
        except ERRORS as error:
            guard()
            line['reason'] = _failure(line.get('reason'), source.TENCENT, error)
        else:
            parts = line.get('parts', [line] if 'sha256' in line else [])
            trends.update(s['date'] for s in sessions)
            target = calendar[-5:]
            done = day in trends if params.get('policy') == OPEN_POLICY else set(target) <= trends
            evidence['intraday'] = {
                'parts': [*parts, part],
                'complete': done,
                'reason': None if done else f'分时已核验 {len(trends)}/{len(target)} 日，其余日期未获完整分时',
            }
            complete += int(done)
    minute = evidence.get('m1')
    if minute and not minute['complete'] and not cached['m1']['available']:
        progress('核对新浪财经 1 分钟 K', 92, day)
        try:
            part, sessions = _capture(identifier, params, context, source.SINA, calendar[-2:], guard)
        except ERRORS as error:
            guard()
            minute['reason'] = _failure(minute.get('reason'), source.SINA, error)
        else:
            count = len(sessions[0]['bars'])
            evidence['m1'] = {
                **part,
                'complete': count == 240,
                'primary_reason': minute.get('reason'),
                'reason': None if count == 240 else f'新浪财经留存 {count}/240 根，缺失时点留空',
            }
            complete += int(count == 240)
    return complete
