from datetime import date, timedelta

import pytest

from app.analytics.adjustments import continuous_prices
from app.analytics.chart_trendlines import automatic_trendlines
from app.analytics.market import period_chart_bars
from app.services.chart_transport import chart_payload


def build(period='D', kind='stock'):
    start = date(2025, 1, 6)
    if period == 'M':
        days = [date(2025, month, 3).isoformat() for month in range(1, 13)]
    else:
        days = [(start + timedelta(days=i * (7 if period == 'W' else 1))).isoformat() for i in range(12)]
    lows = [12, 11, 10, 12, 13, 14, 13, 12, 14, 15, 16, 17]
    highs = [19, 20, 21, 23, 21, 19, 18, 19, 21, 19, 18, 18]
    bars = [{'date': day, 'open': (low+high)/2, 'close': (low+high)/2, 'low': low, 'high': high,
             'volume': 100, 'complete': True, 'corporate_action_coverage_known': True}
            for day, low, high in zip(days, lows, highs)]
    chart = {'instrument': {'instrument_id': 'test', 'kind': kind}, 'snapshot_id': 'test-market',
             'price_basis': 'none', 'period': period, 'as_of': days[-1], 'bars': bars}
    return chart, days


@pytest.mark.parametrize('period', ['D', 'W', 'M'])
@pytest.mark.parametrize('kind', ['stock', 'index'])
def test_confirmed_support_and_resistance_project_to_existing_period_bar(period, kind):
    chart, days = build(period, kind)
    value = automatic_trendlines(chart, days, expected_snapshot='test-market')
    support, resistance = value['items']
    assert (value['reference_date'], value['reference_price']) == (days[-1], 17.5)
    assert (value['window_start'], value['observed_bars']) == (days[0], 12)
    assert (value['as_of'], value['price_basis'], value['period']) == (days[-1], 'none', period)
    assert (support['line_type'], support['start_date'], support['end_date'], support['confirmed_on']) == (
        'support', days[2], days[-1], days[9])
    assert [p['date'] for p in support['anchors']] == [days[2], days[7]]
    assert support['end_price'] == pytest.approx(13.6)
    assert support['slope_per_bar'] == pytest.approx((12 - 10) / 5)
    assert resistance['slope_per_bar'] == pytest.approx((21 - 23) / 5)
    assert resistance['line_type'] == 'resistance'
    assert resistance['confirmed_on'] == days[10] and resistance['end_price'] == pytest.approx(19.8)
    assert chart_payload({**chart, 'automatic_trendlines': value}, 'columns-v1')['automatic_trendlines'] == value


def test_history_has_no_future_confirmation_and_intervening_gap_does_not_bridge():
    chart, days = build()
    chart['bars'] = chart['bars'][:9]
    chart['as_of'] = days[8]
    assert not automatic_trendlines(chart, days)['items']
    chart, days = build()
    del chart['bars'][5]
    assert not automatic_trendlines(chart, days)['items']


@pytest.mark.parametrize(('period', 'closed_key'), [('W', 'week_closed'), ('M', 'month_closed')])
def test_forming_period_is_not_confirmation_or_extension(period, closed_key):
    chart, days = build(period)
    chart['bars'][-1].update(complete=False, **{closed_key: False})
    result = automatic_trendlines(chart, days)
    items = result['items']
    assert (result['reference_date'], result['reference_price']) == (days[-2], 17)
    assert len(items) == 2
    assert all(item['end_date'] == days[-2] for item in items)
    chart['bars'][-1][closed_key] = True
    assert not automatic_trendlines(chart, days)['items']


def test_unadjusted_actions_unknown_coverage_and_broken_wick_exclude_lines():
    chart, days = build()
    chart['bars'][6]['corporate_action'] = True
    assert not automatic_trendlines(chart, days)['items']
    chart['bars'][6].update(corporate_action=False, corporate_action_coverage_known=False)
    assert not automatic_trendlines(chart, days)['items']
    chart, days = build()
    chart['bars'][-1]['low'] = 12
    assert [item['line_type'] for item in automatic_trendlines(chart, days)['items']] == ['resistance']


def test_forward_basis_binding():
    chart, days = build()
    chart.update(price_basis='forward_event_affine', requested_price_basis='forward',
                 adjustment={'usable': True, 'anchor': days[-2]})
    assert not automatic_trendlines(chart, days)['items']
    chart['adjustment']['anchor'] = days[-1]
    assert automatic_trendlines(chart, days)['items']
    assert not automatic_trendlines(chart, days, expected_snapshot='another')['items']


