"""Every example is synthetic. Test counterevidence independently of the focus ranking."""
from copy import deepcopy

import pytest

from app.services import review_theme_history as history, review_theme_roles as roles
from app.services.review_theme_order import Tape
from test_review_focus import point
from test_review_theme_history import snap, KEY
from test_review_theme_history_sources import DAYS
from test_review_themes import A, B, C, D, E, F, G, H, I, J, K


def session(i, first, second=None, *, live=False, missing=0):
    shot = snap(0, first, second or {}, missing=missing)
    shot.point = point(DAYS[i], '1030' if live else 'close')
    for k in first.keys() | (second or {}).keys():
        shot.quotes[k].update(change_pct=10.)
    return history.Session(shot, KEY)


def tape(s, early=(A,), later=(), gap=False):
    slots = ['0935', '0945', '1000', '1030'] if not s.close else [
        '0935', '0945', '1000', '1030', '1100', 'noon', '1330', '1400', '1430', 'close']
    first = {k: '0935' if k in early else '1000' if k in later else slots[-1] for k in s.ids}
    return Tape(len(slots), [k for k in slots if k != '0945' or not gap], first)


def run(*ss, earlier=None, current=None, prices=None):
    times = {s.snapshot.point['date']: tape(s) for s in ss}
    if earlier:
        times[ss[-2].snapshot.point['date']] = earlier
    if current:
        times[ss[-1].snapshot.point['date']] = current
    quotes = {k: {'state': 'normal', 'change_pct': 1.} for k in ss[-2].ids} if len(ss) >= 2 else {}
    return roles.build(ss, len(ss) > 1 and not history._issue(*ss[-2:]), times, quotes | (prices or {}))


@pytest.mark.parametrize('heights, finding', [
    ({}, 'early'), ({A: 1}, 'early'), ({A: 2, B: 1, C: 1}, 'early'),
    ({A: 3}, 'narrow'), ({A: 5, B: 1}, 'narrow'), ({A: 4, B: 4, C: 2}, 'tied'),
    ({A: 4, B: 2, C: 1}, 'observed')])
def test_height_alone_cannot_establish_leadership(heights, finding):
    result = run(session(1, heights))
    assert result['finding'] == finding
    assert result['risk'] is result['low'] is result['support'] is result['follow'] is None


def test_cross_branch_response_not_same_as_own_peers():
    now = session(1, {A: 5}, {B: 3, C: 2, D: 1, E: 1})
    r = run(now, current=tape(now, (A, B)))
    assert r['finding'] == 'cross'
    row, = r['order']['rows']
    assert (row['together'], row['after'], row['same_branch']) == (1, 3, 0)
    assert run(now, current=tape(now, (A, B, C, D)))['finding'] == 'few'
    assert run(now, current=tape(now, (D,), (A,)))['finding'] == 'behind'


def test_recheck_freezes_yesterdays_followers_including_lost_names():
    old = session(0, {A: 3, B: 1, C: 1}, {D: 1})
    cur = session(1, {A: 4, B: 2, E: 1}, {D: 2, F: 1})
    r = run(old, cur)
    assert r['finding'] == 'repeated'
    assert r['support']['total'] == 2 and r['support']['same_branch'] == 1
    follow = r['follow']
    assert (follow['after'], follow['same_branch'], follow['promoted'], follow['same_advanced']) == (3, 2, 2, 1)
    assert follow['high_advanced'] and follow['unknown'] == 0
    assert {k['instrument_id'] for k in follow['examples']} == {B, D}
    assert run(old, cur, earlier=tape(old, gap=True))['finding'] != 'repeated'
    assert run(old, cur, current=tape(cur, gap=True))['finding'] == 'gap'
    live = session(1, {A: 4, B: 2, E: 1}, {D: 2, F: 1}, live=True)
    assert run(old, live)['finding'] == 'observed'
    del cur.snapshot.quotes[C]
    u = run(old, cur)
    assert u['finding'] != 'repeated' and u['follow']['unknown'] == u['low']['missing'] == 1
    assert u['low']['total'] == 3 and u['low']['promoted'] == 2


