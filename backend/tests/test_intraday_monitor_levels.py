"""Real reference algorithms on synthetic bars; no collection or DB writes."""
from copy import deepcopy
from datetime import date, timedelta

import pytest

from app.analytics import chart_trendlines
from app.services import automatic_price_alerts as closing
from app.services import intraday_monitor_levels as levels


SYMBOL = '002187.SZ'


def history():
    days, day = [], date(2026, 7, 1)
    while len(days) < 48:
        if day.weekday() < 5:
            days.append(day.isoformat())
        day += timedelta(days=1)
    lows = [12, 11, 10, 12, 13, 14, 13, 10.1, 14, 15, 16, 17] * 4
    highs = [19, 20, 21, 23, 21, 19, 18, 19, 21, 19, 18, 18] * 4
    rows = [{'date': day, 'open': (low + high) / 2, 'high': high, 'low': low,
             'close': (low + high) / 2, 'volume': 1000, 'complete': True,
             'price_basis': 'none', 'corporate_action': False,
             'corporate_action_coverage_known': True}
            for day, low, high in zip(days, lows, highs)]
    rows[-1].update(open=15, close=15, low=14, high=16)
    return rows, days


def freeze(rows, days, **extra):
    return levels.automatic_baseline(SYMBOL, rows, previous_day=days[-1],
                                     calendar=days, snapshot='market-old',
                                     primary_snapshot='daily-old', **extra)


def candidates(result, kind):
    return [item for item in result['levels'] if item['kind'] == kind]


def following(rows, days, close):
    day = date.fromisoformat(days[-1]) + timedelta(days=1)
    while day.weekday() >= 5:
        day += timedelta(days=1)
    return [*deepcopy(rows), {**rows[-1], 'date': day.isoformat(),
            'open': close, 'close': close, 'low': close - .2, 'high': close + .2}], [*days, day.isoformat()]


def test_only_nearest_confirmed_zones_enter_sampling_and_closing_baseline_is_retained():
    rows, days = history()
    result = freeze(rows, days)
    assert result['previous_close'] == rows[-1]['close'] == 15
    assert {item['kind'] for item in result['levels']} == {'support', 'resistance'}
    assert len(result['levels']) == 2
    assert all(item['source_kind'] == 'automatic_zone' and item['evidence']['zone']['touches'] >= 2
               for item in result['levels'])
    direct = closing.build_baseline(SYMBOL, rows, days[-1], days, 'market-old', 'daily-old',
                                    profile='short_week_v1', max_risk_pct=5)
    assert stop(result)['price'] == direct['levels']['stop']['price']
    assert result['prev_5d_avg_volume'] == 1000


def test_five_bar_volume_skips_zero_and_provisional_bars_with_no_future_fill():
    rows, days = history()
    rows[-7]['volume'] = 100
    rows[-6]['volume'] = 200
    rows[-5]['volume'] = 0
    rows[-4]['volume'] = 300
    rows[-3]['noon_provisional'] = True
    rows[-2]['volume'] = 400
    rows[-1]['volume'] = 500
    assert freeze(rows, days)['prev_5d_avg_volume'] == 300
    assert freeze(rows[-6:], days)['prev_5d_avg_volume'] is None


def test_setup_classification_uses_strict_ma10_and_manual_levels():
    rows, days = history()
    assert freeze(rows, days)['ma10'] == pytest.approx(sum(row['close'] for row in rows[-10:]) / 10)
    rows[-4]['volume'] = 0
    assert freeze(rows, days)['ma10'] is None
    resistance = {'kind': 'resistance', 'lower': 10.0, 'upper': 10.1}
    support = {'kind': 'support', 'lower': 9.8, 'upper': 9.9}
    assert levels.classify_setup([resistance], 9.7, 9.65)['setup_stage'] == 'approaching_breakout'
    assert levels.classify_setup([resistance], 9.7, 9.8)['setup_stage'] == 'range_oscillation'
    assert levels.classify_setup([support], 10.2, 9.8)['setup_stage'] == 'breakout_pullback'
    assert levels.classify_setup([support], 10.2, 10.2)['setup_stage'] == 'breakout_pullback'
    assert levels.classify_setup([support], 10.2, 10.25)['setup_stage'] == 'range_oscillation'
    assert levels.classify_setup([support], 10.2)['setup_stage'] == 'breakout_pullback'
    manual, unknowns = levels.manual_levels([line(line_type='resistance', price=10)],
                                           previous_day=days[-1], actions=[])
    assert not unknowns
    assert levels.classify_setup(manual, 9.8)['setup_stage'] == 'approaching_breakout'
    assert levels.classify_setup([], 9.8)['setup_stage'] == 'no_setup'


