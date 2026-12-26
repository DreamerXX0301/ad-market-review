"""Exercise real transport hooks and task receipts without opening a socket."""
import json
import signal

import httpx
import pytest

from app import core, worker
from app.adapters import providers
from app.infrastructure import worker_timing as timing
from app.services import core_observation_sampling as sampling, task_service as tasks
from test_auction_automation import auto, auction_environment, claimed, enable as enable_auction
from test_core_observation_sampling import pilot, calendar, enqueue, settings
from test_intraday_monitor import monitored
from test_worker_due_and_scope import frozen
from test_workspace import ws
from test_provider_connection_scope import transport


JOB = {'job_id': 'not-for-output', 'kind': 'source_check',
       'parameters_json': '{"operation":"intraday_snapshot","private":"not-for-output"}'}


def read_event(job_id):
    with core.connect() as c:
        rows = c.execute("""SELECT stage,details_json FROM job_event WHERE job_id=?
            AND stage IN ('failed','succeeded','partial','no_change')""", (job_id,)).fetchall()
    assert len(rows) == 1
    receipt = json.loads(rows[0][1])['execution']
    assert receipt['version'] == 'worker-timing-v1'
    return rows[0][0], receipt


def committed(job):
    with timing.scope(job):
        worker.dispatch(job)
    stage, receipt = read_event(job['job_id'])
    assert stage in ('succeeded', 'partial')
    offsets = receipt['offset_ms']
    assert (0 <= offsets['before_capture'] <= offsets['quotes_ready'] <= offsets['before_save']
            <= offsets['write_locked'] <= offsets['committed'] <= receipt['to_terminal_event_ms'])
    assert timing.details(job['job_id']) is None


def test_monitor_receipt_does_not_add_a_write_or_a_second_terminal_event(monitored):
    job, _ = frozen(monitored)
    committed(job)


def test_auction_receipt_includes_primary_commit_before_the_end(auto):
    enable_auction(auto)
    committed(claimed(auto))


def test_core_receipt_keeps_legacy_sample_evidence(pilot):
    calendar(pilot)
    sampling.save_settings(settings())
    identifier = enqueue(pilot)
    job = tasks.claim_next('synthetic-core')
    assert job['job_id'] == identifier
    committed(job)
    with core.connect() as c:
        saved = c.execute('SELECT capture_json FROM core_observation_sample_batch WHERE job_id=?',
                          (identifier,)).fetchone()[0]
    assert 'worker-timing-v1' not in saved
    assert json.loads(saved)['request_count'] == 1


def test_worker_exception_records_transport_after_scope_ends_and_hides_text(monitored, monkeypatch):
    from app.services import intraday_monitor as monitor
    from test_intraday_monitor import enable, tick
    enable(monitored)
    identifier = tick(monitored)
    assert identifier
    def fail(*args, **kwargs):
        raise httpx.ReadTimeout('https://hidden.in.invalid/SECRET')
    monkeypatch.setattr(providers, '_http_client', lambda: httpx.Client(transport=httpx.MockTransport(fail)))
    def dispatch_failure(job):
        assert job['job_id'] == identifier
        providers.ProviderClient('fuyao', 'SECRET').request('/hidden-path', max_attempts=1)
    monkeypatch.setattr(monitor, 'execute_capture', dispatch_failure)
    handlers = {n: signal.getsignal(n) for n in (signal.SIGINT, signal.SIGTERM)}
    try:
        worker.run(once=True)
    finally:
        for name, handler in handlers.items():
            signal.signal(name, handler)
    status, receipt = read_event(identifier)
    assert status == 'failed'
    assert receipt['counts'] == {'get_attempts': 1, 'read_timeout': 1}
    assert 'SECRET' not in str(receipt) and 'hidden' not in str(receipt)
    assert timing.details(identifier) is None


