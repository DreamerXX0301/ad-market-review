"""Synthetic sessions. A new set of winners must never backfill a prior cohort."""
from copy import deepcopy

import pytest

from app.services import review_theme_history as history, review_theme_renewal as renewal
from app.services import review_theme_roles as roles
from test_review_theme_roles import A, B, C, D, E, F, G, H, I, J, K, KEY, DAYS, session, tape


def run(*days, order=None):
    result = renewal.build(days, order)
    assert result['key'] == KEY and result['point'] == days[-1].snapshot.point
    return next(e for e in result['events'] if e['date'] == DAYS[2])


def cycle():
    return [
        session(0, {A: 3, B: 1}, {G: 1}),
        session(1, {A: 4, B: 2}, {C: 1}),
        session(2, {B: 3}, {D: 1, E: 1, G: 1}),
        session(3, {I: 1}, {D: 2, F: 1, G: 2, H: 1}),
        session(4, {I: 2}, {D: 3, F: 2, J: 1}),
    ]


def test_keep_origin_through_restarts_and_new_cohorts_and_expose_only_as_of_names():
    p, a, b, c, d = cycle()
    frozen = deepcopy([p, a, b, c, d])
    event = run(p, a, b)
    assert event['since'] == DAYS[0] and event['prior_date'] == DAYS[1] and event['date'] == DAYS[2]
    assert event['steps'] == [dict(date=DAYS[2], original=1, high=0, fresh=2, restart=1, pending=0)]
    assert event['restarts'][0]['instrument_id'] == G
    assert 'lanes' not in event
    check = run(p, a, b, c, order=tape(c, (D,), (F,)))
    assert check['steps'][:1] == event['steps']
    assert check['steps'][1] == dict(date=DAYS[3], original=0, high=0, fresh=1,
                                    restart=1, pending=0, first=3, second=None, uncertain=0)
    lane = check['lanes'][0]
    assert lane['branch'] == '新支' and not lane['old_high']
    assert (lane['promoted'], lane['second'], lane['first']) == (1, None, 2)
    assert lane['order'] == dict(slot='0935', before=0, together=0, after=2)
    last = run(p, a, b, c, d)
    assert last['steps'][:-1] == check['steps']
    assert (last['steps'][2]['second'], last['steps'][2]['first']) == (2, 1)
    q = last['lanes'][0]
    assert (q['promoted'], q['second'], q['first']) == (1, 1, 1)
    assert [s['instrument_id'] for s in q['examples']] == [D, F, J]
    assert last['restarts'] == [] and last['lanes'][1]['old_high']
    assert [s.snapshot for s in (p,a,b,c,d)] == [s.snapshot for s in frozen]


def test_ladder_cannot_mix_branches_or_use_a_former_top_as_new_support():
    p, a, b, c, d = cycle()
    d = session(4, {I: 2, J: 1}, {D: 3, A: 1})
    last = run(p, a, b, c, d)
    assert last['steps'][2]['first'] == 1  # A has come back since the origin.
    assert [(x['promoted'], x['second'], x['first']) for x in last['lanes']] == [(1,0,0), (0,1,1)]
    assert A not in {s['instrument_id'] for x in last['lanes'] for s in x['examples']}


def test_even_a_different_theme_in_the_prior_market_pool_and_missing_reference_quote_matter():
    p, a, b, c, d = cycle()
    p.snapshot.stocks[E] = dict(name='其他', height=2)
    del a.snapshot.quotes[D]
    b_result = run(p, a, b)
    r = b_result['steps'][0]
    assert (r['fresh'], r['restart'], r['pending']) == (0, 2, 1)
    check = run(p,a,b,c,d)
    assert check['steps'][-1]['pending'] == 1 and 'lanes' not in check
    assert check['unresolved'][0]['instrument_id'] == D
    assert run(a,b)['steps'][0]['pending'] == 3


def test_holes_in_followers_are_not_false_support():
    p, a, b, c, d = cycle()
    del p.snapshot.quotes[F]
    del p.snapshot.quotes[J]
    end = run(p,a,b,c,d)
    assert end['steps'][-1]['uncertain'] == 2
    assert end['lanes'][0]['first'] == end['lanes'][0]['second'] == 0


