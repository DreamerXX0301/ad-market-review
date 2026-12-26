"""Offline checks for optional chart notices, with the real API/worker/cache boundaries."""

from datetime import datetime
import json
from urllib.parse import parse_qs
from zoneinfo import ZoneInfo

import httpx
import pytest

from app import worker
from app.adapters import stock_notices as source
from app.adapters.providers import ProviderError
from app.core import connect
from app.services import (stock_notices as recent, stock_prepare as prep, stock_session,
                          stock_view_cache as cache, task_service as tasks)
from test_platform import isolated as isolated
from test_stock_tape import DAY, SYMBOL, PATH, PARAMS, local as local, consume, create
from test_stock_session import run

URL = PATH + '/recent-notices'
SETTINGS = {'on_open': True, 'after_close': False}
STAMP = int(datetime.fromisoformat(DAY).replace(tzinfo=ZoneInfo('Asia/Shanghai')).timestamp() * 1000)


def raw(**overrides):
    return {'announcementId': '4321', 'secCode': SYMBOL[:6], 'orgId': 'gssz02', 'announcementTime': STAMP,
            'announcementTitle': '<em>公司</em>股票交易异常波动公告', **overrides}


@pytest.fixture
def desk(local, monkeypatch):
    market, client, hits = local
    monkeypatch.setattr(recent, 'get_market', lambda: market)
    monkeypatch.setattr(stock_session, 'get_market', lambda: market)
    monkeypatch.setattr(source, '_directory', None)
    seen, body = [], {'totalAnnouncement': 1, 'announcements': [raw()]}
    fetch = source.collect

    def reply(request):
        assert request.url.host == 'www.cninfo.com.cn'
        seen.append(request.url.path)
        if request.url.path == source.IDENTITIES:
            return httpx.Response(200, json={'stockList': [{'code': SYMBOL[:6], 'orgId': 'gssz02'}]})
        assert request.method == 'POST'
        query = parse_qs(request.content.decode())
        assert query['stock'] == ['000818,gssz02']
        assert query['seDate'] == ['2026-09-21~2026-10-20']
        assert (query['pageNum'], query['pageSize']) == (['1'], ['30'])
        return httpx.Response(200, json=body)

    def capture(symbol, day, *, guard):
        return fetch(symbol, day, guard=guard, transport=httpx.MockTransport(reply))

    monkeypatch.setattr(source, 'collect', capture)
    prep.save(SETTINGS)
    return market, client, seen, body, hits


def request(market, client, **changes):
    return client.post(URL, json={**PARAMS, 'trigger': 'open', 'snapshot_id': market.snapshot, **changes})


def read(client):
    response = client.get(URL, params=PARAMS)
    assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
    return response.json()


def test_latest_open_is_deduplicated_and_only_the_worker_fetches_one_page(desk):
    market, client, seen, _, hits = desk
    view = client.get(PATH, params=PARAMS).json()
    assert not view['notices']['available']
    assert view['recent_notices']['can_auto']
    assert not read(client)['available'] and not seen
    first = request(market, client).json()
    assert first['task']['status'] == 'queued'
    assert request(market, client).json()['task'] == first['task'] and not seen
    assert run(recent.OPERATION)['status'] == 'succeeded'
    item = read(client)
    assert item['complete'] and item['available'] and not item['can_auto']
    assert item['items'][0]['title'] == '公司股票交易异常波动公告'
    assert 'stockCode=000818' in item['items'][0]['url']
    assert item['start'] == '2026-09-21' and item['end'] == DAY
    assert 'raw_pages' not in item and item['declared'] == 1
    assert request(market, client).json() == item
    assert client.get(PATH, params=PARAMS).json()['recent_notices'] == item
    assert len(seen) == 2 and not hits
    usage = cache.usage()
    assert usage['notices']['count'] == 1 and usage['receipts']['jobs'] == 1
    assert usage['tape']['count'] == 0 and usage['notices']['allocated'] < 8192
    assert usage['notices']['ttl_hours'] == 168
    assert not tasks.claim_next('empty')