def test_forward_fallback_uses_actual_raw_chart_and_keeps_action_boundary():
    chart, days = build()
    original = automatic_trendlines(chart, days)
    assert original['items']
    chart.update(requested_price_basis='forward', adjustment={'usable': False})
    assert automatic_trendlines(chart, days) == original
    chart['bars'][6]['corporate_action_coverage_known'] = False
    assert not automatic_trendlines(chart, days)['items']


@pytest.mark.parametrize(('close', 'state'), [(18, 'wick_cross'), (20, 'close_cross')])
def test_cross_records_the_preexisting_line_on_event_bar(close, state):
    chart, days = build()
    chart['bars'][-1].update(high=21, close=close)
    result = automatic_trendlines(chart, days)
    event = result['events'][0]
    assert (event['line_type'], event['date'], event['state']) == ('resistance', days[-1], state)
    assert event['price'] == pytest.approx(19.8)
    assert event['line']['end_date'] == days[-1]
    assert event['line']['confirmed_on'] == days[-2]
    assert all(line['line_type'] != 'resistance' for line in result['items'])
    if state == 'close_cross':
        following = (date.fromisoformat(days[-1]) + timedelta(days=1)).isoformat()
        chart['bars'].append(dict(chart['bars'][-1], date=following))
        chart['as_of'] = following
        confirmation = automatic_trendlines(chart, [*days, following])['events'][0]
        assert (confirmation['state'], confirmation['confirmed_on']) == ('confirmed_cross', following)


def test_horizontal_zone_requires_repeated_confirmed_pivots():
    chart, days = build()
    chart['bars'][7]['low'] = 10.1
    result = automatic_trendlines(chart, days)
    zone = next(zone for zone in result['zones'] if zone['line_type'] == 'support')
    assert zone == {'line_type': 'support', 'lower_price': 10, 'upper_price': 10.1,
                    'start_date': days[2], 'end_date': days[-1], 'touches': 2,
                    'anchor_dates': [days[2], days[7]], 'confirmed_on': days[9]}
    assert not result['near_items']  # Same lines should not repeat as nearby references.


@pytest.mark.parametrize('period', ['D', 'W', 'M'])
def test_missing_observation_is_not_an_older_current_reference(period):
    chart, days = build(period)
    chart['bars'] = chart['bars'][:-1]
    result = automatic_trendlines(chart, days)
    assert '观察日缺少' in result['reason']
    assert not any(result[key] for key in ('items', 'near_items', 'zones', 'events'))


@pytest.mark.parametrize('damage', [
    {'volume': 0}, {'complete': False}, {'noon_provisional': True}, {'intraday_provisional': True},
    {'instrument_id': 'other'}, {'snapshot_id': 'old'}, {'price_basis': 'forward_event_affine'},
    {'adjustment_anchor': '2025-01-07'},
])
def test_incomparable_or_provisional_tail_clears_all_references(damage):
    chart, days = build()
    chart['bars'][-1].update(damage)
    value = automatic_trendlines(chart, days)
    assert value['reason'] and not value.get('reference_date')
    assert not any(value[key] for key in ('items', 'near_items', 'zones', 'events'))


@pytest.mark.parametrize(('period', 'closed', 'coverage'), [
    ('W', 'week_closed', 'weekly_quote_coverage_complete'),
    ('M', 'month_closed', 'monthly_quote_coverage_complete'),
])
def test_forming_tail_does_not_mask_gap_or_unadjusted_action(period, closed, coverage):
    chart, days = build(period)
    tail = chart['bars'][-1]
    tail.update(complete=False, **{closed: False, coverage: False})
    assert not automatic_trendlines(chart, days)['items']
    tail[coverage] = None
    assert not automatic_trendlines(chart, days)['items']
    tail.update(corporate_action=True, **{coverage: True})
    assert '公司行动' in automatic_trendlines(chart, days)['reason']
    tail['corporate_action'] = False
    del chart['bars'][-2]
    assert '报价不连续' in automatic_trendlines(chart, days)['reason']


def test_forward_anchor_and_events_cannot_use_future_or_mixed_prices():
    chart, days = build()
    chart.update(price_basis='forward_event_affine', adjustment={'usable': True, 'anchor': days[-1]})
    for bar in chart['bars']:
        bar.update(price_basis='forward_event_affine', adjustment_anchor=days[-1])
    assert automatic_trendlines(chart, days)['items']
    chart['bars'][-1]['corporate_action_coverage_known'] = False
    assert not automatic_trendlines(chart, days)['items']
    chart['bars'][-1]['corporate_action_coverage_known'] = True
    chart['adjustment']['events'] = [{'date': '2025-02-01'}]
    assert not automatic_trendlines(chart, days)['items']
    chart['adjustment']['events'] = [{'date': days[5]}]
    chart['bars'][6]['adjustment_anchor'] = days[7]
    assert not automatic_trendlines(chart, days)['items']


