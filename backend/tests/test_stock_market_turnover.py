"""Real task dispatch with synthetic upstream rows only in this isolated test database."""

from fastapi import HTTPException
import pytest

from app import worker
from app.adapters import free_turnover as feed
from app.adapters.providers import ProviderError
from app.core import connect
from app.services import stock_market_turnover as batch, stock_market_ledger as ledger
from app.services import stock_prepare as prep, stock_turnover as primary, task_service as tasks
from app.services import stock_tape_objects as objects
from app.services.queue_admission import foreground_pending, idle_delay
from test_platform import isolated as isolated
from test_stock_tape import DAY, PATH, SYMBOL, local as local
from test_stock_prepare import read
from test_free_turnover import _sina

SH = '600410.SH'
OTHER = '000001.SZ'


@pytest.fixture
def plan(local, monkeypatch):
    market, client, _ = local
    market.names = [OTHER, SH, SYMBOL]
    market.covered = set(market.dates[:-4])
    market.skipped = set()
    market.hits = []

    def sessions(days):
        return [dict(market.stock[d], instrument_id=s) for d in days for s in market.names
                if (s, d) not in market.skipped]

    def checked(days, **_):
        return {d: {'day': d, 'matched': len(market.names)} for d in days if d in market.covered}

    def collect(symbol, days, *, guard):
        guard()
        market.hits.append((symbol, list(days)))
        return dict(_sina(days), symbol=feed.code(symbol))

    market.stock_turnover_sessions = sessions
    monkeypatch.setattr(prep, 'get_market', lambda: market)
    monkeypatch.setattr(prep, '_roster', lambda db, day: [SYMBOL])
    monkeypatch.setattr(primary, 'checked', checked)
    monkeypatch.setattr(primary, 'stock_rows', lambda *a, **kw: ({}, {}, None))
    monkeypatch.setattr(primary, 'receipts', checked)
    monkeypatch.setattr(batch, 'GAP_MS', 0)
    monkeypatch.setattr(feed, 'sina', collect)
    return market, client


def request(client, key='repair'):
    preview = client.get(PATH + '/market-turnover')
    assert preview.status_code == 200, preview.text
    return dict(scope='market_turnover', request_key=key, plan_hash=preview.json()['plan_hash'])


def start(client, key='repair'):
    response = client.post(PATH + '/prepare', json=request(client, key))
    assert response.status_code == 200, response.text
    return response.json()['job_id']


def step(identifier):
    job = tasks.claim_next('market-worker')
    assert job and job['job_id'] == identifier
    worker.dispatch(job)
    return tasks.task_view(identifier, view='workbench')


def test_four_days_combined_priority_resume_and_verified_rollup(plan):
    market, client = plan
    days = market.dates[-4:]
    market.skipped.add((OTHER, days[1]))
    preview = client.get(PATH + '/market-turnover').json()
    assert preview['days'] == days and preview['total'] == 3
    assert list(preview['counts'].values()) == [3, 2, 3, 3] and not market.hits
    assert prep.view(market)['covered'] == 416
    identifier = start(client)
    assert step(identifier)['status'] == 'queued'
    assert market.hits == [(SYMBOL, days)]
    tasks.change_task(identifier, 'pause')
    assert tasks.claim_next('other') is None
    chips = read(client)['chips']
    assert [r['source'] for r in chips['days'][-4:]] == [feed.SINA] * 4
    assert chips['verified'] == 4
    state = prep.view(market, verify=True)
    assert state['covered'] == 416 and state['market_turnover']['checked'] == 1
    tasks.change_task(identifier, 'resume')
    assert step(identifier)['status'] == 'queued'
    assert step(identifier)['status'] == 'queued'
    assert market.hits == [(SYMBOL, days), (OTHER, [days[0], *days[2:]]), (SH, days)]
    assert step(identifier)['status'] == 'succeeded'
    state = prep.view(market, verify=True)
    assert (state['covered'], state['recent'], state['missing_days']) == (420, 210, [])
    repair = state['market_turnover']
    assert repair['primary_covered'] == 416 and repair['supplemented_count'] == 4
    assert (repair['added'], repair['reused'], repair['missing']) == (11, 0, 0)
    assert repair['matched'] == preview['counts']
    assert batch.preview(market) == {'cache_hit': True}
    assert tasks.claim_next('other') is None
    market.covered.add(days[-1])
    repair = prep.view(market)['market_turnover']
    assert repair['primary_covered'] == 417 and repair['supplemented_count'] == 3