def test_window_open_switch_legacy_approval_and_unique_request_boundaries(desk, monkeypatch):
    market, client, seen, _, _ = desk
    assert client.get(URL, params={**PARAMS, 'date': market.dates[-2]}).status_code == 409
    assert 'recent_notices' not in client.get(PATH, params={**PARAMS, 'date': market.dates[-2]}).json()
    assert request(market, client, snapshot_id='old').status_code == 409
    assert request(market, client, trigger='manual').status_code == 422
    assert request(market, client, max_pages=9).status_code == 422
    prep.save({**SETTINGS, 'recent_notices': False})
    prep.save(SETTINGS)
    assert not read(client)['can_auto'] and request(market, client).status_code == 403
    prep.save({**SETTINGS, 'recent_notices': True, 'on_open': False})
    assert not read(client)['can_auto'] and request(market, client).status_code == 403
    with connect() as db:
        db.execute('UPDATE platform_setting SET value_json=? WHERE key=?', (json.dumps(SETTINGS), prep.OPTIONS))
    assert read(client)['can_auto']
    assert request(market, client).json()['task']['status'] == 'queued'
    assert run(recent.OPERATION)['status'] == 'succeeded' and len(seen) == 2
    monkeypatch.setenv('SHIXU_HOSTED', '1')
    assert client.get(URL, params=PARAMS).status_code == 403
    assert request(market, client).status_code == 403
    assert 'recent_notices' not in client.get(PATH, params=PARAMS).json()


@pytest.mark.parametrize('switch', ['on_open','recent_notices'])
def test_worker_rechecks_both_switches_even_after_reenable(desk, switch):
    market, client, seen, _, _ = desk
    identifier = request(market, client).json()['task']['job_id']
    assert client.post('/api/v1/tasks/' + identifier + '/pause').status_code == 409
    prep.save({**SETTINGS, switch: False})
    prep.save({**SETTINGS, 'recent_notices': True})
    job = tasks.claim_next('only-stock')
    with pytest.raises(ValueError, match='授权'):
        worker.dispatch(job)
    assert not seen


def test_chart_and_notice_jobs_can_queue_together_only_for_the_same_automatic_open(desk):
    market, client, seen, _, _ = desk
    chart = create(client, 'chart', trigger='open', snapshot_id=market.snapshot)
    assert chart.status_code == 200
    queued = request(market, client).json()
    assert queued['task']['status'] == 'queued' and not seen
    assert request(market, client).json()['task'] == queued['task']
    consume()
    assert run(recent.OPERATION)['status'] == 'succeeded' and len(seen) == 2
    assert not tasks.claim_next('empty')


def test_manual_minutes_are_not_an_automatic_open(desk):
    market, client, seen, _, _ = desk
    assert create(client, 'minutes').status_code == 200
    assert request(market, client).json()['reason'] == recent.BUSY
    assert not seen


@pytest.mark.parametrize('bad', ['expiry', 'corrupt'])
def test_next_day_preview_is_dated_bounded_and_never_suppresses_refresh(desk, monkeypatch, bad):
    market, client, seen, page, _ = desk
    page.update(totalAnnouncement=2, announcements=[
        raw(), raw(announcementId='9876', announcementTime=STAMP - 29 * 86400000)])
    request(market,client)
    run(recent.OPERATION)
    with connect() as db:
        current = recent.chart_preview(db, SYMBOL, DAY, market.snapshot)
        assert len(current['items']) == 2 and 'previous' not in current
        later = recent.chart_preview(db, SYMBOL, '2026-10-21', 'new')
        assert later['can_auto'] and not later['available'] and not later['items']
        saved = later['previous']
        assert saved['as_of'] == DAY and saved['snapshot_id'] == market.snapshot
        assert [row['announcement_id'] for row in saved['items']] == ['4321']
        assert 'previous' not in recent.chart_preview(db, '000001.SZ', '2026-10-21', 'new')
        assert 'previous' not in recent.chart_preview(db, SYMBOL, '2026-09-01', 'old')
        assert 'previous' not in recent.chart_preview(db, SYMBOL, '2026-11-19', 'later')
        if bad == 'expiry':
            monkeypatch.setattr(cache, 'now_ms', lambda: current['expires_ms'])
        else:
            next(cache._directory('notices').glob('*.gz')).write_bytes(b'broken')
        assert 'previous' not in recent.chart_preview(db, SYMBOL, '2026-10-21', 'new')
    assert len(seen) == 2 and not tasks.claim_next('empty')


