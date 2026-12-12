"""Synthetic frame fixtures for sector containment, cohort clocks and ladder coverage."""
from copy import deepcopy

import pytest

from app.services import intraday_mainline as archive, intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking, review_height as height
from test_intraday_board_changes import A, B, C, D
from test_review_focus import DAYS, conn, point, store

DAY = DAYS[1]
E, F = '000005.SZ', '000006.SZ'


def catalog(*rows, kind='industry'):
    values = [{'source': 'fuyao', 'topic_code': str(i), 'kind': kind, 'name': '同名',
               'observed_date': DAYS[0], 'instrument_ids': list(ids), 'members_complete': True}
              for i, ids in enumerate(rows)]
    return archive._member_catalog(sources.topic_index(values, DAY))


def market(heights, state='observed'):
    items = [{'instrument_id': code, 'name': '样本' + code, 'continue_day_cnt': value}
             for code, value in heights.items()]
    quotes = {code: {'change_pct': 10.} for code in heights}
    return {'pools': {'limit_up': {'items': items, 'state': state}}, 'quotes': quotes, 'conflicts': []}


def saved(conn):
    """Freeze each frame's real role proofs and the complete, wider member list separately."""
    roster = catalog([A, B], [A, B, C, D], [A, B, C, D, E])
    narrow, wide, _ = roster
    store(conn, 1, {narrow: [[A, B]] * 3, wide: [[A, C]] * 3})
    for row in conn.execute('SELECT * FROM intraday_mainline_direction').fetchall():
        item = archive._unpack_direction(row)
        group = roster[row['topic_key']]
        item['topic'] = group['topic']
        item['observation']['coverage'] = [len(group['members'])] * 2
        conn.execute('UPDATE intraday_mainline_direction SET payload_gzip=?,content_sha256=? WHERE ordinal=? AND topic_key=?',
                     (*archive._pack_blob(item), row['ordinal'], row['topic_key']))
    frame = conn.execute("SELECT * FROM intraday_mainline_frame WHERE slot='close'").fetchone()
    _, at = archive._frame_point(frame)
    branch = tracking._rows(conn, frame)[narrow]
    focus = {'primary': {**tracking._identity(branch), 'coverage': [2, 2]}}
    return frame, at, roster, focus


def test_frozen_superset_keeps_its_own_height_and_role(conn):
    frame, at, roster, focus = saved(conn)
    pool = market({A: 1, B: 1, C: 3, D: 2, E: 5})
    pool['pools']['limit_up']['items'][2]['limit_up_time'] = '09:25'
    before = deepcopy((pool, roster, focus))
    result = height.build(conn, frame, at, roster, focus, lambda: pool)
    assert before == (pool, roster, focus)
    branch = result['primary']
    assert branch['highest'] == 1 and branch['sealed_count'] == 2
    assert branch['levels'][0]['stocks'][0]['leader']
    assert result['challenger'] is None and result['market']['highest'] == 5
    wide = branch['broader']
    assert wide['topic']['code'] == '1' and wide['round_id'] != branch['round_id']
    assert wide['highest'] == 3 and wide['sealed_count'] == 4
    assert [l['height'] for l in wide['levels']] == [3, 2, 1]
    high = wide['levels'][0]['stocks'][0]
    assert high['instrument_id'] == C and high['core'] and high['leader'] and high['independent']
    assert high['first_time'] is None and high['limit_time'] == '09:25'
    # Full-pool membership is not sufficient evidence for a role.
    other = wide['levels'][1]['stocks'][0]
    assert other['instrument_id'] == D and not any(other[k] for k in ('core', 'leader', 'independent'))
    # A same-day independent response cannot be reconstructed from a prior role.
    row = conn.execute("SELECT * FROM intraday_mainline_direction WHERE ordinal=? AND topic_key=?",
                       (frame['ordinal'], wide['topic']['key'])).fetchone()
    item = archive._unpack_direction(row)
    item['observation']['independent'] = [A]
    conn.execute('UPDATE intraday_mainline_direction SET payload_gzip=?,content_sha256=? WHERE ordinal=? AND topic_key=?',
                 (*archive._pack_blob(item), frame['ordinal'], row['topic_key']))
    revised = height.build(conn, frame, at, roster, focus, lambda: pool)
    high = revised['primary']['broader']['levels'][0]['stocks'][0]
    assert high['instrument_id'] == C and not high['core'] and not high['leader'] and not high['independent']


