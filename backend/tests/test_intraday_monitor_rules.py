"""Sampled intraday states; fixtures are synthetic and never product data."""
from copy import deepcopy
from datetime import datetime

import pytest

from app.services import intraday_monitor_rules as rules


DAY = '2026-11-13'
SYMBOL = '002187.SZ'


def stamp(slot, day=DAY):
    return int(datetime.fromisoformat(f'{day}T{slot}:05+08:00').timestamp() * 1000)


def quote(price, slot, **extra):
    return {'instrument_id': SYMBOL, 'latest_price': price,
            'high': price, 'volume': 1000, 'turnover': price * 1000,
            'received_at_ms': stamp(slot) + 1000, 'source_time_ms': stamp(slot),
            'quality': 'batch_time_only', 'valid': True, 'reason': None,
            'price_basis': 'none', **extra}


def level(kind='support', lower=9.95, upper=10.05, **extra):
    return {'key': 'manual:one:1', 'kind': kind, 'source_kind': 'manual_line',
            'source_id': 'one', 'revision': 1, 'label': '人工支撑',
            'lower': lower, 'upper': upper, 'baseline_date': '2026-11-12',
            'price_basis': 'none', 'evidence': {'saved_price': 10}, **extra}


def step(levels, price, slot, state=None, *, average=None, setup_stage='no_setup', ma10=None, **extra):
    return rules.evaluate_snapshot(levels, quote(price, slot, **extra), state,
                                   trade_date=DAY, slot_key=slot, prev_5d_avg_volume=average,
                                   setup_stage=setup_stage, ma10=ma10, rules_version=rules.LEGACY_VERSION)


def types(result):
    return [(item['type'], item['phase']) for item in result['observations']]


def test_first_sample_seeds_without_using_cumulative_high_low_or_claiming_a_cross():
    levels = [level('resistance', lower=10, upper=10)]
    original = deepcopy(levels)
    result = step(levels, 10.2, '09:30', high=11, low=9)
    assert result['unknowns'] == [] and result['observations'] == []
    assert result['state']['levels'][levels[0]['key']]['position'] == 'above'
    assert result['state']['continuity'] == 'reseeded'
    again = step(levels, 10.3, '09:40', result['state'], high=11, low=9)
    assert again['observations'] == []
    assert levels == original


def test_support_requires_inside_then_two_above_even_after_a_breakdown():
    levels = [level()]
    first = step(levels, 10.2, '09:30')
    second = step(levels, 10.3, '09:40', first['state'])
    assert types(second) == []
    touch = step(levels, 10, '09:50', second['state'])
    assert types(touch) == []
    lost = step(levels, 9.8, '10:00', touch['state'])
    assert types(lost) == []
    assert lost['state']['weakness']['code'] == 'support_breakdown'
    recovered = step(levels, 10.1, '10:10', lost['state'])
    assert types(recovered) == [] and recovered['state']['weakness'] is None
    held = step(levels, 10.2, '10:20', recovered['state'])
    assert types(held) == [('support_reclaim', 'observed')]
    event = held['observations'][0]
    assert event['sampling_only'] is True and event['slot_key'] == '10:20'
    assert event['evidence']['qualifying_sample']['slot_key'] == '09:50'
    assert event['evidence']['touch_observed'] is True
    assert event['evidence']['previous_slot_key'] == '10:10'
    assert event['evidence']['previous_sample']['latest_price'] == 10.1
    assert event['evidence']['current_sample']['latest_price'] == 10.2
    assert event['evidence']['level_evidence'] == {'saved_price': 10}


def test_jump_from_below_support_and_legacy_risk_level_never_emit():
    levels = [level(), level('risk', lower=9.9, upper=9.9, key='legacy-risk')]
    current = None
    for slot, price in [('09:30', 10.2), ('09:40', 9.8), ('09:50', 10.2), ('10:00', 10.3)]:
        result = step(levels, price, slot, current)
        assert types(result) == []
        current = result['state']


