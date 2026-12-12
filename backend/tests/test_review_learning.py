"""Synthetic ledger rows only. No worker, market files, forecasts or network."""
from copy import deepcopy
from datetime import date, datetime, timedelta
import json
import sys
from types import SimpleNamespace

import pytest

from app.services import review_learning as learning

DAYS = [(date(2025, 1, 1) + timedelta(days=i)).isoformat() for i in range(100)
        if (date(2025, 1, 1) + timedelta(days=i)).weekday() < 5]


def item(index, key='a', rank=1, **changes):
    return {
        'key': f'fixture:concept:{key}', 'name': '同名方向', 'round_id': f'round-{key}', 'rank': rank,
        'predicted': True, 'outcome': 'not_met', 'reason': '原轮独立响应不足',
        'next_date': DAYS[index + 1], 'shown_next': True, 'original_count': 4, 'retained': 2,
        'risk': False, **changes,
    }


def day(index, *items, replay=False):
    return {'date': DAYS[index], 'replay': replay, 'items': list(items)}


def project(rows, index=None):
    return learning._project(rows, rows[-1]['date'] if index is None else DAYS[index])


def test_build_reuses_bound_history_only_and_rejects_wrong_frame(monkeypatch):
    rows = [day(0, item(0)), day(1)]
    pristine = deepcopy(rows)
    conn = object()
    frame = {'version': learning.ARCHIVE_VERSION, 'trade_date': DAYS[1], 'slot': 'close', 'source_id': 'saved'}
    body = {'point': {'date': DAYS[1], 'slot': 'close', 'snapshot_id': 'saved'}}
    calls = []

    def history(connection, bound, *, limit):
        calls.append((connection, bound, limit))
        return rows

    monkeypatch.setitem(sys.modules, 'app.services.review_ledger', SimpleNamespace(history=history))
    for override in ({'version': 'old'}, {'trade_date': DAYS[0]}, {'slot': 'noon'}, {'source_id': 'other'}):
        assert learning.build(conn, frame | override, body, {})['state'] == 'unknown'
    assert calls == []
    result = learning.build(conn, frame, body, {'items': []})
    assert result == project(rows) and rows == pristine
    assert calls == [(conn, frame, 60)]
    assert json.loads(json.dumps(result, allow_nan=False)) == result


def test_appended_outcomes_do_not_leak_even_in_explanations_or_switches():
    a = day(0, item(0, outcome='met', shown_next=False))
    b = day(1, item(1, 'b', outcome='pending', next_date=None, risk=None, retained=None))
    result = project([a, b])
    later = day(1, item(1, 'b', reason='未来的原因', risk=True, retained=0))
    assert project([a, later, day(2, item(2, 'c'))], 1) == result
    assert result['windows'][0]['live']['switch_unverified'] == 1
    assert result['daily'][1]['items'] == []
    assert result['daily'][0]['items'][0]['replacement'] is None
    assert project([day(0, item(0, next_date=DAYS[2], reason='未来')), b])['state'] == 'pending'


def test_error_categories_use_separate_verified_denominators():
    rows = [
        day(0, item(0, shown_next=False, risk=True, retained=1),
            item(0, 'b', 2, predicted=False, outcome='met', shown_next=False, retained=2, risk=None),
            item(0, 'c', 3, outcome='met', shown_next=None, retained=5)),
        day(1, item(1, predicted=False, original_count=0, retained=0, risk=None)),
        day(2),
    ]
    result = project(rows)
    stats = result['windows'][0]['live']
    assert stats['baseline'] == stats['candidate'] == {
        'correct': 2, 'true_positive': 1, 'false_positive': 1, 'false_negative': 1}
    assert stats['scored'] == 4 and stats['met'] == 2
    assert stats['checks'] == {
        'dropped_met': {'count': 1, 'known': 2}, 'risk': {'count': 1, 'known': 2},
        'team_loss': {'count': 1, 'known': 2}, 'early_switch': {'count': 0, 'known': 0},
    }
    first, second, third = result['daily'][0]['items']
    assert first['risk'] and first['team_loss'] and first['reason'] == '原轮独立响应不足'
    assert second['dropped_met'] and second['team_loss'] is False
    assert third['dropped_met'] is third['team_loss'] is third['retained'] is None
    assert first['key'] != second['key'] and first['round_id'] != second['round_id']


