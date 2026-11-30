"""Read-only priorities and observation levels from frozen selection evidence."""
from math import isfinite


VERSION = 'horizontal-zone-watch-v1'
PRIORITY_LIMIT = 3
BRANCHES = {
    'horizontal_resistance_rejection': ('rejection', '触压回落'),
    'horizontal_support_test': ('support', '缩量回踩'),
    'horizontal_resistance_breakout': ('breakout', '放量站上'),
}
TOUCH_FIELDS = {'horizontal_resistance_rejection', 'horizontal_support_test'}


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value)


def _price(value):
    # Synthetic zone edges can lie between ticks. Preserve the displayed
    # threshold so it does not imply a different strict comparison.
    whole, fraction = f'{value:.6f}'.split('.')
    return whole + '.' + fraction.rstrip('0').ljust(2, '0')


def _confirmed_leaves(check):
    # A price-zone leaf can pass while a companion volume or candle gate fails.
    # Only a fully matched path contributes an observation.
    if not isinstance(check, dict) or check.get('result') is not True:
        return
    field = check.get('field')
    if field in BRANCHES:
        yield check
    for child in check.get('checks', []):
        yield from _confirmed_leaves(child)


def has_touch_checks(check):
    return isinstance(check, dict) and (check.get('field') in TOUCH_FIELDS or any(
        has_touch_checks(child) for child in check.get('checks', [])))


def _observation(candidate, check, day):
    """Use signal-day facts already stored with this candidate, never new quotes."""
    if check.get('period') != 'D' or check.get('observed_date') != day:
        return None
    evidence = check.get('evidence') or {}
    zone = evidence.get('zone') or {}
    basis_day = zone.get('end_date')
    if not isinstance(basis_day, str) or basis_day >= day:
        return None
    lower, upper = zone.get('lower_price'), zone.get('upper_price')
    low, close = evidence.get('signal_low'), evidence.get('signal_close')
    previous = evidence.get('previous_close')
    quote = candidate.get('metrics') or {}
    opening, high = evidence.get('signal_open'), evidence.get('signal_high')
    if opening is None:
        opening = quote.get('open')
    if high is None:
        high = quote.get('high')
    values = (lower, upper, low, close, previous, opening, high)
    if (not all(_number(value) and value > 0 for value in values) or lower > upper
            or not low <= min(opening, close) <= max(opening, close) <= high or high == low):
        return None
    volume_ratio = quote.get('volume_ratio')
    if not _number(volume_ratio) or volume_ratio <= 0:
        return None
    instrument_id = candidate['instrument_id']
    key, _ = BRANCHES[check['field']]
    lower_label, upper_label = _price(lower), _price(upper)
    band = f'{lower_label}–{upper_label} 元'

    if key == 'rejection':
        gap = (high - close) / previous * 100
        distance = (lower - close) / lower
        change = (close - previous) / previous
        priority = (change < 0, distance, gap, instrument_id)
        touched = '实际触区' if high >= lower and low <= upper else '容差内接近'
        reason = f'{touched}，最高 {high:.2f} 元，收 {close:.2f} 元，较最高回落 {gap:.1f} 个百分点。'
        observe = f'先看收盘能否收复压力区 {band}。'
        confirm = f'完整收盘高于 {upper_label} 元，期间未跌破信号日低点。'
        invalidate = f'后续完整收盘跌破信号日低点 {_price(low)} 元。'
    elif key == 'support':
        wick = (min(opening, close) - low) / (high - low)
        priority = (not lower <= low <= upper, -wick, volume_ratio, instrument_id)
        touched = '探到区内' if lower <= low <= upper else '下刺后收回' if low < lower else '容差内接近'
        reason = f'{touched}，最低 {low:.2f} 元，收 {close:.2f} 元，量比 {volume_ratio:.2f}，下影占振幅 {wick:.0%}。'
        observe = f'观察支撑区 {band} 能否守住。'
        confirm = f'后续收盘保持在 {lower_label} 元或上方，到观察日收在 {upper_label} 元或上方。'
        invalidate = f'后续完整收盘跌破 {lower_label} 元。'
    else:
        wick = (high - max(opening, close)) / (high - low)
        distance = (close - upper) / upper
        priority = (distance, -volume_ratio, wick, instrument_id)
        reason = f'收 {close:.2f} 元，高于原压力上沿 {distance:.1%}，量比 {volume_ratio:.2f}。'
        observe = f'观察是否回踩原压力区 {band}，两侧容许 0.5%。'
        confirm = f'出现回踩，期间收盘守住 {lower_label} 元，至观察日收在 {upper_label} 元或上方。'
        invalidate = f'后续完整收盘跌破 {lower_label} 元。'

    return key, priority, {
        'instrument_id': instrument_id, 'reason': reason, 'observe': observe,
        'confirm': confirm, 'invalidate': invalidate,
        'zone': {'lower_price': lower, 'upper_price': upper, 'basis_date': basis_day},
    }


def project(items, day):
    groups = {key: {} for key, _ in BRANCHES.values()}
    volume_ratios = {}
    for item in items:
        if item.get('decision') != 'matched':
            continue
        for check in _confirmed_leaves(item.get('checks')):
            observation = _observation(item, check, day)
            if observation:
                key, rank_key, value = observation
                old = groups[key].get(item['instrument_id'])
                if old is None or rank_key < old[0]:
                    groups[key][item['instrument_id']] = rank_key, value
                    volume_ratios[item['instrument_id']] = item['metrics']['volume_ratio']
    branches = []
    for key, label in BRANCHES.values():
        ranked = sorted(groups[key].values(), key=lambda item: item[0])
        ratios = [volume_ratios[symbol] for symbol in groups[key]]
        if key == 'support' and any(ratio >= 1 for ratio in ratios):
            label = '支撑回踩'
        elif key == 'breakout' and any(ratio <= 1 for ratio in ratios):
            label = '收盘站上'
        branches.append({'key': key, 'label': label,
                         'items': [{**item, 'rank': index} for index, (_, item) in enumerate(ranked, 1)]})
    return {'version': VERSION, 'business_date': day, 'priority_limit': PRIORITY_LIMIT,
            'ranking_validation': 'unverified', 'branches': branches}


def tracking_notes(instrument_id, checks, metrics, day):
    candidate = {'instrument_id': instrument_id, 'checks': checks,
                 'metrics': metrics, 'decision': 'matched'}
    return [{**branch['items'][0], 'key': branch['key'], 'label': branch['label']}
            for branch in project([candidate], day)['branches'] if branch['items']]