def test_pressure_pulse_has_no_card_and_fallback_is_silent_until_recovery():
    levels = [level('resistance')]
    first = step(levels, 9.8, '09:30')
    pulse = step(levels, 10.2, '09:40', first['state'])
    assert types(pulse) == []
    fallback = step(levels, 10.05, '09:50', pulse['state'])
    assert types(fallback) == []
    assert fallback['state']['weakness']['code'] == 'pressure_fallback'
    recovered = step(levels, 10.2, '10:00', fallback['state'])
    assert types(recovered) == [] and recovered['state']['weakness'] is None
    confirmed = step(levels, 10.3, '10:10', recovered['state'])
    assert types(confirmed) == [('breakout_pullback', 'observed')]
    assert confirmed['observations'][0]['title'] == '突破回踩企稳'
    assert types(step(levels, 10.4, '10:20', confirmed['state'])) == []

def test_retest_below_prior_high_cannot_reappear_as_a_fresh_breakout():
    zone = level('resistance', lower=9.9, upper=10.05)
    state = None
    for slot, price in [('09:30', 10.02), ('09:40', 10.20), ('09:50', 10.01),
                        ('10:00', 10.20), ('10:10', 10.30)]:
        result = step([zone], price, slot, state)
        assert types(result) == []
        state = result['state']
    assert state['levels'][zone['key']]['retest_broken']


def test_latest_valid_sample_can_mark_weakness_after_gap_without_confirming_opportunity():
    levels = [level('resistance')]
    first = step(levels, 10.2, '09:30')
    lost = step(levels, 10, '09:50', first['state'])
    assert lost['state']['weakness']['code'] == 'pressure_fallback'
    assert lost['state']['continuity'] == 'reseeded' and types(lost) == []
    recovered = step(levels, 10.2, '10:10', lost['state'])
    assert recovered['state']['weakness'] is None and types(recovered) == []


def test_lunch_slots_are_adjacent_and_a_missed_slot_interrupts_an_above_streak():
    assert len(rules.SLOTS) == 25
    levels = [level('resistance', lower=10, upper=10)]
    below = step(levels, 9.8, '11:20')
    morning = step(levels, 10.2, '11:30', below['state'])
    afternoon = step(levels, 10.2, '13:10', morning['state'])
    assert types(afternoon) == [('pressure_breakout', 'observed')]
    assert afternoon['state']['continuity'] == 'continuous'
    gap = step(levels, 10.2, '13:20', morning['state'])
    assert types(gap) == [] and gap['state']['continuity'] == 'reseeded'
    assert types(step(levels, 10.2, '13:30', gap['state'])) == [('pressure_breakout', 'observed')]


def test_changed_level_is_initialized_while_unchanged_levels_continue():
    manual = level('resistance', lower=10, upper=10)
    automatic = level('resistance', lower=10, upper=10, key='auto:one:1',
                      source_kind='automatic_zone', source_id='zone-one')
    first = step([manual, automatic], 9.8, '09:30')
    second = step([manual, automatic], 10.2, '09:40', first['state'])
    changed = {**manual, 'lower': 9.9, 'upper': 9.9, 'revision': 2}
    result = step([changed, automatic], 10.2, '09:50', second['state'])
    assert [item['rule_key'] for item in result['observations']] == ['auto:one:1']


def test_narrow_zone_keeps_original_inside_and_buffer_interrupts_the_streak():
    levels = [level(lower=10, upper=10.001)]
    inside = step(levels, 10.0005, '09:30')
    assert inside['state']['levels'][levels[0]['key']]['observed_position'] == 'inside'
    first = step(levels, 10.02, '09:40', inside['state'])
    neutral = step(levels, 10.005, '09:50', first['state'])
    assert neutral['state']['levels'][levels[0]['key']]['observed_position'] == 'buffer'
    again = step(levels, 10.02, '10:00', neutral['state'])
    assert types(again) == []
    confirmed = step(levels, 10.02, '10:10', again['state'])
    assert types(confirmed) == [('support_reclaim', 'observed')]
    assert confirmed['observations'][0]['evidence']['parameters']['applied_buffer'] == pytest.approx(10.0005 * .001)


