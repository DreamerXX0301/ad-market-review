"""Causal daily price-zone decisions for an individual stock tracking round."""
from bisect import bisect_left, bisect_right
from collections import defaultdict
from decimal import Decimal

from app.analytics.support_resistance import VERSION as LEVEL_ALGORITHM, _number, _valid_bar, local_levels
from app.domain.strategy_prices import project_reference_price

VERSION = 'tracking-level-prune-v1'
LOOKBACK = 120
DEFAULTS = {
    'breakdown_pct': 3,
    'breakdown_consecutive_closes': 2,
    'breakdown_min_depth_pct': 1,
    'support_min_touches': 2,
    'oscillation_window': 15,
    'oscillation_touches': 3,
    'touch_tolerance_pct': 0.5,
}
RANGES = {
    'breakdown_pct': (0.1, 30, False),
    'breakdown_consecutive_closes': (0, 20, True),
    'breakdown_min_depth_pct': (0, 30, False),
    'support_min_touches': (1, 20, True),
    'oscillation_window': (1, 120, True),
    'oscillation_touches': (1, 60, True),
    'touch_tolerance_pct': (0, 10, False),
}


def normalize(value):
    if not isinstance(value, dict) or value.keys() - DEFAULTS.keys():
        raise ValueError('level_prune必须为对象，仅支持破位观察与压力反复参数')
    result = DEFAULTS | value
    for key, (minimum, maximum, whole) in RANGES.items():
        field = result[key]
        if (type(field) not in ((int,) if whole else (float, int))
                or not minimum <= field <= maximum):
            raise ValueError(f'level_prune.{key}须为{minimum}至{maximum}的' + ('整数' if whole else '百分数'))
    if result['oscillation_touches'] > (result['oscillation_window'] + 1) // 2:
        raise ValueError('触压次数超过所设窗口可容纳的独立回落次数')
    return result


def _valid(row):
    return (row is not None and _valid_bar(row, 'D') and _number(row.get('volume'))
            and row.get('noon_provisional') is not True and row.get('complete') is not False)


class Quotes:
    def __init__(self, rows, calendar, *, action_dates=None):
        self.calendar = calendar
        self.positions = {day: index for index, day in enumerate(calendar)}
        self.rows = defaultdict(list)
        for row in rows:
            if row.get('date') in self.positions:
                self.rows[row['date']].append(row)
        self.dates = sorted(self.rows)
        self.action_dates = action_dates

    def quote(self, day):
        found = self.rows.get(day)
        return found[0] if found and len(found) == 1 and _valid(found[0]) else None

    def raw_comparable(self, start, day):
        if self.action_dates is None:
            return False
        index = bisect_right(self.action_dates, start)
        return index == len(self.action_dates) or self.action_dates[index] > day

    def zones(self, previous, *, basis, support_min_touches=1):
        reference = self.quote(previous)
        if reference is None:
            return {}, '严格前一市场交易日缺少唯一有效日K'
        end = bisect_right(self.dates, previous)
        history = []
        for day in self.dates[max(0, end - LOOKBACK):end]:
            row = self.quote(day)
            if basis == 'none':
                source = self.rows[day]
                if any(item.get('corporate_action_coverage_known') is not True for item in source):
                    history.clear()
                    continue
                if row and row.get('corporate_action'):
                    history.clear()
                if not self.raw_comparable(day, previous):
                    continue
            if row:
                history.append(row)
        levels = local_levels({'period': 'D', 'as_of': previous, 'bars': history,
                               'price_basis': basis, 'instrument_kind': 'stock',
                               'reference_quote': reference}, self.calendar,
                              include_resistance_containing_close=True, support_min_touches=support_min_touches)
        zones = {}
        for item in levels['items']:
            kind = item['line_type']
            if kind in zones:
                continue
            anchors = item['evidence']
            zones[kind] = {
                'lower': anchors[0]['price'], 'upper': anchors[-1]['price'],
                'basis': basis, 'anchor_date': previous, 'reference_close': reference['close'],
                'confirmed_on': item['confirmed_on'], 'algorithm': LEVEL_ALGORITHM,
                'pivots': anchors,
            }
        return zones, levels['reason']

    def window(self, entry, day, length):
        start, end = bisect_right(self.dates, entry), bisect_right(self.dates, day)
        selected = []
        for index in range(end - 1, start - 1, -1):
            date = self.dates[index]
            candidates = self.rows[date]
            if len(candidates) == 1 and candidates[0].get('volume') == 0:
                continue
            row = self.quote(date)
            if row is None:
                return []
            selected.append(row)
            if len(selected) == length:
                break
        return list(reversed(selected))


