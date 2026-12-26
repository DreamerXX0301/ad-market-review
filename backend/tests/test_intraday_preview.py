"""An active sample may show breadth before the full original snapshot exists."""
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import core
from app.adapters.providers import ProviderError
from app.routers.intraday import router
from app.services import intraday_preview as preview, intraday_service as service, task_service as tasks
from app.services.noon_collection import CHINA, WindowExpired, paged

DAY = '2026-10-28'
NOW = datetime.fromisoformat(DAY + 'T10:00:07').replace(tzinfo=CHINA)
SLOT = service.slot_for(DAY, NOW)
PATH = '/api/v1/market/intraday/progress'


@pytest.fixture
def live_capture(tmp_path, monkeypatch):
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    for name in ('SHIXU_SQLITE_PATH', 'SHIXU_PUBLISHED_DIR', 'SHIXU_RAW_DIR', 'SHIXU_WORK_DIR'):
        monkeypatch.delenv(name, raising=False)
    core.ensure_ready()
    clock = [NOW]
    monkeypatch.setattr(service, 'now_china', lambda: clock[0])
    with core.connect() as db:
        key = service._enqueue(db, 'testing', DAY, SLOT, NOW)
    job = tasks.claim_next('offline')
    assert job['job_id'] == key
    app = FastAPI()
    app.include_router(router)
    return job, clock, TestClient(app)


def make(job, response):
    return service.Capture(job, DAY, SLOT, SimpleNamespace(request=response), None, 32)


def stock_rows(count):
    return [{'thscode': f'{i:06}.SZ', 'last_price': 11, 'prev_price': 10,
             'price_change_ratio_pct': None if i == 2 else 10} for i in range(count)]


def accepted(job, now=NOW, count=3):
    rows = stock_rows(count)
    def request(endpoint, params, *, before_attempt, **options):
        before_attempt()
        offset = params['offset']
        return {'data': {'timestamp': int(now.timestamp()*1000), 'total': count,
                         'item': rows[offset:offset+1000]}}
    capture = make(job, request)
    raw, declared, complete = paged(capture, 'stocks', 'snapshot', market=True)
    assert complete and declared == count
    return capture, service.normalize_quotes(raw)


def test_current_validated_only_unpublished_active_capture(live_capture):
    job, clock, api = live_capture
    def get():
        reply = api.get(PATH, params={'date': DAY})
        assert reply.status_code == 200 and reply.headers['cache-control'] == 'no-store'
        assert 'lease_owner' not in reply.text and 'parameters_hash' not in reply.text
        return reply.json()
    assert get()['preview'] is None
    cap, stocks = accepted(job, count=1501)
    preview.record(cap, stocks, NOW)
    data = get()
    item = data['preview']
    assert data['state'] == 'running' and not data['published'] and data['next_check_ms'] == 2500
    assert item['breadth'] == dict(observed=1501, valid=1500, up=1500, down=0, flat=0)
    assert item['scheduled_at'] == NOW.replace(second=0).isoformat()
    assert item['received_at'] == item['source_end_at'] == NOW.isoformat()
    assert data['job_id'] == item['job_id'] == job['job_id']
    assert 'thscode' not in str(item) and 'price' not in str(item)
    assert api.get(PATH, params={'date': '2026-10-27'}).json()['preview'] is None
    assert api.get(PATH, params={'date': 'invalid'}).status_code == 422
    clock[0] = NOW.replace(minute=3)
    assert get()['preview'] is None and get()['next_check_ms'] > 1000000
    clock[0] = NOW
    with core.connect() as db:
        db.execute("UPDATE job SET lease_owner='recovered' WHERE job_id=?", (job['job_id'],))
    assert get()['preview'] is None
    with core.connect() as db:
        db.execute("UPDATE job SET lease_owner=?,status='failed' WHERE job_id=?", (job['lease_owner'],job['job_id']))
    assert get()['preview'] is None
    with core.connect() as db:
        db.execute("UPDATE job SET status='running' WHERE job_id=?", (job['job_id'],))
        tasks.append_event(db, job['job_id'], preview.STAGE, '合成损坏的追加事件')
    assert get()['preview'] is None