def test_skip_busy_or_preexisting_manual_archive_and_keep_it_after_clear(desk):
    market, client, seen, _, hits = desk
    create(client, 'notices')
    assert request(market, client).json()['reason'] == recent.BUSY
    consume()
    assert not request(market, client).json()['can_auto']
    tape = client.get(PATH, params=PARAMS).json()
    assert 'recent_notices' not in tape and tape['notices']['available']
    assert not seen and hits == ['notices']


def test_partial_page_and_bad_rows_are_never_treated_as_complete(desk):
    market, client, _, page, _ = desk
    page.update(totalAnnouncement=45, announcements=[raw(), raw(secCode='000001', announcementId='1111')])
    request(market, client)
    assert run(recent.OPERATION)['status']=='partial'
    view = read(client)
    assert view['available'] and not view['complete'] and view['declared']==45
    assert [item['announcement_id'] for item in view['items']] == ['4321']
    with connect() as db:
        assert not recent._cooldown(db)


@pytest.mark.parametrize('bad', [
    {'announcementId':'invalid'}, {'secCode':'000001'}, {'orgId':'unknown'},
    {'announcementTime':STAMP+86_400_000}, {'announcementTitle':''},
])
def test_broken_foreign_or_future_source_isolated_without_blocking_other_stocks(desk,bad):
    market, client, seen, page, _ = desk
    page['announcements'] = [raw(**bad)]
    request(market, client)
    assert run(recent.OPERATION)['status']=='partial'
    assert read(client)['reason'] == recent.UNVERIFIED
    assert not request(market,client).json()['available'] and len(seen)==2
    with connect() as db:
        assert not recent._cooldown(db)
    assert cache.usage()['notices']['count']==0


def test_provider_limit_defers_another_stock_but_does_not_create_its_job(desk, monkeypatch):
    market, client, _, _, _ = desk
    def refused(*args, **kwargs):
        raise ProviderError('拒绝访问', 429)
    monkeypatch.setattr(source, 'collect', refused)
    request(market, client)
    assert run(recent.OPERATION)['status'] == 'partial'
    assert read(client)['reason'] == recent.UNAVAILABLE
    with connect() as db:
        assert 0 < recent._cooldown(db) <= 900_000
    monkeypatch.setattr(market, 'instrument', lambda key: {'kind': 'stock', 'instrument_id': key})
    pending = request(market, client, instrument_id='002580.SZ').json()
    assert not pending['task'] and not pending['available'] and not pending['can_auto']
    assert 0 < pending['retry_after_ms'] <= 900_000
    assert not tasks.claim_next('extra')


def test_verified_empty_is_not_a_network_error(desk):
    market, client, _, page, _ = desk
    page.update(totalAnnouncement=0, announcements=[])
    request(market,client)
    assert run(recent.OPERATION)['status']=='succeeded'
    view=read(client)
    assert view['complete'] and view['available'] and not view['items']


def test_no_automatic_request_during_suspension(desk):
    market, client, seen, _, _ = desk
    del market.stock[DAY]
    assert 'recent_notices' not in client.get(PATH, params=PARAMS).json()
    assert request(market,client).status_code == 422
    assert not seen


