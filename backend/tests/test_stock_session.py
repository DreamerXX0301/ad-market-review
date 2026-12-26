"""Single-stock reads, historical lookup and disposable data boundaries."""

from datetime import datetime, timedelta
import gzip

import pytest

from app import worker
from app.adapters import baostock_public, stock_extended, stock_tape as source
from app.core import digest, published_dir
from app.services import stock_session as session, stock_view_cache as cache, task_service as tasks
from test_platform import isolated as isolated
from test_stock_tape import DAY, SYMBOL, PATH, PARAMS, local as local, consume, create, trends, seed_head
from test_stock_today import NEXT, create as live_request, run as run_live, intraday as intraday
from test_stock_extended import example

URL = PATH + '/session'
STORAGE = PATH + '/cache'


def read(client, day=DAY, through=None):
    params = {'instrument_id': SYMBOL}
    if day is not None:
        params['date'] = day
    if through is not None:
        params['through'] = through
    response = client.get(URL, params=params)
    assert response.status_code == 200, response.text
    assert response.headers['cache-control'] == 'no-store'
    return response.json()


def request(client, market, day=DAY, **kwargs):
    return client.post(URL, json={**PARAMS, 'date': day, 'snapshot_id': market.snapshot, **kwargs})


def run(operation=session.OPERATION):
    assert tasks.claim_next('priority', defer_preparation=True) is None
    claimed = tasks.claim_next('single', source_check_operation=operation)
    assert claimed and ':attempt_' in claimed['lease_owner']
    worker.dispatch(claimed)
    return tasks.task_view(claimed['job_id'])


def five(day):
    return [[day, day.replace('-', '') + t.replace(':', '') + '00000', 'sz.000818',
             '10', '11', '9', '10', '500', '5000', '3'] for t in session_times()]


def session_times():
    from app.analytics.stock_tape import slots
    return slots(5)


@pytest.fixture
def user(local, monkeypatch):
    market, client, hits = local
    monkeypatch.setattr(session, 'get_market', lambda: market)
    return market, client, hits


def test_archived_date_read_does_not_prefetch_other_material_or_future(user, monkeypatch):
    market, client, hits = user
    assert create(client, 'minutes').status_code == 200
    consume()
    assert client.get(PATH, params=PARAMS).json()['minute_dates'] == market.dates[-20:]
    hits.clear()
    monkeypatch.setattr(market, 'actions', lambda *a, **kw: pytest.fail('unrelated action'))
    for days_ago, clock, count, series in [(1, '09:30', 1, 'intraday'), (1, '09:45', 16, 'intraday'),
                                          (2, '12:50', 121, 'intraday'), (5, None, 241, 'intraday'),
                                          (7, '09:45', 3, 'm5'), (20, '09:30', 0, 'm5')]:
        day = market.dates[-days_ago]
        value = read(client, day, clock)
        assert value['origin'] == 'archive' and value['series'] == series
        assert value['date'] == day and len(value['points']) == count
        assert not value['can_lookup']
        assert not any(k in value for k in ('daily', 'volume_delta', 'amount_delta', 'sessions', 'close'))
        assert not clock or all(r['time'] <= clock for r in value['points'])
        assert request(client, market, day).json()['cache_hit']
    assert read(client, market.dates[-21])['origin'] == 'missing'
    assert not hits and not tasks.claim_next('worker')


def test_selected_day_read_does_not_repeat_status_check_per_calendar_date(user, monkeypatch):
    market, client, hits = user
    before = market.status
    monkeypatch.setattr(market, 'status', lambda: hits.append(1) or before())
    assert read(client)['origin'] == 'missing' and len(hits) < 20


