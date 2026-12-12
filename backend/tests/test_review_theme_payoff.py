"""Synthetic, strictly adjacent closes. Price cohorts are frozen before the session being measured."""
from copy import deepcopy

import pytest

from app.services import review_theme_payoff as payoff, review_theme_history as history
from test_review_theme_roles import A, B, C, D, E, F, G, H, I, J, K, KEY, session, tape


def value(chain, quotes=None, seen=None, earlier=None):
    if seen is None:
        seen = tape(chain[-2])
    return payoff.build(chain, not history._issue(*chain[-2:]),
                        {chain[-2].snapshot.point['date']: seen}, quotes or {}, earlier)


def prices(now, data):
    for k, v in data.items():
        now.snapshot.quotes[k] = {'change_pct': v}


def test_freeze_tiers_decline_is_distinct_from_a_failed_seal_and_positive_turnover():
    prev = session(0, {A: 5, B: 3, C: 2, D: 2, E: 1, F: 1, G: 1})
    now = session(1, {A: 6, H: 1, I: 1}, live=True)
    prices(now, {B: -10., C: -5., D: 2., E: -4.98, F: 0, G: 4.})
    q = {k: {'state': 'normal'} for k in [C, D, F, G]}
    q.update({A: dict(state='limit_up', board_count=6), B: dict(state='limit_down'), E: dict(state='limit_down')})
    original = deepcopy(prev.snapshot)
    result = value([prev, now], q)
    r = result['current']
    assert (result['point'], result['key'], result['prior_date']) == (now.snapshot.point, KEY, prev.snapshot.point['date'])
    assert r['advanced'] == r['high']['resealed'] == 1
    assert r['all'] == dict(total=7, valid=7, up=3, down=3, deep=2, limit_down=2,
                            failed=3, median_pct=0, resealed=1, board_unknown=0)
    assert r['middle']['failed'] == 2 and r['middle']['limit_down'] == 1
    assert r['middle']['median_pct'] == -5 and r['middle']['deep'] == 2
    assert [x['instrument_id'] for x in r['middle']['examples']] == [B, C, D]
    assert r['first']['down'] == 1 and r['first']['deep'] == 0 and r['first']['limit_down'] == 1
    assert r['first']['up'] == 1 and r['first']['median_pct'] == 0
    assert prev.snapshot == original


def test_market_reference_is_fixed_excludes_own_peers_and_requires_five_valid_quotes():
    a, b = session(0, {A: 4, B: 2, C: 1}), session(1, {})
    prices(b, {A: -7, B: -1, C: -10, D: -10, E: -5, F: 1, G: 3, H: 7, I: 10, J: 10})
    for k, level in {D: 2, E: 3, F: 2, G: 2, H: 3, I: 1, J: 4}.items():
        a.stocks[k] = dict(name=k, height=level)
    r = value([a, b])['current']
    assert r['middle']['outside'] == dict(total=5, valid=5, median_pct=1)
    assert r['first']['outside'] == dict(total=1, valid=1, median_pct=None)
    assert r['high']['outside']['total'] == 1
    assert r['all']['board_unknown'] == 3 and r['all']['deep'] == 2
    assert r['advanced'] == 0
    del b.snapshot.quotes[G]
    assert value([a, b])['current']['middle']['outside'] == dict(total=5, valid=4, median_pct=None)


def test_simultaneous_highs_do_not_count_as_middle_or_establish_sequence():
    a, b = session(0, {A: 3, B: 3, C: 2, D: 1}), session(1, {B: 4, C: 3, E: 1})
    prices(b, {A: -4, D: -5})
    r = value([a,b])['current']
    assert r['high']['total'] == 2 and r['high']['down'] == 1 and r['advanced'] == 1
    assert r['middle']['total'] == 1 and r['later'] is None
    unrelated = session(1, {C: 3}, {B: 4, E: 1})
    p = value([a, unrelated])['current']
    assert p['high']['resealed'] == 1 and p['advanced'] is None


@pytest.mark.parametrize('gap', [None, float('nan'), False, float('inf')])
def test_missing_or_noncomparable_is_not_flat_and_incomplete_pool_does_not_erase_price(gap):
    prev, now = session(0, {A: 3, B: 2, C: 1}), session(1, {})
    prices(now, {A: gap, B: -6})
    del now.snapshot.quotes[C]
    r = value([prev, now], {A: dict(state='limit_down'), C: dict(state='limit_down')})['current']
    assert (r['all']['valid'], r['all']['median_pct'], r['all']['board_unknown']) == (1, -6, 2)
    assert r['all']['limit_down'] == r['middle']['deep'] == 1
    assert r['first']['median_pct'] is None and not r['first']['examples']
    assert r['high']['limit_down'] == 1 and r['high']['valid'] == 0


def test_first_board_is_not_a_lag_order_and_delayed_drop_differs_from_repeat():
    base = session(0, {A: 4, B: 2, C: 1, D: 1, E: 1, F: 1})
    prev, curr = session(1, {}), session(2, {H: 1})
    prices(prev, {A: -5, B: 7, C: -2, D: 0, E: 4, F: 4})
    prices(curr, {A: -3, B: -6, C: -6, D: -5, E: -2, F: None})
    order = tape(base, early=(C,), later=(A, E))
    t = value([base, prev], seen=order)['current']
    assert (t['later']['total'], t['first']['total']) == (3, 4)
    result = value([base, prev, curr], earlier=order)
    assert result['current'] is None and result['lag']['date'] == base.snapshot.point['date']
    x, y = result['lag']['first'], result['lag']['later']
    assert (x['total'], x['valid'], x['held'], x['turned'], x['deep'], x['repeated']) == (4, 3, 2, 2, 1, 1)
    assert (y['leaders'], y['weak'], y['total'], y['valid'], y['deep'], y['repeated']) == (1, 1, 3, 2, 2, 0)
    assert y['source'] == {**base.stock(A), 'previous_pct': -5}
    assert [s['instrument_id'] for s in y['examples']] == [B, D]
    assert not value([base, prev, curr])['lag']['later']
    bad = deepcopy(order)
    bad.unknown.add(E)
    assert value([base, prev], seen=bad)['current']['later'] is None
    assert value([base, prev], seen=tape(base,gap=True))['current']['later'] is None


