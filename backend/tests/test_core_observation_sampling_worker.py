"""Real worker dispatch over isolated fixtures; never starts a live process."""
import json
import signal

import pytest

from app import core, worker
from app.adapters.providers import ProviderClient
from app.services import intraday_monitor as monitor
from app.services import core_observation_sampling as sampling
from app.services import task_service as tasks
from test_core_observation_calendar import independent, prepare
from test_core_observation_sampling import pilot, settings, calendar, enqueue
from test_intraday_monitor import monitored, set_clock
from test_workspace import ws


def test_real_worker_once_defaults_never_request_calendar_or_stock_quotes(independent, monkeypatch):
    calls = []
    def forbidden(*args, **kwargs):
        calls.append((args, kwargs))
        pytest.fail('default-off worker must not call a provider')
    monkeypatch.setattr(ProviderClient, 'request', forbidden)
    previous_signals = {number: signal.getsignal(number) for number in (signal.SIGINT, signal.SIGTERM)}
    try:
        worker.run(once=True)  # fixture data root + existing exclusive lock
    finally:
        for number, handler in previous_signals.items():
            signal.signal(number, handler)
    assert independent.source.calls == calls == []
    with core.connect() as connection:
        assert monitor._config(connection)['legacy_core_plan'] is False
        assert monitor._config(connection)['enabled'] is False
        assert sampling._config(connection)['enabled'] is False
        assert connection.execute('SELECT count(*) FROM core_observation_sample_batch').fetchone()[0] == 0
        assert monitor._json(connection, sampling.CALENDAR_AUTH_KEY, None) is None


def test_real_dispatch_routes_explicit_calendar_then_opted_in_sample_without_double_finishing(independent):
    env = independent
    calendar_id = prepare(env)
    calendar_job = tasks.claim_next('synthetic-root-worker')
    worker.dispatch(calendar_job)
    assert sampling.read_status(env.day)['calendar_ready'] is True
    assert sampling.read_settings()['enabled'] is False
    sampling.save_settings(settings())
    sample_id = enqueue(env)
    worker.dispatch(tasks.claim_next('synthetic-root-worker'))
    assert [r['endpoint'] for r in env.source.calls] == ['/api/a-share/calendar/trading-days', '/api/a-share/prices/snapshot']
    with core.connect() as connection:
        for identifier in (calendar_id, sample_id):
            assert connection.execute('SELECT status FROM job WHERE job_id=?', (identifier,)).fetchone()[0] == 'succeeded'
            assert connection.execute("SELECT count(*) FROM job_event WHERE job_id=? AND stage='succeeded'", (identifier,)).fetchone()[0] == 1
        assert connection.execute('SELECT count(*) FROM core_observation_sample').fetchone()[0] == 1
        assert monitor._config(connection)['enabled'] is False


def test_calendar_direct_execution_rejects_changed_persisted_parameters_before_network(independent):
    identifier = prepare(independent)
    job = tasks.claim_next('synthetic-root-worker')
    with core.connect() as connection:
        connection.execute('UPDATE job SET parameters_hash=? WHERE job_id=?', ('f' * 64, identifier))
    with pytest.raises(ValueError, match='数据库冻结参数'):
        sampling.execute_calendar(job)
    assert independent.source.calls == []


def test_past_only_calendar_response_is_unknown_rather_than_a_false_closed_day(independent):
    independent.source.days = [d for d in independent.market.days if d < independent.day]
    prepare(independent)
    with pytest.raises(ValueError, match='范围未覆盖今日'):
        worker.dispatch(tasks.claim_next('synthetic-root-worker'))
    status = sampling.read_status(independent.day)
    assert status['calendar_state'] == 'unknown' and status['calendar_ready'] is False
    assert sampling.read_settings()['enabled'] is False
    assert len(independent.source.calls) == 1


def test_own_verified_closed_calendar_does_not_fall_back_to_a_conflicting_old_open_cache(independent):
    env = independent
    calendar(env)
    closed = {'date': env.day, 'state': 'ready', 'source_id': 'fuyao', 'source_sha256': 'b' * 64,
        'days': [d for d in env.market.days if d != env.day]}
    with core.connect() as connection:
        monitor._save(connection, sampling.CALENDAR_KEY, closed)
    sampling.save_settings(settings())
    assert sampling.read_status(env.day)['calendar_state'] == 'closed'
    assert enqueue(env) is None and env.source.calls == []