def test_repair_reuses_cancelled_work_without_claiming_whole_days(plan):
    market, client = plan
    first = start(client)
    step(first)
    tasks.change_task(first, 'cancel')
    with pytest.raises(HTTPException, match='补缺|核对'):
        tasks.change_task(first, 'retry')
    assert read(client)['chips']['verified'] == 4
    next_job = start(client, 'second')
    for _ in range(4):
        step(next_job)
    assert len(market.hits) == 3
    assert prep.view(market)['market_turnover']['reused'] == 4
    with connect() as db:
        proof = ledger.stock_receipts(db, SYMBOL, [DAY])[0]
    objects.object_path(proof.get('object_id') or proof['sha256']).write_bytes(b'damaged')
    assert prep.view(market, verify=True)['covered'] == 416
    assert batch.preview(market)['total'] == 3
    assert not read(client)['chips']['available']


def test_start_explicit_local_frozen_and_idempotent(plan, monkeypatch):
    market, client = plan
    post = lambda p: client.post(PATH + '/prepare', json=p)
    payload = request(client)
    for bad in (dict(symbols=[SYMBOL]), dict(days=[DAY]), dict(plan_hash=None), dict(request_key=''),
                dict(source_id='foo'), dict(scope='turnover')):
        assert post({**payload, **bad}).status_code == 422
    assert post({**payload, 'plan_hash': 'a' * 64}).status_code == 409
    market.covered.add(DAY)
    assert post(payload).status_code == 409
    payload = request(client)
    first = post(payload).json()['job_id']
    assert post(payload).json()['job_id'] == first
    assert post({**payload, 'request_key': 'duplicate'}).status_code == 409
    assert post({**payload, 'plan_hash': 'b' * 64}).status_code == 409
    monkeypatch.setattr(batch, 'hosted_site', lambda: True)
    assert post(payload).status_code == 403
    assert client.get(PATH + '/market-turnover').status_code == 403
    assert not market.hits


def test_main_source_recovers_while_queued(plan):
    market, client = plan
    identifier = start(client)
    step(identifier)
    market.covered.update(market.dates[-3:])
    step(identifier)
    assert market.hits[-1] == (OTHER, market.dates[-4:-3])
    market.covered.update(market.dates)
    assert step(identifier)['status'] == 'succeeded'
    assert len(market.hits) == 2
    assert prep.view(market)['covered'] == 420
    assert prep.view(market)['market_turnover']['supplemented_count'] == 0


@pytest.mark.parametrize('code', [403, 429, None])
def test_sina_refusal_stops_once_persists_across_cancel_and_recreation(plan, monkeypatch, code):
    market, client = plan
    identifier = start(client)
    step(identifier)
    calls = []

    def failure(*args, **kwargs):
        calls.append(1)
        raise ProviderError('not-for-display', status=code)

    monkeypatch.setattr(feed, 'sina', failure)
    result = step(identifier)
    assert result['status'] == 'paused' and 'not-for-display' not in str(result)
    assert ('受限' in result['phase']) == bool(code)
    assert tasks.claim_next('another') is None
    state = prep.view(market)['market_turnover']
    assert state['checked'] == 1 and state['retry_at_ms']
    with pytest.raises(HTTPException, match='保护期'):
        tasks.change_task(identifier, 'resume')
    tasks.change_task(identifier, 'cancel')
    assert client.post(PATH + '/prepare', json=request(client, 'other')).status_code == 409
    assert calls == [1]
    monkeypatch.setattr(batch, 'now_ms', lambda: state['retry_at_ms'] + 1)
    assert tasks.claim_next('another') is None
    assert start(client, 'third') != identifier


