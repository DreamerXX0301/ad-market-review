"""Only synthetic V2 records in a private in-memory database."""
import json
from pathlib import Path
import sqlite3

import pytest

from app.services import intraday_mainline as archive
from app.services import intraday_mainline_rules as rules
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking
from app.services import review_focus, review_stocks

DAYS = ('2026-11-06', '2026-11-09', '2026-11-10')
SHA = '7' * 64


@pytest.fixture
def conn():
    db = sqlite3.connect(':memory:', isolation_level=None)
    db.row_factory = sqlite3.Row
    db.executescript('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=5000;')
    db.executescript((Path(__file__).resolve().parents[1] / 'app/migrations/053_intraday_mainline.sql').read_text())
    try:
        yield db
    finally:
        db.close()


def point(day, slot):
    stamp = '15:01' if slot == 'close' else slot[:2] + ':' + slot[2:]
    known = f'{day}T{stamp}:25+08:00'
    observed = sources.closing(day).isoformat() if slot == 'close' else known
    return {'date': day, 'slot': slot, 'observed_at': observed, 'available_at': known,
            'snapshot_id': f'fixture-{day}-{slot}'}


def binding(day):
    close = point(day, 'close')
    return {'date': day, 'slot': 'close', 'snapshot_id': close['snapshot_id'], 'content_sha256': SHA,
            'collected_end_at': close['observed_at']}