def test_advancing_calendar_pointer_does_not_lose_the_original_jobs_source_evidence(independent):
    identifier = prepare(independent)
    worker.dispatch(tasks.claim_next('synthetic-root-worker'))
    with core.connect() as connection:
        original = connection.execute("SELECT details_json FROM job_event WHERE job_id=? AND stage='core_calendar_receipt'", (identifier,)).fetchone()[0]
        receipt = json.loads(original)['calendar']
        assert receipt['date'] == independent.day and independent.day in receipt['days']
        assert core.digest(receipt['source_payload']) == receipt['source_sha256']
        monitor._save(connection, sampling.CALENDAR_KEY, {'date': '2026-04-15', 'state': 'unknown'})
        assert connection.execute("SELECT details_json FROM job_event WHERE job_id=? AND stage='core_calendar_receipt'", (identifier,)).fetchone()[0] == original


def test_retained_minute_does_not_expire_until_new_empty_window_closes(independent):
    calendar(independent)
    sampling.save_settings(settings())
    enqueue(independent)
    worker.dispatch(tasks.claim_next('synthetic-root-worker'))
    before = sampling.read_status(independent.day)
    assert before['freshness']['state'] == 'current' and before['samples'][0]['current_valid'] is True
    with core.connect() as connection:
        original = connection.execute('SELECT state_json FROM core_observation_sample').fetchone()[0]
    set_clock(independent, '09:31:05')  # no tick and no invented missing sample
    after = sampling.read_status(independent.day)
    assert after['freshness'] == before['freshness']
    assert after['samples'][0]['current_valid'] is True
    set_clock(independent, '09:40:00')
    after = sampling.read_status(independent.day)
    assert after['freshness']['state'] == 'retained'
    assert after['samples'][0]['current_valid'] is False
    assert after['samples'][0]['state']['valid'] is True
    assert len(independent.source.calls) == 1
    with core.connect() as connection:
        assert connection.execute('SELECT state_json FROM core_observation_sample').fetchone()[0] == original


def test_idle_worker_checks_existing_automatic_plans_before_core(independent, monkeypatch):
    from app.services import automatic_tasks, auction_automation, intraday_service
    order = []
    monkeypatch.setattr(automatic_tasks.AutomaticReviewScheduler, 'tick', lambda self: order.append('review'))
    monkeypatch.setattr(auction_automation, 'tick', lambda *, manual_core: order.append('auction' if manual_core else 'legacy-auction'))
    monkeypatch.setattr(intraday_service, 'tick_automatic', lambda: order.append('intraday'))
    monkeypatch.setattr(monitor, 'tick_automatic', lambda: order.append('monitor'))
    monkeypatch.setattr(sampling, 'tick_automatic', lambda *, manual_mode: order.append('core' if manual_mode else 'legacy-core'))
    handlers = {n: signal.getsignal(n) for n in (signal.SIGINT, signal.SIGTERM)}
    try:
        worker.run(once=True)
    finally:
        for number, handler in handlers.items():
            signal.signal(number, handler)
    assert order == ['review', 'auction', 'intraday', 'monitor', 'core']
    assert independent.source.calls == []


def test_core_does_not_register_ahead_of_an_existing_due_auction(independent, monkeypatch):
    from app.services import automatic_tasks, auction_automation
    dispatched = []
    monkeypatch.setattr(automatic_tasks.AutomaticReviewScheduler, 'tick', lambda self: None)
    def due_auction(*, manual_core):
        assert manual_core
        tasks.create_task('source_check', {'operation': 'test_existing_auction_admission'},
                          target_date=independent.day, request_key='test-existing-due-auction')
    monkeypatch.setattr(auction_automation, 'tick', due_auction)
    def forbidden_core(**_kwargs):
        pytest.fail('core admission must yield to the already due auction task')
    monkeypatch.setattr(sampling, 'tick_automatic', forbidden_core)
    def dispatch(job):
        dispatched.append(json.loads(job['parameters_json'])['operation'])
        tasks.finish(job['job_id'], 'succeeded', 'isolated admission test', lease_owner=job['lease_owner'])
    monkeypatch.setattr(worker, 'dispatch', dispatch)
    handlers = {n: signal.getsignal(n) for n in (signal.SIGINT, signal.SIGTERM)}
    try:
        worker.run(once=True)
    finally:
        for number, handler in handlers.items():
            signal.signal(number, handler)
    assert dispatched == ['test_existing_auction_admission']
    assert independent.source.calls == []
    with core.connect() as c:
        assert c.execute('select count(*) from core_observation_sample_batch').fetchone()[0] == 0