@pytest.mark.parametrize('status,header,seconds', [
    (429, '3600', 3600), (403, '2', 900), (429, 'invalid', 900), (503, '45', 45),
    (503, 'Mon, 05 Jan 2026 00:01:00 GMT', 60),
])
def test_server_requested_backoff_is_respected_after_worker_reopens_db(plan, monkeypatch, status, header, seconds):
    from types import SimpleNamespace
    import requests

    market, client = plan
    started = tasks.now_ms()
    monkeypatch.setattr(batch, 'now_ms', lambda: started)
    monkeypatch.setattr(feed, '_next', {})
    monkeypatch.setattr(feed, 'time', SimpleNamespace(time=lambda: 1767571200, monotonic=feed.time.monotonic))

    def reject(*_, **kw):
        response = requests.Response()
        response.status_code = status
        response.headers['Retry-After'] = header
        raise feed._sina_error(requests.HTTPError('private', response=response), 'daily')

    monkeypatch.setattr(feed, 'sina', reject)
    identifier = start(client)
    result = step(identifier)
    assert result['status'] == ('queued' if status == 503 else 'paused')
    feed._next.clear()
    with connect() as db:
        assert ledger.hold_until(db) == started + seconds * 1000
    assert tasks.claim_next('too-early') is None


def test_queued_cooldown_yields_to_foreground_and_does_not_block_schedulers(plan, monkeypatch):
    market, client = plan
    monkeypatch.setattr(batch, 'GAP_MS', 60_000)
    identifier = start(client)
    with connect() as db:
        assert not foreground_pending(db)
    assert tasks.claim_next('defer', defer_preparation=True) is None
    other = tasks.create_task('source_check', {'operation': 'test'})
    with connect() as db:
        assert foreground_pending(db)
    assert tasks.claim_next('first')['job_id'] == other['job_id']
    tasks.finish(other['job_id'])
    step(identifier)
    assert tasks.claim_next('not-yet') is None
    tasks.change_task(identifier, 'pause')
    tasks.change_task(identifier, 'resume')
    assert tasks.claim_next('still-early') is None
    with connect() as db:
        deadline = ledger.last_step(db, identifier)['next_at_ms']
        assert idle_delay(db, deadline - 800) == .8
        assert idle_delay(db, deadline - 5000) == 1.5
        assert idle_delay(db, deadline + 1) == .025
    # Another job may still own its lease when the worker reopens the database.
    # Don't spin every 25 ms if the market queue cannot be admitted.
    other = tasks.create_task('source_check', {'operation': 'test2'})
    assert tasks.claim_next('in-flight')['job_id'] == other['job_id']
    with connect() as db:
        assert idle_delay(db, deadline + 1) == 1.5
    tasks.finish(other['job_id'])
    monkeypatch.setattr(tasks, 'now_ms', lambda: deadline + 1)
    assert tasks.claim_next('ready')['job_id'] == identifier
    with connect() as db:
        assert foreground_pending(db)
        assert idle_delay(db, deadline) == 1.5


def test_real_dispatch_paces_request_starts_and_masks_manual_pause(plan, monkeypatch):
    market, client = plan
    market.names.extend(f'6000{i:02d}.SH' for i in range(12))
    clock = [tasks.now_ms()]
    monkeypatch.setattr(tasks, 'now_ms', lambda: clock[0])
    monkeypatch.setattr(batch, 'now_ms', lambda: clock[0])
    monkeypatch.setattr(batch, 'GAP_MS', 1000)
    original = feed.sina

    def collect(*args, **kwargs):
        clock[0] += 395
        return original(*args, **kwargs)

    monkeypatch.setattr(feed, 'sina', collect)
    identifier = start(client)
    for _ in range(7):
        before = clock[0]
        step(identifier)
        with connect() as db:
            assert ledger.last_step(db, identifier)['next_at_ms'] == before + 1000
            assert idle_delay(db, clock[0]) == .605
        clock[0] += 604
        assert tasks.claim_next('early') is None
        clock[0] += 1
    assert prep.view(market)['market_turnover']['pace_ms'] == 1000
    tasks.change_task(identifier, 'pause')
    assert 'pace_ms' not in prep.view(market)['market_turnover']
    clock[0] += 7200_000
    tasks.change_task(identifier, 'resume')
    step(identifier)
    assert prep.view(market)['market_turnover']['pace_ms'] is None


