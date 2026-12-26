"""Synthetic local quotes through the existing isolated worker, never the network."""
import json
from datetime import timedelta

from fastapi import HTTPException
import pytest

from app import core
from app.routers import platform
from app.services import stock_samples as view, intraday_monitor_storage as storage
from test_core_observation_manual import manual_env, add_stock, settings, sample, A_STOCK, B_STOCK
from test_intraday_monitor import monitored, enable, run_slot, set_clock, count
from test_workspace import ws


@pytest.fixture
def env(manual_env, monkeypatch):
    e = manual_env
    monkeypatch.setattr(view, 'now_china', lambda: e.clock[0])
    monkeypatch.setattr(platform.market_service, 'context', lambda: (e.market, None, None))
    e.client.app.include_router(platform.router)
    return e


def get(e, symbol=A_STOCK, **params):
    result = e.client.get('/api/v1/market/stock-tape/samples', params={'instrument_ids': symbol, **params})
    assert result.status_code == 200 and result.headers['cache-control'] == 'no-store', result.text
    return result.json()


def test_shared_visible_page_and_replay_do_not_create_jobs_or_mix_lanes(env, monkeypatch):
    add_stock(env, A_STOCK, [], 0)
    settings(env, 0, sampling_enabled=True, interval_minutes=1, include_hot=False)
    enable(env)
    env.source.price = 16  # fixture uses this for cumulative turnover
    sample(env, '09:30:05', monkeypatch, {A_STOCK: 16})
    run_slot(env, '09:30:10', 16.2)
    sample(env, '09:31:03', monkeypatch, {A_STOCK: 17})
    sample(env, '09:33:02', monkeypatch, {A_STOCK: 18})
    before = (count('job'), len(env.source.calls))
    data = get(env, A_STOCK + ',' + B_STOCK)
    assert data['date'] == env.day and not data['issues'] and data['refresh_ms'] == 20000
    a, b = data['items']
    assert a['instrument_id'] == A_STOCK and b == {'instrument_id': B_STOCK, 'monitor': [], 'core': []}
    assert [(p['interval'], p['price'], p['connected']) for p in a['core']] == [
        (1, 16, False), (1, 17, True), (1, 18, False)]
    assert [(p['interval'], p['price']) for p in a['monitor']] == [(10, 16.2)]
    at = a['monitor'][0]['received_at_ms']
    def replay(until):
        result = get(env, date=env.day, through='09:30', detail=True, until_ms=until)
        assert result['until_ms'] == until and result['refresh_ms'] is None
        return result['items'][0]
    assert not replay(at - 1)['monitor']
    first = replay(at)
    for lane in ('monitor', 'core'):
        point, = first[lane]
        assert {key: point[key] for key in a[lane][0]} == a[lane][0]
        assert not point.get('completed_at_ms') or point['completed_at_ms'] <= at
    assert all(not v for k, v in get(env, date=env.day, through='09:30')['items'][0].items() if k != 'instrument_id')
    assert before == (count('job'), len(env.source.calls))


def test_batch_clock_never_discloses_completion_after_trigger():
    p = {'received_at_ms': 10200}
    batch = {'created_at_ms': 9900, 'started_at_ms': 10000, 'completed_at_ms': 40100}
    assert view._timed(p, batch, 10200)['completed_at_ms'] is None
    assert view._timed(p, batch, 40100)['completed_at_ms'] == 40100
    assert view._timed(p, {**batch, 'started_at_ms': 10201}, 40100) == p