def _project(zone, quotes, day, context):
    if context is None:
        current = quotes.quote(day)
        if (not current or current.get('corporate_action_coverage_known') is not True
                or (zone['anchor_date'] < day and current.get('corporate_action'))
                or not quotes.raw_comparable(zone['anchor_date'], day)):
            return None, '跨日原价的公司行动覆盖未知或发生除权，冻结区间待核验'
        return {'lower': zone['lower'], 'upper': zone['upper']}, None
    lower, proof = project_reference_price(zone['lower'], zone['anchor_date'], context)
    upper, upper_proof = project_reference_price(zone['upper'], zone['anchor_date'], context)
    if lower is None or upper is None:
        return None, proof['reason'] or upper_proof['reason']
    return {'lower': lower, 'upper': upper}, None


def _pressure(entry, day, zone, quotes, context, policy, evidence):
    bounds, reason = _project(zone, quotes, day, context)
    if reason:
        return False, reason
    window = quotes.window(entry, day, policy['oscillation_window'])
    if len(window) < policy['oscillation_window']:
        return False, '入池后可核验的有效日K不足以覆盖压力窗口'
    if context is None and (not quotes.raw_comparable(window[0]['date'], day)
                            or any(row.get('corporate_action_coverage_known') is not True
                                   or (row is not window[0] and row.get('corporate_action'))
                                   for row in window)):
        return False, '压力窗口跨除权或公司行动覆盖未知'
    tolerance = Decimal(str(policy['touch_tolerance_pct'])) / 100
    touch_floor = Decimal(str(bounds['lower'])) * (1 - tolerance)
    breakout_floor = Decimal(str(bounds['upper'])) * (1 + tolerance)
    touches, breakouts = [], []
    previous_rejection = False
    for row in window:
        close = Decimal(str(row['close']))
        if close > breakout_floor:
            breakouts.append(row['date'])
        rejection = Decimal(str(row['high'])) >= touch_floor and row['close'] < bounds['upper']
        if rejection:
            if not previous_rejection:
                touches.append([])
            touches[-1].append(row['date'])
        previous_rejection = rejection
    evidence['resistance'] = {
        'zone': zone, 'bounds_at_review': bounds, 'touches': touches, 'breakouts': breakouts,
        'window': [{key: row[key] for key in ('date', 'high', 'close')} for row in window],
    }
    return len(touches) >= policy['oscillation_touches'] and not breakouts, None


def _support(state, zone, quote, quotes, context, policy, evidence):
    pending = state.pop('pending', None)
    count = policy['breakdown_consecutive_closes']
    depth = policy['breakdown_min_depth_pct']
    touches = policy['support_min_touches']
    day, close = quote['date'], quote['close']
    if pending:
        days = [breach['date'] for breach in pending['breaches']]
        index = quotes.positions[day]
        # Old pending state may already span a gap. Only carry the exact
        # consecutive suffix that ends on the preceding market session.
        if (not count or pending.get('min_depth_pct', 0) != depth
                or pending.get('support_min_touches', 1) != touches
                or not days or days != list(quotes.calendar[max(0, index - len(days)):index])
                or quotes.quote(days[-1]) is None):
            pending = None
        else:
            zone = pending['zone']
    if zone is None:
        return None, None
    bounds, reason = _project(zone, quotes, day, context)
    if reason:
        return None, reason
    proof = evidence['support'] = {'zone': zone, 'bounds_at_review': bounds}
    if close >= bounds['lower']:
        return None, None
    lower, observed = Decimal(str(bounds['lower'])), Decimal(str(close))
    deep_enough = bool(count) and observed <= lower * (1 - Decimal(str(depth)) / 100)
    breaches = [*(pending['breaches'] if pending else []), quote] if deep_enough else []
    proof['breaches'] = breaches
    percentage = observed < lower * (1 - Decimal(str(policy['breakdown_pct'])) / 100)
    consecutive = deep_enough and len(breaches) >= count
    if percentage or consecutive:
        return {'kind': 'level_watch', 'zone': zone, 'trigger_date': day, 'trigger_close': close,
                'trigger_bounds': bounds, 'trigger_methods': [
                    name for name, passed in (('percentage', percentage), ('consecutive', consecutive)) if passed],
                'breaches': breaches}, None
    if breaches:
        state['pending'] = {'zone': zone, 'breaches': breaches,
                            'min_depth_pct': depth, 'support_min_touches': touches}
    return None, None