@pytest.mark.parametrize('slot,minutes', [('09:40', 10), ('11:30', 120), ('13:10', 130), ('15:00', 240)])
def test_volume_clock_excludes_lunch(slot, minutes):
    assert rules._volume_evidence({'volume': 100}, slot, 200)['elapsed_ratio'] == minutes / 240


@pytest.mark.parametrize('volume,average,pace,share', [
    (20, 240, 'pace_matched', 20 / 240),
    (19, 240, 'pace_below', 19 / 240),
    (20, None, 'unknown', None),
    (None, 240, 'unknown', None),
])
def test_volume_pace_filters_confirmation_when_average_is_known(volume, average, pace, share):
    levels = [level('resistance')]
    first = step(levels, 9.8, '09:30')
    second = step(levels, 10.2, '09:40', first['state'])
    third = step(levels, 10.3, '09:50', second['state'], average=average, volume=volume, turnover=None)
    if average and pace != 'pace_matched':
        assert types(third) == []
        assert third['state']['levels'][levels[0]['key']]['pressure_streak'] == 2
        third = step(levels, 10.3, '10:00', third['state'], average=average, volume=30, turnover=300)
        assert third['observations'][0]['evidence']['volume_pace'] == 'pace_matched'
        return
    evidence = third['observations'][0]['evidence']
    assert evidence['volume_pace'] == pace
    assert evidence['cumulative_volume'] == volume
    assert evidence['prev_5d_avg_volume'] == average
    assert evidence['daily_volume_share'] == share


@pytest.mark.parametrize('kind,stage,expected', [
    ('resistance', 'approaching_breakout', 'breakout_pullback'),
    ('support', 'breakout_pullback', 'breakout_pullback'),
    ('support', 'range_oscillation', 'support_reclaim'),
])
@pytest.mark.parametrize('has_prior_breakout', [True, False])
def test_capture_confirms_after_two_recovery_samples_and_requires_a_prior_breakout_for_support(kind, stage, expected, has_prior_breakout):
    proof = {'prior_breakout': {'date': '2026-11-30', 'close': 10.08}} if has_prior_breakout else {}
    if kind == 'support' and not has_prior_breakout:
        expected = 'support_reclaim'
    zone = level(kind, lower=10, upper=10.05, evidence=proof)
    state = None
    for index, (slot, price, high, low, vwap) in enumerate([
            ('09:30', 10.15, 10.15, 10.10, 10.125),
            ('09:40', 10.04, 10.15, 10.04, 10.10),
            ('09:50', 10.15, 10.16, 10.04, 10.12),
            ('10:00', 10.20, 10.20, 10.04, 10.13),
            ('10:10', 10.21, 10.21, 10.04, 10.14),
    ]):
        volume = 100 * (index + 1)
        result = step([zone], price, slot, state, setup_stage=stage, ma10=10.06, average=2000,
                      high=high, low=low, open=10.11, previous_close=10.08, volume=volume,
                      turnover=vwap * volume)
        state = result['state']
        assert types(result) == ([(expected, 'observed')] if slot == '10:00' else [])
        if slot == '10:00':
            evidence = result['observations'][0]['evidence']
            assert evidence['qualifying_sample']['slot_key'] == '09:40'
            assert evidence['setup_stage'] == stage and evidence['vwap'] == pytest.approx(10.13)
            assert evidence['ma10'] == 10.06 and evidence['previous_close'] == 10.08
            assert evidence['volume_pace'] == 'pace_matched'