@pytest.mark.parametrize('cause', ['expiry','corrupt','clear'])
def test_temporary_expiry_integrity_and_frozen_clear_scope(desk, monkeypatch,cause):
    market, client, _, _, _ = desk
    request(market,client)
    run(recent.OPERATION)
    view=read(client)
    create(client,'notices')
    consume()
    if cause=='expiry':
        monkeypatch.setattr(cache,'now_ms',lambda:view['expires_ms'])
    elif cause=='corrupt':
        next(cache._directory('notices').glob('*.gz')).write_bytes(b'broken')
    else:
        for both in (False,True):
            usage=cache.usage()
            result=client.post(PATH+'/cache',json={'checked_at_ms':usage['checked_at_ms'],**({'include_notices':True} if both else {})})
            assert result.status_code==200
            assert run(stock_session.CLEAR)['status']=='succeeded'
            assert cache.usage()['notices']['count']==int(not both)
    assert not read(client)['available'] and not read(client)['can_auto']
    assert client.get(PATH,params=PARAMS).json()['notices']['complete']
    assert cache.usage()['tape']['count']==1


@pytest.mark.parametrize('failure', ['ambiguous','refused','timeout','valid'])
def test_public_identifier_cache_is_bounded_and_recent_requests_never_retry(monkeypatch,failure):
    monkeypatch.setattr(source,'_directory',None)
    calls=[]
    def reply(req):
        calls.append(req.url.path)
        if req.url.path==source.IDENTITIES:
            rows=[{'code':SYMBOL[:6],'orgId':'gssz02'}]
            if failure=='ambiguous':
                rows.append({**rows[0],'orgId':'gssz11'})
            return httpx.Response(200,json={'stockList':rows})
        if failure=='refused':
            return httpx.Response(429)
        if failure=='timeout':
            raise httpx.ReadTimeout('timeout')
        return httpx.Response(200,json={'totalAnnouncement':1,'announcements':[raw()]})
    def collect():
        return source.collect(SYMBOL,DAY,guard=lambda:None,transport=httpx.MockTransport(reply))
    if failure=='valid':
        for _ in range(2):
            assert collect()['coverage']['complete']
        assert len(calls)==3
    else:
        with pytest.raises(ProviderError):
            collect()
        assert len(calls)==(1 if failure=='ambiguous' else 2)


def test_zero_cninfo_page_accepts_explicit_null_and_preserves_source_evidence(desk):
    market, client, seen, page, _ = desk
    page.update(totalAnnouncement=0, totalRecordNum=0, hasMore=False, totalpages=0,
                announcements=None, classifiedAnnouncements=None)
    request(market, client)
    assert run(recent.OPERATION)['status'] == 'succeeded'
    view = read(client)
    assert view['available'] and view['complete'] and not view['items'] and view['declared'] == 0
    with connect() as db:
        assert not recent._cooldown(db)
        proof = json.loads(db.execute('SELECT details_json FROM job_event WHERE stage=?',
                                      (recent.VERSION,)).fetchone()[0])
    body = cache.read('notices', SYMBOL, recent.VERSION, proof)
    assert len(seen) == 2 and body['raw_pages'] == [page]
    assert body['raw_pages'][0]['announcements'] is None
    body['raw_pages'][0]['totalRecordNum'] = 2
    with pytest.raises(ValueError):
        recent._checked(body, SYMBOL, DAY)


@pytest.mark.parametrize('bad', [
    {'totalRecordNum': 3}, {'totalRecordNum': False}, {'totalAnnouncement': True},
    {'totalAnnouncement': 1}, {'hasMore': True}, {'hasMore': 0}, {'totalpages': 1},
    {'announcements': 'null'}, {'success': False}, {'error': 'fixture'}, {'code': 429},
    {'totalAnnouncement': 0, 'announcements': [raw()]}, {'classifiedAnnouncements': [raw()]},
    'announcements', 'totalAnnouncement', 'totalRecordNum', 'hasMore',
])
def test_null_announcement_list_requires_independent_empty_evidence(desk, bad):
    market, client, _, page, _ = desk
    page.update(totalAnnouncement=0, totalRecordNum=0, announcements=None, hasMore=False, totalpages=0)
    if isinstance(bad, str):
        page.pop(bad)
    else:
        page.update(bad)
    request(market, client)
    assert run(recent.OPERATION)['status'] == 'partial'
    assert not read(client)['available'] and cache.usage()['notices']['count'] == 0