def test_no_false_height_or_fake_zero_on_scope_gap():
    now = session(1, {})
    assert payoff.build([now], False, {}, {}) is None
    assert value([session(0, {A: 4, B: 2, C: 1}, missing=1), now]) is None
    assert value([session(0, {}), now]) is None
    first = value([session(0, {A: 1, B: 1}), now])['current']
    assert first['first']['total'] == 2 and first['high'] is first['middle'] is first['advanced'] is None
    two = value([session(0, {A: 2, B: 1}), now])['current']
    assert two['middle'] is None and two['high']['total'] == 1 and two['advanced'] is None


def test_extra_order_is_bounded_shared_and_skips_incomplete_days(monkeypatch):
    chains = [[session(0,{A: 4, B: 2, C: 1}), session(1,{}), session(2,{})]]*12
    class Index:
        slots = payoff.sources.SLOTS[:-1]
        def execute(self, sql, args):
            assert args[1] == chains[0][0].snapshot.point['date']
            return [(k,) for k in self.slots]
    calls = []
    monkeypatch.setattr(payoff.timing, 'read', lambda conn, shot, now: calls.append(shot) or tape(chains[0][0]))
    db = Index()
    assert payoff.earlier_order(db, chains, None) is None and not calls
    db.slots = payoff.sources.SLOTS
    assert payoff.earlier_order(db, chains, None).expected == 10
    assert calls == [chains[0][0].snapshot]


def test_independent_failure_cannot_discard_history_or_linkage(monkeypatch):
    chain = [session(0, {A: 4, B: 2, C: 1}), session(1, {A: 5})]
    monkeypatch.setattr(history.review_theme_roles, 'evidence', lambda *args: ({}, {}))
    def read():
        return history.project([s.snapshot for s in chain], None, [KEY], conn=object())[0]
    result = read()
    assert result.pop('payoff')['current']['advanced'] == 1 and result['linkage']
    def broken(*args):
        raise ValueError('bad timing')
    monkeypatch.setattr(payoff, 'build', broken)
    assert read() == result


def test_lagged_first_board_follow_up_survives_delisting_and_distinguishes_rebound():
    base = session(0, {A: 3, B: 2, C: 1, D: 1, E: 1, F: 1})
    shock, down, now = session(1, {}), session(2, {}), session(3, {C: 1}, live=True)
    prices(shock, {A: 1, B: -5, C: 1, D: 0, E: -1, F: 2})
    prices(down, {C: -5, D: -7, E: -9, F: -4.99})
    prices(now, {C: 9, D: -5, E: 9, F: -9})
    initial = value([base, shock, down])
    assert initial['lag']['first']['deep'] == 2 and not initial['carry']
    shown = value([base, shock, down, now])['carry']
    assert shown['source'] == {**base.stock(B), 'previous_pct': -5}
    assert (shown['held'], shown['total'], shown['up'], shown['down']) == (3, 2, 1, 1)
    assert [(x['instrument_id'], x['start_pct'], x['previous_pct'], x['quote']['change_pct'])
            for x in shown['examples']] == [(D, 0, -7, -5), (C, 1, -5, 9)]
    del now.snapshot.quotes[D]
    partial = value([base, shock, down, now])['carry']
    assert partial['total'] == 2 and partial['valid'] == 1 and partial['down'] == 0
    assert value([base, shock, down]) == initial
    del shock.snapshot.quotes[A]
    assert value([base, shock, down, now]) is None


def test_three_severe_names_do_not_hide_a_recovery_and_unknown_remains_excluded():
    a = session(0, {A: 4, B: 3, C: 2, D: 2, E: 2, F: 2})
    b = session(1, {A: 5, H: 1, I: 1})
    prices(b, {B: -18, C: -8, D: -5, E: 1, F: None})
    row = value([a,b], {D: dict(state='limit_down')})['current']['middle']
    assert (row['valid'], row['total'], row['limit_down'], row['deep']) == (4, 5, 1, 3)
    assert [s['instrument_id'] for s in row['examples']] == [B, D, E]


def test_middle_recheck_preserves_the_losers_outside_the_new_sealed_list():
    base = session(0, {A: 4, B: 3, C: 3, D: 2, E: 2})
    prev = session(1, {A: 5, F: 1, G: 1})
    prices(prev, {B: -7., C: -2., D: 3., E: 0.})
    now = session(2, {A: 6, F: 2, G: 2})
    prices(now, {B: -1., C: 4., D: -9., E: -9.})
    first = value([base,prev])['current']['middle']
    result = value([base, prev, now])
    assert result['current']['all']['up'] == 3
    row = result['lag']['middle']
    assert (row['original'], row['total'], row['up'], row['down']) == (4, first['failed'], 1, 1)
    assert [(x['instrument_id'],x['previous_pct']) for x in row['examples']] == [(B,-7),(C,-2)]
    del now.snapshot.quotes[C]
    partial = value([base, prev, now])['lag']['middle']
    assert partial['valid'] == 1 and partial['total'] == 2
    del prev.snapshot.quotes[E]
    assert value([base, prev, now])['lag'] is None
    prices(prev, {E: 0, C: 1})
    assert value([base, prev, now])['lag'] is None