@pytest.mark.parametrize('new_key,other,met,expected', [
    ('b', False, False, True), ('b', False, True, False),
    ('a', False, False, None), ('c', False, False, None), ('b', True, False, None),
])
def test_early_switch_needs_an_outsider_and_two_separate_maturities(new_key, other, met, expected):
    rows = [day(0, item(0, outcome='met', shown_next=False), item(0, 'c', 2)),
            day(1, item(1, new_key, round_id='new-round', outcome='met' if met else 'not_met'), replay=other),
            day(2)]
    result = project(rows)
    scored = result['daily'][0]['items'][0]
    assert scored['early_switch'] is expected
    if expected is not None:
        assert scored['replacement']['round_id'] == 'new-round'
        assert scored['replacement']['next_date'] == DAYS[2]
        if expected:
            assert scored['replacement']['reason'] == '原轮独立响应不足'
    else:
        assert scored['replacement'] is None


def test_not_mature_unbound_unknown_and_no_judgment_never_score_or_train():
    rows = [day(0, item(0, predicted=None), item(0, 'b', 2, outcome='unknown'),
                item(0, 'c', 3, next_date=DAYS[2])),
            day(1, item(1, next_date=DAYS[1])), day(2),
            day(3, item(3, outcome='pending', next_date=None)), day(4, item(4)), day(5, item(5))]
    result = project(rows)
    stats = result['windows'][0]['live']
    assert (stats['total'], stats['scored'], stats['unknown'], stats['pending'], stats['unpredicted']) == (7, 1, 3, 2, 1)
    assert stats['empty_days'] == 1 and stats['scored_days'] == 1 and stats['insufficient']
    assert stats['met'] == stats['always_negative']['true_positive'] == stats['candidate']['true_positive'] == 0
    assert stats['always_negative']['correct'] == stats['scored']
    assert result['daily'][4]['items'][0]['prior'] == 0
    assert result['state'] == 'partial'


def test_walk_forward_excludes_same_day_feedback_and_separates_ranks_and_predictions():
    rows = [day(i, item(i, outcome='not_met' if i < 5 else 'met'),
                item(i, 'b', 2, outcome='met')) for i in range(8)]
    rows[7]['items'][0]['predicted'] = False
    rows.append(day(8))
    result = project(rows)
    scored = [row['items'][0] for row in result['daily'][:-1]]
    assert scored[5]['prior'] == 4 and scored[5]['candidate'] is True
    assert scored[6]['prior'] == scored[6]['prior_errors'] == 5 and scored[6]['candidate'] is False
    assert result['daily'][6]['items'][1]['candidate'] is True
    assert scored[7]['prior'] == 0 and scored[7]['candidate'] is False
    rows[5]['items'][0]['outcome'] = rows[6]['items'][0]['outcome'] = 'not_met'
    changed = project(rows)['daily'][6]['items'][0]
    assert changed['candidate'] == scored[6]['candidate'] and changed['prior_errors'] == 5
    stats = result['windows'][0]['live']
    assert stats['changed'] == 1
    assert stats['candidate']['false_negative'] == stats['baseline']['false_negative'] + 1


def test_twenty_close_lookback_expires_and_ties_keep_baseline():
    rows = [day(i, item(i, outcome='not_met' if i < 3 else 'met')) for i in range(6)]
    rows += [day(6), day(7, item(7))] + [day(i) for i in range(8, 27)] + [day(27, item(27)), day(28)]
    result = project(rows)
    tie = result['daily'][7]['items'][0]
    assert (tie['prior'], tie['prior_errors'], tie['candidate']) == (6, 3, True)
    assert result['daily'][27]['items'][0]['prior'] == 1


def test_windows_use_one_daily_run_include_empty_closes_and_do_not_pool_replays():
    rows = [day(i, item(i), replay=i < 45) for i in range(65)]
    rows[55] = day(55)
    result = project(rows)
    assert len(result['daily']) == 60
    short, long = result['windows']
    assert result['state'] == 'available'
    assert (short['start'], short['days'], long['start'], long['days']) == (DAYS[45], 20, DAYS[5], 60)
    assert short['replay']['days'] == 0 and short['live'] == long['live']
    assert short['live']['scored'] == 18 and short['live']['pending'] == short['live']['empty_days'] == 1
    assert long['replay']['days'] == 40 and not long['replay']['insufficient']
    assert long['live']['insufficient'] and result['daily'][40]['items'][0]['prior'] == 0
    assert long['replay']['candidate']['correct'] == 34 and long['replay']['baseline']['correct'] == 0


