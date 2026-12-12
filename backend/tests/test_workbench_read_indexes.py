"""Checks for the read paths covered by migration 059."""
import json
import shutil
import sqlite3

import pytest

from app import core
from app.infrastructure import database
from app.services import platform_service, read_revisions, strategy_list, task_service
from test_platform import isolated


MIGRATION = '059_workbench_read_indexes.sql'


def add_job(connection, identifier, operation, status='succeeded', **lease):
    connection.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,parameters_json,
        parameters_hash,status,created_at_ms,finished_at_ms,lease_owner,lease_expires_at_ms)
        VALUES(?,?,?,'source_check',?,?,?,10,?,?,?)''', (
        identifier, identifier, identifier, json.dumps({'operation': operation}), 'a'*64,
        status, 20 if status in task_service.TERMINAL else None,
        lease.get('owner'), lease.get('expires')))


def test_upgrade_059_rolls_back_failed_ddl_and_preserves_rows(tmp_path, monkeypatch):
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path / 'data'))
    for key in ('SQLITE_PATH', 'PUBLISHED_DIR', 'RAW_DIR', 'WORK_DIR'):
        monkeypatch.delenv('SHIXU_' + key, raising=False)
    migrations = tmp_path / 'migrations'
    migrations.mkdir()
    source = database.MIGRATIONS_DIR
    for path in source.glob('[0-9]*.sql'):
        if path.name < MIGRATION:
            shutil.copyfile(path, migrations / path.name)
    monkeypatch.setattr(database, 'MIGRATIONS_DIR', migrations)
    with database.connect() as c:
        assert c.execute('PRAGMA user_version').fetchone()[0] == 58
        add_job(c, 'previous', 'sector_charts', 'partial', expires=10)
        original = tuple(c.execute('SELECT * FROM job').fetchone())
        old_indexes = dict(c.execute("SELECT name,sql FROM sqlite_schema WHERE type='index'"))

    upgrade = migrations / MIGRATION
    upgrade.write_text((source / MIGRATION).read_text() + '\nCREATE INDEX broken ON absent_table(id);')
    with pytest.raises(sqlite3.OperationalError, match='absent_table'):
        database.ensure_ready()
    c = database._raw_connection(database.sqlite_path())
    try:
        assert c.execute('PRAGMA user_version').fetchone()[0] == 58
        assert not c.execute('SELECT 1 FROM _schema_migration WHERE name=?', (MIGRATION,)).fetchone()
        assert dict(c.execute("SELECT name,sql FROM sqlite_schema WHERE type='index'")) == old_indexes
    finally:
        c.close()
    shutil.copyfile(source / MIGRATION, upgrade)
    with database.connect() as c:
        assert c.execute('PRAGMA user_version').fetchone()[0] == 59
        assert c.execute('SELECT sha256 FROM _schema_migration WHERE name=?', (MIGRATION,)).fetchone()[0] == database.hash_file(upgrade)
        indexes = dict(c.execute("SELECT name,sql FROM sqlite_schema WHERE type='index'"))
        assert old_indexes.items() <= indexes.items() and len(indexes) == len(old_indexes) + 8
        assert [row[2] for row in c.execute('PRAGMA index_info(tracking_event_round_time)')] == [
            'round_id', 'business_date', 'recorded_at_ms', 'event_type']
        assert tuple(c.execute('SELECT * FROM job').fetchone()) == original
        assert c.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
        assert not c.execute('PRAGMA foreign_key_check').fetchall()


def test_domain_receipts_and_leases_use_current_facts(isolated):
    with core.connect() as c:
        add_job(c, 'a', 'sector_chart')
        add_job(c, 'b', 'sector_charts')
        add_job(c, 'c', 'strategy_batch', 'partial', expires=30)
        add_job(c, 'd', 'strategy_batch_tracking', 'failed', owner='worker')
        add_job(c, 'e', 'other', 'paused')
        queries = []
        c.set_trace_callback(queries.append)
        domains = read_revisions.read_revisions(c, None)['domains']
        pending = strategy_list.read_facts(c, ['strategy'])['strategy']['jobs']
        c.set_trace_callback(None)
        assert domains['sector_charts'] == core.digest([('sector_charts', 'succeeded', 2, 20)])
        assert domains['strategy'] == core.digest([('selection', 'partial', 1, 20)])
        assert domains['tracking'] == core.digest([('tracking_review', 'failed', 1, 20)])
        assert {job['job_id'] for job in pending} == {'c', 'd', 'e'}
        # Verify the service's own expression and partial predicate, not a duplicate query.
        grouping, = [q for q in queries if 'GROUP BY domain_kind' in q]
        leases, = [q for q in queries if q.startswith('SELECT * FROM job WHERE status NOT IN')]
        for query, index in [(grouping, 'job_domain_status_finished'), (leases, 'job_unfinished_or_leased')]:
            plan = [row['detail'] for row in c.execute('EXPLAIN QUERY PLAN ' + query)]
            assert any(index in step for step in plan), plan
        c.execute("UPDATE job SET lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id IN ('c','d')")
        c.execute("UPDATE job SET status='cancelled',finished_at_ms=40 WHERE job_id='e'")
        assert not strategy_list.read_facts(c, ['strategy'])['strategy']['jobs']
        assert read_revisions.read_revisions(c, None)['domains']['tasks'] != domains['tasks']


def test_same_millisecond_task_order_is_stable_across_views(isolated):
    with core.connect() as c:
        for key in ('z', 'a', 'm'):
            add_job(c, key, 'other')
    for summary in (True, False):
        assert [item['job_id'] for item in task_service.list_tasks(2, summary)['items']] == ['m', 'a']
    assert platform_service.data_status(view='workbench')['latest_task']['job_id'] == 'm'
    with core.connect() as c:
        add_job(c, 'q2', 'other', 'queued')
        add_job(c, 'q1', 'other', 'queued')
    assert [item['job_id'] for item in task_service.task_activity()['items']] == ['q2', 'q1', 'm', 'a', 'z']