def test_manual_line_wins_only_for_same_direction_buffered_overlap():
    rows, days = history()
    zones = freeze(rows, days)['levels']
    support = candidates({'levels': zones}, 'support')[0]
    price = support['upper'] + .015
    manual, unknowns = levels.manual_levels([
        line(price=price),
        line(price=price, line_type='resistance', annotation_id='other-direction'),
        line(price=99, annotation_id='separate'),
    ], previous_day=days[-1], actions=[])
    assert not unknowns
    assert levels.prefer_manual_levels(zones, manual) == [*candidates({'levels': zones}, 'resistance'), *manual]
    assert levels.prefer_manual_levels(zones, manual[1:]) == [*zones, *manual[1:]]


def test_today_and_future_quotes_cannot_change_prior_day_reference_or_confirmation():
    rows, days = history()
    expected = freeze(rows, days)
    later_rows, later_days = following(rows, days, 90)
    later_rows, later_days = following(later_rows, later_days, 1)
    actual = levels.automatic_baseline(SYMBOL, later_rows, previous_day=days[-1],
                                       calendar=later_days, snapshot='market-old', primary_snapshot='daily-old')
    assert actual == expected
    for item in actual['levels']:
        assert item['baseline_date'] == days[-1]
        evidence = item['evidence']
        if item['source_kind'] == 'automatic_zone':
            assert evidence['zone']['end_date'] == days[-1]
            assert all(pivot['confirmed_on'] <= days[-1] for pivot in evidence['pivot_confirmations'])
        elif item['kind'] == 'support':
            assert evidence['candidate']['confirmed_on'] <= days[-1]


def test_zones_skip_expensive_sloped_trendline_search(monkeypatch):
    def unexpected(*args, **kwargs):
        raise AssertionError('intraday level preparation must not compute chart sloped lines/events')
    monkeypatch.setattr(chart_trendlines, '_line_groups', unexpected)
    monkeypatch.setattr(chart_trendlines, '_recent_crossings', unexpected)
    rows, days = history()
    assert any(item['source_kind'] == 'automatic_zone' for item in freeze(rows, days)['levels'])


@pytest.mark.parametrize('change', ['missing', 'coverage', 'action', 'forming', 'noon', 'volume', 'basis', 'bad_ohlc'])
def test_missing_or_unusable_exact_previous_day_never_falls_back(change):
    rows, days = history()
    if change == 'missing':
        rows.pop()
    else:
        patch = {'coverage': {'corporate_action_coverage_known': False},
                 'action': {'corporate_action': True}, 'forming': {'complete': False},
                 'noon': {'noon_provisional': True}, 'volume': {'volume': 0},
                 'basis': {'price_basis': 'forward_event_affine'}, 'bad_ohlc': {'high': 1}}[change]
        rows[-1].update(patch)
    result = freeze(rows, days)
    assert result['levels'] == [] and result['previous_close'] is None and result['reason']


@pytest.mark.parametrize('change', ['coverage', 'missing', 'zero_volume', 'provisional'])
def test_recent_gap_does_not_bridge_old_pivots_or_atr(change):
    rows, days = history()
    index = len(rows) - 4
    if change == 'missing':
        rows.pop(index)
    else:
        rows[index].update({'coverage': {'corporate_action_coverage_known': False},
                            'zero_volume': {'volume': 0}, 'provisional': {'noon_provisional': True}}[change])
    result = freeze(rows, days)
    assert result['previous_close'] == 15
    assert result['levels'] == []
    assert result['reason']


@pytest.mark.parametrize('change', ['duplicate', 'unsorted', 'calendar_missing', 'calendar_duplicate', 'snapshot'])
def test_ambiguous_history_calendar_or_snapshot_is_unknown(change):
    rows, days = history()
    if change == 'duplicate':
        rows.append(deepcopy(rows[-1]))
    elif change == 'unsorted':
        rows[-2], rows[-1] = rows[-1], rows[-2]
    elif change == 'calendar_missing':
        result = levels.automatic_baseline(SYMBOL, rows, previous_day=days[-1], calendar=days[:-1], snapshot='raw')
        assert result['levels'] == [] and result['reason']
        return
    elif change == 'calendar_duplicate':
        days.insert(-1, days[-2])
    elif change == 'snapshot':
        result = levels.automatic_baseline(SYMBOL, rows, previous_day=days[-1], calendar=days, snapshot=None)
        assert result['levels'] == [] and result['reason']
        return
    result = freeze(rows, days)
    assert result['levels'] == [] and result['reason']


def stop(result):
    return result['monitoring_baseline']['levels']['stop']