def test_timeout_waits_without_worker_then_reuses_same_stock_and_yields(plan, monkeypatch):
    market, client = plan
    clock = [tasks.now_ms()]
    monkeypatch.setattr(tasks, 'now_ms', lambda: clock[0])
    monkeypatch.setattr(batch, 'now_ms', lambda: clock[0])
    monkeypatch.setattr(batch, 'GAP_MS', 1000)
    identifier = start(client)
    step(identifier)
    clock[0] += 1500
    original = feed.sina
    attempted = []

    def drop(symbol, days, **kwargs):
        attempted.append((symbol, days))
        if len(attempted) < 3:
            raise ProviderError('sensitive', code='shares', failure_kind='connect_timeout')
        return original(symbol, days, **kwargs)

    monkeypatch.setattr(feed, 'sina', drop)
    for attempt, delay in enumerate((10, 30), 1):
        result = step(identifier)
        assert result['status'] == 'queued' and 'sensitive' not in str(result)
        state = prep.view(market)['market_turnover']
        assert state['checked'] == 1 and state['added'] == 4 and state['missing'] == 0
        assert not state['retry_at_ms'] and state['recovery'] == {
            'attempt': attempt, 'symbol': OTHER, 'reason': '新浪股本连接超时',
            'retry_at_ms': clock[0] + delay * 1000}
        assert tasks.claim_next('early') is None
        other = tasks.create_task('source_check', {'operation': 'test'})
        assert tasks.claim_next('other')['job_id'] == other['job_id']
        tasks.finish(other['job_id'])
        clock[0] += delay * 1000 - 1
        assert tasks.claim_next('still-early') is None
        clock[0] += 1
    step(identifier)
    state = prep.view(market)['market_turnover']
    assert state['checked'] == 2 and state['added'] == 8 and 'recovery' not in state
    assert attempted == [(OTHER, market.dates[-4:])] * 3
    clock[0] += 2999
    assert tasks.claim_next('slow') is None
    clock[0] += 1
    step(identifier)
    assert step(identifier)['status'] == 'succeeded'
    assert prep.view(market, verify=True)['covered'] == 420


@pytest.mark.parametrize('action', ['pause', 'cancel', 'repeat', 'denied'])
def test_deferred_repair_does_not_override_user_or_source(plan, monkeypatch, action):
    market, client = plan
    clock = [tasks.now_ms()]
    monkeypatch.setattr(tasks, 'now_ms', lambda: clock[0])
    monkeypatch.setattr(batch, 'now_ms', lambda: clock[0])
    identifier = start(client)
    attempts = []

    def drop(symbol, *_args, **_kwargs):
        attempts.append(symbol)
        status = 429 if action == 'denied' and len(attempts) == 2 else None
        raise ProviderError('private', code='daily', failure_kind='read_timeout', status=status)

    monkeypatch.setattr(feed, 'sina', drop)
    assert step(identifier)['status'] == 'queued'
    if action in ('pause', 'cancel'):
        tasks.change_task(identifier, action)
        if action == 'cancel':
            assert client.post(PATH + '/prepare', json=request(client, 'new')).status_code == 409
        clock[0] += 60_000
        assert tasks.claim_next('relaunch') is None
        assert attempts == [SYMBOL]
        return
    clock[0] += 10001
    result = step(identifier)
    if action == 'repeat':
        assert result['status'] == 'queued'
        clock[0] += 30001
        result = step(identifier)
        assert '重试后仍未恢复' in result['phase']
    else:
        assert 'HTTP 429' in result['phase']
    assert result['status'] == 'paused' and 'private' not in str(result)
    state = prep.view(market)['market_turnover']
    assert state['checked'] == 0 and state['retry_at_ms'] >= clock[0] + 900000
    assert 'recovery' not in state and tasks.claim_next('no-auto-resume') is None
    clock[0] += 900001
    assert tasks.claim_next('after-timeout') is None
    tasks.change_task(identifier, 'resume')
    assert step(identifier)['status'] == 'queued'
    assert prep.view(market)['market_turnover']['recovery']['attempt'] == 1


