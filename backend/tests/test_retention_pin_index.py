"""Offline migration and worker checks for the manual snapshot owner lookup."""
from contextlib import closing, contextmanager
import shutil
import sqlite3

import pytest

from app.infrastructure import database
from app.services import intraday_monitor as monitor, task_service as tasks, workspace_common
from test_intraday_monitor import SYMBOL, enable, monitored, run_slot, tick
from test_workspace import ws


MIGRATION = '061_manual_pin_owner.sql'
INDEX = 'manual_pin_owner'
OWNER = 'intraday-monitor-baseline:' + SYMBOL


def seed_pins(connection):
    # A single baseline can pin two sources. Other kinds can reuse its exact owner ID.
    rows = [('old', 'bars', 'manual', OWNER, 1, None),
            ('expired', 'cal', 'manual', OWNER, 1, 2),
            ('other', 'raw', 'manual', OWNER + '-other', 1, None)]
    rows.extend((kind, 'raw', kind, OWNER, 1, None)
                for kind in ('request', 'selection', 'tracking', 'backtest', 'research', 'backup'))
    connection.executemany('INSERT INTO retention_pin VALUES(?,?,?,?,?,?)', rows)
    return set(rows)


def business_rows(connection):
    tables = connection.execute("""SELECT name FROM sqlite_schema WHERE type='table'
        AND name NOT LIKE 'sqlite_%' AND name<>'_schema_migration'""")
    return {name: sorted((tuple(row) for row in connection.execute(f'SELECT * FROM "{name}"')), key=repr)
            for name, in tables}


def test_upgrade_061_is_atomic_and_only_adds_the_partial_index(tmp_path, monkeypatch, request):
    source, staged = database.MIGRATIONS_DIR, tmp_path / 'migrations'
    staged.mkdir()
    for path in source.glob('[0-9]*.sql'):
        if path.name < '061':
            shutil.copyfile(path, staged / path.name)
    monkeypatch.setattr(database, 'MIGRATIONS_DIR', staged)
    # Install the workspace fixture against schema 60 before exposing the next migration.
    market, _ = request.getfixturevalue('ws')
    with database.connect() as c:
        assert c.execute('PRAGMA user_version').fetchone()[0] == 60
        seed_pins(c)
        c.execute("INSERT INTO intraday_monitor_baseline VALUES(?,?,'bars','{}')", (market.entry, SYMBOL))
        before = business_rows(c)
        schema = dict(c.execute('SELECT name,sql FROM sqlite_schema'))
        history = list(c.execute('SELECT * FROM _schema_migration ORDER BY name'))

    upgrade = staged / MIGRATION
    upgrade.write_text((source / MIGRATION).read_text() + '\nSELECT fail_after_index();')
    with pytest.raises(sqlite3.OperationalError, match='fail_after_index'):
        database.ensure_ready()
    with closing(database._raw_connection(database.sqlite_path())) as c:
        assert c.execute('PRAGMA user_version').fetchone()[0] == 60
        assert list(c.execute('SELECT * FROM _schema_migration ORDER BY name')) == history
        assert dict(c.execute('SELECT name,sql FROM sqlite_schema')) == schema
        assert business_rows(c) == before

    shutil.copyfile(source / MIGRATION, upgrade)
    with database.connect() as c:
        assert c.execute('PRAGMA user_version').fetchone()[0] == 61
        *previous, latest = c.execute('SELECT * FROM _schema_migration ORDER BY name')
        assert previous == history
        assert (latest['name'], latest['sha256']) == (MIGRATION, database.hash_file(upgrade))
        assert business_rows(c) == before
        objects = dict(c.execute('SELECT name,sql FROM sqlite_schema'))
        assert "WHERE owner_kind='manual'" in objects.pop(INDEX)
        assert objects == schema
        index, = [row for row in c.execute('PRAGMA index_list(retention_pin)') if row['name'] == INDEX]
        assert index['partial'] and not index['unique']
        assert [row['name'] for row in c.execute(f'PRAGMA index_info({INDEX})')] == ['owner_id']
        assert c.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
        assert not c.execute('PRAGMA foreign_key_check').fetchall()


