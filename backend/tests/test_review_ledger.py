"""Isolated synthetic V2 archives. Exercise the actual ranking and continuation rules."""
from contextlib import closing, contextmanager
from datetime import date, timedelta
import json
import sqlite3

import pytest

from app.infrastructure import database
from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracker
from app.services import review_ledger as ledger

FRI, MON, TUE = '2026-11-06', '2026-11-09', '2026-11-10'
SHA = 'a' * 64
KEYS = [f'fuyao:concept:{i:03}' for i in range(6)]
A, B, C, D, E, F = KEYS
MIGRATION = '057_review_ledger.sql'


@pytest.fixture
def db(tmp_path, monkeypatch):
    path = tmp_path / 'isolated.sqlite3'

    @contextmanager
    def connect():
        with closing(database._raw_connection(path)) as conn, conn:
            yield conn

    with connect() as conn:
        for migration in ('053_intraday_mainline.sql', MIGRATION):
            conn.executescript((database.MIGRATIONS_DIR / migration).read_text())
    monkeypatch.setattr(ledger, 'connect', connect)
    monkeypatch.setattr(ledger, 'now_ms', lambda: stamp(TUE) + 1000)
    return connect


def point(day, slot='close'):
    hour = '15:00' if slot == 'close' else '09:45'
    return {'date': day, 'slot': slot, 'snapshot_id': f'id-{day}-{slot}',
            'observed_at': f'{day}T{hour}:00+08:00', 'available_at': f'{day}T{hour}:25+08:00'}


def stamp(day):
    return int(sources.local_time(point(day)['available_at']).timestamp() * 1000)


def binding(day):
    return {'date': day, 'slot': 'close', 'snapshot_id': point(day)['snapshot_id'], 'content_sha256': SHA,
            'collected_end_at': point(day)['observed_at']}


def store(db, day, groups, previous=None, *, edit=None, partial=False, source_edit=None):
    source = {'close': binding(day), 'sql_sha256': SHA, 'sha256': SHA}
    if previous:
        source.update(previous_date=previous, previous_close=binding(previous),
                      previous_close_known_at=point(previous)['available_at'],
                      membership_generation=point(previous)['snapshot_id'])
    if source_edit:
        source.update(source_edit)
    with db() as conn:
        for slot in ('0945', 'close') if groups else ('close',):
            at = point(day, slot)
            scope = (archive.VERSION, day, sources.SLOTS.index(slot))
            body = {'point': at, 'source': source, 'state': 'partial' if partial else 'available',
                    'coverage': {'amount_ok': not partial, 'tracked': len(groups)}, 'close_signals': {}}
            rows = []
            for key, ids in groups.items():
                first = FRI if key in (A, B, C) else day
                confirmed = point(first, '0945')
                topic = {'key': key, 'name': '同名方向', 'membership_sha256': 'group-' + key}
                signal = {'at': at, 'strong': len(ids) >= 2, 'independent': list(ids), 'support': list(ids),
                          'breadth_excess': .08, 'median_excess': .5, 'coverage': [100, 100]}
                state = {'round_id': 'round-' + key, 'status': 'open', 'phase': 'tracking', 'core': ['a'],
                         'started_at': confirmed, 'confirmed_at': confirmed, 'review': False,
                         'second_wave': False, 'last_evidence': confirmed, 'reason': None,
                         'next_check': None, 'exit_reason': None}
                events = [{'at': at, 'type': 'confirmed', 'evidence': signal}] if confirmed == at else []
                item = {'topic': topic, 'round': state, 'events': events, 'observation': signal,
                        'participants_sha256': None, 'representatives': [], 'last_change': None}
                if edit:
                    edit(key, slot, item)
                if slot == 'close' and signal['strong'] and item['observation']:
                    body['close_signals'][key] = {'topic': topic, 'observation': signal}
                rows.append((*scope, key, topic['name'], state['round_id'], state['status'], 0, len(events),
                             None, *archive._pack_blob(item)))
            conn.execute('INSERT INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)',
                         (*scope, slot, at['snapshot_id'], SHA, at['available_at'], stamp(day) + 1,
                          *archive._pack(body, archive.MAX_FRAME)))
            conn.executemany('INSERT INTO intraday_mainline_direction VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', rows)


def frame_at(conn, day, slot='close'):
    return conn.execute('SELECT * FROM intraday_mainline_frame WHERE trade_date=? AND slot=?',
                        (day, slot)).fetchone()


