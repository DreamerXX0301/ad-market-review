"""A foreground quote must never create a lasting authorization or enter EOD data."""

from datetime import datetime, timedelta
from copy import deepcopy
import json

from fastapi import HTTPException
import pytest

from app import worker
from app.adapters import baostock_public, stock_tape as eastmoney
from app.analytics.stock_today import trading_days, trend
from app.core import connect
from app.services import stock_today as today, stock_tape as tape, task_service as tasks
from app.services.sync_clock import CHINA
from test_stock_tape import DAY, SYMBOL, PATH, PARAMS, local as local, trends
from test_platform import isolated as isolated

NEXT = '2026-10-21'
URL = PATH + '/today'


def days_for(day=NEXT):
    return [
        [
            (d := datetime.fromisoformat(day) - timedelta(days=n)).date().isoformat(),
            '1' if d.weekday() < 5 else '0',
        ]
        for n in range(28, -1, -1)
    ]


def response(n, day=NEXT):
    obj = trends([day])
    obj['data']['trends'] = obj['data']['trends'][:n]
    obj['data']['trendsTotal'] = n
    return obj


@pytest.fixture
def intraday(local, monkeypatch):
    market, client, calls = local
    clock = [datetime(2026, 10, 21, 9, 37, 10, tzinfo=CHINA)]
    monkeypatch.setattr(today, 'now_china', lambda: clock[0])
    monkeypatch.setattr(today, 'get_market', lambda: market)
    # HTTP POST uses the app facade for the same immutable published market.
    from app import core

    monkeypatch.setattr(core, 'get_market', lambda: market)

    def calendar(day):
        calls.append('calendar')
        assert day == NEXT
        return days_for()

    monkeypatch.setattr(baostock_public, 'trading_calendar', calendar)

    def quote(symbol, day, field, *, window, guard):
        guard()
        assert symbol == SYMBOL and day == NEXT and field == 'intraday' and window == [NEXT, NEXT, 1]
        calls.append('trend')
        return response(clock[0].minute - 30 + 2)

    monkeypatch.setattr(eastmoney, 'collect', quote)
    return market, client, calls, clock


def create(client, market, minute='09:37', **overrides):
    return client.post(
        URL, json={**PARAMS, 'trade_date': NEXT, 'minute': minute, 'snapshot_id': market.snapshot, **overrides}
    )


def run():
    job = tasks.claim_next('foreground')
    assert job and json.loads(job['parameters_json'])['operation'] == 'stock_today'
    worker.dispatch(job)
    return tasks.task_view(job['job_id'])


def read(client):
    r = client.get(URL, params=PARAMS)
    assert r.status_code == 200 and r.headers.get('cache-control') == 'no-store'
    return r.json()


@pytest.mark.parametrize('capacity', [False, True])
def test_foreground_only_once_per_minute_no_future_points_or_archival_leak(intraday, monkeypatch, capacity):
    market, client, calls, clock = intraday
    if capacity:
        collect = eastmoney.collect

        def live(*args, **kwargs):
            body = collect(*args, **kwargs)
            body['data']['trendsTotal'] = 241
            return body

        monkeypatch.setattr(eastmoney, 'collect', live)
    state = read(client)
    assert state['can_request'] and not state['quote'] and not calls
    a = create(client, market).json()
    assert create(client, market).json()['job_id'] == a['job_id'] and not calls
    assert tasks.claim_next('existing-clocks-first', defer_preparation=True) is None
    assert run()['status'] == 'succeeded'
    assert create(client, market).json()['job_id'] == a['job_id']
    state = read(client)
    assert state['quote']['through'] == '09:37' and len(state['quote']['points']) == 8
    assert state['quote']['points'][-1]['volume'] == 100
    assert calls == ['calendar', 'trend']
    assert not client.get(PATH, params=PARAMS).json()['intraday']['available']
    assert not client.get(PATH, params=PARAMS).json()['task']
    clock[0] += timedelta(minutes=1)
    assert not tasks.claim_next('worker') and read(client)['quote']['lag'] == 1
    assert create(client, market).status_code == 409
    assert create(client, market, minute='09:38').json()['job_id'] != a['job_id']
    assert run()['status'] == 'succeeded'
    assert calls == ['calendar', 'trend', 'trend']
    data = read(client)
    assert data['quote']['through'] == '09:38'
    clock[0] += timedelta(minutes=8)
    assert read(client)['quote']['lag'] == 8
    assert not tape._object_path(data['quote']['sha256']).exists()
    path, = today.cache._directory('live').glob('*-' + data['quote']['sha256'] + '.gz')
    path.write_bytes(b'broken')
    assert not read(client)['quote'] and '复核' in read(client)['reason']
    assert read(client)['can_request']
    assert create(client, market, minute='09:46').status_code == 200
    assert run()['status'] == 'succeeded'
    assert read(client)['quote']['through'] == '09:46'
    assert calls == ['calendar', 'trend', 'trend', 'trend']