def evaluate(state, policy, entry, day, quotes, *, prior_quotes=None, context=None):
    """Return a state, at most one transition, and the dated decision evidence."""
    if day <= entry or day <= state.get('last_evaluated_date', ''):
        return state, None, None
    state = {**state, 'last_evaluated_date': day}
    watch = state.get('watch')
    index = quotes.positions.get(day, 0)
    previous = quotes.calendar[index - 1] if index else None
    basis = 'none' if context is None else context['price_basis']
    evidence = {'contract': VERSION, 'algorithm': LEVEL_ALGORITHM, 'observation_date': day,
                'previous_market_date': previous, 'price_basis': basis, 'policy': policy,
                'unknown_reasons': {}}

    def finish(event=None):
        reasons = evidence['unknown_reasons']
        if watch or state.get('watch'):
            state['last_silent_date'] = day
        if reasons:
            state.update(last_unknown_date=day, last_unknown_reason='；'.join(dict.fromkeys(reasons.values())))
        return state, event, evidence

    if context is not None and basis != 'forward_event_affine':
        state.pop('pending', None)
        evidence['unknown_reasons']['prices'] = context['adjustment'].get('reason') or '本轮前复权报价不可用'
        return finish()
    current = quotes.quote(day)
    if current is None:
        state.pop('pending', None)
        evidence['unknown_reasons']['prices'] = '观察日停牌或缺少唯一有效日K'
        return finish()
    quote = evidence['quote'] = {key: current[key] for key in ('date', 'high', 'close')}
    if watch:
        evidence['watch'] = watch
    if watch and watch['kind'] == 'level_watch':
        bounds, reason = _project(watch['zone'], quotes, day, context)
        if reason:
            evidence['unknown_reasons']['support'] = reason
            return finish()
        evidence['bounds_at_review'] = bounds
        if quote['close'] >= bounds['lower']:
            state.pop('watch')
            return finish('level_recovered')
        return finish()

    min_touches = policy['support_min_touches']
    zones, zone_reason = ((prior_quotes or quotes).zones(previous, basis=basis, support_min_touches=min_touches)
                          if previous else ({}, '缺少前一市场交易日'))
    support = zones.get('support')
    broken, reason = _support(state, support, quote, quotes, context, policy, evidence)
    if reason:
        evidence['unknown_reasons']['support'] = reason
    elif 'support' not in evidence:
        missing = f'前收下方没有至少含{min_touches}个已确认拐点的支撑区'
        evidence['unknown_reasons']['support'] = (missing + '；' + zone_reason) if zone_reason else missing
    if broken:
        state['watch'] = evidence['watch'] = broken
        if watch:
            evidence['previous_watch'] = watch
        return finish('resistance_watch_to_level_watch' if watch else 'level_watch_started')

    if watch:
        bounds, reason = _project(watch['zone'], quotes, day, context)
        if reason:
            evidence['unknown_reasons']['resistance'] = reason
            return finish()
        evidence['bounds_at_review'] = bounds
        tolerance = Decimal(str(policy['touch_tolerance_pct'])) / 100
        if Decimal(str(quote['close'])) > Decimal(str(bounds['upper'])) * (1 + tolerance):
            state.pop('watch')
            state.pop('pending', None)
            return finish('resistance_recovered')
        return finish()

    resistance = zones.get('resistance')
    if resistance is None:
        evidence['unknown_reasons']['resistance'] = zone_reason or '前收上方或所在区间没有合格的已确认压力区'
        return finish()
    stalled, reason = _pressure(entry, day, resistance, quotes, context, policy, evidence)
    if reason:
        evidence['unknown_reasons']['resistance'] = reason
    if stalled:
        pressure = evidence['resistance']
        state['watch'] = evidence['watch'] = {
            'kind': 'resistance_watch', 'zone': resistance, 'trigger_date': day, 'trigger_close': quote['close'],
            'trigger_bounds': pressure['bounds_at_review'], 'touches': pressure['touches'],
        }
        return finish('resistance_watch_started')
    return finish()
