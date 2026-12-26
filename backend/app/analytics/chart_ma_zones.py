"""Retrospective MA intersections for chart readers only.

The interpolated intersection locates the price, never the time information
became available. A band is known at the last crossing close. Its first test
can only happen on a later complete bar, even when another band closes then.
"""
import math

from .chart_price_volume import _volume
from .support_resistance import _consecutive, _day, _number, _valid_bar

VERSION = 'ma-cross-zones-v1'
LOOKBACK = 250
WINDOWS = (5, 10, 20)
PAIRS = ((5, 10), (5, 20), (10, 20))
MAX_SPAN = 10
LIFETIME = 20
FOLLOW_UP = 5
EPSILON = 1e-10


def _means(bars):
    # Preserve exact cents and finer adjusted quotes independently. A later
    # sub-cent quote must not change the arithmetic for earlier windows.
    values = [round(price * 100) if round(price, 2) == price else price * 100
              for price in (row['close'] for row in bars)]
    return [{k: math.fsum(values[i-k:i]) / (100 * k) for k in WINDOWS}
            if i >= WINDOWS[-1] else None for i in range(1, len(bars) + 1)]


def _volume_at(bars, index, chart):
    evidence = _volume(bars[index-20:index+1], chart)
    return {key: evidence[key] for key in ('ratio', 'state', 'reason', 'mean_start', 'mean_end')}


def _follow_up(bars, start, interrupted, *, direction=None, boundary=None):
    """Grade the original, fixed boundary independently of later replacements."""
    later = bars[start+1:start+1+FOLLOW_UP]
    complete = len(later) == FOLLOW_UP
    result = {'state': 'complete' if complete else 'interrupted' if interrupted else 'pending',
              'observed': len(later), 'through': later[-1]['date'] if later else bars[start]['date'],
              'change_pct': None, 'held': None}
    if complete:
        result['change_pct'] = (later[-1]['close'] / bars[start]['close'] - 1) * 100
        if direction is not None:
            result['held'] = all(direction * (row['close'] - boundary) >= 0 for row in later)
    return result


def _formations(bars, means, direction):
    """Find ordered triangles and, independently, closely grouped rising crosses."""
    latest, triangles, spiders = {}, [], []
    for i in range(WINDOWS[-1], len(bars)):
        previous, current = means[i-1], means[i]
        changed = False
        for fast, slow in PAIRS:
            pair = fast, slow
            before = direction * (previous[fast] - previous[slow])
            now = direction * (current[fast] - current[slow])
            if now < -EPSILON or (pair in latest and i - latest[pair][0] > MAX_SPAN):
                latest.pop(pair, None)
            if before <= EPSILON < now:
                fraction = max(0., min(1., -before / (now - before)))
                price = previous[fast] + fraction * (current[fast] - previous[fast])
                latest[pair] = (i, i - 1 + fraction, {
                    'fast': fast, 'slow': slow, 'date': bars[i]['date'],
                    'price': price, 'fraction': fraction,
                })
                changed = True
        if not changed or len(latest) != len(PAIRS):
            continue
        if any(direction * (current[a] - current[b]) <= EPSILON for a, b in PAIRS):
            continue
        indices, times, crosses = zip(*(latest[pair] for pair in PAIRS))
        prices = [point['price'] for point in crosses]
        low, high = min(prices), max(prices)
        formation = {'confirmed_on': bars[i]['date'], 'crosses': list(crosses),
                     'low': low, 'high': high, 'span': i - min(indices)}
        if times[0] <= times[1] + 1e-9 and times[1] <= times[2] + 1e-9 and high - low > 1e-9:
            triangles.append((i, formation))
        if (direction == 1 and formation['span'] <= 2 and high <= low * 1.005
                and all(current[k] - previous[k] > EPSILON for k in WINDOWS)
                and current[5] - current[20] > max(previous.values()) - min(previous.values()) + EPSILON):
            spiders.append((i, {**formation, 'spread': current[5] - current[20],
                                'body_pct': (bars[i]['close'] / bars[i]['open'] - 1) * 100,
                                'long_body': bars[i]['close'] >= bars[i]['open'] * 1.04}))

    pending = None
    if (PAIRS[0] in latest and PAIRS[1] in latest and PAIRS[2] not in latest
            and latest[PAIRS[0]][1] <= latest[PAIRS[1]][1] + 1e-9
            and len(bars) - 1 - latest[PAIRS[0]][0] < MAX_SPAN):
        pending = {'kind': 'support' if direction == 1 else 'resistance',
                   'crosses': [latest[pair][2] for pair in PAIRS[:2]]}
    return triangles, spiders, pending