def test_existing_per_stock_profile_and_risk_distance_are_respected():
    rows, days = history()
    short_rule = {'rule_id': 'saved-stock-rule', 'revision': 3, 'profile': 'short_week_v1', 'max_risk_pct': 10}
    short = freeze(rows, days, rule=short_rule)
    assert short['monitoring_baseline']['max_risk_pct'] == 10
    assert stop(short)['price'] < stop(freeze(rows, days))['price']
    structural_rule = {**short_rule, 'profile': 'structure'}
    structural = freeze(rows, days, rule=structural_rule)
    assert structural['monitoring_baseline']['profile'] == 'structure'
    assert short['levels'] == structural['levels']


def test_default_and_existing_short_monitors_preserve_their_higher_saved_anchor():
    rows, days = history()
    for rule in (None, {'rule_id': 'existing-rule', 'revision': 2, 'profile': 'short_week_v1', 'max_risk_pct': 5}):
        original = freeze(rows, days, rule=rule)
        later_rows, later_days = following(rows, days, 14.8)
        fresh = freeze(later_rows, later_days, rule=rule)
        carried = freeze(later_rows, later_days, rule=rule, saved_baseline=original)
        assert stop(fresh)['price'] < stop(original)['price']
        assert stop(carried)['price'] == stop(original)['price']
        assert carried['monitoring_baseline']['risk_anchor'] == original['monitoring_baseline']['risk_anchor']
        assert 'risk_anchor' not in carried['monitoring_baseline']['risk_anchor']


def test_official_current_revision_baseline_can_be_passed_with_sqlite_metadata():
    rows, days = history()
    rule = {'rule_id': 'official-rule', 'revision': 4, 'profile': 'short_week_v1', 'max_risk_pct': 5}
    official = closing.build_baseline(SYMBOL, rows, days[-1], days, 'original', 'original-raw',
                                      profile='short_week_v1', max_risk_pct=5)
    official = closing.advance_short_baseline(None, official, rows, days)
    official.update(rule_id=rule['rule_id'], rule_revision=rule['revision'])
    repaired = deepcopy(rows)
    repaired[-1].update(close=14.8, open=14.8)
    result = freeze(repaired, days, rule=rule, saved_baseline=official)
    assert stop(result)['price'] == official['levels']['stop']['price']
    assert result['monitoring_baseline']['risk_anchor']['primary_snapshot_id'] == 'original-raw'


def test_breached_risk_is_not_rearmed_after_rebound_but_explicit_new_revision_starts_fresh():
    rows, days = history()
    rule = {'rule_id': 'existing-rule', 'revision': 2, 'profile': 'short_week_v1', 'max_risk_pct': 5}
    original = freeze(rows, days, rule=rule)
    lost_rows, lost_days = following(rows, days, 13)
    breached = freeze(lost_rows, lost_days, rule=rule, saved_baseline=original)
    assert stop(breached)['state'] == 'breached' and 'risk_reason' not in breached and breached['levels']
    assert breached['monitoring_baseline']['levels']['stop']['price'] == stop(original)['price']
    recovered_rows, recovered_days = following(lost_rows, lost_days, 15)
    recovered = freeze(recovered_rows, recovered_days, rule=rule, saved_baseline=breached)
    assert stop(recovered)['state'] == 'breached' and 'risk_reason' not in recovered and recovered['levels']
    reset = freeze(recovered_rows, recovered_days, rule={**rule, 'revision': 3}, saved_baseline=recovered)
    assert stop(reset)['state'] == 'monitoring'


def test_unproven_saved_anchor_is_suspended_instead_of_silently_lowered():
    rows, days = history()
    original = freeze(rows, days)
    unknown_owner = deepcopy(original['monitoring_baseline'])
    unknown_owner.pop('rule_revision')
    result = freeze(rows, days, saved_baseline=unknown_owner)
    assert stop(result) is None and '版本' in result['monitoring_baseline']['levels']['reason']
    assert result['monitoring_baseline']['risk_anchor']['suspended'] is True
    later_rows, later_days = following(rows, days, 14.8)
    later = freeze(later_rows, later_days, saved_baseline=result)
    assert stop(later) is None and later['monitoring_baseline']['levels']['reason']


def test_saved_anchor_cannot_cross_stock_future_date_or_missing_continuity():
    rows, days = history()
    original = freeze(rows, days)
    for patch in ({'instrument_id': '600001.SH'}, {'as_of': '2026-12-31'}):
        saved = {**deepcopy(original['monitoring_baseline']), **patch}
        result = freeze(rows, days, saved_baseline=saved)
        assert stop(result) is None and result['monitoring_baseline']['levels']['reason']
    later_rows, later_days = following(rows, days, 14.8)
    missing_before = later_rows[1:]
    missing_before = [row for row in missing_before if row['date'] != days[-1]]
    result = freeze(missing_before, later_days, saved_baseline=original)
    assert stop(result) is None
    assert result['monitoring_baseline']['risk_anchor']['suspended'] is True


