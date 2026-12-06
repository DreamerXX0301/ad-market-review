"""Offline standard backup/restore closure and minute capability revocation."""
from copy import deepcopy
import hashlib
import json
import sqlite3
from pathlib import Path

import pytest

from backup import connect_sqlite, perform_backup, sha
from restore import perform_restore, verify_backup
from test_deployment import source

ROOT = Path(__file__).resolve().parents[1]
CONFIG = 'core-observation-sampling-v1'


def dumps(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def setup_core(source, enabled=True, automatic=False):
    config = {'enabled': enabled, 'mode': 'validation_only', 'revision': 4,
              'interval_seconds': 60, 'instrument_ids': ['600001.SH']}
    if automatic:
        config.update(selection_mode='automatic_focus', instrument_ids=[])
    files = []
    with connect_sqlite(source / 'business/app.sqlite3') as connection:
        connection.executescript((ROOT / 'backend/app/migrations/003_platform.sql').read_text())
        connection.executescript((ROOT / 'backend/app/migrations/049_core_observation.sql').read_text())
        connection.execute('INSERT INTO platform_setting VALUES(?,?,1)', (CONFIG, dumps(config)))
        connection.execute("""INSERT INTO job(job_id,request_key,logical_key,kind,target_date,parameters_json,parameters_hash,status,created_at_ms)
            VALUES('core-minute','core-minute','core-minute','source_check','2026-10-19',? ,?,'queued',1)""",
            (dumps({'operation': 'core_observation_sample'}), 'a' * 64))
        connection.execute("""INSERT INTO core_observation_sample_batch(batch_id,job_id,trade_date,slot_key,
            scheduled_at_ms,deadline_at_ms,config_revision,requested_count,status)
            VALUES('minute-batch','core-minute','2026-10-19','09:30',1000,21000,4,1,'queued')""")
        for table in ('core_observation_snapshot', 'core_observation_session_plan', 'core_observation_discovery'):
            day = '2026-10-20' if table.endswith('session_plan') else '2026-10-19'
            version = 'core-observation-discovery-v1' if table.endswith('discovery') else 'core-observation-v1'
            identity = 'test-' + table
            payload = {'date': day, 'version': version, 'candidates': [], 'market_snapshot_id': 'fixture'}
            market, suggestions = {'date': day, 'state': 'unknown'}, {'date': day, 'suggestions': []}
            if table.endswith('discovery'):
                payload = {'date': day, 'version': version, 'market': market, 'discovery': suggestions}
            encoded = dumps(payload).encode()
            checksum = hashlib.sha256(encoded).hexdigest()
            relative = f'core-observation/{day}/{checksum}.json'
            path = source / 'published' / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(encoded)
            file = dumps({'root': 'published', 'path': relative, 'sha256': checksum, 'bytes': len(encoded)})
            common = (identity, day, version, 'fixture', 'bars')
            if table.endswith('discovery'):
                connection.execute(f'INSERT INTO {table} VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                    (*common, 'b' * 64, 'c' * 64, file, dumps(market), dumps(suggestions), 1))
            elif table.endswith('session_plan'):
                connection.execute(f'''INSERT INTO {table}(snapshot_id,session_date,version,market_snapshot_id,primary_snapshot_id,
                    pool_sha256,input_sha256,source_fingerprint,file_json,projection_json,published_at_ms,basis_date,created_at_ms)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)''', (*common, 'a' * 64, 'b' * 64, 'c' * 64, file, encoded.decode(), 1, '2026-10-19', 1))
            else:
                connection.execute(f'INSERT INTO {table} VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                    (*common, 'a' * 64, 'b' * 64, 'c' * 64, file, encoded.decode(), 1))
            connection.execute("INSERT INTO retention_pin(pin_id,snapshot_id,owner_kind,owner_id,created_at_ms) VALUES(?,'bars','research',?,1)", (identity, identity))
            files.append(relative)
    return config, files


@pytest.mark.parametrize('enabled', [True, False])
@pytest.mark.parametrize('automatic', [True, False])
def test_standard_restore_keeps_all_core_files_pins_tables_but_revokes_minute_capability(source, tmp_path, enabled, automatic):
    config, files = setup_core(source, enabled, automatic)
    orphan = source / 'published/core-observation/orphan-do-not-copy.json'
    orphan.write_text('{"unused":true}')
    bundle = tmp_path / 'core-bundle'
    perform_backup(source, bundle)
    manifest = verify_backup(bundle)
    listed = {row['path'] for row in manifest['files']}
    assert {f'published/{p}' for p in files} <= listed
    assert 'published/core-observation/orphan-do-not-copy.json' not in listed
    original = {p.relative_to(bundle).as_posix(): sha(p) for p in bundle.rglob('*') if p.is_file()}
    restored = tmp_path / 'core-restored'
    result = perform_restore(bundle, restored)
    assert result['core_observation_sampling_disabled'] is True
    assert result['core_observation_sampling_reset']['stopped_jobs'] == ['core-minute']
    assert 'core-minute' not in result['paused_jobs']
    assert {p.relative_to(bundle).as_posix(): sha(p) for p in bundle.rglob('*') if p.is_file()} == original
    assert verify_backup(bundle) == manifest
    with connect_sqlite(restored / 'business/app.sqlite3', 'ro') as connection:
        actual = json.loads(connection.execute('SELECT value_json FROM platform_setting WHERE key=?', (CONFIG,)).fetchone()[0])
        expected = deepcopy(config)
        expected.update(enabled=False, revision=5)
        assert actual == expected
        assert tuple(connection.execute("SELECT status,phase,lease_owner FROM job WHERE job_id='core-minute'").fetchone()) == ('failed', 'core_sample_restored', None)
        assert connection.execute("SELECT status FROM core_observation_sample_batch").fetchone()[0] == 'skipped'
        for table in ('core_observation_snapshot', 'core_observation_session_plan', 'core_observation_discovery'):
            assert connection.execute(f'SELECT count(*) FROM {table}').fetchone()[0] == 1
        assert connection.execute("SELECT count(*) FROM retention_pin WHERE owner_kind='research'").fetchone()[0] == 3
        assert connection.execute('PRAGMA foreign_key_check').fetchall() == []
    for relative in files:
        assert (restored / 'published' / relative).read_bytes() == (source / 'published' / relative).read_bytes()
    with connect_sqlite(source / 'business/app.sqlite3', 'ro') as connection:
        assert json.loads(connection.execute('SELECT value_json FROM platform_setting WHERE key=?', (CONFIG,)).fetchone()[0]) == config
        assert connection.execute("SELECT status FROM job WHERE job_id='core-minute'").fetchone()[0] == 'queued'


@pytest.mark.parametrize('damage', ['missing_file', 'changed_file', 'missing_pin', 'declared_missing_file'])
def test_core_backup_or_restore_rejects_incomplete_dependency_closure(source, tmp_path, damage):
    _, files = setup_core(source)
    bundle = tmp_path / 'core-bundle'
    if damage == 'declared_missing_file':
        perform_backup(source, bundle)
        path = bundle / 'published' / files[0]
        path.unlink()
        manifest = json.loads((bundle / 'backup-manifest.json').read_text())
        manifest['files'] = [row for row in manifest['files'] if row['path'] != 'published/' + files[0]]
        (bundle / 'backup-manifest.json').write_text(dumps(manifest))
        with pytest.raises(ValueError, match='Core observation.*missing'):
            verify_backup(bundle)
        return
    if damage == 'missing_file': (source / 'published' / files[0]).unlink()
    elif damage == 'changed_file': (source / 'published' / files[0]).write_text('{}')
    else:
        with connect_sqlite(source / 'business/app.sqlite3') as connection:
            connection.execute("DELETE FROM retention_pin WHERE owner_id='test-core_observation_snapshot'")
    with pytest.raises(ValueError, match='Core observation'):
        perform_backup(source, bundle)
    assert not bundle.exists()


@pytest.mark.parametrize('damage', ['revision_bool', 'production_mode', 'scope', 'interval', 'auto_fixed_ids', 'selection_mode'])
def test_invalid_core_minute_configuration_fails_restore_without_mutating_bundle(source, tmp_path, damage):
    config, _ = setup_core(source)
    if damage == 'revision_bool': config['revision'] = True
    elif damage == 'production_mode': config['mode'] = 'production'
    elif damage == 'scope': config['instrument_ids'] = ['300001.SZ']
    elif damage == 'auto_fixed_ids': config['selection_mode'] = 'automatic_focus'
    elif damage == 'selection_mode': config['selection_mode'] = 'everything'
    else: config['interval_seconds'] = 1
    with connect_sqlite(source / 'business/app.sqlite3') as connection:
        connection.execute('UPDATE platform_setting SET value_json=? WHERE key=?', (dumps(config), CONFIG))
    bundle = tmp_path / 'invalid-core-bundle'
    perform_backup(source, bundle)
    before = {p.relative_to(bundle).as_posix(): sha(p) for p in bundle.rglob('*') if p.is_file()}
    target = tmp_path / 'must-not-restore'
    with pytest.raises(ValueError, match='Invalid core observation sampling'):
        perform_restore(bundle, target)
    assert not target.exists()
    assert {p.relative_to(bundle).as_posix(): sha(p) for p in bundle.rglob('*') if p.is_file()} == before


def test_restore_revokes_calendar_prepare_job_but_retains_its_known_receipt_and_budget(source, tmp_path):
    setup_core(source, enabled=False)
    body = {'code': 0, 'data': {'item': [{'date': '20261019'}]}}
    receipt = {'date': '2026-10-19', 'state': 'ready', 'source_id': 'fuyao',
        'source_sha256': hashlib.sha256(dumps(body).encode()).hexdigest(), 'source_payload': body,
        'days': ['2026-10-19'], 'job_id': 'old-calendar'}
    attempt = {'date': '2026-10-19', 'job_id': 'old-calendar', 'attempted': True, 'request_count': 1}
    with connect_sqlite(source / 'business/app.sqlite3') as connection:
        connection.execute("""INSERT INTO job(job_id,request_key,logical_key,kind,target_date,parameters_json,parameters_hash,status,created_at_ms)
            VALUES('old-calendar','old-calendar','old-calendar','source_check','2026-10-19',?,?,'queued',1)""",
            (dumps({'operation': 'core_observation_calendar'}), 'a' * 64))
        connection.execute("INSERT INTO job_event VALUES('old-calendar',1,1,'info','core_calendar_receipt','synthetic accepted receipt',?)", (dumps({'calendar': receipt}),))
        for key, value in [('core-observation-sampling-calendar-v1', receipt),
            ('core-observation-calendar-attempt-v1', attempt),
            ('core-observation-calendar-authorization-v1', {'date': '2026-10-19', 'job_id': 'old-calendar', 'state': 'queued'})]:
            connection.execute('INSERT INTO platform_setting VALUES(?,?,1)', (key, dumps(value)))
    bundle = tmp_path / 'calendar-bundle'
    perform_backup(source, bundle)
    target = tmp_path / 'calendar-restored'
    report = perform_restore(bundle, target)
    assert set(report['core_observation_sampling_reset']['stopped_jobs']) == {'core-minute', 'old-calendar'}
    assert 'old-calendar' not in report['paused_jobs']
    with connect_sqlite(target / 'business/app.sqlite3','ro') as connection:
        values = {r[0]: json.loads(r[1]) for r in connection.execute('SELECT key,value_json FROM platform_setting')}
        assert values['core-observation-sampling-calendar-v1'] == receipt
        assert values['core-observation-calendar-attempt-v1'] == attempt
        assert values['core-observation-calendar-authorization-v1']['state'] == 'stopped'
        assert values[CONFIG]['enabled'] is False and values[CONFIG]['revision'] == 5
        assert connection.execute("SELECT status FROM job WHERE job_id='old-calendar'").fetchone()[0] == 'failed'
        assert json.loads(connection.execute("SELECT details_json FROM job_event WHERE job_id='old-calendar' AND stage='core_calendar_receipt'").fetchone()[0]) == {'calendar': receipt}


def test_standard_restore_retains_alert_events_and_reads_but_resets_delivery_state(source,tmp_path):
    setup_core(source)
    with connect_sqlite(source/'business/app.sqlite3') as c:
        c.executescript((ROOT/'backend/app/migrations/050_core_observation_alerts.sql').read_text())
        c.execute('''INSERT INTO core_observation_alert_event(event_id,trade_date,name,type,severity,title,detail,
            watch_next_json,evidence_json,source_key,dedupe_key,observed_at_ms,created_at_ms)
            VALUES('kept-alert','2026-10-19','','data_gap','data','测试采样缺档','仅供独立恢复测试',
            '[]','{}','fixture-source','fixture-dedupe',1000,1000)''')
        c.execute("INSERT INTO core_observation_alert_read VALUES('kept-alert',2000)")
        c.execute('INSERT INTO core_observation_alert_state VALUES(?,?,?)',('meta',dumps({'stream_id':'old-stream','date':'2026-10-19'}),2000))
        c.execute('INSERT INTO core_observation_alert_state VALUES(?,?,?)',('price:600001.SH',dumps({'pending':2}),2000))
        before_events=[tuple(r) for r in c.execute('select * from core_observation_alert_event')]
        before_reads=[tuple(r) for r in c.execute('select * from core_observation_alert_read')]
    bundle=tmp_path/'alert-bundle';perform_backup(source,bundle)
    restored=tmp_path/'alert-restored';receipt=perform_restore(bundle,restored)
    assert receipt['core_observation_alerts_reset']=={'cleared_worker_states':2,'events_preserved':1,
        'acknowledgements_preserved':1,'delivery_stream_requires_baseline':True}
    with connect_sqlite(restored/'business/app.sqlite3') as c:
        assert [tuple(r) for r in c.execute('select * from core_observation_alert_event')]==before_events
        assert [tuple(r) for r in c.execute('select * from core_observation_alert_read')]==before_reads
        assert c.execute('select count(*) from core_observation_alert_state').fetchone()[0]==0
        assert json.loads(c.execute('select value_json from platform_setting where key=?',(CONFIG,)).fetchone()[0])['enabled'] is False
        with pytest.raises(sqlite3.IntegrityError,match='immutable'):c.execute("update core_observation_alert_event set title='changed'")


def test_restore_revokes_independent_core_auction_but_keeps_frozen_plan(source,tmp_path):
    setup_core(source,enabled=False)
    with connect_sqlite(source/'business/app.sqlite3') as c:
        c.executescript((ROOT/'backend/app/migrations/051_core_observation_auction.sql').read_text())
        c.execute("INSERT INTO core_observation_candidate VALUES('candidate','600001.SH','mainboard_core','2026-10-19',1,1)")
        payload=dumps({'version':'core-observation-auction-v1','instrument_id':'600001.SH',
            'basis_date':'2026-10-19','target_date':'2026-10-20','scenarios':[]})
        c.execute('INSERT INTO core_observation_auction_plan VALUES(?,?,?,?,?,?,?,?,?,?,?)',
            ('plan','candidate','600001.SH','离线合成观察','2026-10-19','2026-10-20','2026-10-19',1000,'a'*64,'b'*64,payload))
        c.execute('INSERT INTO platform_setting VALUES(?,?,1)',('core-observation-auction-v1',dumps({'enabled':True,'revision':7})))
        before=tuple(c.execute('SELECT * FROM core_observation_auction_plan').fetchone())
    bundle=tmp_path/'auction-bundle';perform_backup(source,bundle)
    target=tmp_path/'auction-restored';report=perform_restore(bundle,target)
    assert report['core_observation_auction_disabled'] is True
    with connect_sqlite(target/'business/app.sqlite3') as c:
        assert json.loads(c.execute("SELECT value_json FROM platform_setting WHERE key='core-observation-auction-v1'").fetchone()[0])=={'enabled':False,'revision':8}
        assert tuple(c.execute('SELECT * FROM core_observation_auction_plan').fetchone())==before
        with pytest.raises(sqlite3.IntegrityError,match='immutable'):
            c.execute("UPDATE core_observation_auction_plan SET name='changed'")
    with connect_sqlite(source/'business/app.sqlite3','ro') as c:
        assert json.loads(c.execute("SELECT value_json FROM platform_setting WHERE key='core-observation-auction-v1'").fetchone()[0])['enabled'] is True


def test_restore_disables_both_manual_switches_and_keeps_frozen_pool(source, tmp_path):
    setup_core(source)
    pool = dumps({'items': [{'instrument_id': '600001.SH', 'name': '合成股票', 'group_ids': ['fixture']}],
        'groups': [{'id': 'fixture', 'name': '合成主题'}]})
    with connect_sqlite(source / 'business/app.sqlite3') as connection:
        connection.executescript((ROOT / 'backend/app/migrations/054_core_observation_manual.sql').read_text())
        connection.execute('INSERT INTO core_manual_pool_revision VALUES(1,1,?)', (pool,))
        connection.execute('INSERT INTO core_manual_settings_revision VALUES(1,1,1,1,1,1)')
    bundle = tmp_path / 'manual-core-bundle'
    perform_backup(source, bundle)
    restored = tmp_path / 'manual-core-restored'
    assert perform_restore(bundle, restored)['manual_core_observation_disabled'] is True
    with connect_sqlite(restored / 'business/app.sqlite3', 'ro') as connection:
        settings = connection.execute('''SELECT revision,sampling_enabled,auction_enabled
            FROM core_manual_settings_revision ORDER BY revision''').fetchall()
        assert [tuple(row) for row in settings] == [(1, 1, 1), (2, 0, 0)]
        assert connection.execute('SELECT payload_json FROM core_manual_pool_revision').fetchone()[0] == pool
        assert connection.execute('PRAGMA foreign_key_check').fetchall() == []
