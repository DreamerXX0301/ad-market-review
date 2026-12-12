"""Synthetic frozen cohorts. No real names, durable writes, or external services."""
from contextlib import contextmanager
from copy import deepcopy
import sqlite3

import pytest

from app.services import review_theme_history as history, review_theme_transition as transitions
from app.services.review_theme_map import Group
from test_review_focus import point
from test_review_theme_history import KEY, snap, walk
from test_review_themes import A, B, C, D, E, F, G, H, I, J, K, scene


DAYS = ('2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10', '2026-11-11')


def event(*rows, i=0):
    data = walk(*rows)['transition']
    assert data['key'] == KEY and data['point'] == rows[-1].point
    return data['events'][i]


@pytest.mark.parametrize(('start', 'end'), [
    ({A: 2, B: 1, C: 1}, {A: 3}), ({A: 5, B: 2}, {A: 6}),
    ({A: 3, B: 1, C: 1}, {A: 4, B: 2, D: 1}),
])
def test_no_node_without_an_established_group_and_a_divergence(start, end):
    assert 'transition' not in walk(snap(0, start, {}), snap(1, end, {}))


def test_through_divergence_and_same_branch_participation_are_separate():
    a = snap(0, {A: 3, B: 1, C: 1}, {D: 1, E: 1})
    b = snap(1, {A: 4, B: 2}, {D: 2})
    c = snap(2, {A: 5, F: 1}, {D: 3, E: 1})
    assert event(a, b)['kind'] == 'hold' and event(a, b)['checks'] == []
    follow, = event(a, b, c)['checks']
    assert (follow['high'], follow['peers'], follow['same']) == (1, 1, 0)
    assert [x['instrument_id'] for x in follow['examples']] == [A, D]
    c = snap(2, {A: 5, B: 3}, {D: 3, E: 1})
    follow, = event(a, b, c)['checks']
    assert (follow['high'], follow['peers'], follow['same']) == (1, 2, 1)
    assert [x['instrument_id'] for x in follow['examples']] == [A, B]


def test_losing_some_tied_highs_is_not_a_takeover_even_beyond_the_three_displayed():
    row = event(snap(0, {A: 4, B: 4, C: 4}, {D: 4, E: 2}), snap(1, {}, {D: 5, E: 3}))
    assert (row['kind'], row['held'], row['prior']) == ('split', 1, None)


@pytest.mark.parametrize(('other', 'kind'), [(False, 'within'), (True, 'across')])
def test_unique_second_tier_only_and_prior_classification_is_preserved(other, kind):
    first = snap(0, {A: 6, C: 1} if other else {A: 6, B: 5, C: 1}, {B: 5} if other else {})
    second = snap(1, {C: 2} if other else {B: 6, C: 2}, {B: 6} if other else {})
    third = snap(2, {E: 1, F: 1, G: 1}, {})
    before = event(first, second)
    assert before['held'] == 0 and before['kind'] == kind
    assert before['prior']['instrument_id'] == B and before['prior']['height'] == 5
    data = walk(first, second, third)['transition']
    assert len(data['events']) == 1
    yesterday, = data['events']
    assert {**yesterday, 'checks': []} == before
    check, = yesterday['checks']
    assert (check['high'], check['peers'], check['same']) == (0, 0, None)


@pytest.mark.parametrize(('start', 'end', 'kind'), [
    ({A: 5, B: 3, C: 2}, {C: 3}, 'change'),
    ({A: 5, B: 3, C: 3}, {B: 4, C: 4}, 'change'),
    ({A: 5, B: 5, C: 3}, {C: 4}, 'change'),
    ({A: 5, B: 3, C: 1}, {C: 2, D: 1}, 'gap'),
])
def test_ties_skipped_tiers_and_missing_height_do_not_award_a_position(start, end, kind):
    row = event(snap(0, start, {}), snap(1, end, {}))
    assert row['kind'] == kind and not row['prior']