def test_history_is_one_stock_one_day_worker_only_expires_and_manual_cleanup_keeps_archive(user, monkeypatch):
    market, client, hits = user
    day = market.dates[-40]
    clock = [cache.now_ms()]
    monkeypatch.setattr(cache, 'now_ms', lambda: clock[0])
    assert not read(client, day)['points'] and not hits
    def one(s, dates, count, *, guard, single):
        guard()
        assert single and dates == [day] and count == 1968
        hits.append((s, day))
        return example(dates, count=count, single=single)

    monkeypatch.setattr(stock_extended, 'collect', one)
    first = request(client, market, day).json()
    assert request(client, market, day).json()['job_id'] == first['job_id']
    assert not hits and read(client, day)['task']['status'] == 'queued'
    assert run()['status'] == 'succeeded'
    value = read(client, day, '09:46')
    assert value['origin'] == 'history' and value['source'] == '新浪财经'
    assert value['through'] == '09:45' and len(value['points']) == 3 and value['resolution'] == 5
    assert read(client, day)['points'][-1]['time'] == '15:00'
    assert request(client, market, day).json()['cache_hit']
    assert hits == [(SYMBOL, day)]
    assert not client.get(PATH, params={**PARAMS, 'date': day}).json()['m5']['available']
    wrong = market.dates[-51]
    assert not read(client, wrong)['points']
    market.stock[day]['close'] = 10.1
    assert read(client, day)['origin'] == 'missing'
    market.stock[day]['close'] = 10
    clock[0] += 15 * 24 * cache.HOUR
    assert not read(client, day)['points'] and read(client, day)['can_lookup']
    assert client.get(STORAGE).json()['history']['expired'] == 1
    clock[0] -= 15 * 24 * cache.HOUR
    assert create(client, 'minutes').status_code == 200
    consume()
    stored = client.get(STORAGE).json()
    assert stored['history']['count'] == 1 and stored['tape']['count'] == 3
    assert stored['receipts']['jobs'] == 1 and stored['receipts']['events'] >= 3
    assert stored['history']['bytes'] > 0 and stored['history']['ttl_hours'] == 360
    assert stored['live']['max_bytes'] == 8 * 1024**2
    clear = client.post(STORAGE, json={'checked_at_ms': stored['checked_at_ms']})
    assert clear.status_code == 200 and read(client, day)['points']
    clock[0] += 1
    proof = cache.store('live', SYMBOL, NEXT, {'real': 'new'})
    assert run(session.CLEAR)['status'] == 'succeeded'
    assert not read(client, day)['points'] and cache.read('live', SYMBOL, NEXT, proof)
    current = client.get(STORAGE).json()
    assert current['tape'] == stored['tape'] and current['history']['count'] == 0
    assert current['receipts']['jobs'] == 2 and current['receipts']['events'] > stored['receipts']['events']
    assert read(client)['origin'] == 'archive'


def test_unreliable_long_range_disabled_for_new_jobs_but_legacy_proof_is_reverified(user, monkeypatch):
    market, client, hits = user
    day = market.dates[-41]
    value = read(client, day)
    assert not value['can_lookup'] and not value['points']
    assert request(client, market, day).status_code == 422
    assert not hits and not tasks.claim_next('worker')
    old = session._plan(market, SYMBOL, day, policy=None)
    assert old['sources'] == [baostock_public.SOURCE] and 'policy' not in old
    monkeypatch.setattr(baostock_public, 'single_day', lambda d, s: hits.append((s, d)) or five(d))
    tasks.create_task('source_check', old, target_date=day)
    assert run()['status'] == 'succeeded'
    saved = read(client, day)
    assert saved['origin'] == 'history' and saved['source'] == 'BaoStock'
    assert not saved['can_lookup'] and hits == [(SYMBOL, day)]
    market.stock[day]['high'] += 0.01
    rejected = read(client, day)
    assert not rejected['points'] and not rejected['can_lookup']
    assert request(client, market, day).status_code == 422
    assert not tasks.claim_next('worker')


def test_single_day_window_is_never_reused_as_a_bulk_chart_request(user, monkeypatch):
    market, client, hits = user
    day = market.dates[-21]
    with pytest.raises(ValueError):
        example([day], count=1968)
    with pytest.raises(ValueError):
        example([day], count=2016, single=True)
    with pytest.raises(ValueError):
        example([day, DAY], count=1968, single=True)
    monkeypatch.setattr(stock_extended, 'collect', lambda *a, **kw: example([day], count=1968, single=True))
    assert request(client, market, day).status_code == 200
    assert run()['status'] == 'partial'
    assert not read(client, day)['points']
    assert not client.get(STORAGE).json()['history']['count']