def line(**extra):
    return {'annotation_id': 'manual-one', 'revision': 2, 'price': 100,
            'line_type': 'support', 'price_basis': 'none', 'label': '人工支撑', **extra}


def test_fixed_anchor_line_is_converted_with_evidence_and_input_is_unchanged():
    source = line(price_basis='forward_event_affine', anchor_date='2026-11-11')
    actions = [{'date': '2026-11-12', 'dividend_per_share': 0, 'per_share_bonus': 1,
                'allotment_ratio': 0, 'allotment_price': 0, 'currency': 'CNY'}]
    original = deepcopy([source, actions])
    prepared, unknowns = levels.manual_levels([source], previous_day='2026-11-12', actions=actions)
    assert unknowns == [] and len(prepared) == 1
    assert prepared[0]['lower'] == prepared[0]['upper'] == 50
    assert prepared[0]['price_basis'] == 'none'
    assert prepared[0]['evidence']['saved_price'] == 100
    assert prepared[0]['evidence']['action_events'][0]['bonus'] == 1
    assert prepared[0]['evidence']['comparison_date'] == '2026-11-12'
    assert [source, actions] == original


@pytest.mark.parametrize('anchor,actions', [
    ('2026-11-11', None), ('2026-11-13', []), ('invalid', []),
    ('2026-11-11', [{'date': '2026-11-12'}]),
])
def test_unknown_fixed_anchor_evidence_does_not_create_a_nominal_line(anchor, actions):
    prepared, unknowns = levels.manual_levels([line(price_basis='forward_event_affine', anchor_date=anchor)],
                                             previous_day='2026-11-12', actions=actions)
    assert prepared == [] and len(unknowns) == 1


def test_manual_eligibility_is_callers_job_and_reference_lines_never_become_support():
    # The caller uses active_rules; preparing prices must not silently save,
    # enable or reinterpret any closing-price alert mode.
    sources = [line(alert_modes=[]), line(annotation_id='reference', line_type='reference')]
    prepared, unknowns = levels.manual_levels(sources, previous_day='2026-11-12', actions=None)
    assert len(prepared) == 1 and prepared[0]['source_id'] == 'manual-one'
    assert unknowns == [] and sources[0]['alert_modes'] == []


@pytest.mark.parametrize('live,valid', [(10, True), (10.005, True), (9.995, True), (10.0051, False), (9.9949, False), (None, False)])
def test_live_previous_close_mismatch_uses_exact_half_cent_boundary(live, valid):
    quote = {'valid': True, 'previous_close': live}
    result = levels.comparable_quote(quote, {'previous_close': 10})
    assert result['valid'] is valid
    if not valid:
        assert result['reason']
    if live is not None:
        assert result['previous_close_comparison']['current_session_corporate_action_coverage_proven'] is False
        assert result['previous_close_comparison']['published_previous_close'] == 10
    assert quote == {'valid': True, 'previous_close': live}


def test_missing_published_previous_close_pauses_comparison_and_invalid_quote_reason_survives():
    assert levels.comparable_quote({'valid': True, 'previous_close': 10}, {'previous_close': None})['valid'] is False
    invalid = {'valid': False, 'reason': '来源已经过期'}
    assert levels.comparable_quote(invalid, {'previous_close': 10}) == invalid


def test_bounded_raw_batch_rows_receive_the_same_explicit_action_coverage_as_single_stock_reader():
    from app.services.intraday_monitor_levels import annotate_action_coverage
    rows = {'600001.SH': [
        {'date': '2026-11-12', 'close': 10}, {'date': '2026-11-13', 'close': 11},
    ], '600002.SH': [{'date': '2026-11-13', 'close': 20}]}
    prepared = annotate_action_coverage(rows, {'600001.SH': [{'date': '2026-11-13'}], '600002.SH': []})
    assert prepared['600001.SH'][0]['corporate_action_coverage_known'] is True
    assert prepared['600001.SH'][0]['corporate_action'] is False
    assert prepared['600001.SH'][1]['corporate_action'] is True
    assert prepared['600002.SH'][0]['corporate_action_coverage_known'] is True
    assert prepared['600002.SH'][0]['corporate_action'] is False
    assert all('corporate_action_coverage_known' not in row for values in rows.values() for row in values)
    for unknown in (None, {}, {'600001.SH': [{'date': None}]}):
        assert annotate_action_coverage(rows, unknown)['600001.SH'][0]['corporate_action_coverage_known'] is False