@pytest.mark.parametrize('period', ['D', 'W', 'M'])
def test_chart_recurrence_and_adjustment_use_one_basis_through_the_cutoff(period):
    # Before the dividend, raw prices are one unit higher. After the actual
    # affine transform and period aggregation, the two known slopes must match.
    chart, _ = build(period)
    start = date(2025, 1, 1 if period == 'M' else 6)
    daily, calendar = [], []
    action_day = None
    for offset in range(380):
        day = start + timedelta(days=offset)
        if day.weekday() >= 5:
            continue
        calendar.append(day.isoformat())
        index = {'D': len(daily), 'W': offset // 7,
                 'M': (day.year - start.year) * 12 + day.month - start.month}[period]
        if index >= 12:
            break
        if index == 6 and not action_day:
            action_day = day.isoformat()
        template = chart['bars'][index]
        prices = {k: template[k] + (1 if index < 6 else 0) for k in ('open', 'high', 'low', 'close')}
        daily.append(dict(prices, date=day.isoformat(), volume=100, amount=1500,
                          corporate_action=day.isoformat() == action_day, corporate_action_coverage_known=True))
    as_of = daily[-1]['date']
    action = {'date': action_day, 'dividend_per_share': 1, 'per_share_bonus': 0,
              'allotment_ratio': 0, 'allotment_price': 0}
    future = dict(daily[-1], date=calendar[-1], high=9999, close=9999)
    forward, adjustment = continuous_prices([*daily, future], [action, dict(action, date=calendar[-1])],
                                             as_of, calendar)
    assert adjustment['future_excluded'] == [calendar[-1]]
    _, raw_bars, _ = period_chart_bars(daily, calendar, as_of, period, 'quotes')
    chart.update(bars=raw_bars, as_of=as_of)
    assert not automatic_trendlines(chart, calendar)['items']
    _, bars, _ = period_chart_bars(forward, calendar, as_of, period, 'quotes')
    chart.update(bars=bars, price_basis=adjustment['price_basis'], adjustment=adjustment)
    result = automatic_trendlines(chart, calendar)
    assert result['observed_bars'] == 12 and result['reference_date'] == as_of
    assert [row['end_price'] for row in result['items']] == pytest.approx([13.6, 19.8])
    assert [row['confirmed_on'] for row in result['items']] == [bars[9]['date'], bars[10]['date']]
    assert chart_payload(dict(chart, automatic_trendlines=result), 'columns-v2')['automatic_trendlines'] == result


def test_short_reference_tolerates_bounded_wick_never_close_or_large_distance():
    chart, days = build()
    tail = chart['bars'][-1]
    tail.update(low=13.56, close=14.2)
    result = automatic_trendlines(chart, days)
    assert [line['line_type'] for line in result['items']] == ['resistance']
    assert len(result['near_items']) == 1
    assert result['near_items'][0]['end_price'] == pytest.approx(13.6)
    for low, close in ((13.56, 17.5), (13.4, 14.2), (13.56, 13.58)):
        tail.update(low=low, close=close)
        assert not automatic_trendlines(chart, days)['near_items']


def extend(chart, days, length):
    while len(days) < length:
        days.append((date.fromisoformat(days[-1]) + timedelta(days=1)).isoformat())
        price = 40 + len(days)
        chart['bars'].append(dict(chart['bars'][-1], date=days[-1], low=price, high=price + 2,
                                  open=price + 1, close=price + 1))
    chart['as_of'] = days[-1]


def test_old_anchors_expire_instead_of_extending_forever():
    chart, days = build()
    extend(chart, days, 120)
    assert automatic_trendlines(chart, days)['items'][0]['line_type'] == 'support'
    extend(chart, days, 121)
    assert not automatic_trendlines(chart, days)['items']
    chart, days = build()
    chart['bars'][7]['low'] = 10
    extend(chart, days, 62)
    zone = automatic_trendlines(chart, days)['zones'][0]
    assert (zone['lower_price'], zone['upper_price']) == pytest.approx((9.99, 10.01))
    extend(chart, days, 63)
    assert not automatic_trendlines(chart, days)['zones']