def test_monitor_rechecks_files_and_plans_on_hits(env):
    enable(env)
    run_slot(env, '09:30:04', 16)
    run_slot(env, '09:40:05', 17)
    run_slot(env, '09:50:08', 18)
    rows = get(env)['items'][0]['monitor']
    assert [p['price'] for p in rows] == [17, 18] and rows[1]['connected']
    full = get(env, detail=True)
    assert [p['price'] for p in full['items'][0]['monitor']] == [16, 17, 18]
    with core.connect() as c:
        manifest, = c.execute("SELECT manifest_json FROM intraday_monitor_batch WHERE slot_key='09:40'").fetchone()
    path = storage.checked_path(json.loads(manifest)['quote_file'])
    body = path.read_bytes()
    path.write_bytes(body[:-1] + bytes([body[-1] ^ 1]))
    broken = get(env, detail=True)
    assert broken['issues'] == ['monitor']
    assert [(p['price'], p['connected']) for p in broken['items'][0]['monitor']] == [(16, False), (18, False)]
    path.write_bytes(body)
    assert get(env, detail=True)['items'] == full['items']
    with core.connect() as c:
        c.execute("""UPDATE job SET parameters_hash=? WHERE job_id IN
            (SELECT job_id FROM intraday_monitor_batch WHERE slot_key='09:40')""", ('b' * 64,))
    assert get(env, detail=True) == broken
    path.unlink()
    assert get(env, detail=True) == broken


def test_core_five_minute_evidence_calendar_and_generation(env, monkeypatch):
    add_stock(env, A_STOCK, [], 0)
    settings(env, 0, sampling_enabled=True)
    for t in ['09:30', '09:35', '11:25', '13:00', '13:05', '13:10', '13:15']:
        sample(env, t + ':03', monkeypatch, {A_STOCK: 16})
    assert len(get(env)['items'][0]['core']) == 6
    data = get(env, detail=True)
    rows = data['items'][0]['core']
    assert len(rows) == 7 and {p['interval'] for p in rows} == {5}
    assert not rows[3]['connected']
    original_load = view._load

    def corrupt(*args):
        batches, samples, monitor = original_load(*args)
        key = next(b['batch_id'] for b in batches if b['slot_key'] == '09:35')
        samples = [dict(s) for s in samples]
        for s in samples:
            if s['batch_id'] == key:
                s['quote_json'] = json.dumps({**json.loads(s['quote_json']), 'latest_price': 25})
        return batches, samples, monitor

    with monkeypatch.context() as m:
        m.setattr(view, '_load', corrupt)
        assert '09:35' not in [p['slot'] for p in get(env, detail=True)['items'][0]['core']]
    set_clock(env, '15:03:00')
    assert not get(env)['refresh_ms']
    original = env.market.status()
    monkeypatch.setattr(env.market, 'status', lambda: {**original, 'snapshot_id': 'new'})
    assert not get(env)['items'][0]['core']
    monkeypatch.setattr(env.market, 'status', lambda: {**original, 'snapshot_id': 'new', 'data_end': env.day})
    assert len(get(env, date=env.day, detail=True)['items'][0]['core']) == 7
    status = iter([original, {**original, 'snapshot_id': 'changed'}])
    monkeypatch.setattr(env.market, 'status', lambda: next(status))
    with pytest.raises(HTTPException, match='主行情已切换'):
        view.read(env.market, A_STOCK)


def test_reject_mixed_requests_and_hosted(env, monkeypatch):
    for ids in ['', '600001', '000002.xx', A_STOCK + ',' + A_STOCK, ','.join(f'{n:06d}.SZ' for n in range(21))]:
        with pytest.raises(ValueError):
            view.read(env.market, ids)
    with pytest.raises(ValueError):
        view.read(env.market, A_STOCK + ',' + B_STOCK, detail=True)
    future = (env.clock[0] + timedelta(days=1)).date().isoformat()
    for params in [{'day': future}, {'through': '09:35'}, {'day': env.day, 'through': '25:05'},
                   {'until': 0}, {'day': env.day, 'through': '09:30', 'until': view._at(env.day, '09:31')}]:
        with pytest.raises(ValueError):
            view.read(env.market, A_STOCK, **params)
    monkeypatch.setattr(view, 'hosted_site', lambda: True)
    with pytest.raises(HTTPException) as error:
        view.read(env.market, A_STOCK)
    assert error.value.status_code == 403
