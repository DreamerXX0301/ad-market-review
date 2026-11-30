from datetime import date, timedelta

import pytest

from app.analytics import strategy_trendlines as trend


@pytest.mark.parametrize('period', ['D', 'W', 'M'])
def test_support_retest_uses_preexisting_line_and_rejects_missing_signal(period):
    begin = date(2022, 1, 3)
    all_days = [begin+timedelta(days=i) for i in range(900)]
    calendar = [day.isoformat() for day in all_days if day.weekday() < 5]
    fields = {period: {'trendline_pullback'}}
    observation = calendar[-4]
    windows = trend.windows_for(calendar, observation, fields)
    groups = windows[period]
    lows = [14]*8 + [12, 11, 10, 12, 13, 14, 13, 12, 14, 15, 16, 17, 14.0]
    groups = groups[-len(lows):]
    rows = [{'date':day, 'low':low, 'high':18, 'open':17, 'close':17,
             'volume':100, 'corporate_action':False, 'corporate_action_coverage_known':True}
            for (_, days, _),low in zip(groups,lows) for day in days]
    signal_day = groups[-1][1][-1]
    node = {'field':'trendline_pullback','op':'matches','value':0.5}
    state = trend.summaries(rows, windows, fields)[period]
    check = trend.evaluate(node, {'trendline_state':state})
    assert check['result'] is True
    assert check['observed_date'] == signal_day
    assert check['evidence']['line']['confirmed_on'] < signal_day
    assert check['evidence']['line']['projected_price'] == pytest.approx(14)
    future = dict(rows[-1], date=calendar[-1], low=2)
    assert trend.summaries([*rows,future], windows, fields)[period] == state
    missing = trend.summaries(rows[:-1], windows, fields)[period]
    assert trend.evaluate(node, {'trendline_state':missing})['result'] is None


def test_horizontal_setup_uses_only_prior_confirmed_zones():
    from app.domain import conditions, sector_conditions

    start = date(2026, 1, 5)
    calendar = [(start + timedelta(days=i)).isoformat() for i in range(50)
                if (start + timedelta(days=i)).weekday() < 5]
    day = calendar[17]
    levels = [(10.2, 11.8)] * 18
    for index in (3, 8):
        levels[index] = (10, 11.8)
    for index in (5, 12):
        levels[index] = (10.2, 12)
    support = 'horizontal_support_close_near'
    breakout = 'horizontal_resistance_breakout'
    requested = {'D': {support, breakout}}
    windows = trend.windows_for(calendar, day, requested)
    rows = [{'date': date_, 'open': 11, 'close': 11, 'low': low, 'high': high, 'volume': 100,
             'corporate_action': False, 'corporate_action_coverage_known': True}
            for date_, (low, high) in zip(calendar, levels)]

    def evaluate(field, close, *, delete_signal=False, method='stock'):
        node = {'field': field, 'op': 'matches', 'value': .5, 'period': 'D'}
        values = [*rows[:-1], {**rows[-1], 'close': close, 'low': min(close, 10.2), 'high': max(close, 11.8)}]
        if delete_signal:
            values.pop()
        state = trend.summaries(values, windows, requested)['D']
        if method == 'sector':
            node = sector_conditions.validate(node, 'D')
            return sector_conditions.evaluate(node, {'D': {'trendline_state': state}})
        node = conditions.validate(node)
        return conditions.evaluate(node, {'trendline_state': state, 'indicator_period': 'D'})

    support_hit = evaluate(support, 10.03)
    assert support_hit['result'] is True
    assert support_hit['evidence']['zone']['end_date'] == calendar[16]
    assert support_hit['evidence']['zone']['touches'] == 2
    assert support_hit['evidence']['version'] == trend.HORIZONTAL_VERSION
    assert evaluate(support, 9.95)['result'] is False
    assert evaluate(breakout, 12.05)['result'] is False
    assert evaluate(breakout, 12.08, method='sector')['result'] is True
    assert evaluate(breakout, 12.08, delete_signal=True)['result'] is None


def test_horizontal_contact_checks_directional_extreme_and_close_against_prior_zone():
    start = date(2026, 1, 5)
    days = [start + timedelta(days=i) for i in range(30)]
    calendar = [day.isoformat() for day in days if day.weekday() < 5]
    rejection = 'horizontal_resistance_rejection'
    support = 'horizontal_support_test'
    requested = {'D': {rejection, support}}
    signal_day = calendar[17]
    windows = trend.windows_for(calendar, signal_day, requested)
    rows = [{'date': day, 'open': 11, 'close': 11, 'volume': 100,
             'low': 10 if index in (3, 8) else 10.2,
             'high': 12 if index in (5, 12) else 11.8,
             'corporate_action': False, 'corporate_action_coverage_known': True}
            for index, day in enumerate(calendar[:17])]

    def evaluate(field, *, high, low, open_, close, extra_rows=()):
        signal = {**rows[-1], 'date': signal_day, 'open': open_, 'high': high, 'low': low, 'close': close}
        state = trend.summaries([*rows, signal, *extra_rows], windows, requested)['D']
        node = {'field': field, 'op': 'matches', 'value': 0.5, 'period': 'D'}
        return trend.evaluate(node, {'trendline_state': state})

    rejection_bar = {'open_': 11.2, 'high': 12.02, 'low': 11.0, 'close': 11.7}
    matched = evaluate(rejection, **rejection_bar)
    assert matched['result'] is True
    evidence = matched['evidence']
    assert evidence['version'] == trend.HORIZONTAL_TOUCH_VERSION
    assert [evidence[k] for k in ('previous_close', 'signal_open', 'signal_high', 'signal_low', 'signal_close')] == [
        11, 11.2, 12.02, 11.0, 11.7]
    assert evidence['zone']['anchor_dates'] == [calendar[5], calendar[12]]
    assert evidence['zone']['confirmed_on'] == calendar[14]
    assert evidence['zone']['end_date'] == calendar[16]
    assert evaluate(rejection, **{**rejection_bar, 'high': 11.94})['result'] is True
    assert evaluate(rejection, **{**rejection_bar, 'high': 11.92})['result'] is False
    assert evaluate(rejection, **{**rejection_bar, 'high': 12.1, 'close': 12.1})['result'] is False
    assert evaluate(rejection, **rejection_bar, extra_rows=[{**rows[-1], 'date': calendar[18], 'high': 40}]) == matched

    support_bar = {'open_': 10.20, 'high': 10.30, 'low': 10, 'close': 10.15}
    matched = evaluate(support, **support_bar)
    assert matched['result'] is True
    assert matched['evidence']['zone']['anchor_dates'] == [calendar[3], calendar[8]]
    assert evaluate(support, **{**support_bar, 'low': 10.04})['result'] is True
    assert evaluate(support, **{**support_bar, 'low': 10.07})['result'] is False
    assert evaluate(support, **{**support_bar, 'low': 9.93})['result'] is False
    assert evaluate(support, **{**support_bar, 'close': 10.00})['result'] is False

    missing = trend.summaries(rows, windows, requested)['D']
    check = trend.evaluate({'field': support, 'op': 'matches', 'value': 0.5}, {'trendline_state': missing})
    assert check['result'] is None
    assert check['reason']