@pytest.mark.parametrize('fault', ['missing', 'duplicate', 'stale', 'bad_sha', 'invalid', 'busy'])
def test_bad_or_busy_evidence_not_published(live_capture, fault):
    job, clock, _ = live_capture
    cap, rows = accepted(job)
    if fault == 'missing':
        cap.checks.clear()
    if fault == 'duplicate':
        rows[1]['instrument_id'] = rows[0]['instrument_id']
    if fault == 'stale':
        cap.checks[0]['source_time'] = (NOW - timedelta(minutes=2)).isoformat()
    if fault == 'bad_sha':
        cap.checks[0]['response_sha256'] = 'bad'
    if fault == 'invalid':
        for r in rows:
            r['change_pct'] = None
    with core.connect() as db:
        if fault == 'busy':
            db.execute('BEGIN IMMEDIATE')
        preview.record(cap, rows, clock[0])
    assert preview.read(DAY, clock[0])['preview'] is None


@pytest.mark.parametrize('status,code', [(401, None), (403, None), (429, None), (None, 2001), (None, '2003'), (None, 4001)])
def test_denial_stops_entire_capture_with_no_automatic_retry(live_capture, status, code):
    job, clock, _ = live_capture
    seen = []
    def request(endpoint, params, *, before_attempt, max_attempts, timeout):
        assert max_attempts == 1 and timeout.read == 8
        before_attempt()
        seen.append(endpoint)
        raise ProviderError('sensitive-source-text', status, code)
    capture = make(job, request)
    for domain in ['stocks_page_1', 'limit_up_page_1', 'indices', 'boards_1', 'limit_down_page_1']:
        assert capture.request(domain, domain, dated=True) is None
    assert seen == ['stocks_page_1'] and capture.attempts == 1
    assert '停止' in capture.stop_reason and 'sensitive' not in str(capture.gaps)
    assert len(capture.timings) == 1


def test_transient_critical_page_has_one_retry_and_does_not_hold_database(live_capture):
    job, clock, _ = live_capture
    seen = []
    def request(endpoint, params, *, before_attempt, **options):
        before_attempt()
        with core.connect() as other:
            other.execute("BEGIN IMMEDIATE")
        seen.append(endpoint)
        if len(seen) != 2:
            raise ProviderError('temporary', failure_kind='read_timeout')
        return {'data': {'timestamp': int(NOW.timestamp()*1000)}}
    cap = make(job, request)
    assert cap.request('stocks_page_1', 'snapshot', dated=True)
    for order in range(5):
        assert cap.request('boards_'+str(order), 'indices') is None
    assert seen == ['snapshot','snapshot','indices','indices'] and len(cap.timings)==4
    assert '连续两次' in cap.stop_reason


def test_remaining_allowance_rechecked_after_pacing_and_on_receipt(live_capture):
    job, clock, _ = live_capture
    seen = []
    def request(endpoint, params, *, before_attempt, timeout, **options):
        clock[0] = NOW.replace(minute=2,second=59,microsecond=940000)
        before_attempt()
        seen.append(timeout.read)
        assert timeout.read == timeout.connect == timeout.write == timeout.pool
        clock[0] += timedelta(milliseconds=70)
        return {'data': {'timestamp': int(clock[0].timestamp()*1000)}}
    cap = make(job, request)
    with pytest.raises(WindowExpired):
        cap.request('stocks_page_1', 'snapshot', dated=True)
    assert seen == [.06] and cap.attempts == 1 and cap.checks[0]['state'] == 'unknown'


def _codes(size):
    return [f'{880000 + i:06}.TI' for i in range(size)]


def _batch(codes, now=NOW):
    return {'data': {'timestamp': int(now.timestamp()*1000),
                     'item': [{'thscode': code, 'last_price': int(code[:6]) - 879999}
                              for code in reversed(codes)]}}