@pytest.mark.parametrize('kind', ['absent', 'format'])
def test_isolated_bad_stock_leaves_a_gap_and_the_batch_continues(plan, monkeypatch, kind):
    market, client = plan
    original = feed.sina

    def malformed(symbol, *args, **kwargs):
        if symbol == OTHER:
            raise ProviderError('sensitive', failure_kind=kind, code='shares')
        return original(symbol, *args, **kwargs)

    monkeypatch.setattr(feed, 'sina', malformed)
    identifier = start(client)
    for _ in range(3):
        assert step(identifier)['status'] == 'queued'
    assert step(identifier)['status'] == 'partial'
    repair = prep.view(market)['market_turnover']
    assert (repair['checked'], repair['missing'], repair['added']) == (3, 4, 8)
    response = batch.gap_rows(identifier, 0)
    assert len(response['rows']) == 1 and response['rows'][0]['symbol'] == OTHER
    assert '新浪股本' in str(response) and 'sensitive' not in str(response)
    assert market.hits == [(SYMBOL, market.dates[-4:]), (SH, market.dates[-4:])]


@pytest.mark.parametrize('deny_at,code', [(1, 429), (2, 403), (2, 429), (2, 412)])
def test_both_sdk_http_responses_are_checked_and_transport_is_restored(monkeypatch, deny_at, code):
    import akshare as ak
    import requests
    from akshare.stock.quote import stock_zh_a_sina as sdk
    from akshare.utils.context import get_timeout

    monkeypatch.setattr(feed, '_next', {})
    original = sdk.http
    previous = get_timeout()
    calls = []

    def get(url):
        calls.append(url)
        result = requests.Response()
        result.status_code = code if len(calls) == deny_at else 200
        return result

    def two_calls(**kwargs):
        for name in ('quotes', 'capital'):
            sdk.http.get(name)
        pytest.fail('the denial must not pass to the SDK parser')

    monkeypatch.setattr(ak, 'stock_zh_a_hist_sina', two_calls)
    monkeypatch.setattr(original, 'get', get)
    with pytest.raises(ProviderError) as exc:
        feed.sina(SYMBOL, [DAY], guard=lambda: None)
    assert exc.value.status == code and len(calls) == deny_at
    assert exc.value.code == ('daily' if deny_at == 1 else 'shares')
    assert exc.value.failure_kind == 'denied'
    assert get_timeout() == previous and sdk.http is original
    with pytest.raises(ProviderError, match='稍后'):
        feed.sina(SYMBOL, [DAY], guard=lambda: None)
    assert len(calls) == deny_at


@pytest.mark.parametrize('failure,expected', [
    ('ConnectTimeout', 'connect_timeout'), ('ReadTimeout', 'read_timeout'),
    ('ConnectionError', 'network'), ('SSLError', 'unknown'), ('html', 'challenge'),
    ('RateLimitError', 'denied'), ('DataParsingError', 'format'),
    (503, 'temporary'), (404, 'absent'), (400, 'unknown'),
])
def test_sina_second_call_classifies_failure_without_body_or_url(monkeypatch, failure, expected):
    import akshare as ak
    import requests
    from akshare import exceptions
    from akshare.stock.quote import stock_zh_a_sina as sdk

    monkeypatch.setattr(feed, '_next', {})
    calls = []
    transport = sdk.http

    def get(url):
        calls.append(url)
        result = requests.Response()
        result.status_code = 200
        if url == 'private-capital':
            if failure == 'html':
                result._content = b'\xef\xbb\xbf  <!DOCTYPE HTML><title>private</title>'
            elif isinstance(failure, int):
                result.status_code = failure
            else:
                module = exceptions if hasattr(exceptions, failure) else requests.exceptions
                raise getattr(module, failure)('private')
        return result

    def sdk_call(**_):
        sdk.http.get('private-prices')
        sdk.http.get('private-capital')
        pytest.fail('failed request must not reach the parser')

    monkeypatch.setattr(ak, 'stock_zh_a_hist_sina', sdk_call)
    monkeypatch.setattr(transport, 'get', get)
    with pytest.raises(ProviderError) as exc:
        feed.sina(SYMBOL, [DAY], guard=lambda: None)
    assert exc.value.failure_kind == expected and exc.value.code == 'shares'
    assert 'private' not in str(exc.value) and 'private' not in str(vars(exc.value))
    assert len(calls) == 2 and sdk.http is transport