@pytest.mark.parametrize('fault', ['crossed', 'tied', 'concept', 'date', 'incomplete', 'sha', 'mismatch'])
def test_reject_ambiguous_or_unverifiable_superset(fault):
    groups = [[A, B], [A, B, C]]
    if fault == 'crossed':
        groups.append([A, B, D, E])  # incomparable even with different cardinalities
    if fault == 'tied':
        groups.append([A, B, C])
    roster = catalog(*groups, kind='concept' if fault == 'concept' else 'industry')
    narrow, wide, *_ = roster
    entry = roster[wide]
    if fault == 'date':
        entry['topic']['membership_date'] = DAY
    elif fault == 'incomplete':
        entry['topic']['complete'] = False
    elif fault == 'sha':
        entry['members'][-1] = F
    elif fault == 'mismatch':
        entry['topic']['key'] = 'fuyao:industry:other'
    if fault in ('incomplete', 'sha', 'mismatch'):
        with pytest.raises(ValueError):
            height._broader(roster, roster[narrow]['topic'], {A, B}, DAY)
    else:
        assert height._broader(roster, roster[narrow]['topic'], {A, B}, DAY) is None


def test_no_direction_keeps_wider_objective_evidence_and_no_roles(conn):
    frame, at, roster, focus = saved(conn)
    conn.execute("DELETE FROM intraday_mainline_direction WHERE topic_key='fuyao:industry:1'")
    result = height.build(conn, frame, at, roster, focus, lambda: market({C: 3}))
    wide = result['primary']['broader']
    assert wide['highest'] == 3 and wide['round_id'] is None
    stock = wide['levels'][0]['stocks'][0]
    assert not any(stock[key] for key in ('leader', 'core', 'independent'))
    for fault in ({'coverage': [2, 9]}, {'round_id': 'wrong'}):
        altered = {'primary': {**focus['primary'], **fault}}
        revised = height.build(conn, frame, at, roster, altered, lambda: market({C: 3}))
        assert revised['primary']['state'] == 'unknown' and revised['market'] == result['market']


def test_partial_unknown_complete_and_tied_levels():
    def render(pool):
        return height.build(None, None, point(DAY, 'close'), {}, {}, lambda: pool)['market']

    data = market({A: 1, B: 2, C: 2, D: 2, E: 2, F: None})
    items = data['pools']['limit_up']['items']
    items[3]['first_limit_time'] = '09:45:33'
    items[4]['first_seal_time'] = '092500'
    items[4]['limit_up_time'] = '15:01'
    data['quotes'][E]['change_pct'] = None
    group = render(data)
    assert group['state'] == 'partial' and group['unknown_count'] == 1 and group['sealed_count'] == 6
    top = group['levels'][0]
    assert top['height'] == 2 and top['count'] == 4
    assert [x['instrument_id'] for x in top['stocks']] == [E, D, B, C]
    assert [x['instrument_id'] for x in group['unranked']] == [F]
    assert top['stocks'][0]['change_pct'] is None and top['stocks'][0]['limit_time'] is None
    del data['quotes'][C]
    data['conflicts'] = [B]
    lower = render(data)
    assert lower['state'] == 'partial' and lower['unknown_count'] is None and lower['sealed_count'] == 4
    no_height = render(market({A: 0, B: True}))
    assert no_height['highest'] is None and not no_height['levels'] and no_height['unknown_count'] == 2
    assert render(market({}, 'unknown'))['sealed_count'] is None
    assert render(market({}))['sealed_count'] == 0