@pytest.mark.parametrize('size', [0, 1, 49, 50, 51, 99, 100, 101, 710, 800])
def test_sectors_keep_the_frozen_50_code_boundary_and_tail(live_capture, size):
    job, _, _ = live_capture
    asked = []
    def request(endpoint, params, *, before_attempt, **options):
        before_attempt()
        assert endpoint == '/api/a-share-index/prices/snapshot'
        assert options['max_attempts'] == 1 and options['timeout'].read == 8
        batch = params['thscodes'].split(',')
        asked.append(batch)
        return _batch(batch)
    cap = make(job, request)
    rows, codes = [], _codes(size)
    service._collect_board_quotes(cap, codes, rows)
    assert asked == [codes[i:i+50] for i in range(0, size, 50)]
    assert not cap.gaps
    assert cap.attempts == (size+49)//50
    assert cap.board_batches == [dict(requested=len(b), unique=len(b), duplicate=0, missing=0,
                                      unexpected=0) for b in asked]
    assert {r['thscode']: r['last_price'] for r in rows} == {c: i+1 for i, c in enumerate(codes)}


@pytest.mark.parametrize('size', [2, 801])
def test_board_invalid_plan_never_starts(live_capture, size):
    job, _, _ = live_capture
    cap = make(job, lambda *_: pytest.fail('unexpected quote request'))
    with pytest.raises(ValueError, match='目录'):
        service._collect_board_quotes(cap, _codes(size) if size > 2 else _codes(1)*2, [])
    assert cap.attempts == 0


def test_malformed_duplicate_truncated_and_cross_batch_codes_stay_out(live_capture):
    job, _, _ = live_capture
    rows, codes = [], _codes(51)
    def request(endpoint, params, *, before_attempt, **options):
        before_attempt()
        batch = params['thscodes'].split(',')
        if len(batch) == 1:
            return _batch(batch)
        body = _batch(batch[1:] + [batch[1], codes[-1], '000001.SH'])
        body['data']['item'].extend([None, {}, {'thscode': []}])
        return body
    cap = make(job, request)
    service._collect_board_quotes(cap, codes, rows)
    assert cap.attempts == 2
    assert cap.board_batches[0] == dict(requested=50, unique=48, duplicate=1, missing=1, unexpected=5)
    assert [gap['domain'] for gap in cap.gaps] == ['boards_1']
    assert sorted(row['thscode'] for row in rows) == codes[2:]


@pytest.mark.parametrize('delta', [-86400, -1800, -68, 6, 3*3600])
def test_other_session_or_stale_batch_not_in_review(live_capture, delta):
    job, _, _ = live_capture
    def request(endpoint, params, *, before_attempt, **options):
        before_attempt()
        return _batch(_codes(1), NOW + timedelta(seconds=delta))
    cap, rows = make(job, request), []
    service._collect_board_quotes(cap, _codes(1), rows)
    assert not rows and cap.gaps and cap.checks[0]['state'] == 'unknown'
    assert cap.board_batches[0]['missing'] == 1


def test_window_expiry_keeps_only_the_verified_prefix(live_capture):
    job, clock, _ = live_capture
    def request(endpoint, params, *, before_attempt, **options):
        before_attempt()
        batch = params['thscodes'].split(',')
        if batch[0] != '880000.TI':
            clock[0] = NOW.replace(minute=3)
        return _batch(batch)
    cap, rows = make(job, request), []
    with pytest.raises(WindowExpired):
        service._collect_board_quotes(cap, _codes(101), rows)
    assert cap.attempts == 2 and len(cap.board_batches) == 1
    assert sorted(row['thscode'] for row in rows) == _codes(50)


@pytest.mark.parametrize(('fault', 'calls'), [('429', 1), ('4001', 1), ('transient', 3), ('repeat', 2)])
def test_denied_or_slow_board_requests_never_split_or_retry(live_capture, fault, calls):
    job, _, _ = live_capture
    seen = []
    def request(endpoint, params, *, before_attempt, **options):
        before_attempt()
        batch = params['thscodes'].split(',')
        seen.append(batch)
        if fault == '429':
            raise ProviderError('denied', 429)
        if fault == '4001':
            raise ProviderError('denied', 200, 4001)
        if len(seen) == 1 or fault == 'repeat':
            raise ProviderError('timeout', failure_kind='read_timeout')
        return _batch(batch)
    cap, rows, codes = make(job, request), [], _codes(101)
    service._collect_board_quotes(cap, codes, rows)
    assert seen == [codes[:50], codes[50:100], codes[100:]][:calls]
    assert cap.attempts == calls and cap.gaps
    if fault == 'transient':
        assert not cap.stop_reason and sorted(r['thscode'] for r in rows) == codes[50:]
    else:
        assert cap.stop_reason and not rows
