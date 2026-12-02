"""Five-minute rules over synthetic, already validated minute records."""
import pytest

from app.services import core_observation_alert_rules as rules
from app.services import core_observation_sampling as sampling

BASIS, DAY = '2026-11-19', '2026-11-20'
ACTION = {'basis_date': BASIS, 'trade_date': DAY, 'coverage_known': True, 'action_dates': []}


def level(price, scope):
    return {'price': price, 'scope': scope, 'reference_date': BASIS}


def frozen(mode):
    return {'quote': {'date': BASIS, 'close': 10, 'low': 8, 'high': 12},
            'analysis': {'basis_date': BASIS, 'falsification': [
                level(8.5, '结构'), *( [level(12, '突破'), level(11, '修复')] if mode == 'breakout' else [])] }}


def judgment(mode):
    return {'basis_date': BASIS, 'scenario': 'strength_continuation',
            'key_condition': level(9, '趋势')} if mode == 'holding' else {}


def evaluate(clock, values, *, mode='breakout', action=ACTION, previous=10):
    refs = rules.daily_references(frozen(mode), judgment(mode), BASIS)
    samples = {slot: {'slot_key': slot, 'latest_price': price, 'previous_close': previous}
               for slot, price in values.items()}
    return rules.evaluate(rules.closed_windows(clock), samples, refs, action, trade_date=DAY)


def test_all_48_windows_partition_the_original_minute_slots_and_close_once():
    assert len(rules.WINDOWS) == 48
    assert [slot for _, slots in rules.WINDOWS for slot in slots] == list(sampling.SLOTS)
    assert [rules.WINDOWS[i][0] for i in (0, 23, 24, 47)] == ['09:35', '11:30', '13:05', '15:00']
    for index, (end, slots) in enumerate(rules.WINDOWS):
        assert len(rules.closed_windows(slots[-1])) == index
        assert len(rules.closed_windows(slots[-1], {slots[-1]})) == index + 1
        assert len(rules.closed_windows(end)) == index + 1
    assert len(rules.closed_windows('12:00')) == 24


def test_missing_window_is_unknown_and_breaks_confirmation_without_price_fill():
    values = {'09:30': 11.5, '09:41': 12, '09:46': 12.1}
    assert evaluate('09:34', values)['close_5m'] is None
    unknown = evaluate('09:40', values)
    assert (unknown['state'], unknown['close_5m']) == ('unverified', None)
    assert evaluate('09:45', values)['state'] == 'waiting'
    assert evaluate('09:50', values)['state'] == 'triggered'


@pytest.mark.parametrize('change,previous', [({'coverage_known': False}, 10),
    ({'action_dates': [DAY]}, 10), ({}, 9.99), ({}, None)])
def test_unknown_actions_or_disagreeing_raw_prior_close_are_unverified(change, previous):
    state = evaluate('09:40', {'09:34': 11.2, '09:39': 11.3}, action={**ACTION, **change}, previous=previous)
    assert state['state'] == 'unverified' and state['reason'] == rules.ACTION_REASON
    assert state['distance_pct'] is None


@pytest.mark.parametrize('previous,verified', [(10, True), (10.005, True), (9.995, True),
    (9.994, False), (10.006, False), (None, False), (0, False)])
def test_legacy_action_check_requires_matching_raw_previous_close(previous, verified):
    result = evaluate('09:40', {'09:34': 11.2, '09:39': 11.3}, action=None, previous=previous)
    assert result['state'] == ('triggered' if verified else 'unverified')
    assert result['action_verification'] == ('previous_close_agreement' if verified else None)
    assert result['reason'] == (None if verified else rules.ACTION_REASON)
    assert evaluate('09:40', {'09:39': 11.3}, action={})['reason'] == rules.ACTION_REASON


def test_breakout_uses_closest_unreclaimed_reference_and_latest_sample_in_window():
    values = {'09:30': 11.8, '09:34': 11.005, '09:39': 11.6, '09:44': 11.7}
    assert evaluate('09:35', values)['close_5m'] == 11.005
    assert evaluate('09:40', values)['state'] == 'waiting'
    result = evaluate('09:45', values)
    assert result['state'] == 'triggered'
    assert result['key_level']['source'] == '修复'
    assert [w['sample']['slot_key'] for w in result['confirmation']['windows']] == ['09:39','09:44']


@pytest.mark.parametrize('values,kind', [
    ({'09:34': 10, '09:39': 10.2}, None),
    ({'09:34': 9.045, '09:39': 9.06}, None),
    ({'09:34': 9.045, '09:39': 9.06, '09:44': 9.07}, 'pullback'),
    ({'09:30': 9.01, '09:34': 9.06, '09:39': 9.08}, 'pullback'),
    ({'09:34': 12.01, '09:39': 12.02}, 'prior_high'),
])
def test_hold_requires_a_real_pullback_or_two_windows_above_prior_high(values, kind):
    result = evaluate('09:45' if '09:44' in values else '09:40', values, mode='holding')
    assert result['state'] == ('triggered' if kind else 'waiting')
    assert (result['confirmation'] or {}).get('kind') == kind


def test_lunch_break_and_defense_margin():
    assert evaluate('13:05', {'11:29': 11.2, '13:04': 11.3})['state'] == 'waiting'
    assert evaluate('09:35', {'09:34': 8.495})['state'] == 'waiting'
    assert evaluate('09:35', {'09:34': 8.49})['state'] == 'invalidated_today'