@pytest.mark.parametrize('loss', ['missing', 'damaged', 'calendar'])
def test_temporary_loss_never_retries_the_same_minute_or_bypasses_calendar(intraday, loss):
    market, client, calls, clock = intraday
    identifier = create(client, market).json()['job_id']
    assert run()['status'] == 'succeeded'
    data = read(client)
    if loss == 'calendar':
        _, proof = today._cached_calendar(NEXT)
        tape._object_path(proof.get('object_id') or proof['sha256']).unlink()
    else:
        path, = today.cache._directory('live').glob('*-' + data['quote']['sha256'] + '.gz')
        if loss == 'missing':
            path.unlink()
        else:
            path.write_bytes(b'bad')
    state = read(client)
    assert not state['can_request'] and not state['quote']
    assert create(client, market).json()['job_id'] == identifier
    assert not tasks.claim_next('same-minute') and calls == ['calendar', 'trend']
    clock[0] += timedelta(minutes=1)
    state = read(client)
    assert not state['quote'] and state['can_request'] == (loss != 'calendar')
    if loss != 'calendar':
        assert create(client, market, minute='09:38').json()['job_id'] != identifier
        assert run()['status'] == 'succeeded'
        assert read(client)['quote']['through'] == '09:38'
        assert calls == ['calendar', 'trend', 'trend']
    clock[0] = clock[0].replace(hour=12)
    assert not read(client)['can_request']


def test_shared_prefix_while_worker_is_refreshing_and_frozen_cutoff(intraday):
    market, client, calls, clock = intraday
    create(client, market)
    assert run()['status'] == 'succeeded'
    previous = read(client)['quote']
    clock[0] += timedelta(minutes=1)
    identifier = create(client, market, '09:38').json()['job_id']
    for status in ('queued', 'running'):
        if status == 'running':
            job = tasks.claim_next('worker')
            assert job['job_id'] == identifier
        state = read(client)
        assert state['task']['status'] == status and state['can_request']
        assert state['quote'] == {**previous, 'lag': 1} and '09:37' in state['reason']
        assert create(client, market, '09:38').json()['job_id'] == identifier
        for through, last, count in [('09:35', '09:35', 6), ('09:38', '09:37', 8)]:
            view = client.get(PATH + '/session', params={**PARAMS, 'date': NEXT, 'through': through}).json()
            assert view['through'] == last and len(view['points']) == count
            assert view['can_request'] == (through == '09:38')
            assert bool(view['task']) == (through == '09:38')
            assert 'lag' not in view and 'fetched_at' not in view
        assert calls == ['calendar', 'trend']
    worker.dispatch(job)
    assert read(client)['quote']['through'] == '09:38'
    assert calls == ['calendar', 'trend', 'trend'] and not tasks.claim_next('other-view')


def _interrupt_next(market, client, clock, monkeypatch):
    clock[0] += timedelta(minutes=1)
    attempt = create(client, market, minute='09:38').json()['job_id']
    job = tasks.claim_next('connection-test')
    assert job['job_id'] == attempt

    def timeout(*args, **kwargs):
        raise eastmoney.QuoteInterrupted(eastmoney.INTERRUPTED)

    with monkeypatch.context() as sub:
        sub.setattr(eastmoney, 'collect_chart', timeout)
        with pytest.raises(eastmoney.QuoteInterrupted) as error:
            worker.dispatch(job)
    tasks.finish(attempt, 'failed', str(error.value), str(error.value), lease_owner=job['lease_owner'])
    return attempt