def read(db, day, slot='close'):
    with db() as conn:
        conn.execute('PRAGMA query_only=ON')
        conn.execute('BEGIN')
        frame = frame_at(conn, day, slot)
        body = archive._frame_point(frame)[0]
        projected = ledger.build(conn, frame, body, {})
        history = ledger.history(conn, frame)
        assert conn.in_transaction and conn.total_changes == 0
        json.dumps([projected, history], allow_nan=False)
        return projected, history


def test_dropped_from_top_three_frozen_ranks_actual_outcome_core_and_no_leakage(db, monkeypatch):
    store(db, FRI, {A: 'abc', B: 'de', C: 'fg'})

    def risk(key, slot, item):
        if key == A and slot == '0945' or key == B and slot == 'close':
            item['events'].append({'at': point(MON, slot), 'type': 'leader_risk',
                                   'instrument_id': 'a' if key == A else 'z', 'evidence': {'reason': 'price_weak'}})

    store(db, MON, {A: 'ah', B: 'x', C: 'ij', D: 'klmn', E: 'opqr', F: 'stuv'}, FRI, edit=risk)
    assert read(db, FRI)[0]['state'] == 'pending'
    assert ledger.step()
    before = read(db, FRI)
    assert before[1][0]['replay'] is True
    with db() as conn:
        frozen = conn.execute('SELECT * FROM review_ledger_day').fetchone()
        assert json.loads(frozen['payload_json'])['generated_at_ms'] == stamp(TUE) + 1000
        assert 'outcome' not in frozen['payload_json']
    calls = []
    proof = tracker.direction_continuation

    def continuation(conn, body, item):
        calls.append(item['topic']['key'])
        return proof(conn, body, item)

    monkeypatch.setattr(tracker, 'direction_continuation', continuation)
    assert ledger.step() and not ledger.step()
    assert set(calls) == {A, B, C}
    result, history = read(db, MON)
    assert result['state'] == 'available'
    assert [r['key'] for r in result['today']['items']] == [D, E, F]
    assert [r['rank'] for r in result['items']] == [1, 2, 3]
    assert all(i['shown_next'] is False and i['predicted'] is True for i in result['items'])
    a, b, c = result['items']
    assert [a['outcome'], b['outcome'], c['outcome']] == ['met', 'not_met', 'not_met']
    assert a['original_count'] == 3 and a['next_count'] == 2 and a['next_date'] == MON
    assert (a['retained'], a['added'], a['lost'], a['retained_examples']) == (1, 1, 2, ['a'])
    assert a['risk'] and a['risk_events'][0]['slot'] == '0945' and b['risk'] is False
    assert '不足两只' in b['reason'] and '交集' in c['reason']
    assert [row['date'] for row in history] == [FRI, MON]
    assert history[0]['items'] == result['items']
    assert read(db, FRI) == before
    assert read(db, MON, '0945')[1] == []
    for i in before[1][0]['items']:
        assert i['outcome'] == 'pending' and i['counter'] and i['judgment']
        assert all(i[k] is None for k in ('next_date', 'next_count', 'retained', 'shown_next', 'risk'))
    with db() as conn:
        assert conn.execute('SELECT * FROM review_ledger_day WHERE trade_date=?', (FRI,)).fetchone() == frozen
        assert conn.execute('SELECT count(*) FROM review_ledger_check').fetchone()[0] == 1
        for table in ('review_ledger_day', 'review_ledger_check'):
            with pytest.raises(sqlite3.IntegrityError):
                conn.execute(f"UPDATE {table} SET payload_json='{{}}'")


def test_coverage_is_independent_of_formal_continuation_and_zero_is_observed(db):
    store(db, FRI, {A: 'abc', B: 'de', C: 'fg'})

    def edit(key, slot, item):
        if key == A:
            item['observation']['coverage'] = [97, 100]
        if key == B:
            item['round']['core'] = ['x']
        if key == C:
            item['observation']['coverage'] = [98, 100]

    store(db, MON, {A: 'xyz', B: '', C: 'fij'}, FRI, edit=edit)
    assert ledger.step() and ledger.step()
    a, b, c = read(db, MON)[0]['items']
    assert a['outcome'] == 'met' and a['next_count'] == 3 and a['retained'] is None and a['added'] is None
    assert '98%' in a['change_reason'] and a['risk'] is None
    assert b['next_count'] == b['retained'] == 0 and b['outcome'] == 'not_met'
    assert b['risk'] is None and '更替' in b['risk_reason']
    assert c['retained'] == 1 and c['shown_next'] is True


