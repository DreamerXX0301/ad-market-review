"""Shape measurements from a complete daily selection quote."""
from math import isfinite


LABELS = {
    'intraday_high_close_gap_pct': '最高价到收盘回落（较前收，百分点）',
    'candle_body_range_pct': '日K实体占振幅（%）',
    'candle_upper_wick_range_pct': '日K上影线占振幅（%）',
    'candle_lower_wick_range_pct': '日K下影线占振幅（%）',
}
FIELDS = {name: {'type': 'number', 'operators': ['>', '>=', '<', '<=', '==', '!='],
                 'constant_only': True, 'selection_only': True, 'min': 0,
                 'step': 0.1, 'default': 2.5 if name == 'intraday_high_close_gap_pct' else 30}
          for name in LABELS}


def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value)


def evaluate(node, metrics):
    field = node['field']
    opening, high, low, close, volume = (metrics.get(key) for key in ('open', 'high', 'low', 'close', 'volume'))
    actual = None
    reason = '需要当日完整的正成交OHLC报价和有效振幅'
    if (all(finite(value) and value > 0 for value in (opening, high, low, close, volume))
            and low <= min(opening, close) <= max(opening, close) <= high):
        if field == 'intraday_high_close_gap_pct':
            high_change = metrics.get('intraday_high_change_pct')
            reason = '需要严格前一市场交易日的可比前收'
            if finite(high_change) and high_change > -100:
                # The verified high return supplies the previous-close scale
                # for both prices, without consulting a later chart close.
                actual = (high - close) / high * (100 + high_change)
        elif high > low:
            component = {'candle_body_range_pct': abs(close - opening),
                         'candle_upper_wick_range_pct': high - max(opening, close),
                         'candle_lower_wick_range_pct': min(opening, close) - low}
            actual = component[field] / (high - low) * 100
    value = node['value']
    result = None if actual is None else {
        '>': actual > value, '>=': actual >= value, '<': actual < value,
        '<=': actual <= value, '==': actual == value, '!=': actual != value,
    }[node['op']]
    return {**node, 'actual': actual, 'right_actual': value, 'result': result,
            'observed_date': metrics.get('observed_date'), 'reason': reason if result is None else None}