def test_lease_interrupted_between_requests_is_not_a_feed_failure(monkeypatch):
    import akshare as ak
    from akshare.stock.quote import stock_zh_a_sina as sdk
    import requests

    calls = []
    transport = sdk.http
    monkeypatch.setattr(feed, '_next', {})

    def get(url):
        calls.append(url)
        result = requests.Response()
        result.status_code = 200
        return result

    def guard():
        if calls:
            raise tasks.TaskPaused()

    monkeypatch.setattr(ak, 'stock_zh_a_hist_sina', lambda **_: [sdk.http.get(s) for s in ('quotes', 'shares')])
    monkeypatch.setattr(transport, 'get', get)
    with pytest.raises(tasks.TaskPaused):
        feed.sina(SYMBOL, [DAY], guard=guard)
    assert calls == ['quotes'] and sdk.http is transport


def test_consecutive_bad_quotes_pause_without_publishing_unknowns(plan, monkeypatch):
    market, client = plan
    market.names += ['600000.SH']
    identifier = start(client)
    original = feed.sina

    def invalid(*a, **kw):
        value = original(*a, **kw)
        for row in value['rows'].values():
            row['outstanding_share'] = '0'
        return value

    monkeypatch.setattr(feed, 'sina', invalid)
    for _ in range(3):
        result = step(identifier)
    assert result['status'] == 'paused' and len(market.hits) == 3
    state = prep.view(market)
    assert state['covered'] == 416 and state['market_turnover']['missing'] == 12
    assert not read(client)['chips']['available']
    reply = client.get(PATH + '/market-turnover/gaps', params=dict(job_id=identifier))
    assert reply.status_code == 200
    entries = reply.json()['rows']
    assert len(entries) == 3 and entries[0]['symbol'] == SYMBOL
    assert set(entries[0]['gaps']) == set(market.dates[-4:])
    assert set(entries[0]['gaps'].values()) == {'换手待核 · 新浪当日流通股本缺失或无效'}
    assert 'sha256' not in reply.text and 'volume' not in reply.text
    assert client.get(PATH + '/market-turnover/gaps', params=dict(job_id='unknown')).status_code == 404
    assert client.get(PATH + '/market-turnover/gaps', params=dict(job_id=identifier, after=-2)).status_code == 422


@pytest.mark.parametrize('failures,qualifies', [(1, True), (2, False), ('venue', False)])
def test_market_threshold_and_separate_unresolved_rows(plan, monkeypatch, failures, qualifies):
    market, client = plan
    market.names = [SYMBOL, SH] + [f'{i:06d}.SZ' for i in range(1, 9)]
    rejected = {SH} if failures == 'venue' else set(market.names[-failures:])
    identifier = start(client)
    original = feed.sina

    def collect(symbol, days, **kw):
        value = original(symbol, days, **kw)
        if symbol in rejected:
            value['rows'][DAY]['amount'] = '0'
        return value

    monkeypatch.setattr(feed, 'sina', collect)
    for _ in range(11):
        job = step(identifier)
    assert job['status'] == 'partial'
    status = prep.view(market, verify=True)
    assert status['covered'] == (420 if qualifies else 419)
    assert status['market_turnover']['missing'] == len(rejected)
    if qualifies:
        assert status['market_turnover']['supplemented'][0]['sources'] == {feed.SINA: 9}
    assert status['market_turnover']['matched'][DAY] == 10 - len(rejected)
    assert status['market_turnover']['reviewed'][DAY] == 10
    assert {r['symbol'] for r in batch.gap_rows(identifier, 0)['rows']} == rejected