def test_real_worker_finishes_original_sample_without_resuming_legacy_alerts(independent, monkeypatch):
    from app.services import core_observation_alerts as alerts
    monkeypatch.setattr(worker, "now_ms", lambda:int(independent.clock[0].timestamp()*1000))
    calendar(independent)
    sampling.save_settings(settings())
    identifier = enqueue(independent)
    monkeypatch.setattr(alerts, 'worker_tick', lambda: pytest.fail('legacy alerts no longer run during idle ticks'))
    handlers = {n:signal.getsignal(n) for n in (signal.SIGINT,signal.SIGTERM)}
    try:
        worker.run(once=True)
    finally:
        for number, handler in handlers.items():signal.signal(number,handler)
    with core.connect() as connection:
        assert connection.execute('SELECT status FROM job WHERE job_id=?', (identifier,)).fetchone()[0] == 'succeeded'
        assert connection.execute('SELECT count(*) FROM core_observation_sample').fetchone()[0] == 1
    assert len(independent.source.calls) == 1


def test_notification_failure_cannot_fail_a_successful_market_capture(independent, monkeypatch):
    from app.services import core_observation_alerts as alerts
    monkeypatch.setattr(worker, "now_ms", lambda:int(independent.clock[0].timestamp()*1000))
    calendar(independent)
    sampling.save_settings(settings())
    identifier = enqueue(independent)
    def failed_notice():raise ValueError('isolated notification failure')
    monkeypatch.setattr(alerts, 'worker_tick', failed_notice)
    handlers = {n:signal.getsignal(n) for n in (signal.SIGINT,signal.SIGTERM)}
    try:
        worker.run(once=True)
    finally:
        for number, handler in handlers.items():signal.signal(number,handler)
    with core.connect() as c:
        assert c.execute('SELECT status FROM job WHERE job_id=?',(identifier,)).fetchone()[0]=='succeeded'
        assert c.execute('SELECT count(*) FROM core_observation_sample').fetchone()[0]==1
    assert len(independent.source.calls)==1


def test_new_sample_source_revision_is_frozen_and_checked_before_claim(independent):
    calendar(independent);sampling.save_settings(settings());identifier=enqueue(independent)
    with core.connect() as c:
        frozen=json.loads(c.execute('select parameters_json from job where job_id=?',(identifier,)).fetchone()[0])
        assert len(frozen['source_signature'])==64
        monitor._save(c,'source-credential-revision:fuyao','changed-after-registration')
    assert tasks.claim_next('changed-source') is None
    assert independent.source.calls==[]
    with core.connect() as c:
        assert json.loads(c.execute('select parameters_json from job where job_id=?',(identifier,)).fetchone()[0])==frozen


def test_new_sample_source_revision_is_rechecked_after_claim_before_transport(independent):
    calendar(independent);sampling.save_settings(settings());enqueue(independent)
    job=tasks.claim_next('changed-source')
    with core.connect() as c:monitor._save(c,'source-credential-revision:fuyao','changed-after-claim')
    with pytest.raises(ValueError,match='来源授权已变化'):sampling.execute_capture(job)
    assert independent.source.calls==[]


def test_legacy_minute_parameters_without_source_signature_remain_unchanged(independent):
    calendar(independent);sampling.save_settings(settings());identifier=enqueue(independent)
    with core.connect() as c:
        frozen=json.loads(c.execute('select parameters_json from job where job_id=?',(identifier,)).fetchone()[0]);frozen.pop('source_signature')
        c.execute('update job set parameters_json=?,parameters_hash=? where job_id=?',(core.dumps(frozen),core.digest(frozen),identifier))
    job=tasks.claim_next('legacy-minute');assert job
    sampling.execute_capture(job)
    with core.connect() as c:
        assert json.loads(c.execute('select parameters_json from job where job_id=?',(identifier,)).fetchone()[0])==frozen
        assert c.execute('select status from job where job_id=?',(identifier,)).fetchone()[0]=='succeeded'
    assert len(independent.source.calls)==1