@pytest.mark.parametrize('kind,stage,expected', [
    ('resistance', 'approaching_breakout', 'breakout_pullback'),
    ('support', 'breakout_pullback', 'breakout_pullback'),
    ('support', 'range_oscillation', 'support_reclaim'),
])
@pytest.mark.parametrize('previous,opening,ma10,volume', [
    pytest.param(10.20 / .99, 10.12, 10.09, 400, id='down-1pct'),
    pytest.param(10.20 / 1.0005, 10.12, 10.09, 400, id='up-0.05pct'),
    pytest.param(10.08, 10.22, 10.09, 400, id='below-open'),
    pytest.param(10.08, 10.12, 10.09, 80, id='light-volume'),
    pytest.param(10.08, 10.12, 10.22, 400, id='below-ma10'),
])
def test_rebound_gate_blocks_confirmation_and_rechecks_on_next_sample(kind, stage, expected, previous, opening, ma10, volume):
    zone = level(kind, lower=10, upper=10.05, evidence={'prior_breakout': {'date': '2026-11-30', 'close': 10.08}})
    state = None
    for slot, price, low, cumulative in [
        ('09:30', 10.15, 10.10, 40),
        ('09:40', 10.04, 10.04, 50),
        ('09:50', 10.15, 10.04, 60),
        ('10:00', 10.20, 10.04, volume),
        ('10:10', 10.50, 10.04, 500),
    ]:
        result = step([zone], price, slot, state, setup_stage=stage, ma10=ma10, average=2000,
                      high=max(opening, 10.15, price), low=low, open=opening, previous_close=previous,
                      volume=cumulative, turnover=cumulative * 10.11)
        state = result['state']
        assert types(result) == ([(expected, 'observed')] if slot == '10:10' else [])


def test_support_retest_retained_without_the_selected_stage_is_reclassified():
    zone = level('support', lower=10, upper=10.05, evidence={'prior_breakout': {'date': '2026-11-30', 'close': 10.08}})
    touch = step([zone], 10.04, '09:30', setup_stage='breakout_pullback')
    recovered = step([zone], 10.15, '09:40', touch['state'], setup_stage='breakout_pullback')
    assert recovered['state']['levels'][zone['key']]['retest_streak'] == 1
    result = step([zone], 10.20, '09:50', recovered['state'], setup_stage='range_oscillation')
    assert types(result) == [('support_reclaim', 'observed')]
    assert result['state']['levels'][zone['key']]['retest_sample'] is None


def test_pressure_breakout_checks_open_vwap_high_and_does_not_confirm_before_0950():
    zone = level('resistance', lower=10, upper=10)
    seed = step([zone], 10, '09:30')
    first = step([zone], 10.04, '09:40', seed['state'])
    for extra in ({'open': 10.05}, {'turnover': 10060}, {'high': 10.30}, {'high': None}):
        assert types(step([zone], 10.04, '09:50', first['state'], **extra)) == []
    assert types(step([zone], 10.02, '09:50', first['state'])) == []
    assert types(step([zone], 10.04, '09:50', first['state'])) == [('pressure_breakout', 'observed')]


@pytest.mark.parametrize('record_previous', [True, False])
def test_pressure_breakout_requires_two_samples_at_or_above_1_5_percent(record_previous):
    zone = level('resistance', lower=100, upper=100)
    seed = step([zone], 100, '09:30', previous_close=100)
    reference = {'previous_close': 100} if record_previous else {}
    near = step([zone], 101.49, '09:40', seed['state'], **reference)
    assert near['state']['levels'][zone['key']]['pressure_streak'] == (0 if record_previous else 1)
    first = step([zone], 101.50, '09:50', near['state'], previous_close=100)
    assert types(first) == []
    assert types(step([zone], 101.49, '10:00', first['state'], previous_close=100)) == []
    assert types(step([zone], 101.50, '10:00', first['state'], previous_close=100)) == [
        ('pressure_breakout', 'observed')]


@pytest.mark.parametrize('patch', [
    {'valid': False, 'reason': '该股没有新鲜报价'},
    {'latest_price': None}, {'latest_price': float('nan')}, {'latest_price': True},
    {'price_basis': 'forward_event_affine'}, {'trade_date': '2026-11-12'},
    {'received_at_ms': stamp('09:40', day='2026-11-12')},
    {'source_time_ms': stamp('09:40', day='2026-11-12')},
    {'source_time_ms': None, 'quality': 'quote_time'},
    {'source_time_ms': stamp('09:50')},
    {'source_time_ms': stamp('09:30')},
    {'instrument_id': '002187'},
])
def test_bad_or_stale_quote_keeps_prior_valid_state_and_leaves_gap(patch):
    levels = [level('resistance', lower=10, upper=10)]
    first = step(levels, 9.8, '09:30')
    original = deepcopy(first['state'])
    invalid = step(levels, 10.2, '09:40', first['state'], **patch)
    assert invalid['observations'] == [] and invalid['unknowns']
    assert invalid['state'] == original and first['state'] == original
    resumed = step(levels, 10.2, '09:50', invalid['state'])
    assert resumed['observations'] == []