def test_pausing_during_network_cannot_commit_and_resume_is_exact(plan, monkeypatch):
    market, client = plan
    identifier = start(client)
    original = feed.sina

    def interrupted(*a, **kw):
        value = original(*a, **kw)
        tasks.change_task(identifier, 'pause')
        return value

    monkeypatch.setattr(feed, 'sina', interrupted)
    with pytest.raises(tasks.TaskPaused):
        step(identifier)
    assert prep.view(market)['market_turnover']['checked'] == 0
    monkeypatch.setattr(feed, 'sina', original)
    tasks.change_task(identifier, 'resume')
    step(identifier)
    assert market.hits[0] == market.hits[1]
    assert prep.view(market)['market_turnover']['checked'] == 1


def test_lease_recovery_rejects_old_owner_and_preserves_receipts(plan):
    market, client = plan
    identifier = start(client)
    step(identifier)
    old = tasks.claim_next('owner')
    with connect() as db:
        db.execute("UPDATE job SET lease_expires_at_ms=1 WHERE job_id=?", (identifier,))
    new = tasks.claim_next('owner')
    assert new and new['lease_owner'] != old['lease_owner']
    with pytest.raises(tasks.TaskCancelled):
        worker.dispatch(old)
    worker.dispatch(new)
    assert [s for s, _ in market.hits] == [SYMBOL, OTHER]
    assert prep.view(market)['market_turnover']['checked'] == 2


def test_snapshot_switched_while_paused_must_cancel_and_replan(plan):
    from test_stock_tape import seed_head

    market, client = plan
    identifier = start(client)
    step(identifier)
    tasks.change_task(identifier, 'pause')
    market.snapshot = 'new-release'
    seed_head(market.snapshot)
    with pytest.raises(HTTPException, match='行情日期'):
        tasks.change_task(identifier, 'resume')
    assert prep.view(market)['market_turnover']['stale']
    tasks.change_task(identifier, 'cancel')
    second = start(client, 'replan')
    step(second)
    assert len(market.hits) == 1 and prep.view(market)['market_turnover']['reused'] == 4


def test_limit_newest_ten_only_and_no_unconfirmed_sources(plan):
    market, client = plan
    market.covered = set()
    p = batch._plan(market)
    assert p['days'] == market.dates[-10:]
    for override in [dict(days=[]), dict(total=0), dict(source_id='other'),
                     dict(priority=['830001.BJ']), dict(extra=True), dict(days=[DAY] * 2)]:
        assert not ledger.valid({**p, **override}, DAY)
    assert not market.hits


def test_prior_confirmation_conflict_cannot_be_erased_by_sina(plan, monkeypatch):
    from test_free_turnover import _sohu
    from test_stock_tape import create, consume
    from app.services import stock_tape as tape

    market, client = plan
    monkeypatch.setattr(tape.source, 'collect', lambda *a, **k: (_ for _ in ()).throw(ProviderError('离线')))
    monkeypatch.setattr(feed, 'sohu', lambda s, dates, **kw: _sohu(dates, rate='3.00%'))
    response = create(client, 'chips')
    assert response.status_code == 200
    consume()
    market.hits.clear()
    identifier = start(client)
    step(identifier)
    assert not market.hits
    assert prep.view(market)['market_turnover']['missing'] == 4
    assert '不一致' in batch.gap_rows(identifier, 0)['rows'][0]['gaps'][DAY]



def test_recovered_baostock_only_replaces_the_verified_stock_day(plan, monkeypatch):
    market, client = plan
    identifier = start(client)
    step(identifier)
    assert read(client)['chips']['days'][-1]['source'] == feed.SINA
    row = dict(market.stock[DAY], turnover_pct=2.5013)
    proof = dict(sha256='2' * 64, snapshot_id=market.snapshot, fetched_at=DAY)

    def recovered(symbol, days, **_):
        assert symbol == SYMBOL and DAY in days
        return {DAY: row}, {DAY: proof}, None

    monkeypatch.setattr(primary, 'stock_rows', recovered)
    days = read(client)['chips']['days'][-4:]
    assert [d['source'] for d in days] == [feed.SINA] * 3 + ['BaoStock']
    assert days[-1]['turnover_pct'] == 2.5013
    row['volume'] += 1000
    assert read(client)['chips']['days'][-1]['source'] == feed.SINA