def test_opening_capture_uses_owner_index_and_only_replaces_missing_baselines(monitored, monkeypatch):
    with database.connect() as c:
        seed_pins(c)
        c.executemany("INSERT INTO retention_pin VALUES(?,'raw','manual',?,1,NULL)",
                      [(f'pin-{i}', f'line-alert:{i}') for i in range(200)])
        prior = {tuple(row) for row in c.execute('SELECT * FROM retention_pin')}
    statements = []

    @contextmanager
    def traced():
        with database.connect() as c:
            c.set_trace_callback(statements.append)
            yield c

    monkeypatch.setattr(monitor, 'connect', traced)
    enable(monitored)
    _, opening = run_slot(monitored, '09:30:05', 15.)
    _, following = run_slot(monitored, '09:40:05', 15.)
    # Reusing the opening baseline must not release its pins again.
    delete, = [s for s in statements if s.startswith('DELETE FROM retention_pin') and OWNER in s]
    with database.connect() as c:
        for analyze in (False, True):
            if analyze:
                c.execute('ANALYZE retention_pin')
            plan = [r['detail'] for r in c.execute('EXPLAIN QUERY PLAN ' + delete)]
            assert any('SEARCH' in step and INDEX in step and 'owner_id=?' in step for step in plan), plan

        # Matching expired and live references go away together. All other owners survive intact.
        current = {tuple(row) for row in c.execute('SELECT * FROM retention_pin')}
        assert {row[0] for row in prior - current} == {'old', 'expired'}
        assert {(row[1], row[2], row[3], row[5]) for row in current - prior} == {
            ('raw', 'manual', OWNER, None),
            ('raw', 'manual', 'intraday-monitor:' + opening['batch_id'], None),
            ('raw', 'manual', 'intraday-monitor:' + following['batch_id'], None),
        }


def test_failed_baseline_replacement_rolls_back_pins_and_baseline_together(monitored, monkeypatch):
    with database.connect() as c:
        prior = seed_pins(c)
    enable(monitored)
    tick(monitored)
    job = tasks.claim_next('fixture-worker')
    original = workspace_common.pin

    def fail_after_pin(c, snapshot, kind, owner):
        original(c, snapshot, kind, owner)
        if owner == OWNER:
            raise RuntimeError('interrupted baseline')

    monkeypatch.setattr(workspace_common, 'pin', fail_after_pin)
    with pytest.raises(RuntimeError, match='interrupted baseline'):
        monitor.execute_capture(job)
    with database.connect() as c:
        assert not c.execute('SELECT 1 FROM intraday_monitor_baseline').fetchone()
        assert not c.execute('SELECT 1 FROM intraday_monitor_state').fetchone()
        batch = c.execute('SELECT batch_id,status FROM intraday_monitor_batch').fetchone()
        assert batch['status'] == 'failed'
        # The separately committed capture still owns its original source.
        current = {tuple(row) for row in c.execute('SELECT * FROM retention_pin')}
        assert prior <= current
        extra, = current - prior
        assert extra[1:4] == ('raw', 'manual', 'intraday-monitor:' + batch['batch_id'])


def test_manual_pin_uniqueness_expiry_and_snapshot_guards(ws):
    with database.connect() as c:
        c.execute("DELETE FROM published_head WHERE snapshot_id='bars'")
        c.execute("INSERT INTO retention_pin VALUES('source','bars','manual',?,1,NULL)", (OWNER,))
        workspace_common.pin(c, 'bars', 'manual', OWNER)
        assert c.execute('SELECT count(*) FROM retention_pin').fetchone()[0] == 1
        with pytest.raises(sqlite3.IntegrityError, match='pin identity is immutable'):
            c.execute("UPDATE retention_pin SET owner_kind='request' WHERE pin_id='source'")
        pending = "INSERT INTO snapshot_gc VALUES('bars','gc_pending',3,'fixture')"
        with pytest.raises(sqlite3.IntegrityError, match='live pin'):
            c.execute(pending)
        c.execute("UPDATE retention_pin SET expires_at_ms=2 WHERE pin_id='source'")
        c.execute(pending)
        with pytest.raises(sqlite3.IntegrityError, match='cannot renew'):
            c.execute("UPDATE retention_pin SET expires_at_ms=NULL WHERE pin_id='source'")
        with pytest.raises(sqlite3.IntegrityError, match='cannot pin'):
            workspace_common.pin(c, 'bars', 'manual', 'other')