@pytest.mark.parametrize('open_tail', [False, True])
def test_recent_history_filters_rolling_dates_before_storing(user, monkeypatch, open_tail):
    market, client, hits = user
    day = market.dates[-3]

    def rolling(symbol, anchor, field, *, window, guard):
        guard()
        assert symbol == SYMBOL and anchor == day and field == 'intraday'
        hits.append(window)
        if not open_tail:
            return trends(market.dates[-4:])
        body = trends([*market.dates[-3:], NEXT])
        body['data']['trends'] = body['data']['trends'][:3 * 241 + 13]
        return body

    monkeypatch.setattr(source, 'collect', rolling)
    request(client, market, day)
    assert run()['status'] == 'succeeded'
    assert hits == [[day, day, 4]]
    assert len(read(client, day, '09:45')['points']) == 16
    assert read(client, day)['resolution'] == 1
    path, = cache._directory('history').glob('*.gz')
    content = gzip.decompress(path.read_bytes())
    assert day.encode() in content and DAY.encode() not in content and NEXT.encode() not in content
    assert b'rolling_source' in content
    assert not read(client, DAY)['points']
    path.write_bytes(b'damaged')
    assert not read(client, day)['points'] and read(client, day)['can_lookup']


def test_unexpired_session_reused_across_new_closes_only_if_it_still_reconciles(user, monkeypatch):
    market, client, hits = user
    day = market.dates[-5]
    monkeypatch.setattr(source, 'collect', lambda *a, **kw: hits.append(day) or trends([day]))
    request(client, market, day)
    assert run()['status'] == 'succeeded'
    assert len(read(client, day, '09:35')['points']) == 6
    market.dates.append(NEXT)
    market.stock[NEXT] = {**market.stock[DAY], 'date': NEXT}
    market.snapshot = 'next-close'
    status = market.status
    monkeypatch.setattr(market, 'status', lambda: {**status(), 'data_end': NEXT})
    seed_head(market.snapshot)
    updated = read(client, day, '09:35')
    assert updated['snapshot_id'] == 'next-close' and len(updated['points']) == 6
    assert request(client, market, day).json()['cache_hit'] and hits == [day]
    market.stock[day]['high'] += 0.02
    assert read(client, day)['origin'] == 'missing'
    assert not tasks.claim_next('worker')


@pytest.mark.parametrize('case', ['short', 'tampered', 'wrong_date', 'cancel', 'bad_price', 'fallback'])
def test_history_fails_closed_or_uses_valid_distinct_five_minute_series(user, monkeypatch, case):
    market, client, hits = user
    day = market.dates[-2]

    def rolling(s, d, field, *, window, guard):
        hits.append(field)
        if case == 'cancel':
            tasks.change_task(job, 'cancel')
        value = trends([day])
        if case == 'short':
            value['data']['trends'].pop()
        elif case == 'tampered':
            value['data']['code'] = '600519'
        elif case in ('wrong_date', 'fallback'):
            return trends([DAY])
        elif case == 'bad_price':
            market.stock[day]['high'] = 11.05
        return value

    monkeypatch.setattr(source, 'collect', rolling)
    if case == 'fallback':
        monkeypatch.setattr(stock_extended, 'collect', lambda *a, **kw: example([day], count=144, single=True))
    job = request(client, market, day).json()['job_id']
    if case == 'cancel':
        with pytest.raises(tasks.TaskCancelled):
            run()
    elif case == 'fallback':
        assert run()['status'] == 'succeeded'
        result = read(client, day)
        assert result['source'] == '新浪财经' and result['resolution'] == 5 and len(result['points']) == 48
        return
    else:
        assert run()['status'] == 'partial'
    assert not read(client, day)['points']
    assert not client.get(STORAGE).json()['history']['count']


