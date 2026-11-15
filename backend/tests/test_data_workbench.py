"""Keep bounded workbench views and their unbounded receipt semantics aligned."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import core
from app.routers.platform import router
from app.services import platform_service, published_storage, task_service as tasks


@pytest.fixture
def client(tmp_path, monkeypatch):
    for key in ('SQLITE_PATH','RAW_DIR','WORK_DIR','PUBLISHED_DIR','CREDENTIAL_DIR'):
        monkeypatch.delenv('SHIXU_'+key, raising=False)
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    core.clear_market_cache()
    core.ensure_ready()
    app = FastAPI()
    app.include_router(router)
    yield TestClient(app)
    core.clear_market_cache()


def test_bounded_task_logs_preserve_old_status_and_batch_evidence(client):
    parameters = {'operation': 'sector_charts', 'mode': 'increment',
                  'boards': [{'source_code': f'8800{number:02}.TI'} for number in range(50)]}
    job = tasks.create_task('source_check', parameters)
    identifier = job['job_id']
    counts = {
        'total_count': 710, 'completed_count': 290, 'available_count': 280, 'request_count': 15,
        'cache_hit_count': 275, 'failed_count': 10, 'unrequested_count': 0,
    }
    coverage = {'catalog_count': 715, 'complete_count': 1, 'partial_count': 280,
                'collection_complete': False, 'complete': False, 'large_source_proof': ['z' * 30] * 700}
    with core.connect() as connection:
        tasks.append_event(connection, identifier, 'chain_authorized', '继续链')
        tasks.append_event(connection, identifier, 'followup_queued', '已排队', details={'next_task_id': 'job_fixture-child'})
        tasks.append_event(connection, identifier, 'board_result', '板块回执',
                           details={**counts, 'coverage': coverage, 'actual_completed_batches': 290, 'actual_total_batches': 710})
        for seq in range(130):
            tasks.append_event(connection, identifier, 'prewarm', f'第 {seq+1} 次预热', details={'proof': ['d' * 30] * 10})
    full = client.get(f'/api/v1/tasks/{identifier}').json()
    compact = client.get(f'/api/v1/tasks/{identifier}?view=workbench').json()
    assert compact['logs'] == [{key: row[key] for key in ('seq','time','stage','message','level')}
                               for row in full['logs'][-100:]]
    assert compact['parameters'] == {'operation': 'sector_charts', 'mode': 'increment'}
    assert full['parameters'] == parameters
    assert compact['log_count'] == len(full['logs'])
    assert compact['chain_logs'][-1]['details']['next_task_id'] == 'job_fixture-child'
    evidence = compact['sector_progress_evidence']
    assert {key: evidence[key] for key in counts} == counts
    assert evidence['coverage'] == {key: value for key, value in coverage.items() if key != 'large_source_proof'}
    assert compact['message'] == full['message'] == '第 130 次预热'
    assert compact['actual_completed_batches'] == 290 and compact['actual_total_batches'] == 710
    for path in (f'/api/v1/tasks/{identifier}?after_seq=10000',
                 f'/api/v1/tasks/{identifier}?after_seq=10000&view=workbench'):
        after = client.get(path).json()
        assert after['logs'] == [] and after['message'] == compact['message']
        assert after['actual_total_batches'] == 710


def test_workbench_status_does_not_scan_storage_and_keeps_run_controls(client, monkeypatch):
    def reject(*_):
        pytest.fail('task and readiness status may not traverse the publication directory')

    full = client.get('/api/v1/data/status').json()
    monkeypatch.setattr(published_storage, 'published_storage', reject)
    compact = client.get('/api/v1/data/status?view=workbench').json()
    assert compact['summary']['storage_accounting'] is None
    assert compact['summary']['storage_bytes'] is None
    assert compact['market_snapshot_id'] == full['market_snapshot_id']
    for field in ('initialization', 'initialization_window', 'sync_operations', 'datasets',
                  'coverage_check', 'public_supplement', 'automatic_schedule', 'sync_configuration'):
        assert compact[field] == full[field]


def test_storage_inventory_binds_version_and_detects_switch_during_scan(client, monkeypatch):
    work = core.published_dir()
    (work/'test-retention.json').write_bytes(b'abcde')

    class Market:
        snapshot = 'market-known'
        def status(self):
            return {'snapshot_id': self.snapshot}

    market = Market()
    monkeypatch.setattr(platform_service, 'get_market', lambda: market)
    assert client.get('/api/v1/data/storage?snapshot_id=market-wrong').status_code == 409
    actual = client.get('/api/v1/data/storage?snapshot_id=market-known').json()
    assert actual['market_snapshot_id'] == 'market-known'
    assert actual['summary']['storage_bytes'] == 5
    original = published_storage.published_storage

    def switch(*args):
        result = original(*args)
        market.snapshot = 'market-next'
        return result

    monkeypatch.setattr(published_storage, 'published_storage', switch)
    assert client.get('/api/v1/data/storage?snapshot_id=market-known').status_code == 409


def test_latest_increment_scope_reports_archive_targets_without_current_completion_claim():
    scope = platform_service._last_increment_scope({'coverage': {
        'increment_new_trade_dates': ['2026-10-16', '2026-10-19'],
        'event_supplement_target_dates': ['2026-10-19'],
        'intermediate_event_gap_dates': ['2026-10-16'],
    }})
    assert scope == {'appended_count': 2, 'first_appended': '2026-10-16', 'last_appended': '2026-10-19',
                     'automatic_event_targets': ['2026-10-19'], 'event_dates_not_checked_count': 1,
                     'event_dates_not_checked': ['2026-10-16']}
    assert platform_service._last_increment_scope({}) is None