@pytest.mark.parametrize('change', ['round', 'membership', 'missing', 'signal', 'known', 'source', 'partial'])
def test_missing_evidence_never_means_failed(db, change):
    store(db, FRI, {A: 'abc'})

    def edit(key, slot, item):
        if change == 'round':
            item['round']['round_id'] = 'another'
        elif change == 'membership':
            item['topic']['membership_sha256'] = 'other-members'
        elif change == 'signal':
            item['observation'] = None

    source = {'known': {'previous_close_known_at': point(TUE)['available_at']},
              'source': {'membership_generation': 'wrong'}}
    store(db, MON, {} if change == 'missing' else {A: 'ab'}, FRI, edit=edit, partial=change == 'partial',
          source_edit=source.get(change))
    assert ledger.step() and ledger.step()
    result, history = read(db, MON)
    row = history[0]['items'][0]
    assert result['state'] == row['outcome'] == 'unknown' and row['reason']
    assert all(row[key] is None for key in ('next_count', 'shown_next', 'next_date', 'retained', 'risk'))


def test_no_matching_previous_day_no_jump_empty_and_replay_separation(db, monkeypatch):
    store(db, FRI, {A: 'ab'})
    store(db, TUE, {}, MON)
    next_day = '2026-11-11'
    store(db, next_day, {D: 'cd'}, TUE)
    assert ledger.step() and ledger.step()
    result, history = read(db, TUE)
    assert result['state'] == 'unknown' and result['items'] == []
    assert history[0]['items'][0]['outcome'] == 'unknown'
    assert history[0]['items'][0]['next_date'] is None
    assert [r['replay'] for r in history] == [True, False]
    monkeypatch.setattr(ledger, 'now_ms', lambda: stamp(next_day) + 1)
    assert ledger.step()
    assert read(db, next_day)[0]['state'] == 'empty'
    monkeypatch.setattr(ledger, 'VERSION', 'test-next-rule')
    assert read(db, next_day)[1] == []
    assert ledger.step()
    assert [d['date'] for d in read(db, next_day)[1]] == [FRI]


def test_bad_frame_does_not_block_replay_and_bad_check_does_not_erase_original(db):
    store(db, '2026-11-05', {})
    store(db, FRI, {A: 'ab'})
    store(db, MON, {A: 'abc'}, FRI)
    with db() as conn:
        conn.execute('UPDATE intraday_mainline_frame SET content_sha256=? WHERE trade_date=?',
                     ('0' * 64, '2026-11-05'))
    assert ledger.step() and ledger.step() and ledger.step()
    assert read(db, MON)[1][0]['state'] == 'unknown'
    with db() as conn:
        conn.execute('DROP TRIGGER review_ledger_check_frozen')
        conn.execute('UPDATE review_ledger_check SET content_sha256=?', ('0' * 64,))
    row = read(db, MON)[0]['items'][0]
    assert row['outcome'] == 'unknown' and row['original_count'] == 2 and '损坏' in row['reason']
    with db() as conn:
        conn.execute('DROP TRIGGER review_ledger_day_frozen')
        conn.execute('UPDATE review_ledger_day SET content_sha256=? WHERE trade_date=?', ('0' * 64, FRI))
    assert read(db, MON)[0]['state'] == 'unknown'


def test_atomic_worker_retries_after_interrupted_check(db):
    store(db, FRI, {A: 'ab'})
    store(db, MON, {A: 'abc'}, FRI)
    assert ledger.step()
    with db() as conn:
        conn.executescript("""CREATE TRIGGER stop_check BEFORE INSERT ON review_ledger_check
            BEGIN SELECT RAISE(ABORT, 'test interrupted'); END;""")
    with pytest.raises(sqlite3.IntegrityError):
        ledger.step()
    with db() as conn:
        assert conn.execute('SELECT count(*) FROM review_ledger_day').fetchone()[0] == 1
        conn.execute('DROP TRIGGER stop_check')
    assert ledger.step() and not ledger.step()
    assert read(db, MON)[0]['items'][0]['outcome'] == 'met'