def test_gaps_paginate_only_rejected_stocks_with_their_exact_days(plan, monkeypatch):
    market, client = plan
    market.names = [SH, SYMBOL] + [f'{i:06d}.SZ' for i in range(1, 24)]
    rejected = set(market.names[2:])
    original = feed.sina

    def collect(symbol, days, **kw):
        value = original(symbol, days, **kw)
        if symbol in rejected:
            value['rows'][DAY]['amount'] = '0'
        return value

    monkeypatch.setattr(feed, 'sina', collect)
    identifier = start(client)
    for _ in range(26):
        result = step(identifier)
    assert result['status'] == 'partial'
    start_page = batch.gap_rows(identifier, 0)
    end_page = batch.gap_rows(identifier, start_page['next'])
    assert len(start_page['rows']) == 20 and len(end_page['rows']) == 3 and end_page['next'] is None
    records = start_page['rows'] + end_page['rows']
    assert {r['symbol'] for r in records} == rejected
    assert all(set(r['gaps']) == {DAY} and '成交量或金额' in r['gaps'][DAY] for r in records)
    assert batch.gap_rows(identifier, 0) == start_page


def test_damaged_source_before_day_verification_does_not_advance_coverage(plan):
    market, client = plan
    identifier = start(client)
    for _ in market.names:
        step(identifier)
    with connect() as db:
        proof = ledger.stock_receipts(db, OTHER, [DAY])[0]
    objects.object_path(proof.get('object_id') or proof['sha256']).write_bytes(b'damaged')
    with pytest.raises(ValueError, match='原件'):
        step(identifier)
    assert prep.view(market, verify=True)['covered'] == 416
    assert read(client)['chips']['verified'] == 4


@pytest.mark.parametrize('cell,value,reason', [
    (None, None, '未返回当日日线'),
    ('turnover', '0.01', '流通股本不符'),
    ('turnover', 'nan', '换手率缺失'),
    ('outstanding_share', '0', '流通股本缺失'),
    ('close', '11', '未复权行情不符'),
])
def test_sina_reason_is_specific_to_the_stock_and_day(plan, monkeypatch, cell, value, reason):
    market, client = plan
    original = feed.sina

    def collect(symbol, days, **kw):
        payload = original(symbol, days, **kw)
        if cell:
            payload['rows'][DAY][cell] = value
        else:
            del payload['rows'][DAY]
        return payload

    monkeypatch.setattr(feed, 'sina', collect)
    identifier = start(client)
    step(identifier)
    rows = batch.gap_rows(identifier, 0)['rows']
    assert len(rows) == 1 and rows[0]['symbol'] == SYMBOL
    assert list(rows[0]['gaps']) == [DAY] and reason in rows[0]['gaps'][DAY]
    chips = read(client)['chips']
    assert chips['verified'] == 3
    assert chips['days'][-1]['needs_turnover'] is True
    assert chips['days'][-1]['reason'].startswith('换手待核 · ')
    assert reason in chips['days'][-1]['reason']


def test_stock_source_gap_does_not_depend_on_chinese_reason(plan):
    from app.analytics.stock_tape import needs_turnover, rate_days

    market, _ = plan
    day = market.dates[-2]
    daily = {**market.stock, day: dict(market.stock[day], corporate_action_coverage_known=False)}
    rows = rate_days({DAY: dict(daily[DAY], turnover_pct=2.5)}, SYMBOL, DAY, daily, market.dates, [])['days']
    assert [needs_turnover(r) for r in rows[-3:]] == [True, False, False]
    assert needs_turnover(dict(rows[-3], reason='流通股本待核'))
    assert not needs_turnover(dict(rows[-2], reason='换手计算所需的公司行动待核'))
    assert needs_turnover({'reason': '无来源换手率'})
