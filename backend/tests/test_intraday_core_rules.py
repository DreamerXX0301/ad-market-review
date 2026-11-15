from datetime import datetime

import pytest

from app.services.intraday_core_rules import evaluate_core_status
from app.services.intraday_monitor_rules import CHINA


LEVELS = {'observation_price': 10, 'maximum_price': 10.30, 'invalidation_price': 9.70}


def timestamp(slot):
    return int(datetime.fromisoformat(f'2026-11-13T{slot}').replace(tzinfo=CHINA).timestamp() * 1_000)


def quote(slot, price, **fields):
    return {'slot_key': slot, 'at_ms': timestamp(slot), 'price': price, 'comparable': True, **fields}


def topic(slot='09:45', **fields):
    return {'state': 'strong', 'observed_at_ms': timestamp(slot), 'snapshot_id': 'actual-observation',
            'member_coverage_pct': 86, **fields}


def test_reclaim_needs_a_sample_at_the_reference_and_two_following_samples():
    samples = [quote('09:40', 10), quote('09:50', 10.10), quote('10:00', 10.30, change_pct=3)]
    assert evaluate_core_status(LEVELS, samples[:2], topic())['state'] == 'waiting_price'
    assert evaluate_core_status(LEVELS, samples[1:], topic())['state'] == 'waiting_price'
    ready = evaluate_core_status(LEVELS, samples, topic())
    assert ready['state'] == 'ready_for_review'
    assert ready['quote'] == {'slot_key': '10:00', 'at_ms': timestamp('10:00'), 'price': 10.30, 'change_pct': 3}
    assert ready['topic']['member_coverage_pct'] == 86


@pytest.mark.parametrize('break_sample', [None, quote('09:50', 9.10, comparable=False),
                                          quote('09:50', 10.01, tradability='one_price')])
def test_gaps_or_unusable_samples_reset_then_new_sequence_can_confirm(break_sample):
    samples = [quote('09:40', 10)]
    if break_sample is not None:
        samples.append(break_sample)
    samples.extend([quote('10:00', 10.10), quote('10:10', 10.20)])
    assert evaluate_core_status(LEVELS, samples, topic())['state'] == 'waiting_price'
    samples.extend([quote('10:20', 9.80), quote('10:30', 10.01), quote('10:40', 10.02)])
    assert evaluate_core_status(LEVELS, samples, topic('10:30'))['state'] == 'ready_for_review'


def test_price_ceiling_resets_and_observed_breach_invalidates_even_after_recovery():
    samples = [quote('09:40', 10), quote('09:50', 10.31)]
    assert evaluate_core_status(LEVELS, samples, None)['state'] == 'over_maximum'
    samples.extend([quote('10:00', 10.10), quote('10:10', 10.20)])
    assert evaluate_core_status(LEVELS, samples, topic())['state'] == 'waiting_price'
    samples.extend([quote('10:20', 9.69), quote('10:30', 10.01), quote('10:40', 10.02)])
    invalid = evaluate_core_status(LEVELS, samples, topic('10:30'))
    assert invalid['state'] == 'invalidated'
    assert invalid['quote']['slot_key'] == '10:20'


@pytest.mark.parametrize('observation', [None, topic('09:34'), topic('10:30'), topic('10:00', state='weak')])
def test_missing_old_future_or_weak_topic_cannot_confirm_stock(observation):
    samples = [quote('10:00', 10), quote('10:10', 10.10), quote('10:20', 10.20)]
    assert evaluate_core_status(LEVELS, samples, observation)['state'] == 'waiting_topic'


def test_market_sampling_is_adjacent_across_lunch_and_topic_age_excludes_break():
    samples = [quote('11:20', 10), quote('11:30', 10.10), quote('13:10', 10.20)]
    assert evaluate_core_status(LEVELS, samples, topic('11:00'))['state'] == 'ready_for_review'


def test_replayed_source_clock_cannot_confirm_continuation():
    samples = [quote('09:40', 10, source_time_ms=timestamp('09:40')),
               quote('09:50', 10.10, source_time_ms=timestamp('09:50')),
               quote('10:00', 10.11, source_time_ms=timestamp('09:50'))]
    assert evaluate_core_status(LEVELS, samples, topic())['state'] == 'waiting_price'


def test_invalid_levels_and_latest_missing_sample_stay_unknown():
    samples = [quote('09:40', 10), quote('09:50', 10.10), quote('10:00', None)]
    assert evaluate_core_status(LEVELS, samples, topic())['state'] == 'unknown'
    assert evaluate_core_status({**LEVELS, 'maximum_price': 10}, samples[:2], topic())['state'] == 'unknown'