def test_full_tiers_and_one_verified_frozen_catalog_at_each_clock():
    symbols = [f'001{i:03}.SZ' for i in range(61)]
    heights = dict(zip(symbols, [5] + [3] * 3 + [2] * 11 + [1] * 46, strict=True))
    roster = catalog(symbols[:30], symbols[30:], symbols, [A, B], [C, D], [E, F])
    keys = list(roster)
    roster[keys[2]]['topic']['complete'] = False
    roster[keys[4]]['topic']['membership_sha256'] = '0' * 64
    roster[keys[5]]['topic']['membership_date'] = DAYS[2]
    close = market(heights)
    raw = deepcopy((close, roster))
    later = height.build(None, None, point(DAY, 'close'), roster, {}, lambda: close, named=[A, C, E])
    assert [(l['height'], l['count'], len(l['stocks'])) for l in later['market']['levels']] == [
        (5, 1, 1), (3, 3, 3), (2, 11, 11), (1, 46, 46)]
    assert {t['key']: t['symbols'] for t in later['frozen_topics']} == {
        keys[0]: symbols[:30], keys[1]: symbols[30:], keys[3]: [A]}
    early = {s: {'amount': 1., 'change_pct': 5.} for s in symbols[:15]}
    pool = {s: {'first_seal_time': '14:30', 'limit_up_time': '13:58'} for s in early}
    bound = height.build(None, None, point(DAY, '1400'), roster, {},
                         lambda: (early, heights, {'limit_up': (pool, True)}))
    assert bound['market']['sealed_count'] == 15
    assert all(s['first_time'] is None and s['limit_time'] == '13:58' and s['change_pct'] == 5.
               for l in bound['market']['levels'] for s in l['stocks'])
    assert [t['symbols'] for t in bound['frozen_topics']] == [symbols[:15]]
    assert raw == (close, roster)


def test_slot_cutoff_and_no_price_generated_boards():
    at = point(DAY, '1000')
    quotes = {s: {'amount': 1., 'change_pct': 10.} for s in (A, B, C)}
    up = {A: {'first_limit_time': '10:00:26', 'limit_up_time': '13:00'}, B: {}}
    seals = height.build(None, None, at, {}, {}, lambda: (quotes, {A: 2}, {'limit_up': (up, True)}))['market']
    assert seals['state'] == 'partial' and seals['sealed_count'] == 1 and seals['highest'] == 2
    stock = seals['levels'][0]['stocks'][0]
    assert stock['first_time'] is None and stock['limit_time'] is None
    values = [{'instrument_id': A, 'name': '甲', 'change_pct': 10.}, {'instrument_id': B, 'name': '乙', 'change_pct': 5.}]
    sources._seal_names({'board_stocks': {'sector': {'items': values}}}, quotes, {A: 2, B: 1}, up)
    assert up[A]['name'] == '甲' and 'name' not in up[B]


def test_third_board_is_not_three_seals_or_a_leadership_signal():
    def structure(counts, times, exact=True):
        rows = {code: {'height': n, 'first_time': t}
                for code, n, t in zip('abcdef', counts, times, strict=False)}
        return height._structure(rows, exact, {'b', 'c'})

    same = structure([1, 1, 1], ['09:30'] * 3)
    assert same['sealed'] == same['first'] == 3 and same['third'] == 0 and same['timing'] is None
    third = structure([3, 2, 1, 1, 1, 1], ['10:00', '09:49', '10:00', '10:01', '10:02', None])
    assert third == {'sealed': 6, 'highest': 3, 'top_count': 1, 'independent_top': 0,
                     'first': 4, 'second': 1, 'third': 1,
                     'timing': {'at': '10:00', 'before': 1, 'after': 2, 'unknown': 2}}
    tied = structure([3, 3, 1], ['09:41', '09:49', '10:00'])
    assert tied['top_count'] == 2 and tied['independent_top'] == 1 and tied['timing'] is None
    assert structure([4, 3], [None, '10:00'])['timing'] is None
    assert structure([3, None], ['10:00', '10:01']) is None
    assert structure([3, 1], ['10:00', '10:01'], False) is None
    assert structure([], [])['sealed'] == 0


def test_direction_and_focus_compare_same_members_at_selected_point(conn, monkeypatch):
    frame, at, roster, focus = saved(conn)
    pool = market({A: 3, B: 1, C: 5})
    key = focus['primary']['topic']['key']
    item = tracking._rows(conn, frame)[key]
    monkeypatch.setattr(sources, 'read_frame_close', lambda *args: pool)
    cache = {}
    direct = height.detail_structure(conn, frame, at, None, roster, item, cache)
    assert direct == height.build(conn, frame, at, roster, focus, lambda: pool)['primary']['board_structure']
    assert direct['highest'] == 3 and direct['sealed'] == 2
    assert cache[at['date'], at['slot'], at['snapshot_id']][1][1] == {A: 3, B: 1, C: 5}
    mismatched = {**at, 'snapshot_id': 'other'}
    assert height.detail_structure(conn, frame, mismatched, None, roster, item, {}) is None
    assert height.detail_structure(conn, frame, at, None, {}, item, {}) is None
    pool['conflicts'] = [A]
    assert height.detail_structure(conn, frame, at, None, roster, item, {}) is None