def test_batch_only_time_can_be_null_but_quote_time_is_retained_when_available():
    levels = [level('resistance', lower=10, upper=10)]
    first = step(levels, 9.8, '09:30', source_time_ms=None)
    second = step(levels, 10.2, '09:40', first['state'], source_time_ms=None)
    third = step(levels, 10.3, '09:50', second['state'], source_time_ms=None)
    assert types(third) == [('pressure_breakout', 'observed')]
    assert third['observations'][0]['source_time_ms'] is None
    assert third['observations'][0]['evidence']['quality'] == 'batch_time_only'
    timed = step(levels, 10.3, '09:50', second['state'], quality='quote_time')
    assert timed['observations'][0]['evidence']['quality'] == 'quote_time'


@pytest.mark.parametrize('skew,accepted', [(0, True), (5000, True), (5001, False)])
def test_batch_clock_skew_matches_capture_tolerance_without_rewriting_source_time(skew, accepted):
    levels = [level('resistance', lower=10, upper=10)]
    first = step(levels, 9.8, '09:30')
    second = step(levels, 10.2, '09:40', first['state'])
    received = stamp('09:50') + 1000
    result = step(levels, 10.2, '09:50', second['state'], source_time_ms=received + skew)
    if accepted:
        assert types(result) == [('pressure_breakout', 'observed')]
        assert result['observations'][0]['source_time_ms'] == received + skew
        assert result['observations'][0]['evidence']['current_sample']['quality'] == 'batch_time_only'
        assert result['observations'][0]['evidence']['parameters']['source_clock_skew_ms'] == 5000
    else:
        assert result['observations'] == [] and result['unknowns']


def test_replay_reversed_slot_and_day_or_stock_changes_cannot_reuse_old_path():
    levels = [level('resistance', lower=10, upper=10)]
    first = step(levels, 9.8, '09:40')
    for slot in ('09:40', '09:30'):
        result = step(levels, 10.2, slot, first['state'])
        assert result['observations'] == [] and result['unknowns']
        assert result['state'] == first['state']
    another_stock = step(levels, 10.2, '09:50', first['state'], instrument_id='600001.SH')
    assert another_stock['observations'] == []
    tomorrow = rules.evaluate_snapshot(levels, quote(10.2, '09:50', trade_date='2026-11-16',
        received_at_ms=stamp('09:50', day='2026-11-16') + 1000,
        source_time_ms=stamp('09:50', day='2026-11-16')), first['state'], trade_date='2026-11-16', slot_key='09:50')
    assert tomorrow['observations'] == []


def test_invalid_duplicate_and_incomparable_levels_are_unknown_without_losing_valid_ones():
    good = level('resistance', lower=10, upper=10, key='good')
    invalid = [level(key=['bad']), None, level(key='bad-range', lower=11, upper=10),
               level(key='future', baseline_date='2026-11-16'),
               level(key='adjusted', price_basis='forward_event_affine')]
    duplicated = level(key='duplicated')
    first = step([good], 9.8, '09:30')
    second = step([good], 10.2, '09:40', first['state'])
    result = step([good, *invalid, duplicated, duplicated], 10.2, '09:50', second['state'])
    assert [item['rule_key'] for item in result['observations']] == ['good']
    assert {item['rule_key'] for item in result['unknowns']} == {None, 'bad-range', 'future', 'adjusted', 'duplicated'}
    assert set(result['state']['levels']) == {'good'}