def test_a_new_event_does_not_hide_yesterdays_failed_handoff():
    rows = [snap(0, {A: 6, B: 5, C: 1}, {}), snap(1, {B: 6, C: 2, D: 1}, {}),
            snap(2, {E: 1, F: 1, G: 1}, {})]
    data = walk(*rows)['transition']['events']
    assert [r['kind'] for r in data] == ['gap', 'within']
    check, = data[1]['checks']
    assert check['state'] == 'verified' and check['high'] == check['peers'] == 0
    # Late arrivals and restarts don't count, even if the roster later has a gap.
    after = snap(2, {B: 1, G: 2}, {}, missing=1)
    after.point = point(DAYS[4], 'close')
    follow = event(*rows, after, i=-1)['checks'][-1]
    assert follow['state'] == 'verified' and follow['high'] == follow['peers'] == 0


@pytest.mark.parametrize('cause', ['quote', 'height', 'relabel', 'lost', 'unseen'])
def test_missing_quote_skipped_height_and_new_attribution_are_not_breaks(cause):
    left, right = snap(0, {A: 4, B: 3, C: 1}, {}), snap(1, {B: 4}, {})
    if cause == 'quote':
        del right.quotes[A]
    if cause == 'height':
        right.stocks[B]['height'] = 5
    if cause == 'relabel':
        right = snap(1, {}, {B: 4})
    if cause == 'lost':
        right.groups[KEY].missing = 1
    if cause == 'unseen':
        right = snap(1, {G: 4}, {})
    row = event(left, right)
    assert row['kind'] == 'unknown' and row['held'] is None and row['reason'] and not row['checks']


def test_pending_does_not_turn_into_failure_and_no_leap_over_missing_quote():
    a = snap(0, {A: 3, B: 2, C: 1}, {})
    b = snap(1, {A: 4, B: 3}, {})
    c = snap(2, {A: 5}, {}, live=True)
    assert event(a, b, c)['checks'] == [dict(state='pending', date=c.point['date'])]
    c.point = point(c.point['date'], 'close')
    del c.quotes[B]
    d = snap(2, {A: 6}, {})
    d.point = point(DAYS[4], 'close')
    row = event(a, b, c, d)
    assert [q['state'] for q in row['checks']] == ['unknown', 'unknown']
    assert all('high' not in q and 'peers' not in q for q in row['checks'])


def frame(i, old, rising, *, live=False):
    stock = scene({**old, **rising}, index=1)
    stock.point = point(DAYS[i], '1030' if live else 'close')
    stock.groups = {
        KEY: Group('旧', '共同原因', {'甲': set(old)}),
        'next': Group('新', '共同原因', {'乙': set(rising)}),
    }
    return stock


def pair(recent=False):
    return [frame(0, {}, {I: 3, J: 1, K: 1} if recent else {}),
            frame(1, {A: 4, B: 2, C: 1, D: 1}, {E: 2, F: 1}),
            frame(2, {B: 3, C: 2}, {E: 3, F: 2, G: 1}),
            frame(3, {C: 3}, {E: 4, F: 3, H: 1}),
            frame(4, {C: 4, D: 1}, {E: 5, H: 2, J: 1})]


def at(rows, i=2):
    data = transitions.comparison(rows)
    assert data['point'] == rows[-1].point
    return next(row for row in data['events'] if row['date'] == DAYS[i])


@pytest.mark.parametrize(('recent', 'verdict'), [(True, 'return'), (False, 'shift')])
def test_pair_is_frozen_before_outcomes_and_distinguishes_a_return(recent, verdict):
    rows = pair(recent)
    saved = deepcopy(rows)
    early = at(rows[:3])
    assert early['checks'] == [] and early['earlier'] == recent
    final = at(rows)
    assert {**final, 'checks': []} == early and rows == saved
    assert [r['result'] for r in final['checks']] == ['new', verdict]
    assert [(r['kept'], r['peers']) for r in final['checks']] == [(2, 1), (1, 0)]
    assert final['checks'][1]['other'] == 1
    assert at(rows[1:])['checks'][-1]['result'] == 'new'
    assert at(rows[1:])['earlier'] is None


def test_rising_alone_without_peer_or_robust_breadth_is_not_a_shift():
    rows = pair()
    rows[3] = frame(3, {C: 3}, {E: 4, H: 1, I: 1})
    assert at(rows)['checks'][-1]['result'] == 'new'
    rows = pair()
    rows[4] = frame(4, {C: 4}, {E: 5, I: 1, J: 1})
    assert at(rows)['checks'][-1]['result'] == 'new'
    rows = pair()
    rows[2].stocks[G]['name'] = '*ST样本'
    assert at(rows)['checks'][0]['supported'] is False
    assert at(rows)['checks'][-1]['result'] == 'new'