def test_prior_high_close_conflict_only_withholds_that_advance():
    prior = session(0, {A: 4, B: 1, C: 1})
    today = session(1, {B: 2, D: 1, E: 1})
    normal = run(prior, today)['follow']
    assert normal['high_advanced'] is False
    today.snapshot.feedback_conflicts[A] = '本档报价与来源池冲突'
    result = run(prior, today)
    assert result['follow'] == normal | {'high_advanced': None}
    assert result['follow']['high'] == prior.stock(A)
    assert result['low']['missing'] == 0 and result['low']['promoted'] == 1
    assert roles.build([prior, today], True, {}, {})['follow'] is None
    # Neither an earlier slot nor a different source for the same day borrows this warning.
    live = session(1, {B: 2, D: 1, E: 1}, live=True)
    other = session(1, {B: 2, D: 1, E: 1})
    other.snapshot.point['snapshot_id'] = 'other-close'
    for comparison in (live, other):
        assert run(prior, comparison)['follow'] == normal
    assert run(prior, today)['follow']['high_advanced'] is None


def test_disputed_follower_keeps_the_original_cohort_and_confirmed_promotions():
    prior = session(0, {A: 3, B: 1, C: 1, D: 2})
    now = session(1, {A: 4, B: 2, E: 1})
    original = run(prior, now)
    assert original['finding'] == 'repeated'
    now.snapshot.feedback_conflicts.update({C: '收盘冲突', D: '收盘冲突'})
    result = run(prior, now)
    assert result['follow'] == original['follow'] | {'unknown': 2}
    assert result['low'] == original['low'] | {'missing': 1}
    assert result['support'] == original['support'] and result['risk'] == original['risk']
    assert result['follow']['high_advanced'] is True and result['follow']['same_advanced'] == 1
    assert result['finding'] == 'observed'


def test_change_of_theme_or_board_count_cannot_supply_an_advance():
    prior = session(1, {A: 3, B: 1, C: 1}, {E: 1})
    for current in (session(2, {A: 4, C: 2}, {B: 2}), session(2, {A: 4, B: 3, C: 2})):
        res = run(prior, current)
        assert res['support'] is res['low'] is None
        assert res['follow']['high_advanced'] is None and res['follow']['unknown'] == 3
        assert res['finding'] != 'repeated'


def test_early_start_recent_return_lag_and_other_branches_cannot_be_conflated():
    origin = session(0, {A: 1})
    left = session(1, {A: 2}, {C: 1})
    base = session(2, {A: 3, E: 1}, {F: 1})
    first = session(3, {A: 4, B: 1, C: 1, D: 1}, {G: 1})
    now = session(4, {A: 5, B: 2, C: 2, D: 2}, {G: 2})
    left.snapshot.quotes[D]['change_pct'] = 21
    before = deepcopy(first.snapshot)
    low = run(origin, left, base, first, now)['low']
    assert low['total'] == low['promoted'] == 4
    assert low['counts'] == dict(lag=1, parallel=1, restart=1, cross=1, unknown=0, early=0)
    assert len(low['examples']) == 3
    lag, restarted, cross = low['examples']
    assert lag['instrument_id'] == B and lag['change_pct'] == 2.01 and lag['reference_pct'] == 21.
    assert lag['reference']['instrument_id'] == A
    assert restarted['instrument_id'] == C and restarted['prior_height'] == 1 and restarted['prior_date'] == DAYS[1]
    assert cross['instrument_id'] == G and first.snapshot == before
    assert run(base, first, now)['low']['counts']['unknown'] == 4
    assert run(left, base, first, now)['low']['counts']['unknown'] == 3
    earlier = session(0, {A: 1, B: 3})
    rechecked = run(earlier, left, base, first, now)['low']
    assert rechecked['counts']['lag'] == 0 and rechecked['counts']['restart'] == 2
    assert rechecked['examples'][0]['prior_date'] == DAYS[0]
    del earlier.snapshot.quotes[D]
    assert run(earlier, left, base, first, now)['low']['counts']['unknown'] == 1
    del base.snapshot.quotes[B]
    assert run(origin, left, base, first, now)['low']['counts']['lag'] == 0
    assert run(origin, left, base, first, now)['low']['counts']['unknown'] == 1


def test_later_day_cannot_bestow_a_high_on_the_base():
    left = session(0, {A: 1})
    base = session(1, {A: 2, C: 1, D: 1})
    first = session(2, {A: 3, B: 1})
    today = session(3, {A: 4, B: 2, D: 1})
    assert run(left, base, first, today)['low']['counts']['early'] == 1
    assert run(left, base, first)['low']['counts']['lag'] == 0
    assert run(left, base, first, session(3, {A: 4, B: 2, D: 1}, missing=1))['finding'] == 'unknown'