@pytest.mark.parametrize('error, expected', [
    ('price', '报价待核'), ('moved', '归因变化'), ('hole', '归因不全'),
    ('skipped', '板高待核'), ('new_high', '板高待核'), ('ambiguous', '分支待核')])
def test_stop_at_the_first_failed_proof_keep_the_old_prefix(error, expected):
    p, a, b, c, d = cycle()
    if error == 'price': del c.snapshot.quotes[E]
    if error == 'moved': c.branch[D] = '另一支'
    if error == 'hole': c.partial = True
    if error == 'skipped': c.stocks[D]['height'] = 4
    if error == 'new_high': c.stocks[F]['height'] = 2
    if error == 'ambiguous': c.ambiguous = True
    result = run(p,a,b,c,d)
    assert result['steps'][0] == run(p,a,b)['steps'][0]
    assert result['steps'][1:] == [dict(date=DAYS[3], reason=expected)]
    assert 'lanes' not in result and 'restarts' not in result


def test_intraday_order_keeps_ties_and_earlier_stocks_separate():
    p, a, b, _, _ = cycle()
    c = session(3, {}, {D: 2, F: 1, G: 2, H: 1, I: 1}, live=True)
    proof = tape(c, (F,), (D, H))
    assert renewal.needs_order([p, a, b, c])
    events = run(p, a, b, c, order=proof)
    assert events['lanes'][0]['order'] == dict(slot='1000', before=1, together=1, after=1)
    assert run(p,a,b,c,order=tape(c,gap=True))['lanes'][0]['order'] is None
    proof.unknown.add(F)
    assert run(p,a,b,c,order=proof)['lanes'][0]['order'] is None
    proof.unknown.clear()
    proof.slots.append('1100')
    assert run(p,a,b,c,order=proof)['lanes'][0]['order'] is None
    duplicate = session(3, {}, {D: 2, E: 2, F: 1})
    assert run(p,a,b,duplicate,order=tape(duplicate))['lanes'][0]['order'] is None


def test_eligibility_and_all_tied_highs_even_beyond_ui_examples():
    p = session(0,{})
    old = session(1,{A:3, B:3, C:3, D:3}, {E:3})
    now = session(2,{A:4}, {E:4, F:1})
    assert run(p,old,now)['steps'][0]['high'] == 2
    now.snapshot.quotes[B]['change_pct'] = -5.0
    now.snapshot.quotes[C]['change_pct'] = -1.1
    now.snapshot.quotes[D]['change_pct'] = None
    tied = run(p,old,now)['start_feedback']
    assert tied['single_pct'] is None and tied['all'] == tied['high'] == dict(valid=4, down=2, deep=1)
    assert not renewal.build([old])
    assert not renewal.build([session(1,{A:3, B:1}),now])
    assert not renewal.build([session(1,{A:2,B:1,C:1}),now])
    assert not renewal.build([session(1,{A:3,B:1,C:1},missing=1), now])


def test_a_broken_streak_is_not_a_decline_and_the_start_price_does_not_follow_the_endpoint():
    p, a, b, c, d = cycle()
    b.snapshot.quotes[A]['change_pct'] = 2.15
    b.snapshot.quotes[C]['change_pct'] = -6.0
    d.snapshot.quotes[A]['change_pct'] = -9.9
    event = run(p, a, b)
    assert event['steps'][0]['high'] == 0
    assert event['start_feedback'] == dict(single_pct=2.15, high=dict(valid=1, down=0, deep=0),
                                           all=dict(valid=3, down=1, deep=1))
    assert run(p, a, b, c, d)['start_feedback'] == event['start_feedback']
    b.snapshot.quotes[A]['change_pct'] = None
    feedback = run(p, a, b, c)['start_feedback']
    assert feedback['single_pct'] is None and feedback['high']['valid'] == 0
    assert feedback['all'] == dict(valid=2, down=1, deep=1)


