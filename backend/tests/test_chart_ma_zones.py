"""Synthetic complete quotes only. No strategy, market store or network required."""
from copy import deepcopy
from datetime import date, timedelta

import pytest

from app.analytics.chart_ma_zones import chart_ma_zones


TURN = [*range(130, 100, -1), *range(102, 112)]


def chart_for(closes, *, period='D', kind='stock'):
    days, bars = [], []
    for i, price in enumerate(closes):
        if period == 'M':
            day = date(2020 + i // 12, 1 + i % 12, 20)
        else:
            day = date(2020, 1, 3) + timedelta(days=i * (7 if period == 'W' else 1))
        days.append(day.isoformat())
        bar = dict(date=days[-1], open=price, high=price+1, low=price-1, close=price,
                   volume=100, corporate_action_coverage_known=True)
        if period == 'W':
            bar.update(complete=True, week_closed=True, weekly_quote_coverage_complete=True)
        if period == 'M':
            bar.update(complete=True, month_closed=True, monthly_quote_coverage_complete=True)
        bars.append(bar)
    return dict(instrument=dict(kind=kind, instrument_id='test'), period=period, bars=bars,
                as_of=days[-1], snapshot_id='fixture', price_basis='none'), days


def at(chart, days, i):
    return chart_ma_zones({**chart, 'as_of': days[i], 'bars': chart['bars'][:i+1]}, days)


def test_intersections_replay_only_after_last_close_and_first_test_is_not_rewritten():
    chart, days = chart_for([*TURN, 105, 110, 107, 109, 107, 108])
    # The low on the confirmation candle cannot test a newly confirmed zone.
    chart['bars'][39]['low'] = 102
    original = deepcopy(chart)
    before = at(chart, days, 38)
    assert before['zones'] == []
    assert before['pending'][0]['kind'] == 'support'
    assert len(before['pending'][0]['crosses']) == 2
    formation = at(chart, days, 39)['zones'][0]
    assert formation['confirmed_on'] == days[39] and formation['status'] == 'active'
    assert (formation['low'], formation['high'], formation['span']) == (103.5, 106.25, 5)
    assert [(r['date'], r['price']) for r in formation['crosses']] == [
        (days[34], 103.5), (days[37], 106.25), (days[39], 106)]
    assert [r['fraction'] for r in formation['crosses']] == pytest.approx([.5, .25, .5])
    assert formation['first_touch'] is None and formation['follow_up'] is None
    assert formation['volume']['ratio'] == 1
    assert formation['volume']['mean_end'] == days[38]
    pending = at(chart, days, 44)['zones'][0]['follow_up']
    assert pending == dict(state='pending', observed=4, through=days[44], change_pct=None, held=None)
    zone = chart_ma_zones(chart, days)['zones'][0]
    assert zone['first_touch']['date'] == days[40] and zone['first_touch']['state'] == 'inside'
    assert zone['last_touch']['state'] == 'recovered' and zone['touch_count'] == 3
    assert zone['follow_up']['held'] and zone['follow_up']['observed'] == 5
    assert zone['follow_up']['change_pct'] == pytest.approx((108 / 105 - 1) * 100)
    assert chart == original


@pytest.mark.parametrize('reverse', [False, True])
def test_wick_is_not_a_close_break_and_jump_over_band_is_not_a_touch(reverse):
    chart, days = chart_for([*TURN, 108, 109, 101, 107, 109, 110])
    chart['bars'][40].update(low=103, volume=80)
    chart['bars'][41].update(high=111, volume=180)
    if reverse:
        for bar in chart['bars']:
            bar.update(low=220-bar['high'], high=220-bar['low'],
                       close=220-bar['close'], open=220-bar['open'])
    tested = at(chart, days, 40)['zones'][0]
    assert tested['kind'] == ('resistance' if reverse else 'support')
    assert tested['first_touch']['state'] == 'pierced_recovered'
    assert tested['first_touch']['volume']['state'] == 'contracted'
    assert tested['status'] == 'active'
    zone = chart_ma_zones(chart, days)['zones'][0]
    assert zone['status'] == 'broken' and zone['end_date'] == days[42]
    assert zone['touch_count'] == 1 and zone['last_touch'] is None
    assert zone['follow_up']['held'] is False
    assert zone['follow_up']['through'] == days[45]
    assert zone['rebound'] is None  # The next close only equals the first high.


def test_quiet_first_touch_only_credits_first_later_expansion_over_the_high():
    chart, days = chart_for([*TURN, 107, 108, 109, 114, 115])
    chart['bars'][40]['volume'] = 80
    chart['bars'][42]['volume'] = 150
    chart['bars'][43]['volume'] = 200
    assert at(chart, days, 41)['zones'][0]['rebound'] is None
    zone = chart_ma_zones(chart, days)['zones'][0]
    assert zone['rebound']['date'] == days[42]
    assert zone['rebound']['volume']['state'] == 'expanded'
    chart['bars'][42]['volume'] = chart['bars'][43]['volume'] = 100
    chart['bars'][44]['volume'] = 200
    assert chart_ma_zones(chart, days)['zones'][0]['rebound'] is None


def test_exact_edge_contact_counts_and_expiry_includes_twentieth_bar_only():
    chart, days = chart_for([*TURN, *([111] * 19), 106.25, 101])
    assert at(chart, days, 58)['zones'][0]['status'] == 'active'
    zone = chart_ma_zones(chart, days)['zones'][0]
    assert zone['status'] == 'expired' and zone['end_date'] == days[59]
    assert zone['first_touch']['date'] == days[59] and zone['first_touch']['state'] == 'recovered'


@pytest.mark.parametrize('field', ['corporate_action', 'corporate_action_coverage_known',
                                  'noon_provisional', 'complete', 'missing', 'volume', 'low'])
def test_unsafe_period_interrupts_history_and_cannot_score_or_reactivate_old_band(field):
    chart, days = chart_for([*TURN, 107, 108, 112, 110, 108, 110, 106])
    if field == 'missing':
        chart['bars'].pop(42)
    else:
        chart['bars'][42][field] = {'low': 200, 'volume': None, 'complete': False,
                                    'corporate_action_coverage_known': False}.get(field, True)
    result = chart_ma_zones(chart, days)
    assert result['state'] == 'unknown' and result['reason']
    zone = result['zones'][0]
    assert zone['status'] == 'interrupted' and zone['end_date'] == days[41]
    assert zone['follow_up'] == dict(state='interrupted', observed=1, through=days[41],
                                     change_pct=None, held=None)
    assert result['observed_bars'] == 4


def test_spider_can_exist_without_triangle_and_long_candle_is_observed_on_that_bar():
    chart, days = chart_for([100] * 23 + [105, 101, 102, 103, 104, 105])
    chart['bars'][23].update(open=100, low=99, volume=150)
    assert at(chart, days, 22)['spiders'] == []
    event = at(chart, days, 23)['spiders'][0]
    assert event['span'] == 0 and event['high'] == event['low'] == 100
    assert event['long_body'] and event['body_pct'] == pytest.approx(5)
    assert event['spread'] == .75 and event['volume']['state'] == 'expanded'
    assert event['follow_up']['observed'] == 0
    view = chart_ma_zones(chart, days)
    assert not view['zones']
    assert view['spiders'][0]['follow_up']['change_pct'] == 0
    assert view['spiders'][0]['follow_up']['held'] is None


def test_new_band_does_not_take_credit_for_contact_with_yesterdays_band():
    closes = [98, 98, 97, 99, 98, 97, 98, 100, 101, 103, 99, 102, 99, 102, 102,
              102, 98, 98, 101, 101, 98, 101, 102, 98, 103, 102, 103, 100, 98, 98,
              100, 99, 98, 102, 97, 102, 100, 98, 99, 97, 101, 101, 103, 103, 103]
    chart, days = chart_for([*closes, 101, 102, 101, 102, 101])
    chart['bars'][44]['low'] = 99.9
    previous = at(chart, days, 43)
    assert previous['zones'][-1]['status'] == 'active'
    old, new = [z for z in at(chart, days, 44)['zones']
                if z['kind'] == 'support' and z['confirmed_on'] >= days[42]]
    assert old['status'] == 'superseded' and old['first_touch']['date'] == days[44]
    assert old['follow_up']['observed'] == 0
    assert new['status'] == 'active' and new['first_touch'] is None
    full = chart_ma_zones(chart, days)
    settled = next(z for z in full['zones'] if z['confirmed_on'] == days[42])
    assert settled['end_date'] == days[44] and settled['follow_up']['held'] is True
    assert settled['follow_up']['through'] == days[49]


def test_confirmation_close_already_past_the_far_edge_never_opens_a_band():
    closes = [100, 97, 98, 102, 103, 98, 103, 98, 102, 103, 99, 103, 102, 103, 101,
              98, 98, 102, 97, 98, 103, 100, 97, 103, 99, 99, 101, 103, 98, 97,
              100, 100, 98, 98, 100, 103, 97, 97, 100, 101, 103, 97, 100, 97]
    chart, days = chart_for([*closes, 102, 100])
    zone = next(z for z in chart_ma_zones(chart, days)['zones'] if z['confirmed_on'] == days[43])
    assert zone['status'] == 'invalid' and zone['low'] > closes[-1]
    assert zone['touch_count'] == 0 and zone['end_date'] == days[43]


def test_spider_and_triangle_can_be_confirmed_together():
    chart, days = chart_for([102]*10 + [101]*10 + [100]*5 + [101, 102, 103, 104, 105])
    view = chart_ma_zones(chart, days)
    assert len(view['zones']) == len(view['spiders']) == 1
    assert view['zones'][0]['crosses'] == view['spiders'][0]['crosses']
    assert view['zones'][0]['first_touch'] is None


@pytest.mark.parametrize('period,closed,coverage', [
    ('W', 'week_closed', 'weekly_quote_coverage_complete'),
    ('M', 'month_closed', 'monthly_quote_coverage_complete')])
def test_complete_periods_only_and_unverified_volume_not_silently_zero(period, closed, coverage):
    chart, days = chart_for([*TURN, 107], period=period, kind='index')
    chart['bars'][-1].update(complete=False, **{closed: False})
    chart['bars'][26]['volume'] = None
    result = chart_ma_zones(chart, days)
    assert result['reference_date'] == days[39] and result['reason']
    assert result['zones'][0]['first_touch'] is None
    assert result['zones'][0]['volume']['ratio'] is None and result['zones'][0]['volume']['reason']
    chart['bars'][-1][closed] = True
    assert chart_ma_zones(chart, days)['state'] == 'unknown'
    chart['bars'][-1].update(complete=True)
    chart['bars'][30][coverage] = False
    assert not chart_ma_zones(chart, days)['zones']


def test_forward_prices_keep_precision_and_require_anchor_but_not_adjusted_volume():
    chart, days = chart_for([x / 1000 for x in TURN])
    chart.update(price_basis='forward_event_affine',
                 adjustment=dict(usable=True, anchor=days[-1], events=[dict(date=days[32])]))
    for b in chart['bars']:
        b.update(low=b['close'] - .001, high=b['close'] + .001,
                 price_basis=chart['price_basis'], adjustment_anchor=days[-1])
    zone = chart_ma_zones(chart, days)['zones'][0]
    assert zone['low'] == pytest.approx(.1035) and zone['high'] == pytest.approx(.10625)
    assert zone['volume']['state'] == 'unknown' and zone['volume']['reason']
    chart['bars'][-1]['adjustment_anchor'] = days[-2]
    assert chart_ma_zones(chart, days)['state'] == 'unknown'
    chart['adjustment']['anchor'] = days[-2]
    assert not chart_ma_zones(chart, days)['zones']


def test_later_sub_cent_index_price_cannot_change_prior_intersections():
    chart, days = chart_for([*[price / 10 for price in TURN], 11.123456], kind='index')
    confirmed = at(chart, days, 39)['zones'][0]
    assert chart_ma_zones(chart, days)['zones'][0]['crosses'] == confirmed['crosses']


def test_identity_calendar_and_observation_date_fail_closed():
    chart, days = chart_for(TURN)
    for source, calendar in [(chart, days[:-1]), (chart, [*days, days[-1]]),
                             ({**chart, 'as_of': days[-2]}, days),
                             ({**chart, 'bars': chart['bars'][:-1]}, days),
                             ({**chart, 'price_basis': 'raw?'}, days),
                             ({**chart, 'snapshot_id': 'changed'}, days),
                             ({**chart, 'bars': [*chart['bars'], chart['bars'][-1]]}, days)]:
        result = chart_ma_zones(source, calendar, expected_snapshot='fixture')
        assert result['reason'] and result['state'] == 'unknown'
        assert not result['zones'] and not result['spiders'] and not result['pending']


def test_lookback_includes_full_cross_warmup_but_only_returns_bounded_history():
    chart, days = chart_for([*TURN, *([111] * 250)])
    first = at(chart, days, 288)
    assert first['window_start'] == days[39] and first['zones'][0]['confirmed_on'] == days[39]
    assert not chart_ma_zones(chart, days)['zones']


@pytest.mark.parametrize('cause', ['gap', 'action'])
def test_unfinished_preview_cannot_conceal_a_missing_week_or_action(cause):
    chart, days = chart_for([*TURN, 107, 109], period='W')
    chart['bars'][-1].update(complete=False, week_closed=False)
    if cause == 'action':
        chart['bars'][-1]['corporate_action'] = True
    else:
        chart['bars'].pop(-2)
    result = chart_ma_zones(chart, days)
    assert result['state'] == 'unknown'
    assert result['zones'][0]['status'] == 'interrupted'
    assert result['reference_date'] is None


def test_chart_snapshot_changed_during_projection():
    chart, days = chart_for(TURN)
    chart['trading_day_distance'] = dict(state='unknown', anchor_date=days[-1])
    result = chart_ma_zones(chart, days)
    assert result['reason'] and not result['zones']
