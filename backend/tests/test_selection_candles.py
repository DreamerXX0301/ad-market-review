from app.domain import conditions, sector_conditions
from app.services.strategy_periods import compile_metric_plan


def test_shape_uses_daily_quote_for_a_weekly_strategy():
    definition = conditions.validate({'all': [
        {'field': 'intraday_high_close_gap_pct', 'op': '>=', 'value': 9.9},
        {'field': 'candle_upper_wick_range_pct', 'op': '>=', 'value': 80, 'period': 'D'},
        {'field': 'close_above_ma5', 'op': '==', 'value': True, 'period': 'W'},
    ]})
    assert compile_metric_plan(definition, 'W').periods == ('D', 'W')
    daily = {'open': 14.17, 'high': 15.32, 'low': 13.90, 'close': 13.90,
             'volume': 100, 'intraday_high_change_pct': (15.32 / 14.30 - 1) * 100,
             'observed_date': '2026-11-16'}
    checks = conditions.evaluate(definition, {'indicator_period': 'W', 'close': 33,
        '_period_metrics': {'W': {'close_above_ma5': True}, 'D': daily}})
    assert checks['result'] is True
    assert round(checks['checks'][0]['actual'], 2) == 9.93
    assert checks['checks'][1]['observed_date'] == '2026-11-16'


def test_invalid_daily_shape_stays_unknown_and_is_stock_only():
    leaf = {'field': 'candle_body_range_pct', 'op': '<=', 'value': 40}
    quote = {'open': 10, 'high': 10, 'low': 10, 'close': 10, 'volume': 100}
    assert conditions.evaluate(conditions.validate(leaf), quote)['result'] is None
    assert conditions.evaluate(conditions.validate(leaf), {**quote, 'high': 11, 'volume': 0})['result'] is None
    assert 'horizontal_support_test' not in sector_conditions.FIELDS
    assert leaf['field'] not in sector_conditions.FIELDS
