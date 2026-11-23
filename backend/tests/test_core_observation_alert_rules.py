"""Synthetic pure reducer inputs only; no product/demo data or network."""
from copy import deepcopy
from datetime import datetime
import json

import pytest

from app.services import core_observation_alert_rules as rules
from app.services import core_observation_sampling as sampling

DAY = '2026-11-20'
SYMBOL = '002242.SZ'


def stamp(slot, second=0, day=DAY):
    return int(datetime.fromisoformat(f'{day}T{slot}:{second:02d}+08:00').timestamp() * 1000)


def step(slot, price, previous=None, *, batch=False, revision=1, plan='same-plan', day=DAY,
         observed=None, changes=None, state_changes=None, context_changes=None):
    q = {'instrument_id': SYMBOL, 'source_id': 'fuyao', 'trade_date': day, 'price_basis': 'none',
         'valid': True, 'latest_price': price, 'previous_close': 10, 'open': 9.9,
         'high': max(11.2, price), 'low': min(9.5, price), 'volume': 100000,
         'source_time_ms': stamp(slot, 6, day), 'received_at_ms': stamp(slot, 7, day),
         'quote_time_ms': None if batch else stamp(slot, 5, day)}
    q.update(changes or {})
    state = sampling.evaluate_sample(q, trade_date=day, slot_key=slot,
        scheduled_at_ms=stamp(slot, day=day), deadline_at_ms=stamp(slot, 20, day),
        config_revision=revision, plan_signature=plan)
    state.update(state_changes or {})
    return rules.evaluate_alert_sample(q, state, previous, context={
        'observed_at_ms': stamp(slot, 8, day) if observed is None else observed,
        'name': '仅用于纯规则测试', 'capture_context': 'a'*64, **(context_changes or {})})


def sequence(values, *, batch=False, previous=None, **kwargs):
    state = previous
    events = []
    for slot, price in values:
        result = step(slot, price, state, batch=batch, **kwargs)
        state = result['state']
        events.extend(result['events'])
    return state, events


def test_reclaim_is_two_real_samples_after_below_not_a_first_above_quote_or_trade_signal():
    state, events = sequence([('09:30', 9.8), ('09:31', 10.1)])
    assert not events and state['above_run'] == 1
    result = step('09:32', 10.2, state)
    event, = result['events']
    assert event['type'] == 'price_reclaim_clue' and event['evidence']['evidence_strength'] == 'security_time'
    assert event['evidence']['reference_kind'] == 'previous_close' and event['evidence']['reference_price'] == 10
    assert event['evidence']['basis_date'] == DAY and event['evidence']['reference_at_ms'] == stamp('09:30', 7)
    assert [x['latest_price'] for x in event['evidence']['samples']] == [10.1, 10.2]
    assert event['evidence']['minute_signals_verified'] is False
    assert event['evidence']['signal_status'] == 'observation_only'
    assert '不能证明期间连续承接' in event['detail']
    assert not sequence([('09:30', 10.1), ('09:31', 10.2)])[1]


def test_batch_only_clue_requires_price_change_and_labels_unknown_security_clock_everywhere():
    state, events = sequence([('09:30', 9.8), ('09:31', 10.1), ('09:32', 10.1)], batch=True)
    assert not events
    result = step('09:33', 10.2, state, batch=True)
    event, = result['events']
    assert event['type'] == 'price_reclaim_clue'
    assert '两批采样价' in event['title'] and '时刻待核验' in event['title']
    assert '证券报价时刻未知' in event['detail']
    assert event['evidence']['evidence_strength'] == 'batch_time_only'
    assert event['evidence']['quote_time_ms'] is None
    assert all(s['quote_time_ms'] is None for s in event['evidence']['samples'])
    assert event['evidence']['security_time_verified'] is False
    assert [s['latest_price'] for s in event['evidence']['samples']] == [10.1, 10.2]