def _track(bars, chart, direction, start, formation, replacement, interrupted):
    support = direction == 1
    low, high = formation['low'], formation['high']
    near, far = (high, low) if support else (low, high)
    zone = {**formation, 'kind': 'support' if support else 'resistance',
            'volume': _volume_at(bars, start, chart), 'status': 'active',
            'end_date': bars[start]['date'], 'touch_count': 0,
            'first_touch': None, 'last_touch': None, 'rebound': None, 'follow_up': None}
    if direction * (bars[start]['close'] - far) < 0:
        zone['status'] = 'invalid'
        return zone

    end = min(start + LIFETIME, len(bars) - 1, replacement)
    quiet = None
    for i in range(start + 1, end + 1):
        bar = bars[i]
        zone['end_date'] = bar['date']
        broken = direction * (bar['close'] - far) < 0
        from_outside = direction * (bars[i-1]['close'] - near) > 0
        if from_outside and bar['low'] <= high and bar['high'] >= low:
            recovered = direction * (bar['close'] - near) >= 0
            pierced = bar['low'] < low if support else bar['high'] > high
            state = ('broken' if broken else 'inside' if not recovered
                     else 'pierced_recovered' if pierced else 'recovered')
            touch = {'date': bar['date'], 'state': state, 'volume': _volume_at(bars, i, chart)}
            zone['touch_count'] += 1
            if zone['first_touch'] is None:
                zone['first_touch'] = touch
                zone['follow_up'] = _follow_up(bars, i, interrupted, direction=direction, boundary=far)
                if support and recovered and touch['volume']['state'] == 'contracted':
                    quiet = i
            else:
                zone['last_touch'] = touch
        if broken:
            zone['status'] = 'broken'
            break
        if (quiet is not None and quiet < i <= quiet + 3 and bar['close'] > bars[quiet]['high']):
            volume = _volume_at(bars, i, chart)
            if volume['state'] == 'expanded':
                zone['rebound'] = {'date': bar['date'], 'volume': volume}
                quiet = None
    else:
        if end == start + LIFETIME:
            zone['status'] = 'expired'
        elif end == replacement:
            zone['status'] = 'superseded'
        elif interrupted:
            zone['status'] = 'interrupted'
    return zone


def _unusable(bar, chart, sessions):
    period, basis = chart['period'], chart['price_basis']
    if (bar['date'] not in sessions or not _valid_bar(bar, period)
            or bar.get('complete') is False or bar.get('noon_provisional')
            or bar.get('price_basis', basis) != basis):
        return '报价、周期完整性或价格口径未核验'
    if period != 'D':
        closed, coverage = (('week_closed', 'weekly_quote_coverage_complete') if period == 'W'
                            else ('month_closed', 'monthly_quote_coverage_complete'))
        if bar.get(closed) is not True or bar.get(coverage) is not True:
            return '周月周期未收完或日报价覆盖不足'
    if chart['instrument']['kind'] == 'stock':
        if not _number(bar.get('volume')):
            return '个股缺少有效成交量'
        if bar.get('corporate_action_coverage_known') is not True:
            return '公司行动覆盖未知'
        if basis == 'none' and bar.get('corporate_action'):
            return '未复权公司行动打断可比价格'
        if basis == 'forward_event_affine' and bar.get('adjustment_anchor') != chart['as_of']:
            return '前复权报价锚点与观察日不符'
    return None


def _append_segment(result, bars, chart, *, interrupted):
    if len(bars) <= WINDOWS[-1]:
        return
    means = _means(bars)
    for direction in (1, -1):
        triangles, spiders, pending = _formations(bars, means, direction)
        if pending and not interrupted:
            result['pending'].append(pending)
        for i, (start, formation) in enumerate(triangles):
            if formation['confirmed_on'] < result['window_start']:
                continue
            replacement = triangles[i+1][0] if i+1 < len(triangles) else len(bars)
            result['zones'].append(_track(bars, chart, direction, start, formation, replacement, interrupted))
        for start, formation in spiders:
            if formation['confirmed_on'] >= result['window_start']:
                result['spiders'].append({**formation, 'volume': _volume_at(bars, start, chart),
                                          'follow_up': _follow_up(bars, start, interrupted)})


