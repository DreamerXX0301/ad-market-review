"""Crash and concurrency regressions using a disposable runtime."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime
from threading import Barrier

import duckdb
import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app import core
from app.infrastructure.credentials import CredentialStore
from app.services import source_service as sources, sync_service as sync, task_service as tasks


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    for key, relative in {
        'DATA_DIR': 'data', 'SQLITE_PATH': 'data/business/app.sqlite3',
        'PUBLISHED_DIR': 'data/published', 'RAW_DIR': 'data/raw', 'WORK_DIR': 'data/work',
        'CREDENTIAL_DIR': 'credentials', 'CREDENTIAL_MASTER_KEY_FILE': 'master',
    }.items():
        monkeypatch.setenv('SHIXU_' + key, str(tmp_path / relative))
    (tmp_path / 'master').write_bytes(Fernet.generate_key())
    core.ensure_ready()
    return tmp_path


class Transport:
    calls = 0

    def request(self, *_):
        self.calls += 1
        return {'data': {'item': [{'fixture_revision': self.calls}]}}

    def download(self, _, path, progress):
        self.calls += 1
        with duckdb.connect(':memory:') as con:
            con.execute(f'COPY (SELECT {self.calls} AS fixture_revision) TO ? (FORMAT PARQUET)', [str(path)])
        progress(path.stat().st_size, path.stat().st_size)


@pytest.mark.parametrize('mode', ['request', 'download'])
@pytest.mark.parametrize('interruption', ['prepared', 'receipt', 'checkpoint'])
def test_validated_batches_resume_without_repeating_request(isolated, monkeypatch, mode, interruption):
    job = tasks.create_task('source_check', {'operation': 'fixture'})
    adapter = Transport()
    job_id = job['job_id']
    collector = sync.Collector(job_id, adapter)
    observed = datetime.fromisoformat('2026-10-20T23:59:59+08:00')
    monkeypatch.setattr(sync, 'now_china', lambda: observed)
    atomic_json = sync.atomic_json
    name = 'batch.json' if mode == 'request' else 'batch.parquet'
    target = collector.root / 'accepted' / name

    def run(worker):
        return worker.request(name, '/fixture') if mode == 'request' else worker.download('batch')

    class Interrupted(Exception):
        pass

    def fail(path, value):
        if path == collector.state_path:
            raise Interrupted
        atomic_json(path, value)

    with monkeypatch.context() as patch:
        if interruption == 'checkpoint':
            patch.setattr(sync, 'atomic_json', fail)
        elif interruption == 'receipt':
            confirmed = collector._confirmed_batch

            def fail_before_receipt(batch, connection):
                if target.exists():
                    raise Interrupted
                return confirmed(batch, connection)

            patch.setattr(collector, '_confirmed_batch', fail_before_receipt)
        else:
            def fail_before_acceptance(*_):
                raise Interrupted
            patch.setattr(collector, '_accept_prepared', fail_before_acceptance)
        with pytest.raises(Interrupted):
            run(collector)

    with core.connect() as connection:
        receipt = collector._confirmed_batch(name, connection)
    if interruption == 'checkpoint':
        assert receipt['content_sha256'] == core.hash_file(target)
    else:
        assert receipt is None and target.exists() == (interruption == 'receipt')
    monkeypatch.setattr(sync, 'now_china', lambda: datetime.fromisoformat('2026-10-21T09:00:00+08:00'))
    recovered = sync.Collector(job_id, adapter)
    run(recovered)
    assert adapter.calls == 1
    record = recovered.state['files'][name]
    assert record['observed_at'] == observed.isoformat()
    assert record['sha256'] == core.hash_file(target)
    assert not recovered._prepared_files(name)[1].exists()
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM sync_batch WHERE job_id=?', (job_id,)).fetchone()[0] == 1

    target.write_bytes(b'changed')
    with pytest.raises(ValueError, match='已确认批次内容'):
        run(sync.Collector(job_id, adapter))
    assert target.read_bytes() == b'changed' and adapter.calls == 1


@pytest.mark.parametrize('field', ['enabled', 'active'])
@pytest.mark.parametrize('value', ['false', 0, None])
def test_source_switches_reject_wrong_types_before_saving(isolated, field, value):
    with pytest.raises(HTTPException) as error:
        sources.configure('fuyao', {field: value, 'api_key': 'fixture-should-not-be-stored'})
    assert error.value.status_code == 422
    assert not list((isolated / 'credentials').glob('*.enc'))
    assert sources.client('fuyao').key is None


def test_source_configuration_and_legacy_ciphertext_survive_failed_commit(isolated, monkeypatch):
    CredentialStore().save('fuyao', 'legacy-fixture')
    assert sources.client('fuyao').key == 'legacy-fixture'
    original = sources.connect

    @contextmanager
    def fail_commit():
        with original() as connection:
            yield connection
            raise RuntimeError('simulated rollback')

    with monkeypatch.context() as patch:
        patch.setattr(sources, 'connect', fail_commit)
        with pytest.raises(RuntimeError, match='simulated rollback'):
            sources.configure('fuyao', {'api_key': 'ignored-fixture', 'enabled': False})
    assert sources.client('fuyao').key == 'legacy-fixture'
    assert core.setting('source-credential-revision:fuyao') is None

    sources.configure('fuyao', {'api_key': 'active-fixture'})
    assert sources.client('fuyao').key == 'active-fixture'
    assert CredentialStore().get('fuyao') == 'legacy-fixture'
    with core.connect() as connection:
        assert sources.configured(connection, 'fuyao')
        revision = sources._credential_revision(connection, 'fuyao')
        assert sources._profile(connection, 'fuyao')['credential_ref'] == 'encrypted:' + revision


def test_parallel_source_saves_leave_consistent_revision(isolated):
    barrier = Barrier(2, timeout=5)

    def change(value):
        barrier.wait()
        return sources.configure('fuyao', {'api_key': value, 'active': False})

    with ThreadPoolExecutor(max_workers=2) as executor:
        assert all(result['configured'] for result in executor.map(change, ('fixture-first', 'fixture-second')))
    with core.connect() as connection:
        revision = sources._credential_revision(connection, 'fuyao')
        assert sources._profile(connection, 'fuyao')['credential_ref'] == 'encrypted:' + revision
    assert sources.client('fuyao').key == CredentialStore().get(revision)
    assert {CredentialStore().get(path.stem) for path in (isolated / 'credentials').glob('*.enc')} == {
        'fixture-first', 'fixture-second'
    }


def test_direct_ciphertext_writers_have_distinct_temporary_files(isolated, monkeypatch):
    from app.infrastructure import credentials

    barrier = Barrier(2, timeout=5)
    replace = credentials.os.replace

    def overlap(source, path):
        barrier.wait()
        replace(source, path)

    monkeypatch.setattr(credentials.os, 'replace', overlap)
    store = CredentialStore()
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(store.save, 'fixture-source', value) for value in ('fixture-first', 'fixture-second')]
        assert [future.result() for future in futures] == ['encrypted:fixture-source'] * 2
    assert store.get('fixture-source') in ('fixture-first', 'fixture-second')


def test_versioned_credential_survives_standard_backup_restore(isolated, monkeypatch):
    from test_market_storage_backup import module

    CredentialStore().save('fuyao', 'fixture-legacy')
    sources.configure('fuyao', {'api_key': 'fixture-versioned'})
    revision = core.setting('source-credential-revision:fuyao')
    bundle = isolated / 'backup'
    module('backup').perform_backup(core.data_dir(), bundle)
    restore = module('restore')
    manifest = restore.verify_backup(bundle)
    assert set(manifest['credential_ciphertexts']) == {'fuyao.enc', revision + '.enc'}
    assert not manifest['master_key_included']

    target = isolated / 'restored'
    restore.perform_restore(bundle, target)
    monkeypatch.setenv('SHIXU_SQLITE_PATH', str(target / 'business/app.sqlite3'))
    monkeypatch.setenv('SHIXU_CREDENTIAL_DIR', str(target / 'credentials'))
    assert sources.client('fuyao').key == 'fixture-versioned'
    assert CredentialStore().get('fuyao') == 'fixture-legacy'


def test_inflight_probe_cannot_publish_under_new_credential(isolated, monkeypatch):
    sources.configure('fuyao', {'api_key': 'fixture-original'})

    def change_while_verifying(adapter, *_):
        assert adapter.key == 'fixture-original'
        sources.configure('fuyao', {'api_key': 'fixture-replacement'})
        return {'data': {'item': ['fixture-value']}}

    monkeypatch.setattr(sources.ProviderClient, 'request', change_while_verifying)
    with pytest.raises(HTTPException) as error:
        sources.verify('fuyao')
    assert error.value.status_code == 409
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM capability_probe').fetchone()[0] == 0


def test_idle_claim_skips_write_transaction_but_expired_lease_recovers(isolated, monkeypatch):
    statements = []
    original = tasks.connect

    @contextmanager
    def trace():
        with original() as connection:
            connection.set_trace_callback(statements.append)
            yield connection

    monkeypatch.setattr(tasks, 'connect', trace)
    assert tasks.claim_next('worker') is None
    assert not any('BEGIN IMMEDIATE' in sql for sql in statements)
    job = tasks.create_task('research', {})
    claimed = tasks.claim_next('worker')
    assert claimed['job_id'] == job['job_id']
    statements.clear()
    assert tasks.claim_next('other-worker') is None
    assert not any('BEGIN IMMEDIATE' in sql for sql in statements)
    with core.connect() as connection:
        connection.execute('UPDATE job SET lease_expires_at_ms=0 WHERE job_id=?', (job['job_id'],))
    recovered = tasks.claim_next('other-worker')
    assert recovered['job_id'] == job['job_id'] and recovered['recovery_count'] == 1


def test_sync_window_endpoint_matches_authoritative_clock_without_reading_data(isolated, monkeypatch):
    from app.routers.platform import router
    from app.services import platform_service, sync_clock

    def inventory_unexpected():
        pytest.fail('fresh clock must not read the data inventory')

    monkeypatch.setattr(platform_service, 'data_status', inventory_unexpected)
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    for minute, expected in (('16:59', False), ('17:00', True)):
        observed = datetime.fromisoformat(f'2026-10-20T{minute}:00+08:00')
        monkeypatch.setattr(sync_clock, 'now_china', lambda: observed)
        response = client.get('/api/v1/data/sync-window')
        assert response.status_code == 200
        assert response.json() == sync_clock.sync_window(observed)
        assert response.json()['increment_allowed'] is expected
