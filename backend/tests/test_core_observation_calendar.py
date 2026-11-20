"""Explicit current-day calendar preparation; all source replies are fixtures."""
import json

import pytest
from fastapi import HTTPException

from app import core
from app.adapters.providers import ProviderError
from app.routers.core_observation import router
from app.services import core_observation_sampling as sampling
from app.services import intraday_monitor as monitor
from app.services import task_service as tasks
from test_core_observation_sampling import pilot, calendar, enqueue, settings
from test_intraday_monitor import monitored, set_clock
from test_workspace import ws

BASE = '/api/v1/core-observation/sampling'


@pytest.fixture
def independent(pilot):
    pilot.client.app.include_router(router)
    return pilot


def prepare(env, revision=0):
    response = env.client.post(BASE + '/prepare', json={'expected_revision': revision})
    assert response.status_code == 200, response.text
    return response.json()['job_id']


def execute(env):
    job = tasks.claim_next('synthetic-calendar-worker')
    assert job
    sampling.execute_calendar(job)
    return job


def test_independent_off_monitor_can_explicitly_prepare_then_enable_only_its_own_pilot(independent):
    env = independent
    assert env.client.get(BASE + '/settings').json()['enabled'] is False
    assert env.client.put(BASE + '/settings', json=settings(enabled=False, symbols=[])).status_code == 200
    assert sampling.read_status(env.day)['calendar_ready'] is False
    assert env.source.calls == []
    # A legacy explicit empty fixed list changes the fresh automatic default.
    identifier = prepare(env, revision=1)
    assert prepare(env, revision=1) == identifier and env.source.calls == []
    job = execute(env)
    assert job['job_id'] == identifier
    assert len(env.source.calls) == 1
    request = env.source.calls[0]
    assert request['endpoint'] == '/api/a-share/calendar/trading-days'
    assert request['options']['max_attempts'] == 1
    assert all(0 < getattr(request['options']['timeout'], part) <= 5 for part in ('connect', 'read', 'write', 'pool'))
    assert sampling.read_settings()['enabled'] is False
    assert sampling.read_status(env.day)['calendar_ready'] is True
    assert sampling.read_status(env.day)['calendar_preparation']['state'] == 'ready'
    with core.connect() as connection:
        assert monitor._config(connection)['enabled'] is False
        assert monitor._json(connection, sampling.CALENDAR_KEY, {})['source_payload']['code'] == 0
        assert monitor._json(connection, monitor.CALENDAR_KEY, None) is None
    sampling.save_settings(settings(revision=1))
    assert enqueue(env)
    sampling.execute_capture(tasks.claim_next('synthetic-calendar-worker'))
    assert [call['endpoint'] for call in env.source.calls] == ['/api/a-share/calendar/trading-days', '/api/a-share/prices/snapshot']


def test_prepare_reuses_current_verified_receipt_without_another_source_request(independent):
    calendar(independent)
    prepare(independent)
    execute(independent)
    assert independent.source.calls == []
    with core.connect() as connection:
        receipt = monitor._json(connection, sampling.CALENDAR_KEY, {})
        assert receipt['reused'] is True and receipt['source_sha256'] == 'a' * 64


@pytest.mark.parametrize('action', ['pause', 'resume', 'retry'])
def test_calendar_generic_creation_and_control_cannot_bypass_explicit_authorization(independent, action):
    with pytest.raises(HTTPException) as error:
        tasks.create_task('source_check', {'operation': sampling.CALENDAR_OPERATION}, target_date=independent.day)
    assert error.value.status_code == 403
    identifier = prepare(independent)
    with pytest.raises(HTTPException):
        tasks.change_task(identifier, action)
    assert independent.source.calls == []


def test_cancel_does_not_auto_resume_but_no_attempt_allows_a_new_explicit_prepare(independent):
    identifier = prepare(independent)
    job = tasks.claim_next('synthetic-calendar-worker')
    tasks.change_task(identifier, 'cancel')
    with pytest.raises(tasks.TaskCancelled):
        sampling.execute_calendar(job)
    assert tasks.claim_next('replacement-calendar-worker') is None
    assert independent.source.calls == []
    assert prepare(independent) != identifier
    execute(independent)
    assert len(independent.source.calls) == 1 and sampling.read_settings()['enabled'] is False


@pytest.mark.parametrize('change', ['config', 'head', 'source'])
def test_calendar_freezes_configuration_head_and_credential_revision_before_any_network(independent, change):
    prepare(independent)
    if change == 'config': sampling.save_settings(settings(enabled=False))
    elif change == 'head': independent.head['primary_snapshot_id'] = 'changed-fixture'
    else:
        with core.connect() as connection:
            monitor._save(connection, 'source-credential-revision:fuyao', 'changed-fixture-revision')
    assert tasks.claim_next('synthetic-calendar-worker') is None
    assert independent.source.calls == []