@pytest.mark.parametrize(('old', 'rising', 'outcome'), [
    ({C: 3, A: 1, D: 1}, {E: 4, F: 3, G: 2}, 'both'),
    ({C: 3, A: 1, D: 1}, {}, 'old'), ({}, {E: 4}, 'neither'), ({}, {E: 4, H: 1, G: 2}, 'new'),
])
def test_one_sided_or_two_sided_recovery_only(old, rising, outcome):
    rows = pair()[:3] + [frame(3, old, rising)]
    assert at(rows)['checks'][0]['result'] == outcome


def test_new_first_boards_do_not_revive_a_failed_original_cohort():
    rows = pair()
    rows[3] = frame(3, {}, {G: 2, H: 1, I: 1})
    rows[4] = frame(4, {}, {H: 2, I: 2, E: 1})
    # No new first board can reach three without a D survivor inside this two-day window.
    assert [r['result'] for r in at(rows)['checks']] == ['neither', 'neither']


def test_subtract_shared_ids_in_both_directions_before_picking_a_pair():
    rows = pair()[:3]
    rows[2].groups['next'].branches['乙'].add(B)
    rows[1].groups['next'].branches['乙'].add(B)
    assert transitions.comparison(rows) is not None
    pick = at(rows)
    assert pick['excluded'] == 1 and pick['old']['before']['sealed'] == 3
    assert pick['rising']['at']['sealed'] == 3
    # Remove a non-overlapping rise. The third seal now belongs to both labels.
    rows[2].groups['next'].branches['乙'].remove(G)
    assert transitions.comparison(rows) is None
    rows = pair()[:3]
    for s in rows[1:]:
        s.groups[KEY].branches['甲'].add(E)
    assert transitions.comparison(rows) is None


def test_aliases_partial_days_and_inconsistent_cohort_remain_unclassified():
    rows = pair()
    rows[2].groups['next'].missing = 1
    assert transitions.comparison(rows[:3]) is None
    rows = pair()
    rows[3].point = point(DAYS[3], '1030')
    assert at(rows[:4])['checks'] == [dict(date=DAYS[3], state='pending')]
    rows = pair()
    rows[3].groups['next'].branches['乙'].remove(F)
    assert all(q['state'] == 'unknown' and 'result' not in q for q in at(rows)['checks'])


def test_read_contract_keeps_prior_features_when_optional_evidence_is_too_large(monkeypatch):
    rows = pair()

    @contextmanager
    def local():
        conn = sqlite3.connect(':memory:', isolation_level=None)
        try:
            conn.executescript('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=5000;')
            yield conn
        finally:
            conn.close()

    def get():
        last = rows[-1].point
        return history.read(last['date'], 'close', last['snapshot_id'], [KEY], connection=local)

    monkeypatch.setattr(history.review_theme_history_sources, 'load', lambda *a, **kw: (rows, None, None))
    monkeypatch.setattr(history.review_theme_roles, 'evidence', lambda *a: ({}, {}))
    actual = get()
    assert actual['comparison']['events'] and actual['items'][0]['transition']['events']
    monkeypatch.setattr(transitions, 'comparison', lambda ss: 'x' * 262144)
    thin = get()
    assert 'comparison' not in thin and 'transition' not in thin['items'][0]
    assert thin['items'][0]['linkage'] == actual['items'][0]['linkage']
    assert thin['items'][0]['days'] == actual['items'][0]['days']


def test_off_list_review_keeps_the_original_break_for_two_closes_only():
    rows = [frame(0, {A: 4, B: 3, C: 1}, {}), frame(1, {}, {}), frame(2, {}, {}),
            frame(3, {}, {}), frame(4, {}, {})]
    origin = event(*rows[:2])
    assert origin['kind'] == 'gap'
    for size in (3, 4):
        past = rows[:size]
        items = history.project(past, None, [])
        later, = history._followups(past, None, items)
        assert later['key'] == KEY and not later['yesterday'] and not items
        assert later['days'][-1]['sealed'] == 0
        node, = later['transition']['events']
        assert {**node, 'checks': []} == origin and len(node['checks']) == size-2
        assert all(c['high'] == c['peers'] == 0 for c in node['checks'])
        assert not history._followups(past, None, [later])
    assert not history._followups(rows, None, [])
    # Removing the only three-board observation must not create a followup.
    assert not history._followups(rows[1:], None, [])