def observation(key, *, lower=10, upper=10, **extra):
    return {'instrument_id': SYMBOL, 'trade_date': DAY, 'slot_key': '09:40',
            'type': 'pressure_breakout', 'phase': 'observed', 'episode': '09:40',
            'observed_at_ms': stamp('09:40') + 1000, 'source_time_ms': stamp('09:40'),
            'price': 10.2, 'lower': lower, 'upper': upper,
            'source_kind': 'manual_line', 'source_id': key, 'rule_key': key,
            'label': key, 'title': '盘中采样越过压力', 'revision': 1,
            'sampling_only': True, 'evidence': {'source': key}, **extra}


def test_merge_keeps_manual_and_automatic_times_revisions_and_evidence_separate():
    manual = observation('manual')
    automatic = observation('automatic', lower=9.9, upper=10.1,
                            source_kind='automatic_zone', revision='zones-v1',
                            observed_at_ms=stamp('09:50') + 1000, source_time_ms=stamp('09:50'))
    original = deepcopy([manual, automatic])
    merged = rules.merge_observations([manual, automatic, deepcopy(manual)])
    assert len(merged) == 1 and merged[0]['sampling_only'] is True
    assert merged[0]['lower'] == merged[0]['upper'] == 10
    assert len(merged[0]['sources']) == 2
    assert {source['source_kind'] for source in merged[0]['sources']} == {'manual_line', 'automatic_zone'}
    assert {source['observed_at_ms'] for source in merged[0]['sources']} == {stamp('09:40') + 1000, stamp('09:50') + 1000}
    assert {source['revision'] for source in merged[0]['sources']} == {1, 'zones-v1'}
    assert merged[0]['first_observed_at_ms'] == stamp('09:40') + 1000
    assert merged[0]['last_observed_at_ms'] == stamp('09:50') + 1000
    assert [manual, automatic] == original
    merged[0]['sources'][0]['evidence']['changed'] = True
    assert [manual, automatic] == original


@pytest.mark.parametrize('patch', [
    {'lower': 11, 'upper': 11}, {'type': 'support_breakdown'}, {'phase': 'holding'},
    {'instrument_id': '600001.SH'}, {'trade_date': '2026-11-12'},
])
def test_merge_preserves_distinct_levels_directions_phases_stocks_and_days(patch):
    assert len(rules.merge_observations([observation('a'), observation('b', **patch)])) == 2


def test_merge_cannot_grow_a_chain_into_one_unrelated_price_zone():
    items = [observation('a', lower=9.9, upper=10),
             observation('b', lower=10, upper=10.1),
             observation('c', lower=10.1, upper=10.2)]
    merged = rules.merge_observations(items)
    assert len(merged) == 2 and max(len(item['sources']) for item in merged) == 2
    assert rules.merge_observations(list(reversed(items))) == merged


def test_input_quotes_states_and_levels_are_not_mutated():
    levels = [level()]
    first = step(levels, 10, '09:30')
    prior = step(levels, 10.2, '09:40', first['state'])
    current_quote = quote(10.3, '09:50')
    inputs = deepcopy([levels, current_quote, prior['state']])
    result = rules.evaluate_snapshot(levels, current_quote, prior['state'], trade_date=DAY, slot_key='09:50',
                                     rules_version=rules.LEGACY_VERSION)
    assert [levels, current_quote, prior['state']] == inputs
    result['observations'][0]['evidence']['level_evidence']['changed'] = True
    result['state']['last_quote']['latest_price'] = 0
    assert [levels, current_quote, prior['state']] == inputs


def strict_step(zone, price, slot, state=None, *, average=1000, ma10=9.9,
                setup='approaching_breakout', context='fuyao-head-revision', rules_version=rules.V4, **fields):
    volume = (rules.SLOT_POSITIONS[slot] + 1) * 100
    quote_values = {
        'trade_date': DAY, 'open': 9.95, 'high': 10.3, 'low': 9.94,
        'previous_close': 9.95, 'volume': volume, 'turnover': volume * 10,
        'source_sha256': 'a' * 64, 'previous_close_comparison': {'published_previous_close': 9.95},
    }
    return rules.evaluate_snapshot([zone], quote(price, slot, **{**quote_values, **fields}), state,
                                   trade_date=DAY, slot_key=slot, prev_5d_avg_volume=average,
                                   setup_stage=setup, ma10=ma10, context=context, rules_version=rules_version)