def test_interruption_keeps_last_verified_quote_on_reopen_and_at_cutoff(intraday, monkeypatch):
    market, client, calls, clock = intraday
    create(client, market)
    assert run()['status'] == 'succeeded'
    before = read(client)['quote']
    failed = _interrupt_next(market, client, clock, monkeypatch)
    state = read(client)
    assert state['task']['job_id'] == failed and state['task']['status'] == 'failed'
    assert state['quote'] == {**before, 'lag': 1} and not state['can_request']
    assert '中断' in state['reason'] and '09:37' in state['reason']
    assert create(client, market, minute='09:38').json()['job_id'] == failed
    for time, expected, count in [('09:35', '09:35', 6), ('09:38', '09:37', 8)]:
        view = client.get(PATH + '/session', params={**PARAMS, 'date': NEXT, 'through': time}).json()
        assert view['through'] == expected and len(view['points']) == count
        assert not view['can_request'] and 'fetched_at' not in view and 'lag' not in view
        assert bool(view['reason']) == (time == '09:38')
    clock[0] += timedelta(minutes=1)
    state = read(client)
    assert state['can_request'] and state['quote'] == {**before, 'lag': 2}
    assert calls == ['calendar', 'trend'] and not tasks.claim_next('no-retry')
    assert create(client, market, minute='09:39').json()['job_id'] != failed
    assert run()['status'] == 'succeeded'
    assert read(client)['quote']['through'] == '09:39' and not read(client)['reason']
    assert not client.get(PATH, params=PARAMS).json()['intraday']['available']


@pytest.mark.parametrize('invalid', ['no-proof', 'other-failure', 'calendar', 'body', 'clock', 'snapshot', 'plan'])
def test_interruption_never_bypasses_quote_integrity_or_market_identity(intraday, monkeypatch, invalid):
    market, client, calls, clock = intraday
    if invalid != 'no-proof':
        create(client, market)
        assert run()['status'] == 'succeeded'
    failed = _interrupt_next(market, client, clock, monkeypatch)
    if invalid == 'other-failure':
        with connect() as db:
            db.execute("UPDATE job SET error_summary='分时数据异常' WHERE job_id=?", (failed,))
    elif invalid == 'calendar':
        _, proof = today._cached_calendar(NEXT)
        tape._object_path(proof.get('object_id') or proof['sha256']).unlink()
    elif invalid == 'body':
        path, = today.cache._directory('live').glob('*.gz')
        path.unlink()
    elif invalid == 'clock':
        clock[0] -= timedelta(minutes=2)
    elif invalid == 'snapshot':
        market.snapshot = 'other-market'
    elif invalid == 'plan':
        with connect() as db:
            db.execute('UPDATE job SET parameters_hash=? WHERE job_id=?', ('0' * 64, failed))
    assert not read(client)['quote']
    assert not tasks.claim_next('no-retry')