def test_calendar_failure_consumes_one_transport_attempt_and_cannot_retry_today(independent, monkeypatch):
    env = independent
    identifier = prepare(env)
    def denied(_endpoint, **kwargs):
        kwargs['before_attempt']()
        raise ProviderError('synthetic fixture denial', status=429)
    monkeypatch.setattr(env.source, 'request', denied)
    job = tasks.claim_next('synthetic-calendar-worker')
    with pytest.raises(ProviderError):
        sampling.execute_calendar(job)
    tasks.finish(identifier, 'failed', 'synthetic source failure', lease_owner=job['lease_owner'])
    assert env.client.post(BASE + '/prepare', json={'expected_revision': 0}).status_code == 409
    with core.connect() as connection:
        assert monitor._json(connection, sampling.CALENDAR_ATTEMPT_KEY, {})['request_count'] == 1
    assert sampling.read_settings()['enabled'] is False
    assert sampling.read_status(env.day)['calendar_ready'] is False


def test_expired_prepare_never_catches_up_and_does_not_consume_a_source_attempt(independent):
    prepare(independent)
    set_clock(independent, '09:30:36')
    assert tasks.claim_next('synthetic-calendar-worker') is None
    assert independent.source.calls == []
    with core.connect() as connection:
        assert monitor._json(connection, sampling.CALENDAR_ATTEMPT_KEY, None) is None
    prepare(independent)
    execute(independent)
    assert len(independent.source.calls) == 1


def test_late_calendar_response_is_not_accepted_and_never_enables_quotes(independent):
    env = independent
    identifier = prepare(env)
    env.source.on_calendar = lambda: set_clock(env, '09:30:36')
    job = tasks.claim_next('synthetic-calendar-worker')
    with pytest.raises(ValueError, match='有界窗口'):
        sampling.execute_calendar(job)
    tasks.finish(identifier, 'failed', 'synthetic late calendar', lease_owner=job['lease_owner'])
    assert sampling.read_status(env.day)['calendar_ready'] is False
    assert sampling.read_settings()['enabled'] is False
    assert len(env.source.calls) == 1


def test_non_trading_day_is_verified_closed_without_starting_a_sampling_plan(independent):
    independent.source.calendar_mode = 'closed'
    prepare(independent)
    execute(independent)
    sampling.save_settings(settings())
    status = sampling.read_status(independent.day)
    assert status['calendar_ready'] is False and status['calendar_state'] == 'closed'
    assert '非交易日' in status['reason']
    assert enqueue(independent) is None
    prepare(independent, revision=1)
    execute(independent)
    assert len(independent.source.calls) == 1


def test_explicit_prepare_rejects_historical_scope_and_stale_revision(independent):
    assert independent.client.post(BASE + '/prepare', json={'expected_revision': -1}).status_code == 422
    assert independent.client.post(BASE + '/prepare', json={'expected_revision': 0, 'date': '2000-01-01'}).status_code == 422
    assert independent.client.post(BASE + '/prepare', json={'expected_revision': 1}).status_code == 409
    set_clock(independent, '15:00:00')
    assert independent.client.post(BASE + '/prepare', json={'expected_revision': 0}).status_code == 409
    assert independent.source.calls == []


@pytest.mark.parametrize('committed', [False, True])
def test_calendar_lease_recovery_never_requests_again(independent, monkeypatch, committed):
    env = independent
    identifier = prepare(env)
    job = tasks.claim_next('old-calendar-worker')
    if committed:
        finish = tasks.finish
        monkeypatch.setattr(tasks, 'finish', lambda *_a, **_k: None)
        sampling.execute_calendar(job)
        monkeypatch.setattr(tasks, 'finish', finish)
    with core.connect() as connection:
        connection.execute('UPDATE job SET lease_expires_at_ms=? WHERE job_id=?', (int(env.clock[0].timestamp()*1000)-1, identifier))
    assert tasks.claim_next('new-calendar-worker') is None
    assert len(env.source.calls) == int(committed)
    with core.connect() as connection:
        actual = connection.execute('SELECT status,recovery_count FROM job WHERE job_id=?', (identifier,)).fetchone()
        assert tuple(actual) == ('succeeded' if committed else 'failed', 0)


def test_calendar_cancel_during_source_request_discards_the_late_response(independent):
    identifier = prepare(independent)
    independent.source.on_calendar = lambda: tasks.change_task(identifier, 'cancel')
    job = tasks.claim_next('synthetic-calendar-worker')
    with pytest.raises(tasks.TaskCancelled):
        sampling.execute_calendar(job)
    assert len(independent.source.calls) == 1
    assert sampling.read_status(independent.day)['calendar_ready'] is False
    assert sampling.read_settings()['enabled'] is False


def test_calendar_does_not_persist_a_source_that_echoes_its_credential(independent, monkeypatch):
    prepare(independent)
    original = independent.source.request
    def echoed(*args, **kwargs):
        result = original(*args, **kwargs)
        result['data']['unexpected_echo'] = independent.source.key
        return result
    monkeypatch.setattr(independent.source, 'request', echoed)
    with pytest.raises(ValueError, match='回显凭据'):
        sampling.execute_calendar(tasks.claim_next('synthetic-calendar-worker'))
    with core.connect() as connection:
        assert monitor._json(connection, sampling.CALENDAR_KEY, None) is None
        values = [row[0] for row in connection.execute('SELECT value_json FROM platform_setting')]
        assert all(independent.source.key not in value for value in values)