def test_v4_pressure_needs_two_same_session_frames_and_keeps_recovery_receipt_immutable():
    zone = level('resistance', lower=10, upper=10)
    inside = strict_step(zone, 10, '11:20')
    morning = strict_step(zone, 10.24, '11:30', inside['state'])
    afternoon = strict_step(zone, 10.26, '13:10', morning['state'])
    assert not morning['observations'] and not afternoon['observations']
    confirmed = strict_step(zone, 10.25, '13:20', afternoon['state'])
    event, = confirmed['observations']
    assert event['type'] == 'pressure_breakout'
    proof = event['evidence']
    assert proof['rules_version'] == rules.V4 and proof['confirmation'] == 'confirmed'
    assert proof['previous_slot_key'] == '13:10' and proof['qualifying_sample']['slot_key'] == '11:20'
    faded = strict_step(zone, 9.98, '13:30', confirmed['state'])
    first = strict_step(zone, 10.25, '13:40', faded['state'])
    again = strict_step(zone, 10.26, '13:50', first['state'])
    statuses = [item['state']['levels'][zone['key']]['confirmations']['pressure_breakout']
                for item in (confirmed, faded, first, again)]
    assert statuses == ['active', 'faded', 'faded', 'active']
    assert not any(item['observations'] for item in (faded, first, again))


@pytest.mark.parametrize('field', [
    'open', 'high', 'low', 'previous_close', 'volume', 'turnover', 'average',
    'previous_close_comparison', 'source_sha256', 'source_time_ms', 'context',
])
@pytest.mark.parametrize('slot', ['09:40', '09:50'])
def test_v4_missing_field_in_either_frame_keeps_breakout_silent(field, slot):
    zone = level('resistance', lower=10, upper=10)
    prior = strict_step(zone, 10, '09:30')['state']
    first = strict_step(zone, 10.23, '09:40', prior, **({field: None} if slot == '09:40' else {}))
    last = strict_step(zone, 10.25, '09:50', first['state'], **({field: None} if slot == '09:50' else {}))
    assert not last['observations']
    assert (first if slot == '09:40' else last)['state']['confirmation_reason']


@pytest.mark.parametrize('interruption', ['missing', 'out_of_order', 'new_head', 'new_source', 'ex_rights'])
def test_v4_interruption_cannot_join_earlier_streak(interruption):
    zone = level('resistance', lower=10, upper=10)
    inside = strict_step(zone, 10, '09:30')
    first = strict_step(zone, 10.23, '09:40', inside['state'])
    prior = first['state']
    changes = {}
    if interruption in ('missing', 'out_of_order', 'ex_rights'):
        rejected = strict_step(zone, 10.24, '09:40' if interruption == 'out_of_order' else '09:50',
                               prior, **({} if interruption == 'out_of_order' else {
                                   'valid': False, 'reason': '除权' if interruption == 'ex_rights' else '缺报'}))
        assert rejected['state']['continuity'] == 'interrupted'
        # Even if evaluated again immediately after a rejected replay, prior state cannot bridge it.
        prior = rejected['state']
    elif interruption == 'new_head':
        changes['context'] = 'fuyao-new-head-or-config'
    else:
        changes['quality'] = 'quote_time'
    second = strict_step(zone, 10.25, '09:50', prior, **changes)
    assert not second['observations'] and second['state']['continuity'] == 'reseeded'