def test_states_for_no_record_empty_board_pending_and_unverifiable():
    assert learning._project([], DAYS[1])['state'] == 'unknown'
    assert project([day(0)], 1)['state'] == 'unknown'
    assert project([day(0), day(1)])['state'] == 'empty'
    assert project([day(0, item(0))])['state'] == 'pending'
    assert project([day(0, item(0, outcome='unknown')), day(1)])['state'] == 'unknown'


def test_broken_calendar_link_limits_window_and_unknown_close_is_not_empty():
    rows = [day(0, item(0)), day(2, item(2)) | {'previous_date': DAYS[1]},
            day(3) | {'previous_date': DAYS[2], 'state': 'unknown', 'reason': '原档缺失'},
            day(4) | {'previous_date': DAYS[3]}]
    result = project(rows)
    assert result['state'] == 'unknown' and '不连续' in result['reason']
    assert result['windows'][0]['start'] == DAYS[2]
    stats = result['windows'][0]['live']
    assert stats['days'] == 3 and stats['unknown_days'] == stats['empty_days'] == 1
    assert stats['unknown'] == 1 and stats['scored'] == 0
    assert result['daily'][1]['gap'] == '原档缺失'
    assert project([day(0) | {'state': 'unknown'}])['state'] == 'unknown'


def test_late_checks_are_marked_and_never_teach_a_live_decision():
    rows = [day(i, item(i, next_replay=i == 0)) for i in range(8)]
    result = project(rows)
    assert result['daily'][0]['items'][0]['late_feedback']
    trial = result['daily'][6]['items'][0]
    assert trial['prior'] == 4 and trial['candidate'] is True
    replay = project([r | {'replay': True} for r in rows])
    trial = replay['daily'][6]['items'][0]
    assert trial['prior'] == 5 and trial['candidate'] is False


def test_next_day_receipt_alone_cannot_make_a_late_check_timely():
    rows = [day(i, item(i, next_replay=False)) for i in range(8)]
    stamp = datetime.fromisoformat(DAYS[2] + 'T00:01:00+08:00')
    rows[0]['items'][0]['checked_at_ms'] = int(stamp.timestamp() * 1000)
    result = project(rows)
    assert result['daily'][0]['items'][0]['late_feedback']
    assert result['daily'][6]['items'][0]['prior'] == 4


def test_per_day_keeps_core_evidence_and_missing_reasons_without_assuming_zero():
    rows = [day(0, item(0, risk=True, risk_events=[{'code': 'fixture', 'cause': '价格走弱'}],
                        next_count=1, retained=None, change_reason='交集不足'),
                item(0, 'b', 2, outcome='unknown', next_date=None, reason='轮次已变')), day(1)]
    result = project(rows)
    row = result['daily'][0]
    assert row['issues'] == ['同名方向 · 轮次已变']
    scored = row['items'][0]
    assert scored['risk_note'] == 'fixture 价格走弱' and scored['next_count'] == 1
    assert scored['team_loss'] is None and scored['change_reason'] == '交集不足'


def test_class_imbalance_more_correct_than_baseline_can_still_trail_always_negative():
    # Synthetic 22 x 3. Four positives in the first six sessions, nine later.
    rows = []
    for i in range(22):
        items = []
        for rank in (1, 2, 3):
            met = i in (0, 11, 15, 19) or (i == 1 and rank == 1)
            items.append(item(i, str(rank), rank, outcome='met' if met else 'not_met'))
        rows.append(day(i, *items, replay=True))
    result = project([*rows, day(22, item(22), replay=True)])
    stats = result['windows'][1]['replay']
    assert (stats['scored'], stats['met'], stats['pending']) == (66, 13, 1)
    assert stats['baseline']['correct'] == stats['baseline']['true_positive'] == 13
    assert stats['candidate'] == {'correct': 43, 'true_positive': 4, 'false_positive': 14, 'false_negative': 9}
    assert stats['always_negative'] == {
        'correct': 53, 'true_positive': 0, 'false_positive': 0, 'false_negative': 13}
    for window in result['windows']:
        for group in ('live', 'replay'):
            sample = window[group]
            for key in ('baseline', 'candidate', 'always_negative'):
                rule = sample[key]
                assert rule['true_positive'] + rule['false_negative'] == sample['met']
                assert rule['correct'] + rule['false_positive'] + rule['false_negative'] == sample['scored']