def test_sixty_trading_days_survive_archive_expiry_bounded_index_and_history(db):
    days = [(date(2025, 1, 1) + timedelta(days=i)).isoformat() for i in range(180)
            if (date(2025, 1, 1) + timedelta(days=i)).weekday() < 5]
    for n, day in enumerate(days):
        store(db, day, {D: 'abc'} if day in days[-60:-58] else {}, days[n - 1] if n else None)
    for _ in days:
        assert ledger.step()
    assert not ledger.step()
    with db() as conn:
        plan = conn.execute("""EXPLAIN QUERY PLAN SELECT * FROM intraday_mainline_frame
            WHERE version=? AND slot='close' AND trade_date>? ORDER BY trade_date LIMIT 1""",
                            (archive.VERSION, days[-1])).fetchall()
        assert 'intraday_mainline_close_days' in str([tuple(r) for r in plan])
        conn.execute('DELETE FROM intraday_mainline_frame WHERE trade_date<?', (days[-2],))
        assert conn.execute('SELECT count(*) FROM review_ledger_day').fetchone()[0] == ledger.KEEP
        assert not conn.execute('PRAGMA foreign_key_check').fetchall()
        frame = frame_at(conn, days[-1])
        history = ledger.history(conn, frame, 1000)
        assert [d['date'] for d in history] == days[-60:]
        assert history[0]['items'][0]['outcome'] == 'met' and history[0]['items'][0]['retained'] == 3
        assert [d['date'] for d in ledger.history(conn, frame, 2)] == days[-2:]
        assert ledger.history(conn, frame, 0) == []


def test_migration_057_registered_by_normal_runner_in_disposable_database(tmp_path, monkeypatch):
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    for key in ('SQLITE_PATH', 'PUBLISHED_DIR', 'RAW_DIR', 'WORK_DIR'):
        monkeypatch.delenv('SHIXU_' + key, raising=False)
    database.ensure_ready()
    with database.connect() as conn:
        assert conn.execute('PRAGMA user_version').fetchone()[0] == database.SCHEMA_VERSION >= 57
        assert conn.execute('SELECT sha256 FROM _schema_migration WHERE name=?', (MIGRATION,)).fetchone()[0] == (
            database.hash_file(database.MIGRATIONS_DIR / MIGRATION))
        assert not conn.execute('PRAGMA foreign_key_check').fetchall()


def test_late_source_and_stale_snapshot_never_reach_a_verdict(db):
    store(db, FRI, {A: 'abc'})
    late_binding = binding(MON) | {'published_at': point(TUE)['available_at']}
    store(db, MON, {A: 'ab'}, FRI, source_edit={'close': late_binding})
    assert ledger.step() and ledger.step()
    result, records = read(db, MON)
    assert result['state'] == records[-1]['state'] == records[0]['items'][0]['outcome'] == 'unknown'
    assert records[0]['items'][0]['next_date'] is None
    with db() as conn:
        frame = frame_at(conn, FRI)
        body, origin = archive._frame_point(frame)
        assert ledger.build(conn, frame, body | {'point': origin | {'snapshot_id': 'wrong'}}, {})['state'] == 'unknown'
        assert ledger.history(conn, {**frame, 'source_id': 'other'})[-1]['items'] == []
        assert ledger.history(conn, {**frame, 'version': 'older-v2'}) == []


def test_median_and_breadth_thresholds_are_distinct_from_following_rank(db):
    store(db, FRI, {A: 'abc', B: 'de', C: 'fg'})

    def edit(key, slot, item):
        item['observation'].update(median_excess=.149 if key == A else .15, breadth_excess=.044 if key == B else .045)

    store(db, MON, {A: 'abc', B: 'de', C: 'fg'}, FRI, edit=edit)
    assert ledger.step() and ledger.step()
    a, b, c = read(db, MON)[0]['items']
    assert a['outcome'] == b['outcome'] == 'not_met' and c['outcome'] == 'met'
    assert '中位' in a['reason'] and '占比' in b['reason']


def test_same_evening_installation_marks_older_frame_as_replay(db):
    store(db, TUE, {D: 'ab'})
    with db() as conn:
        conn.execute('CREATE TABLE _schema_migration(name TEXT PRIMARY KEY, applied_at_ms INTEGER NOT NULL)')
        conn.execute('INSERT INTO _schema_migration VALUES (?,?)', (MIGRATION, stamp(TUE) + 2))
        conn.execute('PRAGMA user_version=57')
    assert ledger.step()
    assert read(db, TUE)[1][0]['replay'] is True