@pytest.mark.parametrize('missing', [None, 'prior_breakout', 'ma10', 'retest'])
def test_v4_frozen_prior_high_and_retest_are_distinct_from_ordinary_support(missing):
    proof = {'prior_breakout': {'date': '2026-11-11', 'close': 10.12}}
    zone = level('support', lower=9.95, upper=10, evidence={} if missing == 'prior_breakout' else proof)
    fields = {'setup': 'breakout_pullback', 'open': 10, 'low': 9.995,
              'ma10': None if missing == 'ma10' else 9.9}
    prior = strict_step(zone, 10.1 if missing == 'retest' else 10, '09:30', **fields)
    first = strict_step(zone, 10.23, '09:40', prior['state'], **fields)
    last = strict_step(zone, 10.25, '09:50', first['state'], **fields)
    assert not first['observations']
    if missing is None:
        event, = last['observations']
        assert event['type'] == 'breakout_pullback' and event['evidence']['confirmation'] == 'confirmed'
    else:
        assert not last['observations']
        if missing == 'prior_breakout':
            assert last['state']['levels'][zone['key']]['support_observation']['current']['slot_key'] == '09:50'


def opening_frames(path, *, version=rules.VERSION, changes=None, kind='resistance'):
    zone = level(kind, lower=10, upper=10)
    first_above = path == 'first_quote_above_pressure'
    state = None
    frames = []
    for slot, price, low in [('09:30', 10.16 if first_above else 9.90, 9.89),
                             ('09:40', 10.25, 9.79), ('09:50', 10.26, 9.79)]:
        fields = {'rules_version': version, 'low': low, **(changes or {}).get(slot, {})}
        frame = strict_step(zone, price, slot, state, **fields)
        frames.append(frame)
        state = frame['state']
    return zone, frames


@pytest.mark.parametrize('path', ['first_quote_above_pressure', 'below_to_above_pressure'])
def test_opening_confirmation_requires_three_samples_and_preserves_the_original_receipt(path):
    zone, frames = opening_frames(path)
    assert not frames[0]['observations'] and not frames[1]['observations']
    confirmation, = frames[2]['observations']
    assert confirmation['type'] == 'pressure_breakout' and confirmation['slot_key'] == '09:50'
    proof = confirmation['evidence']
    assert proof['opening_path'] == path and proof['opening_sample']['slot_key'] == '09:30'
    assert proof['opening_sample']['quote']['source_sha256'] == 'a' * 64
    assert proof['previous_slot_key'] == '09:40' and proof['current_sample']['latest_price'] == 10.26
    assert proof['rules_version'] == rules.VERSION and '先后未知' in proof['reason']
    after = frames[2]['state']
    assert after['levels'][zone['key']]['breakout_sample'] is None
    for slot, price, status in [('10:00', 10.26, 'active'), ('10:10', 10, 'faded'),
                                ('10:20', 10.25, 'faded'), ('10:30', 10.26, 'active')]:
        next_frame = strict_step(zone, price, slot, after, rules_version=rules.VERSION, low=9.79)
        assert not next_frame['observations']
        after = next_frame['state']
        assert after['levels'][zone['key']]['confirmations']['pressure_breakout'] == status
    assert all(not f['observations'] for f in opening_frames(path, version=rules.V4)[1])


@pytest.mark.parametrize('changes', [
    {'09:30': {'valid': False}}, {'09:30': {'source_sha256': None}},
    {'09:30': {'rules_version': rules.V4}}, {'09:30': {'context': 'another-generation'}},
    {slot: {'open': 10.01} for slot in ('09:30', '09:40', '09:50')},
    {slot: {'previous_close': 10.01, 'previous_close_comparison': {'published_previous_close': 10.01}}
     for slot in ('09:30', '09:40', '09:50')},
    {'09:40': {'turnover': None}}, {'09:50': {'average': 10000}},
    {'09:50': {'low': 9.78}}, {'09:50': {'low': 9.85}}, {'09:50': {'high': 11}},
])
@pytest.mark.parametrize('path', ['first_quote_above_pressure', 'below_to_above_pressure'])
def test_opening_confirmation_does_not_bridge_ineligible_samples_or_wait_until_a_later_slot(path, changes):
    zone, frames = opening_frames(path, changes=changes)
    assert not frames[-1]['observations']
    later = strict_step(zone, 10.26, '10:00', frames[-1]['state'], rules_version=rules.VERSION, low=9.78)
    assert not later['observations']


def test_support_cannot_use_the_opening_pressure_path():
    assert all(not f['observations'] for f in opening_frames('below_to_above_pressure', kind='support')[1])