def chart_ma_zones(chart, calendar, *, expected_snapshot=None):
    """Project at most 250 confirmation bars plus 30 for crossing warm-up."""
    instrument = chart.get('instrument') or {}
    period, as_of, basis = (chart.get(key) for key in ('period', 'as_of', 'price_basis'))
    result = {'algorithm': VERSION, 'instrument_id': instrument.get('instrument_id'),
              'snapshot_id': chart.get('snapshot_id'), 'as_of': as_of, 'period': period,
              'price_basis': basis, 'state': 'unknown', 'reason': None, 'reference_date': None,
              'lookback': LOOKBACK, 'window_start': None, 'observed_bars': 0,
              'zones': [], 'spiders': [], 'pending': []}
    if (not result['instrument_id'] or instrument.get('kind') not in ('stock', 'index')
            or period not in ('D', 'W', 'M') or not _day(as_of) or not result['snapshot_id']
            or (expected_snapshot is not None and result['snapshot_id'] != expected_snapshot)):
        return {**result, 'reason': '标的、周期、观察日或已发布行情代际未能核验'}
    if basis not in ('none', 'forward_event_affine'):
        return {**result, 'reason': '图表价格口径未能核验'}
    distance = chart.get('trading_day_distance')
    if distance and (distance.get('state') != 'available' or distance.get('anchor_date') != as_of):
        return {**result, 'reason': '图表行情代际或交易日历锚点未核验'}
    adjustment = chart.get('adjustment') or {}
    if basis == 'forward_event_affine' and (
            instrument['kind'] != 'stock' or adjustment.get('usable') is not True
            or adjustment.get('anchor') != as_of):
        return {**result, 'reason': '前复权没有绑定当前观察日'}
    bars = (chart.get('bars') or [])[-(LOOKBACK + MAX_SPAN + WINDOWS[-1] + 1):]
    days = [row.get('date') for row in bars]
    if (any(not _day(day) or day > as_of for day in days) or days != sorted(set(days))
            or not calendar or list(calendar) != sorted(set(calendar)) or as_of not in calendar):
        return {**result, 'reason': '报价或交易日历存在缺失、重复、乱序或晚于观察日'}
    if not bars or bars[-1]['date'] != as_of:
        return {**result, 'reason': '观察日没有可核验报价，不回退至更早报价'}
    closed = {'W': 'week_closed', 'M': 'month_closed'}.get(period)
    forming = bars[-1] if closed and bars[-1].get(closed) is False else None
    if forming:
        bars = bars[:-1]
    bars = bars[-(LOOKBACK + MAX_SPAN + WINDOWS[-1]):]
    if not bars:
        return {**result, 'reason': '尚无已完成周期'}
    sessions = {day: i for i, day in enumerate(calendar)}
    result['window_start'] = bars[max(0, len(bars) - LOOKBACK)]['date']
    segment, reset = [], None
    for bar in bars:
        reason = _unusable(bar, chart, sessions)
        if reason or (segment and not _consecutive(segment[-1], bar, period, sessions)):
            _append_segment(result, segment, chart, interrupted=True)
            reset = reason or '报价存在周期缺口'
            segment = []
        if not reason:
            segment.append(bar)
    # Omitting an unfinished preview must not hide a whole missing period
    # or carry a raw price band through an action in the unfinished period.
    if forming and segment and (
            not _consecutive(segment[-1], forming, period, sessions)
            or (basis == 'none' and instrument['kind'] == 'stock' and forming.get('corporate_action'))):
        _append_segment(result, segment, chart, interrupted=True)
        segment, reset = [], '形成中周期与上个完整周期之间存在缺口或未复权公司行动'
    else:
        _append_segment(result, segment, chart, interrupted=False)
    result['zones'].sort(key=lambda row: row['confirmed_on'])
    result['observed_bars'] = len(segment)
    if segment:
        result['reference_date'] = segment[-1]['date']
    if len(segment) <= WINDOWS[-1]:
        result['reason'] = (f'{reset}，' if reset else '') + f'连续可比完整K线仅{len(segment)}根，至少需要21根'
    else:
        result['state'] = 'ready'
        if forming:
            result['reason'] = '本周期形成中，仅使用此前已完成周期'
    return result