def test_lower_original_can_outlast_the_high_when_no_new_first_board_moves_up():
    p = session(0, {A: 2})
    a = session(1, {A: 3, B: 1, C: 2})
    b = session(2, {B: 2, D: 1})
    c = session(3, {B: 3})
    d = session(4, {B: 4, D: 1})
    event = run(p, a, b, c, d)
    assert event['steps'][-1]['high'] == 0 and event['steps'][-1]['original'] == 1
    assert event['steps'][-1]['fresh'] == 0
    assert event['originals'] == [dict(**d.stock(B), change_pct=10., start_height=1)]
    assert 'lanes' not in event
    d.partial = True
    assert 'originals' not in run(p, a, b, c, d)


def test_original_examples_include_lower_starters_even_if_both_highs_advance():
    old = session(1, {A: 4, B: 4, C: 1, D: 2})
    current = session(2, {A: 5, B: 5, C: 2, D: 3, E: 1})
    record = run(session(0, {}), old, current)
    assert [s['start_height'] for s in record['originals']] == [4, 2]
    assert record['steps'][0]['original'] == 4 and record['steps'][0]['high'] == 2
    assert {s['instrument_id'] for s in record['originals']} == {min(A,B),D}
    tied = run(session(0, {}), old, session(2, {A: 5, B: 5}))
    assert [s['start_height'] for s in tied['originals']] == [4, 4]


def test_share_one_order_read_without_promoting_a_second_board_to_a_core(monkeypatch):
    p, a, b, c, _ = cycle()
    calls = []
    def capture(conn, snap, now):
        calls.append(snap.point['date'])
        return tape(c)
    monkeypatch.setattr(roles.timing, 'read', capture)
    monkeypatch.setattr(roles.review_stocks, '_feedback', lambda *_: {})
    tapes, quotes = roles.evidence(None, [[p,a,b,c], [p,a,b,c]], None, None)
    assert calls.count(DAYS[3]) == 1
    assert roles.build([p,a,b,c], True, tapes, quotes)['finding'] == 'early'


def test_one_failed_extension_keeps_verified_outputs(monkeypatch):
    p, a, b, c, d = cycle()
    monkeypatch.setattr(roles, 'evidence', lambda *a: ({}, {}))
    monkeypatch.setattr(history.review_theme_payoff, 'earlier_order', lambda *a: None)
    rows = [{ 'days': [dict(promoted=1)] }]
    def error(*args):
        raise ValueError('not available')
    monkeypatch.setattr(renewal, 'build', error)
    history._enrich(object(), None, None, [[p,a,b,c,d]], rows, [])
    assert 'renewal' not in rows[0] and rows[0]['payoff'] and rows[0]['linkage']

def test_group_gap_still_tracks_the_frozen_names_without_borrowing_a_branch():
    p, a, b, c, d = cycle()
    c.partial = True
    final = run(p,a,b,c,d)
    assert final['steps'][-1]['reason'] == '归因不全' and 'lanes' not in final
    stocks = final['stock_only']
    assert stocks == dict(total=3, held=1, pending=0,
                          examples=[dict(instrument_id=D, name=d.stocks[D]['name'], height=3, change_pct=10.)])
    assert 'stock_only' not in run(p,a,session(2, {A:5}, missing=1))
    del c.snapshot.quotes[G]  # Missing the middle step is not confirmed failure.
    d.stocks[D]['height'] = 2
    del d.snapshot.quotes[E]  # E already failed at C. A later gap does not revive it.
    assert run(p,a,b,c,d)['stock_only'] == dict(total=3, held=0, pending=2, examples=[])


def test_changed_branch_keeps_only_market_chain_when_the_same_stock_reseals():
    p, a, b, _, _ = cycle()
    c = session(3, {D:2, E:2}, live=True)
    row = run(p,a,b,c)
    assert row['steps'][-1]['reason'] == '归因变化'
    assert row['stock_only']['held'] == 2
    assert all('branch' not in x for x in row['stock_only']['examples'])
    assert not row.get('lanes')
