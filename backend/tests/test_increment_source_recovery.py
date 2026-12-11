"""Exercise delayed market-source recovery with temp SQLite, real receipts and fixture transport."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json

import pytest

from app import core, worker
from app.adapters.providers import ProviderError
from app.services import increment_source_recovery as recovery, sync_clock, sync_progress
from app.services import sync_requests, sync_service as sync, task_service as tasks
from test_sync import start_job, transport
from test_sync_clock import isolated


DAY = '2026-10-20'
MASTER = '/api/meta/tickers/list'


@pytest.fixture
def clock(monkeypatch):
    stamp = [sync.midnight_ms(DAY) + 18 * 3600_000]
    monkeypatch.setattr(tasks, 'now_ms', lambda: stamp[0])
    monkeypatch.setattr(sync_clock, 'now_china', lambda: datetime.fromtimestamp(stamp[0] / 1000, sync.CHINA))
    return stamp


def new_claim():
    parameters = {'source_id': 'fuyao', recovery.MARKER: recovery.VERSION,
                  'increment_session_version': sync_progress.LOCK_VERSION, 'sync_completion_date': DAY}
    task = tasks.create_task('increment', parameters)
    job = tasks.claim_next('worker')
    assert job['job_id'] == task['job_id']
    return job


def failure():
    return recovery.TemporaryBatchFailure('master.json', DAY, 5003)


def events(job, stage):
    with core.connect() as db:
        return [json.loads(row[0]) for row in db.execute("""SELECT details_json FROM job_event
            WHERE job_id=? AND stage=? ORDER BY seq""", (job['job_id'], stage))]


def test_submitted_increment_freezes_policy_only_on_new_increments(isolated, clock, monkeypatch):
    from types import SimpleNamespace
    monkeypatch.setattr(sync_requests.source_service, 'client', lambda: SimpleNamespace(source_id='fuyao', key=True))
    assert recovery.MARKER not in sync_requests.create_sync_request({'mode': 'initialise'})['parameters']
    assert sync_requests.create_sync_request({'mode': 'increment'})['parameters'][recovery.MARKER] == recovery.VERSION


def test_worker_reuses_plan_and_accepted_calendar_after_catalog_recovers(transport, clock, monkeypatch):
    sync.execute_sync(start_job(window='near-one-year'))
    monkeypatch.setattr(sync, 'now_china', sync_clock.now_china)
    original = transport.request
    calls = []
    def source(path, params=None):
        calls.append((path, params))
        if path == MASTER and sum(call[0] == MASTER for call in calls) == 1:
            raise ProviderError('remote body excluded', code='5002')
        return original(path, params)
    monkeypatch.setattr(transport, 'request', source)
    job = new_claim()
    worker.dispatch(job)
    view = tasks.task_view(job['job_id'])
    assert (view['status'], view['phase']) == ('queued', recovery.WAIT)
    assert tasks.claim_next('too-early') is None
    assert core.get_market().status()['data_end'] == '2026-10-19'
    state = sync.Collector(job['job_id'], None).state
    receipt = events(job, recovery.WAIT)[0]
    assert receipt == {'source_id': 'fuyao', 'code': 5002, 'batch_key': 'master.json', 'attempt': 1,
                       'max_attempts': 3, 'target_date': DAY, 'due_ms': clock[0] + 120_000}
    clock[0] = receipt['due_ms']
    claimed = tasks.claim_next('replacement')
    assert claimed['job_id'] == job['job_id']
    worker.dispatch(claimed)
    assert tasks.task_view(job['job_id'])['status'] == 'partial'
    assert core.get_market().status()['data_end'] == DAY
    recovered = sync.Collector(job['job_id'], None).state
    assert recovered['plan'] == state['plan']
    assert recovered['files']['calendar.json'] == state['files']['calendar.json']
    assert len([path for path, _ in calls if path.endswith('/trading-days')]) == 1
    assert [params for path, params in calls if path == MASTER] == [sync.MASTER_REQUEST_PARAMS] * 2


def test_wait_frees_worker_preserves_lock_and_exhausts_three_retries(isolated, clock):
    job = new_claim()
    for attempt, delay in enumerate((2, 5, 15), 1):
        recovery.defer(job, failure())
        recovery.defer(job, failure())  # Late completion from the same lease.
        receipt = events(job, recovery.WAIT)[-1]
        assert receipt['attempt'] == attempt and len(events(job, recovery.WAIT)) == attempt
        assert receipt['due_ms'] == clock[0] + delay * 60_000
        with core.connect() as db:
            assert sync_progress.lock_record(db)['root_task_id'] == job['job_id']
        if attempt == 1:
            other = tasks.create_task('source_check', {'operation': 'unrelated'})
            assert tasks.claim_next('worker')['job_id'] == other['job_id']
            tasks.finish(other['job_id'])
        clock[0] = receipt['due_ms'] - 1
        assert tasks.claim_next('worker') is None
        clock[0] += 1
        old = job
        with ThreadPoolExecutor(max_workers=2) as pool:
            claims = list(pool.map(tasks.claim_next, ['worker', 'worker']))
        assert len([claim for claim in claims if claim]) == 1
        job = next(claim for claim in claims if claim)
        assert job['job_id'] == old['job_id'] and job['lease_owner'] != old['lease_owner']
        recovery.defer(old, failure())
        assert tasks.task_view(job['job_id'])['status'] == 'running'
    recovery.defer(job, failure())
    assert tasks.task_view(job['job_id'])['status'] == 'failed'
    assert tasks.task_view(job['job_id'])['phase'] == recovery.EXHAUSTED
    assert events(job, recovery.EXHAUSTED)[0]['reason'] == 'attempt_limit'
    assert tasks.claim_next('worker') is None


@pytest.mark.parametrize('state', ['due_tomorrow', 'late_claim', 'late_lease_recovery', 'delayed_dispatch'])
def test_automatic_retries_stay_on_the_frozen_day(isolated, clock, state):
    job = new_claim()
    tomorrow = sync.midnight_ms('2026-10-21')
    if state == 'due_tomorrow':
        clock[0] = tomorrow - 60_000
    recovery.defer(job, failure())
    if state in ('late_lease_recovery', 'delayed_dispatch'):
        clock[0] += 120_000
        claimed = tasks.claim_next('original')
        assert claimed['job_id'] == job['job_id']
    clock[0] = tomorrow
    if state == 'delayed_dispatch':
        worker.dispatch(claimed)
    assert tasks.claim_next('replacement') is None
    assert events(job, recovery.EXHAUSTED)[0]['reason'] == 'day_expired'
    assert tasks.task_view(job['job_id'])['status'] == 'failed'


@pytest.mark.parametrize('bad', [
    'orphan', 'no_due', 'text_due', 'huge_due', 'missing_source', 'wrong_date',
    'missing_code', 'missing_batch', 'over_budget', 'wrong_sequence', 'early_due',
    'wrong_frozen_target', 'future_receipt', 'future_issued_today', 'array',
])
def test_invalid_wait_is_closed_and_the_next_job_can_run(isolated, clock, bad):
    job = new_claim()
    identifier = job['job_id']
    receipt = {'source_id': 'fuyao', 'target_date': DAY, 'batch_key': 'master.json', 'code': 5002,
               'attempt': 1, 'max_attempts': 3, 'due_ms': clock[0] + 120_000}
    issued_ms = clock[0]
    missing = {'no_due': 'due_ms', 'missing_source': 'source_id', 'missing_code': 'code',
               'missing_batch': 'batch_key'}
    if bad in missing:
        receipt.pop(missing[bad])
    elif bad == 'text_due':
        receipt['due_ms'] = '999999999999999999'
    elif bad == 'huge_due':
        receipt['due_ms'] = 2**62
    elif bad == 'wrong_date':
        receipt['target_date'] = '2026-10-19'
    elif bad == 'over_budget':
        receipt['attempt'] = 4
    elif bad == 'wrong_sequence':
        receipt.update(attempt=2, due_ms=clock[0] + 300_000)
    elif bad == 'early_due':
        receipt['due_ms'] = clock[0]
    elif bad in ('future_receipt', 'future_issued_today'):
        issued_ms += (365 * 24 if bad == 'future_receipt' else 1) * 3600_000
        receipt.update(target_date=datetime.fromtimestamp(issued_ms / 1000, sync.CHINA).date().isoformat(),
                       due_ms=issued_ms + 120_000)
    elif bad == 'array':
        receipt = ['bad']
    with core.connect() as db:
        db.execute('BEGIN IMMEDIATE')
        db.execute("UPDATE job SET status='queued',phase=?,lease_owner=NULL WHERE job_id=?", (recovery.WAIT, identifier))
        if bad == 'wrong_frozen_target':
            db.execute("UPDATE job SET target_date='2026-10-19' WHERE job_id=?", (identifier,))
        if bad != 'orphan':
            tasks.append_event(db, identifier, recovery.WAIT, '测试异常回执', details=receipt, occurred_at_ms=issued_ms)
    if bad == 'wrong_sequence':
        clock[0] += 300_000
    elif bad not in ('early_due', 'future_receipt', 'future_issued_today', 'wrong_frozen_target'):
        clock[0] += 120_000
    other = tasks.create_task('source_check', {'operation': 'unrelated'})
    assert tasks.claim_next('worker')['job_id'] == other['job_id']
    assert tasks.task_view(identifier)['status'] == 'failed'
    assert events(job, recovery.EXHAUSTED) == [{'reason': 'missing_receipt'}]


@pytest.mark.parametrize('action', ['pause', 'cancel'])
def test_explicit_stop_and_ack_remain_final_while_source_recovers(isolated, clock, action):
    job = new_claim()
    recovery.defer(job, failure())
    sync_progress.control(task_id=job['job_id'], action=action)
    assert sync_progress.acknowledge(task_id=job['job_id'], request_key=job['request_key'])['acknowledged']
    recovery.defer(job, failure())
    clock[0] += 3600_000
    assert tasks.claim_next('worker') is None
    assert len(events(job, recovery.WAIT)) == 1


@pytest.mark.parametrize('code,status', [(2001, None), (2003, None), (4001, None),
                                          (5001, None), (None, 503), (5003, 429)])
def test_only_allowlisted_business_codes_can_enqueue(code, status):
    original = ProviderError('original', code=code, status=status)
    with pytest.raises(ProviderError) as caught, recovery.classify_request('master.json', DAY):
        raise original
    assert caught.value is original


@pytest.mark.parametrize('kind,marked,path', [
    ('initialise', True, MASTER), ('increment', False, MASTER),
    ('increment', True, '/api/a-share-index/catalog/ths-index-list'),
])
def test_old_unfrozen_and_auxiliary_calls_keep_the_original_error(isolated, kind, marked, path):
    collector = sync.Collector('isolated', None)
    collector.tick = lambda *_: None
    class RefusingSource:
        def request(self, *_):
            raise ProviderError('source refused', code=5003)
    collector.adapter = RefusingSource()
    parameters = {'source_id': 'fuyao', **({recovery.MARKER: recovery.VERSION} if marked else {})}
    if recovery.enabled(kind, parameters):
        collector.retry_target = DAY
    with pytest.raises(ProviderError) as caught:
        collector.request('unaccepted.json', path)
    assert type(caught.value) is ProviderError