@pytest.mark.parametrize('batch', [True, False])
@pytest.mark.parametrize('lag_ms', [1000, 5000])
def test_boundary_lag_is_shared_by_new_samples_saved_references_and_pair_proofs(batch, lag_ms):
    state = None
    for slot, price in [('09:31', 9.8), ('09:32', 10.1), ('09:33', 10.2)]:
        source = stamp(slot) - lag_ms
        result = step(slot, price, state, batch=batch, changes={
            'source_time_ms': source, 'quote_time_ms': None if batch else source})
        assert result['state']['valid'] is True
        state = result['state']
    event, = result['events']
    assert event['type'] == 'price_reclaim_clue'
    assert event['evidence']['reference_at_ms'] == stamp('09:31', 7)
    assert event['evidence']['samples'][0]['source_time_ms'] == stamp('09:32') - lag_ms
    assert event['evidence']['samples'][1]['source_time_ms'] == stamp('09:33') - lag_ms
    assert event['evidence']['minute_signals_verified'] is False
    assert event['evidence']['evidence_strength'] == ('batch_time_only' if batch else 'security_time')


@pytest.mark.parametrize('slot,changes,reason', [
    ('09:31', {'source_time_ms': stamp('09:31') - 5001}, 'invalid_batch_clock'),
    ('09:31', {'quote_time_ms': stamp('09:31') - 5001}, 'invalid_security_clock'),
    ('09:30', {'source_time_ms': stamp('09:30') - 1}, 'invalid_batch_clock'),
    ('13:00', {'source_time_ms': stamp('13:00') - 1}, 'invalid_batch_clock'),
    ('09:30', {'quote_time_ms': stamp('09:30') - 1}, 'invalid_security_clock'),
    ('13:00', {'quote_time_ms': stamp('13:00') - 1}, 'invalid_security_clock'),
    ('09:31', {'received_at_ms': stamp('09:31') - 1}, 'invalid_batch_clock'),
    ('09:31', {'source_time_ms': stamp('09:31', 13)}, 'invalid_batch_clock'),
])
def test_alert_revalidation_keeps_strict_receipt_session_freshness_and_future_bounds(slot, changes, reason):
    result = step(slot, 10.2, changes=changes, state_changes={'valid': True})
    assert result['events'] == [] and result['state']['reason'] == reason


def test_reclaim_loss_and_low_risk_are_independent_but_each_only_once_per_security_day():
    values = [('09:30', 9.8), ('09:31', 10.1), ('09:32', 10.2),
              ('09:33', 9.9), ('09:34', 9.8), ('09:35', 9.4), ('09:36', 9.3),
              ('09:37', 10.1), ('09:38', 10.2), ('09:39', 9.9), ('09:40', 9.8)]
    state, events = sequence(values, batch=True)
    assert [e['type'] for e in events] == ['price_reclaim_clue', 'price_loss_clue', 'price_low_risk_clue']
    assert len({e['dedupe_key'] for e in events}) == 3
    risk = events[-1]
    assert risk['severity'] == 'risk' and risk['evidence']['reference_price'] == 9.5
    assert risk['evidence']['reference_at_ms'] == stamp('09:30', 7)
    assert '此前五日结构低点' in risk['watch_next'][0]
    # Editing settings/research may reset evidence runs, never the day's ledger.
    state, repeated = sequence([('09:41', 9.8), ('09:42', 10.1), ('09:43', 10.2)],
                               batch=True, previous=state, revision=2, plan='revised-plan')
    assert not repeated and set(state['emitted']) == rules.TYPES
    assert len(json.dumps(state).encode()) < 4096


@pytest.mark.parametrize('reference', ['open', 'observed_high'])
def test_only_actual_same_day_raw_fallback_references_are_used(reference):
    changes = {'previous_close': None}
    if reference == 'observed_high':changes.update(open=None, high=9.9)
    first = step('09:30', 9.8, changes=changes)['state']
    next_changes = {'previous_close': None, **({'open': None} if reference == 'observed_high' else {})}
    second = step('09:31', 10.1, first, changes=next_changes)['state']
    event, = step('09:32', 10.2, second, changes=next_changes)['events']
    assert event['evidence']['reference_kind'] == reference and event['evidence']['reference_price'] == 9.9


def test_absent_reference_fields_and_old_adjusted_daily_levels_never_fill_a_price_reference():
    state = None
    for slot, price in [('09:30', 9.8), ('09:31', 10.1), ('09:32', 10.2)]:
        result = step(slot, price, state, changes={'previous_close': None, 'open': None, 'high': None, 'low': None},
            context_changes={'daily_frozen_levels': [{'price': 10, 'date': '2026-11-19', 'price_basis': 'forward'}]})
        state = result['state']
        assert not result['events'] and state['reference'] is None and state['low_reference'] is None