def test_rank_drop_does_not_remove_a_failed_high_and_live_check_remains_pending():
    a = frame(0, {A: 4, B: 2, C: 1}, {})
    b = frame(1, {A: 5}, {})
    c = frame(2, {}, {}, live=True)
    # More than six unrelated groups come into view. D's original member was a D-1 selection.
    for i in range(6):
        ids = {f'fixture-{i}-{j}' for j in range(4)}
        b.groups[f'extra-{i}'] = Group('其他', '共同原因', {'分支': ids})
        for key in ids:
            b.stocks[key] = dict(instrument_id=key, name=key, height=1, change_pct=10., reason='其他')
            b.quotes[key] = dict(change_pct=10.)
            c.quotes[key] = dict(change_pct=0.)
    items = history.project([a, b, c], None, [])
    assert len(items) == 6 and all(i['key'] != KEY for i in items)
    saved, = history._followups([a, b, c], None, items)
    assert saved['key'] == KEY and 'linkage' not in saved
    node, = saved['transition']['events']
    assert node['kind'] == 'hold' and node['checks'] == [dict(date=DAYS[2], state='pending')]
    c.point = point(DAYS[2], 'close')
    done, = history._followups([a, b, c], None, items)
    check, = done['transition']['events'][0]['checks']
    assert check['state'] == 'verified' and check['high'] == 0
    assert not history._followups([a, b, c], None, items+[done])



def test_broken_high_starts_again_at_one_outside_the_frozen_advance_cohort():
    a = frame(0, {A: 4, B: 3, C: 1}, {})
    b = frame(1, {B: 4}, {})
    b.quotes[A]['change_pct'] = -7.314
    c = frame(2, {A: 1}, {})
    d = frame(3, {A: 2}, {})
    node = event(a, b, c, d)
    assert node['kind'] == 'within'
    first, second = node['checks']
    assert all(row['peers'] == row['high'] == 0 for row in (first, second))
    recovered = first['recovery']
    assert (recovered['total'], recovered['first'], recovered['second']) == (1, 1, 0)
    assert recovered['examples'][0]['instrument_id'] == A
    assert recovered['examples'][0]['break_pct'] == -7.31
    recovered = second['recovery']
    assert (recovered['first'], recovered['second']) == (0, 1)
    assert recovered['examples'][0]['height'] == 2
    c.point = point(DAYS[2], '1030')
    assert event(a, b, c)['checks'] == [dict(date=DAYS[2], state='pending')]


def test_reseal_needs_the_same_identity_branch_and_complete_quote_path():
    a = frame(0, {A: 4, B: 4, C: 4, D: 4, E: 4}, {})
    b = frame(1, {E: 5}, {})
    c = frame(2, {A: 1, C: 3, E: 6}, {B: 1})
    del c.quotes[D]
    node = event(a, b, c)
    assert node['kind'] == 'split'
    result = node['checks'][0]
    assert result['state'] == 'unknown'  # one unrelated height is inconsistent
    r = result['recovery']
    assert (r['total'], r['first'], r['outside'], r['missing']) == (4, 1, 1, 2)
    assert r['examples'][0]['instrument_id'] == A
    d = frame(3, {A: 2, D: 1}, {})
    recovery = event(a, b, c, d, i=-1)['checks'][1]['recovery']
    assert (recovery['first'], recovery['second'], recovery['missing']) == (0, 1, 1)


def test_delayed_reseal_does_not_restore_a_broken_streak():
    a = frame(0, {A: 3, B: 2, C: 1}, {})
    b, c, d = frame(1, {}, {}), frame(2, {}, {}), frame(3, {A: 1}, {})
    first, second = event(a, b, c, d)['checks']
    assert not first['recovery']['examples'] and second['recovery']['first'] == 1
    assert not second['high'] and not second['peers']