@pytest.mark.parametrize('code', [401, 403, 429, 503, 200])
def test_pacing_only_counts_adapter_wait_not_provider_or_backoff(transport, monkeypatch, code):
    clock, clients, calls, replies = transport
    monkeypatch.setattr(timing, '_now', lambda: round(clock['now'] * 1e9))
    clock['latency'] = .25
    replies.extend([{'code': 0, 'data': {}}, (code, {'code': 0, 'data': {}})])
    source = providers.ProviderClient('fuyao', 'SECRET-value')
    with providers.provider_connection_scope(), timing.scope(JOB):
        source.request('/private-path')
        try:
            source.request('/private-path', max_attempts=1)
        except providers.ProviderError:
            assert code != 200
        assert timing.details('another') is None
        value = timing.details(JOB['job_id'])['execution']
    assert value['to_terminal_event_ms'] == 1700
    assert value['total_ms'] == {'get': 500, 'pacing': 1200}
    assert value['counts']['get_attempts'] == len(calls) == 2
    assert value['counts']['http_ok'] == 1 + int(code == 200)
    assert value['counts'].get('http_denied', 0) == int(code in (401,403,429))
    assert len(clients) == 1 and clients[0].is_closed
    assert not any(text in str(value) for text in ('SECRET', 'private', 'not-for-output'))


def test_retries_keep_exact_budget_and_wait(transport, monkeypatch):
    clock, _, calls, replies = transport
    monkeypatch.setattr(timing, '_now', lambda: round(clock['now'] * 1e9))
    replies.extend([httpx.ConnectTimeout('SECRET'), (502, {}), {'code': 0, 'data':{}}])
    with timing.scope(JOB):
        providers.ProviderClient('fuyao', 'synthetic').request('/private', max_attempts=3)
        value = timing.details(JOB['job_id'])['execution']
    assert value['counts'] == {'get_attempts': 3, 'connect_timeout': 1, 'http_server': 1, 'http_ok': 1}
    assert value['total_ms'] == {'pacing': 200, 'get': 0, 'backoff': 5000}
    assert len(calls) == 3 and 'SECRET' not in str(value)


def test_httpcore_trace_only_collects_durations_not_extensions_or_values(monkeypatch):
    tick = [1000000000]
    monkeypatch.setattr(timing, '_now', lambda: tick[0])
    with providers._http_client() as client:
        hook, = client.event_hooks['request']
    with timing.scope(JOB):
        def respond(request):
            trace = request.extensions['trace']
            for phase in ('connection.connect_tcp', 'connection.start_tls', 'http11.receive_response_headers',
                          'http11.receive_response_body', 'private.foo'):
                trace(phase + '.started', {'private': 'SECRET'})
                tick[0] += 10_000_000
                trace(phase + '.complete', {'private': 'SECRET'})
            return httpx.Response(200, json={'code': 0, 'data':{}})
        monkeypatch.setattr(providers, '_http_client', lambda: httpx.Client(
            event_hooks={'request': [hook]}, transport=httpx.MockTransport(respond)))
        providers.ProviderClient('fuyao', 'synthetic').request('/private')
        value = timing.details(JOB['job_id'])['execution']
    assert value['total_ms'] == {'tcp':10, 'tls':10, 'body':10, 'headers':10, 'get':50, 'pacing':0}
    assert 'SECRET' not in str(value) and 'private' not in str(value)


def test_no_per_request_list_cross_job_or_activity_in_unrelated_work():
    with timing.scope(JOB):
        for i in range(750):
            with timing.transport():
                timing.response(200)
            timing.mark('arbitrary-' + str(i))
        data = timing.details(JOB['job_id'])
        assert data['execution']['counts']['http_ok'] == 750 and len(str(data)) < 500
        with timing.scope({**JOB, 'kind': 'research'}):
            assert timing.details(JOB['job_id']) is None
        with timing.scope({**JOB, 'parameters_json': 'x'}):
            assert timing.details(JOB['job_id']) is None
        assert timing.details(JOB['job_id'])['execution']['counts']['http_ok'] == 750
    assert timing.details(JOB['job_id']) is None


@pytest.mark.parametrize('code', [2001, '2003', 4001, 'unexpected-sensitive-value'])
def test_http_success_does_not_hide_provider_refusal_and_codes_are_not_exported(transport, code):
    transport[-1].append({'code': code, 'data': {}})
    with timing.scope(JOB):
        with pytest.raises(providers.ProviderError):
            providers.ProviderClient('fuyao', 'fixture').request('/synthetic', max_attempts=1)
        receipt = timing.details(JOB['job_id'])['execution']
    key = 'provider_error' if isinstance(code, str) and code.startswith('unexpected') else 'provider_denied'
    assert receipt['counts'] == {'get_attempts': 1, 'http_ok': 1, key: 1}
    assert 'sensitive' not in str(receipt)