@pytest.mark.parametrize('changes', [
    {'valid': False}, {'trade_date': '2026-11-19'}, {'price_basis': 'forward'},
    {'latest_price': float('nan')}, {'source_time_ms': None}, {'received_at_ms': None},
    {'received_at_ms': stamp('09:32', 20)}, {'source_time_ms': stamp('09:32', 20)},
    {'quote_time_ms': stamp('09:32', 10)}, {'quote_time_ms': True},
    {'high': float('inf')}, {'low': 20},
])
def test_invalid_or_late_evidence_breaks_runs_and_cannot_alert(changes):
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1)])
    result = step('09:32', 10.2, state, changes=changes)
    assert not result['events'] and result['state']['valid'] is False and result['state']['reason']
    assert result['state']['above_run'] == result['state']['below_run'] == result['state']['low_run'] == 0
    assert state['above_run'] == 1  # no mutation of an accepted prior record


def test_historical_valid_states_and_missing_observation_clock_never_create_live_events():
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1)])
    stale = step('09:32', 10.2, state, observed=stamp('09:33', 8))
    assert stale['events'] == [] and stale['state']['reason'] == 'not_current_sample_minute'
    missing = step('09:32', 10.2, state, context_changes={'observed_at_ms': None})
    assert missing['events'] == [] and missing['state']['valid'] is False


@pytest.mark.parametrize('batch', [False, True])
def test_missing_slot_or_lunch_requires_two_new_adjacent_readings(batch):
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1)], batch=batch)
    gap = step('09:33', 10.2, state, batch=batch)
    assert not gap['events'] and gap['state']['above_run'] == 1
    assert len(step('09:34', 10.3, gap['state'], batch=batch)['events']) == 1
    state, _ = sequence([('11:28', 9.8), ('11:29', 10.1)], batch=batch)
    lunch = step('13:00', 10.2, state, batch=batch)
    assert not lunch['events'] and lunch['state']['above_run'] == 1
    assert len(step('13:01', 10.3, lunch['state'], batch=batch)['events']) == 1


@pytest.mark.parametrize('change', [{'revision': 2}, {'plan': 'changed-plan'}])
def test_changed_research_or_config_does_not_complete_an_old_pair(change):
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1)])
    changed = step('09:32', 10.2, state, **change)
    assert not changed['events'] and changed['state']['above_run'] == 1
    assert not step('09:33', 10.3, changed['state'], **change)['events']  # no below reading in the new context


def test_duplicate_clock_keeps_high_water_and_breaks_the_next_pair():
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1)])
    duplicate = step('09:31', 10.2, state)
    assert duplicate['state']['reason'] == 'duplicate_or_reordered_clock' and not duplicate['events']
    assert duplicate['state']['last_source_time_ms'] == state['last_source_time_ms']
    first = step('09:32', 10.2, duplicate['state'])
    assert not first['events'] and first['state']['above_run'] == 1
    assert len(step('09:33', 10.3, first['state'])['events']) == 1


def test_clock_strength_changes_cannot_promote_a_batch_pair_to_security_timed_evidence():
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1)], batch=True)
    fresh = step('09:32', 10.2, state)
    assert not fresh['events'] and fresh['state']['above_run'] == 1
    event, = step('09:33', 10.3, fresh['state'])['events']
    assert event['evidence']['evidence_strength'] == 'security_time'
    assert all(s['quote_time_ms'] is not None for s in event['evidence']['samples'])


def test_changed_provider_reference_is_reseeded_without_losing_or_comparing_the_old_threshold():
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1)])
    result = step('09:32', 10.3, state, changes={'previous_close': 10.2, 'low': 9.4})
    assert not result['events'] and result['state']['above_run'] == 1
    assert result['state']['reference']['price'] == 10.2
    assert result['state']['low_reference']['price'] == 9.4
    assert result['state']['seen_below'] is False


def test_gap_after_a_reclaim_does_not_delete_the_saved_clue_but_needs_two_new_loss_readings():
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1), ('09:32', 10.2)])
    invalid = step('09:33', 9.9, state, changes={'valid': False})
    first = step('09:34', 9.8, invalid['state'])
    assert not first['events'] and first['state']['reclaimed'] is True
    lost, = step('09:35', 9.7, first['state'])['events']
    assert lost['type'] == 'price_loss_clue'