def test_intraday_selection_clamps_alarm_and_never_uses_last_close_as_today(intraday):
    market, client, hits, clock = intraday
    before = read(client, None)
    assert before['origin'] == 'live' and before['date'] == NEXT and not hits
    assert read(client, NEXT, '09:35')['can_request']
    live_request(client, market)
    assert run_live()['status'] == 'succeeded'
    fixed = read(client, NEXT, '09:35')
    assert fixed['through'] == '09:35' and len(fixed['points']) == 6
    assert not fixed['can_request'] and 'lag' not in fixed and 'fetched_at' not in fixed
    assert read(client, None)['through'] == '09:37'
    assert not read(client)['points'] and hits == ['calendar', 'trend']
    clock[0] += timedelta(hours=7)
    assert read(client, NEXT)['date'] == NEXT and not read(client, NEXT)['can_request']
    clock[0] += timedelta(days=1)
    assert read(client, None)['date'] == DAY and not read(client, None)['points']
    assert client.get(URL, params={**PARAMS, 'date': NEXT}).status_code == 422


@pytest.mark.parametrize('bad', ['9:30', '12:61', '09:45:00', '', '../..', '24:00', ' 09:45'])
def test_strict_date_slot_and_frozen_request(user, bad):
    market, client, hits = user
    assert client.get(URL, params={**PARAMS, 'through': bad}).status_code == 422
    assert client.get(URL, params={'instrument_id': SYMBOL, 'through': '09:30'}).status_code == 422
    assert request(client, market, snapshot_id='different').status_code == 409
    assert request(client, market, days=20).status_code == 422
    assert request(client, market, instrument_id='000001.SH').status_code == 422
    assert client.post(STORAGE, json={'path': 'all'}).status_code == 422
    assert client.post(STORAGE, json={'checked_at_ms': 42}).status_code == 409
    assert not hits


def test_idle_cache_purge_boundaries_identity_versions_bytes_and_links(user, monkeypatch):
    market, client, hits = user
    clock = [cache.now_ms()]
    monkeypatch.setattr(cache, 'now_ms', lambda: clock[0])
    proofs = []
    for n in range(6):
        clock[0] += 1
        proofs.append(cache.store('live', SYMBOL, DAY, {'n': n}))
    assert cache.usage()['live']['count'] == 2
    for n, proof in enumerate(proofs):
        if n < 4:
            with pytest.raises(FileNotFoundError):
                cache.read('live', SYMBOL, DAY, proof)
        else:
            assert cache.read('live', SYMBOL, DAY, proof) == {'n': n}
    with pytest.raises(FileNotFoundError):
        cache.read('live', '600519.SH', DAY, proofs[-1])
    root = cache._directory('live')
    (root / 'manual.gz').write_bytes(b'unmanaged')
    archive = published_dir() / 'keep.json'
    archive.write_bytes(b'do not delete')
    link = root / (str(clock[0]) + '-' + 'c' * 64 + '-' + 'd' * 64 + '.gz')
    link.symlink_to(archive)
    clock[0] += 48 * cache.HOUR
    assert not cache.idle_cleanup(datetime(2026, 10, 20, 9, 45)) and cache.usage()['live']['count'] == 2
    assert not cache.idle_cleanup(datetime(2026, 10, 20, 17, 5)) and cache.usage()['live']['count'] == 0
    assert archive.read_bytes() == b'do not delete' and link.is_symlink()
    assert (root / 'manual.gz').exists()
    monkeypatch.setitem(cache.LIMITS, 'history', (1024**2, 2, 24 * cache.HOUR, 1))
    for d in market.dates[-3:]:
        clock[0] += 1
        cache.store('history', SYMBOL, d, {'d': d})
    assert cache.usage()['history']['count'] == 2
    item_bytes = cache.usage()['history']['allocated'] // 2
    monkeypatch.setitem(cache.LIMITS, 'history', (item_bytes, 10, 24 * cache.HOUR, 1))
    cache.trim('history')
    assert cache.usage()['history']['count'] == 1
    path, = cache._directory('history').glob('*.gz')
    path.write_bytes(gzip.compress(b'A' * (cache.MIB + 1)))
    with pytest.raises(ValueError):
        cache.read('history', SYMBOL, DAY,
                   {'sha256': digest({'d': DAY}), 'cache': cache.FORMAT, 'stored_ms': clock[0]})