def store(conn, index, groups, states=None, *, edit=None, slots=('0935', '0945', 'close'), falling=()):
    """Run V2 lifecycle, including real participant proofs, and pack as the worker does."""
    day = DAYS[index]
    states = {} if states is None else states
    source = {'close': binding(day), 'sql_sha256': SHA, 'sha256': SHA}
    if index:
        prior = DAYS[index - 1]
        source.update(previous_date=prior, previous_close=binding(prior),
                      previous_close_known_at=point(prior, 'close')['available_at'],
                      membership_generation=binding(prior)['snapshot_id'])
    earlier = {}
    for pos, slot in enumerate(slots):
        at = point(day, slot)
        scope = (archive.VERSION, day, sources.SLOTS.index(slot))
        body = {'point': at, 'source': source, 'coverage': {'amount_ok': True}, 'state': 'available',
                'items': [], 'close_signals': {}}
        rows = []
        for key, cohorts in groups.items():
            ids = list(cohorts if isinstance(cohorts, str) else cohorts[pos])
            weak = not ids
            scan = {'key': key, 'strong': len(ids) >= 2, 'valid': True, 'score': 3,
                    'rising': len(ids), 'median_excess': -1 if weak else len(ids) * .2,
                    'breadth_excess': len(ids) * .06, 'up_excess': -.2 if weak else .1,
                    'independent': ids, 'support': ids, 'sealed_count': 0, 'overlap_with': None,
                    'coverage': [100, 100] if key == 'old' else [10, 10], 'relative': dict.fromkeys(ids, 3)}
            frame = {'point': at, 'calendar': DAYS, 'names': {}, 'broken': set(), 'amount_ok': True,
                     'quotes': {code: {'change_pct': 3, 'amount': 160} for code in ids},
                     'ratios': dict.fromkeys(ids, 1.6)}
            if slot == 'close':
                for code in falling:
                    frame['quotes'][code] = {'change_pct': -6, 'amount': 160}
                    scan['relative'][code] = -6
            before = {code: {'at': point(day, slots[pos - 1]), 'change_pct': .1, 'sealed': False,
                             'excess': .1, 'group_excess': .8} for code in ids} if pos else {}
            state, events = rules.advance(states.get(key), scan, frame, prior_signal=earlier.get(key),
                                          prior_quotes=before)
            signal = rules.signal(frame, scan) | {'strong': scan['strong']}
            earlier[key] = signal if scan['strong'] else None
            if not state:
                continue
            state['next_check'] = archive._next_check(state, day, slot, DAYS, slots)
            states[key] = state
            topic = {'key': key, 'name': '同名方向', 'membership_sha256': key, 'kind': 'concept'}
            if edit and slot == 'close':
                edit(key, state, topic, body)
            if slot == 'close' and scan['strong']:
                body['close_signals'][key] = {'topic': topic, 'observation': signal}
            blob, sha = archive._pack_blob(state['members'])
            conn.execute('INSERT OR IGNORE INTO intraday_mainline_participants VALUES (?,?)', (sha, blob))
            item = {'topic': topic, 'round': {k: v for k, v in state.items() if k != 'members'},
                    'observation': signal, 'events': events, 'last_change': None,
                    'participants_sha256': sha, 'representatives': []}
            rows.append((*scope, key, topic['name'], state['round_id'], state['status'], 0,
                         len(events), sha, *archive._pack_blob(item)))
        conn.execute('INSERT INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)',
                     (*scope, slot, at['snapshot_id'], SHA, at['available_at'], 1, *archive._pack(body, archive.MAX_FRAME)))
        conn.executemany('INSERT INTO intraday_mainline_direction VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    return states


def read(conn, index=1, slot='close'):
    conn.execute('PRAGMA query_only=ON')
    conn.execute('BEGIN')
    try:
        frame = conn.execute('SELECT * FROM intraday_mainline_frame WHERE trade_date=? AND slot=?',
                             (DAYS[index], slot)).fetchone()
        body, _ = archive._frame_point(frame)
        ranked = tracking.summarize(conn, frame, body)
        original = json.dumps([body, ranked])
        result = review_focus.build(conn, frame, body, ranked)
        assert json.dumps([body, ranked]) == original
        assert conn.in_transaction
        assert len(json.dumps(result, ensure_ascii=False, allow_nan=False).encode()) < 20_000
        return result
    finally:
        conn.rollback()
        conn.execute('PRAGMA query_only=OFF')


def test_previous_first_off_list_retained_with_a_wholly_new_team_and_overlap_skipped(conn):
    states = store(conn, 0, {'old': 'ABC'})
    store(conn, 1, {'old': 'XYZ', 'one': 'XYZD', 'two': 'XEF', 'three': 'GH'}, states)
    result = read(conn)
    assert result['state'] == 'available' and result['reason'] is None
    assert result['previous_at'] == point(DAYS[0], 'close')
    assert result['previous']['outcome'] == 'retained' and result['previous']['repeated_count'] == 0
    main, second = result['primary'], result['challenger']
    assert main['topic']['key'] == 'old' and main['rank'] is None
    assert main['selection'] == 'retained' and main['confirmed_at'] == point(DAYS[0], '0945')
    assert main['core_change_at'] == point(DAYS[1], '0945') == main['roles'][0]['replacement_at']
    assert main['next_check']['date'] == DAYS[2]
    assert second['topic']['key'] == 'two' and second['rank'] == 2
    assert second['net_count'] == 2 and second['independent_count'] == 3
    assert [row['net_count'] for row in result['excluded']] == [1, 2]
    assert '重叠' in result['excluded'][0]['reason'] and '靠前' in result['excluded'][1]['reason']
    roles = main['roles'] + second['roles']
    assert len(set(r['instrument_id'] for r in roles)) == len(roles) <= 5
    assert all(r['instrument_id'] in 'EF' for r in second['roles'])
    assert all(r['last_at']['slot'] == '0945' for r in roles)
    assert 'independent' not in main and 'support' not in main


@pytest.mark.parametrize(('ids', 'outcome'), [('DE', 'insufficient'), ('A', 'insufficient'), ('', 'divergence')])
def test_new_first_is_pending_and_no_challenger_when_others_overlap(conn, ids, outcome):
    states = store(conn, 0, {'old': 'ABC'})
    store(conn, 1, {'old': ids, 'fresh': 'XYZ', 'copy': 'XY'}, states)
    result = read(conn)
    assert result['previous']['outcome'] == outcome
    assert result['previous']['current_count'] == len(ids)
    assert result['primary']['selection'] == 'first'
    assert result['primary']['continuation'] is None and result['challenger'] is None
    assert result['excluded'][0]['net_count'] == 0


@pytest.mark.parametrize('change', ['membership', 'round', 'expired', 'retreat'])
def test_no_crossing_membership_round_or_exit(conn, change):
    def alter(key, state, topic, body):
        if change == 'membership':
            topic['membership_sha256'] = 'other'
        elif change == 'round':
            state.update(round_id='different', second_wave=True)
        elif change == 'expired':
            state.update(status='expired', exit_reason='idle_sessions')
        else:
            state.update(status='exited', phase='retreat', exit_reason='two_weak_closes')

    states = store(conn, 0, {'old': 'ABC'})
    store(conn, 1, {'old': 'ABC'}, states, edit=alter)
    result = read(conn)
    expected = {'membership': 'unknown', 'round': 'changed'}.get(change, change)
    assert result['previous']['outcome'] == expected
    assert result['primary'] is result['challenger'] is None
    assert result['state'] == ('partial' if change == 'membership' else 'empty')


@pytest.mark.parametrize('fault', ['absent', 'wrong_time', 'wrong_binding', 'wrong_sha'])
def test_strict_previous_proof_or_only_todays_first(conn, fault):
    def alter(key, state, topic, body):
        if fault == 'wrong_time':
            body['source']['previous_close_known_at'] = point(DAYS[2], '0935')['available_at']
        elif fault == 'wrong_binding':
            body['source']['previous_close']['content_sha256'] = '9' * 64

    store(conn, 0, {'old': 'ABC'})
    store(conn, 1, {'fresh': 'DEF'}, edit=alter)
    if fault == 'absent':
        conn.execute("DELETE FROM intraday_mainline_frame WHERE trade_date=? AND slot='close'", (DAYS[0],))
    elif fault == 'wrong_sha':
        conn.execute("UPDATE intraday_mainline_frame SET source_sha256=? WHERE trade_date=? AND slot='close'",
                     ('1' * 64, DAYS[0]))
    result = read(conn)
    assert result['state'] == 'partial' and result['reason']
    assert result['primary']['selection'] == 'first'
    assert result['previous_at'] is result['previous'] is None


def test_read_never_uses_later_frame_or_exposes_future_role_proof(conn):
    def alter(key, state, topic, body):
        state['members']['A']['proofs'][-1]['at'] = point(DAYS[2], '0945')
        state['members']['B']['proofs'].clear()

    store(conn, 0, {})
    store(conn, 1, {'fresh': 'AB'}, edit=alter)
    before = read(conn)
    assert before['primary']['roles'] == [] and before['primary']['role_gap']
    store(conn, 2, {'unrelated': 'XYZ'})
    assert read(conn) == before
    assert read(conn, slot='0945')['state'] == 'pending'


def test_empty_and_unknown_are_distinct(conn):
    store(conn, 0, {})
    store(conn, 1, {})
    assert read(conn, 0)['state'] == 'unknown'
    result = read(conn)
    assert result['state'] == 'empty' and result['primary'] is result['challenger'] is None


def test_stage_dates_same_round_repair_and_role_cap(conn):
    store(conn, 0, {})
    store(conn, 1, {'a': ('AB', 'AB', 'ABCD', 'ABCD', 'ABCDEF', 'CDEF', 'CDEF', 'CDEF'),
                    'b': ('GH', 'GH', '', 'IJK', 'IJK', 'GHIJK', 'GHIJK', 'GHIJK')},
          slots=('0935', '0945', '1000', '1030', '1100', '1330', '1400', 'close'))
    result = read(conn)
    rows = {r['topic']['key']: r for r in [result['primary'], result['challenger']]}
    assert rows['a']['phase'] == 'acceleration' and rows['a']['phase_at']['slot'] == '1100'
    assert not rows['b']['second_wave'] and rows['b']['repair_at']['slot'] == '1100'
    assert len(rows['a']['roles'] + rows['b']['roles']) == 5


def test_early_and_late_are_role_proofs_not_inferred_from_current_strength(conn):
    store(conn, 0, {})
    store(conn, 1, {'one': ('AB', 'AB', 'ABC', 'ABC', 'ABCD')},
          slots=('0935', '0945', '1000', '1030', 'close'))
    result = read(conn)
    roles = {r['instrument_id']: r for r in result['primary']['roles']}
    assert set(roles) == set('ABC')
    assert roles['A']['role'] == 'leader' and roles['A']['role_at']['slot'] == '0945'
    assert roles['A']['early_at']['slot'] == '0935'
    assert roles['C']['role'] == 'late' and roles['C']['role_at']['slot'] == '1030'
    assert roles['A']['last_at']['slot'] == '1030'


def test_core_risk_can_coexist_with_continuation(conn):
    states = store(conn, 0, {'old': 'ABC'})
    store(conn, 1, {'old': ('ABC', 'ABC', 'BC')}, states, falling='A')
    result = read(conn)
    assert result['previous']['outcome'] == 'retained' and result['primary']['rank'] == 1
    assert result['primary']['core_risk_at'] == point(DAYS[1], 'close')
    assert all(s['instrument_id'] != 'A' for s in result['primary']['roles'])
    panels = {'focus': result, 'ledger': {}, 'rotation': {}}
    stocks = review_stocks.build(conn, panels, lambda: {})
    risk, = result['primary']['core_risks']
    assert risk['instrument_id'] == 'A' and risk['cause'] == '价格走弱'
    assert risk['at'] == point(DAYS[1], 'close') and stocks['A']['state'] == 'unknown'

    # An event for another round or after the known cutoff must stay anonymous.
    for field, value in [('round_id', 'other'), ('core_risk_at', point(DAYS[1], '0945'))]:
        changed = {**result['primary'], field: value}
        review_stocks.build(conn, {'focus': {'primary': changed}, 'ledger': {}, 'rotation': {}}, lambda: {})
        assert changed['core_risks'] == []


def test_confirmed_second_wave_has_a_new_identity_and_no_same_wave_label(conn):
    states = store(conn, 0, {'old': 'ABC'})
    old = states['old']
    old.update(status='exited', phase='retreat', retreat_support=[], exit_at=point(DAYS[0], 'close'))
    store(conn, 1, {'old': 'DEF'}, states)
    result = read(conn)
    assert result['previous']['outcome'] == 'changed'
    assert result['primary']['second_wave'] and result['primary']['repair_at'] is None
    assert result['primary']['previous_round_id'] == old['round_id'] != result['primary']['round_id']


def test_missing_original_role_slot_or_forged_price_only_removes_unverified_roles(conn):
    def alter(key, state, topic, body):
        state['members']['A']['change_pct'] = 99
        state['members']['B']['proofs'][-1]['at'] = point(DAYS[1], '1000')

    store(conn, 0, {})
    store(conn, 1, {'one': 'AB'}, edit=alter)
    focus = read(conn)
    assert focus['primary']['roles'] == [] and focus['primary']['role_gap']
    assert focus['primary']['independent_count'] == 2


@pytest.mark.parametrize('damage', ['missing_direction', 'mismatch', 'future_phase', 'prior_count'])
def test_ambiguous_archive_evidence_is_not_a_failed_hypothesis(conn, damage):
    def alter(key, state, topic, body):
        if damage == 'future_phase':
            state['accelerated_at'] = point(DAYS[2], '0945')

    states = store(conn, 0, {'old': 'ABC'})
    store(conn, 1, {'old': 'ABC'}, states, edit=alter)
    if damage == 'missing_direction':
        conn.execute('DELETE FROM intraday_mainline_direction WHERE trade_date=? AND ordinal=?',
                     (DAYS[1], sources.SLOTS.index('close')))
    if damage in ('mismatch', 'prior_count'):
        row = archive._read_frame(conn, DAYS[0], 'close', point(DAYS[0], 'close')['snapshot_id'])
        body, _ = archive._frame_point(row)
        if damage == 'mismatch':
            body['close_signals']['old']['observation']['median_excess'] = 7
        else:
            body['coverage']['tracked'] = 2
        conn.execute("""UPDATE intraday_mainline_frame SET payload_json=?,content_sha256=?
            WHERE trade_date=? AND slot='close'""", (*archive._pack(body, archive.MAX_FRAME), DAYS[0]))
    result = read(conn)
    assert result['state'] in ('unknown', 'partial') and result['reason']
    if result['previous']:
        assert result['previous']['outcome'] == 'unknown'
    if result['primary']:
        assert result['primary']['selection'] == 'first'