def test_all_yesterday_highs_and_not_just_visible_tops_count_toward_risk():
    prior = session(0, {A: 5, B: 4, C: 4, D: 3, E: 3, F: 3, G: 3, H: 2, I: 1, J: 1})
    today = session(1, {A: 6, I: 2, J: 2, K: 1})
    prices = {A: dict(state='limit_up', change_pct=10), B: dict(state='normal', change_pct=-4.99),
              C: dict(state='unknown', change_pct=-9.99), D: dict(state='normal', change_pct=-5),
              E: dict(state='limit_down', change_pct=-4.97), F: dict(state='normal', change_pct=-8.5),
              G: dict(state='normal', change_pct=-6.2), H: dict(state='limit_down', change_pct=-10)}
    result = run(prior, today, prices=prices)
    risk = result['risk']
    assert (risk['total'], risk['negative'], risk['unknown']) == (7, 4, 1)
    assert [s['instrument_id'] for s in risk['examples']] == [E, F, G]
    assert result['support']['total'] == 2 and result['finding'] != 'repeated'
    prior.partial = True
    assert run(prior, today, prices=prices)['risk'] is None


def test_early_appearances_without_valid_quotes_and_later_disagreement():
    now = session(1, {A: 3, B: 1, C: 1, D: 1})
    seen = Tape(3)
    seen.add('0935', now.stocks, {A: 3, D: 2}, {B: {'amount': 1}})
    seen.add('0945', now.stocks, {A: 3, B: 1}, {})
    seen.add('close', now.stocks, {k: now.height(k) for k in now.ids}, {})
    result = run(now, current=seen)
    row = result['order']['rows'][0]
    assert row['after'] == 1 and row['unknown'] == 2 and result['finding'] == 'gap'
    seen.unknown.add(A)
    assert run(now, current=seen)['finding'] == 'unseen'


def test_timings_are_shared_and_limited_to_two_dates(monkeypatch):
    chain = [session(i, {A: i + 3, B: 1, C: 1}) for i in range(5)]
    calls = []
    def read(conn, shot, now):
        calls.append(shot.point['date'])
        return Tape(1)
    monkeypatch.setattr(roles.timing, 'read', read)
    roles.evidence(None, [chain] * 12, None, None)
    assert calls == [DAYS[4], DAYS[3]]


def test_tracks_bind_each_board_to_its_own_date_and_keep_missing_quotes():
    earlier, before = session(0, {C: 2}), session(1, {A: 2, C: 3})
    prior = session(2, {A: 3, B: 1, C: 4})
    today = session(3, {A: 4, B: 2, D: 1})
    earlier.stocks[A] = dict(height=1, name='别的题材')
    del earlier.snapshot.quotes[B]
    result = run(earlier, before, prior, today, prices={C: dict(state='normal', change_pct=-6)})
    by_id = {row['instrument_id']: row['cells'] for row in result['tracks']}
    assert list(by_id) == [A, C, B]
    assert by_id[A][0] == 'outside'
    assert by_id[B][:2] == [None, 0]
    assert by_id[B][-1] == dict(height=2, branch='旧支')
    assert by_id[C][-1] == 0
    assert [cell['height'] for cell in by_id[C][:-1]] == [2, 3, 4]
    assert result['risk']['negative'] == 1
    earlier.partial = True
    assert run(earlier, before, prior, today)['tracks'][0]['cells'][0] is None


def test_tied_tracks_are_samples_and_not_all_highs():
    old = session(1, {A: 3, B: 3, C: 3, D: 3, E: 1, F: 1, G: 1, H: 1})
    new = session(2, {A: 4, B: 4, E: 2, F: 2, G: 2, H: 2})
    data = run(old, new, prices={D: dict(state='limit_down', change_pct=-9.98)})
    assert data['finding'] == 'tied'
    assert [row['instrument_id'] for row in data['tracks']] == [A, B, D, C, E, F]
    assert data['low']['promoted'] == data['support']['total'] == 4


@pytest.mark.parametrize('stage', ['evidence', 'build'])
def test_optional_evidence_failure_keeps_the_history(monkeypatch, stage):
    snapshot = session(0, {A: 3, B: 1, C: 1}).snapshot
    def unavailable(*args):
        raise ValueError('optional source not verifiable')
    monkeypatch.setattr(roles, 'evidence', lambda *args: ({}, {}))
    monkeypatch.setattr(roles, stage, unavailable)
    expected = history.project([snapshot], None, [KEY])
    assert history.project([snapshot], None, [KEY], conn=object()) == expected