@pytest.mark.parametrize(
    'mode',
    [
        'holiday',
        'gap',
        'wrong-time',
        'weekend',
        'expired',
        'future',
        'lunch',
        'calendar-mismatch',
        'suspended',
        'cancel',
        'different-stock',
        'previous-day',
    ],
)
def test_no_grab_without_confirmed_day_window_and_lease(intraday, monkeypatch, mode):
    market, client, calls, clock = intraday
    if mode in ('wrong-time', 'future', 'weekend', 'lunch'):
        clock[0] = clock[0].replace(
            hour={'wrong-time': 8, 'lunch': 12, 'future': 15, 'weekend': 10}[mode],
            day=24 if mode == 'weekend' else 21,
        )
        assert create(client, market).status_code == 409
        assert not read(client)['can_request'] and not calls
        return
    if mode in ('different-stock', 'previous-day'):
        bad = {'date': market.dates[-2]} if mode == 'previous-day' else {'instrument_id': '600519.SH'}
        assert create(client, market, **bad).status_code == 422
        assert not calls
        return
    if mode in ('holiday', 'gap'):
        rows = days_for()
        rows[-1 if mode == 'holiday' else -2][1] = '0'
        monkeypatch.setattr(baostock_public, 'trading_calendar', lambda d: deepcopy(rows))
    if mode == 'calendar-mismatch':
        monkeypatch.setattr(today, '_calendar', lambda *a, **kw: {'days': [DAY, '2026-10-22']})
    job = create(client, market).json()
    if mode in ('cancel', 'suspended'):
        if mode == 'cancel':
            tasks.change_task(job['job_id'], 'cancel')
        else:
            tasks.claim_next('lost')
            with connect() as db:
                db.execute('UPDATE job SET lease_expires_at_ms=0 WHERE job_id=?', (job['job_id'],))
        assert not tasks.claim_next('worker')
        with pytest.raises(HTTPException):
            tasks.change_task(job['job_id'], 'retry')
        assert create(client, market).json()['job_id'] == job['job_id']
        assert not calls
        return
    if mode == 'expired':
        clock[0] += timedelta(minutes=2)
        with pytest.raises(ValueError, match='错过'):
            run()
        assert not calls
        return
    assert run()['status'] == 'partial'
    assert 'trend' not in calls
    assert not read(client)['can_request'] and not read(client)['quote']


@pytest.mark.parametrize('error', ['identity', 'wrong-day', 'gap', 'ordering', 'later', 'quantity', 'clock'])
@pytest.mark.parametrize('capacity', [False, True])
def test_invalid_intraday_rows_are_never_projected(error, capacity):
    data = response(9)
    rows = data['data']['trends']
    if error == 'identity':
        data['data']['code'] = '000001'
    elif error == 'wrong-day':
        data = response(9, DAY)
    elif error == 'gap':
        del rows[3]
        data['data']['trendsTotal'] = 8
    elif error == 'ordering':
        rows[4], rows[5] = rows[5], rows[4]
    elif error == 'quantity':
        rows[3] = rows[3].replace('1000,10', '888888,10')
    elif error == 'clock':
        rows[-1] = rows[-1].replace('09:38', '12:20')
    if capacity:
        data['data']['trendsTotal'] = 241
    with pytest.raises(ValueError):
        trend(data, SYMBOL, NEXT, '09:35' if error == 'later' else '09:37')


@pytest.mark.parametrize('total', [0, 1, 10, 12, 240, 242, 1205, '241', None, 241.0, 11.0, True])
def test_live_rejects_other_total_shapes(total):
    body = response(11)
    body['data']['trendsTotal'] = total
    with pytest.raises(ValueError, match='条数或结构'):
        trend(body, SYMBOL, NEXT, '09:39')


@pytest.mark.parametrize('count,through,size', [(1, '09:30', 1), (11, '09:39', 10), (121, '11:30', 121),
                                               (122, '13:00', 121), (241, '14:59', 240)])
def test_live_capacity_is_not_an_eod_count_or_a_reason_to_fill(count, through, size):
    from app.analytics.stock_tape import _rows

    body = response(count)
    body['data']['trendsTotal'] = 241
    original = deepcopy(body)
    points = trend(body, SYMBOL, NEXT, through)
    assert body == original
    assert len(points) == size and points[-1]['time'] <= through
    if count < 241:
        with pytest.raises(ValueError, match='条数或结构'):
            _rows(body, SYMBOL, 'intraday')


def test_calendar_proof_and_session_cutoffs():
    for rows in (days_for()[1:], days_for()[:-1], days_for()[::-1], days_for() + [days_for()[-1]]):
        with pytest.raises(ValueError):
            trading_days(rows, NEXT)
    for minute in ['09:30', '11:30', '13:00', '13:01', '15:00']:
        assert not today._clock(DAY, datetime.fromisoformat(NEXT + 'T' + minute).replace(tzinfo=CHINA))
    assert today._clock(DAY, datetime.fromisoformat(NEXT + 'T15:01').replace(tzinfo=CHINA))
    assert len(trend(trends([NEXT]), SYMBOL, NEXT, '15:00')) == 241