def test_equality_is_not_a_crossing_and_bad_saved_state_cannot_grow_or_inject_evidence():
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.0), ('09:32', 10.0)])
    assert not state['above_run'] and not state['reclaimed']
    bad = deepcopy(state)
    bad.update(above_run='invalid', low_run={}, emitted=[{}, 'price_reclaim_clue'], unused='x'*100000)
    bad['last_sample']['unused'] = 'x'*100000
    result = step('09:33', 10.1, bad)
    assert not result['events'] and len(json.dumps(result['state']).encode()) < 4096
    assert 'unused' not in result['state']['last_sample']


def test_open_correction_breaks_the_pair_even_when_previous_close_was_the_reference():
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1)])
    changed = step('09:32', 10.2, state, changes={'open': 9.7})
    assert changed['events'] == [] and changed['state']['above_run'] == 1
    assert changed['state']['reason'] == 'session_anchor_reseeded'
    assert changed['state']['reference']['formed_at_ms'] == stamp('09:32', 7)
    assert changed['state']['seen_below'] is False
    assert step('09:33', 10.3, changed['state'], changes={'open': 9.7})['events'] == []


def test_non_raw_price_basis_invalidates_and_clears_the_frozen_references():
    state, _ = sequence([('09:30', 9.8), ('09:31', 10.1)])
    changed = step('09:32', 10.2, state, changes={'price_basis': 'forward'})
    assert not changed['events'] and changed['state']['valid'] is False
    assert changed['state']['reference'] is None and changed['state']['low_reference'] is None
    assert changed['state']['anchor_fields'] == {}
    fresh = step('09:33', 10.3, changed['state'])
    assert not fresh['events'] and fresh['state']['reference']['formed_at_ms'] == stamp('09:33', 7)


@pytest.mark.parametrize('changed', ['source_signature', 'head', 'calendar_sha256'])
def test_changed_capture_source_head_or_calendar_cannot_complete_an_old_pair(changed):
    from app.core import digest
    origin = {'source_signature': 'a'*64, 'head': {'business_date': '2026-11-19', 'snapshot_id': 'first'},
              'calendar_sha256': 'b'*64}
    signature = digest(origin)
    state, events = sequence([('09:30', 9.8), ('09:31', 10.1)], context_changes={'capture_context':signature})
    assert not events
    value = deepcopy(origin)
    value[changed] = {'business_date':'2026-11-19','snapshot_id':'second'} if changed == 'head' else 'f'*64
    new_signature = digest(value)
    new = step('09:32', 10.2, state, context_changes={'capture_context':new_signature})
    assert not new['events'] and new['state']['above_run'] == 1
    assert new['state']['reference']['formed_at_ms'] == stamp('09:32',7)
    assert new['state']['capture_context'] == new_signature
    assert not step('09:33',10.3,new['state'],context_changes={'capture_context':new_signature})['events']


@pytest.mark.parametrize('signature', [None, '', 'old-source', 'A'*64, 'a'*63, 'a'*65])
def test_missing_or_invalid_capture_binding_is_not_a_new_price_clue(signature):
    state, _ = sequence([('09:30',9.8),('09:31',10.1)])
    result=step('09:32',10.2,state,context_changes={'capture_context':signature})
    assert not result['events'] and result['state']['valid'] is False
    assert result['state']['reason'] == 'invalid_capture_context'
    assert result['state']['reference'] is None
    assert result['state']['last_source_time_ms'] == state['last_source_time_ms']


def test_capture_context_change_keeps_daily_dedupe_but_new_evidence_names_new_context():
    state, prior = sequence([('09:30',9.8),('09:31',10.1),('09:32',10.2)])
    assert len(prior)==1
    state, events = sequence([('09:33',9.8),('09:34',10.1),('09:35',10.2)], previous=state,
                            context_changes={'capture_context':'f'*64})
    assert not events and 'price_reclaim_clue' in state['emitted']
    state, events = sequence([('09:36',9.9),('09:37',9.8)], previous=state,
                            context_changes={'capture_context':'f'*64})
    event, = events
    assert event['type']=='price_loss_clue' and event['evidence']['capture_context']=='f'*64
