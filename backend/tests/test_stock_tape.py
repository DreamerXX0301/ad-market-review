"""The only synthetic minute/cost inputs live here, outside the product."""
from __future__ import annotations

import json

from fastapi.testclient import TestClient
import httpx
import pandas as pd
import pytest

from app import main, worker
from app.adapters import stock_recovery, stock_tape as provider
from app.adapters.providers import ProviderError
from app.analytics.stock_tape import minute_window, rate_window, slots
from app.core import atomic_json, connect, hash_file, publish_snapshot, published_dir
from app.services import market_service, stock_tape as tape, task_service as tasks
from test_platform import isolated

SYMBOL = '000818.SZ'
DAY = '2026-10-20'
PATH = '/api/v1/market/stock-tape'
PARAMS = {'instrument_id': SYMBOL, 'date': DAY}


class Market:
    def __init__(self):
        self.dates = pd.bdate_range(end=DAY, periods=422).strftime('%Y-%m-%d').tolist()
        self.stock = {d: dict(date=d, open=10, close=10, high=11, low=9, amount=240000,
                              volume=24000, price_basis='none', corporate_action=False,
                              corporate_action_coverage_known=True, instrument_id=SYMBOL) for d in self.dates}
        self.events = []
        self.snapshot = 'market-fixture'

    def status(self):
        return dict(snapshot_id=self.snapshot, ready=True, data_begin=self.dates[0], data_end=DAY)

    def instrument(self, symbol):
        return {'kind': 'stock' if symbol == SYMBOL else 'index', 'instrument_id': symbol}

    def calendar(self):
        return self.dates

    def bars(self, symbol, as_of):
        return [r for d, r in self.stock.items() if d <= as_of and symbol == SYMBOL]

    def actions(self, symbol, start, end):
        return self.events


def quotes(step, day=DAY):
    return {'rc': 0, 'data': {'code': SYMBOL[:6], 'market': 0, 'klines': [
        f'{day} {t},10,10,11,9,{step},{step*1000},0,0,0,0.01' for t in slots(step)]}}


def trends(days):
    points = []
    for d in days:
        points.append(f'{d} 09:30,0,10,10,10,0,0,10')
        points.extend(f'{d} {t},0,10,11,9,1,1000,10' for t in slots(1))
    return {'rc': 0, 'data': {'code': SYMBOL[:6], 'market': 0, 'trends': points, 'trendsTotal': len(points)}}


def rates(market):
    return {'rc': 0, 'data': {'code': SYMBOL[:6], 'market': 0, 'klines': [
        f'{d},10,10,11,9,240,240000,0,0,0,2.50' for d in market.dates[-420:]]}}


def seed_head(name):
    job = tasks.create_task('source_check', {'operation': 'test', 'fixture': name})
    path = published_dir() / (name + '.json')
    atomic_json(path, {'fixture': name})
    publish_snapshot(module='daily_raw', job_id=job['job_id'], start=DAY, end=DAY,
                     lineage={'market_snapshot_id': name}, price_basis='none',
                     artifacts=[dict(object_key=path.name, role='fixture', sha256=hash_file(path),
                                     byte_count=path.stat().st_size, row_count=1)])
    tasks.finish(job['job_id'])


@pytest.fixture
def local(isolated, monkeypatch):
    market = Market()
    monkeypatch.setattr(market_service, 'get_market', lambda: market)
    monkeypatch.setattr(tape, 'get_market', lambda: market)
    seed_head(market.snapshot)
    hits = []

    def collect(symbol, day, field, *, guard):
        guard()
        assert symbol == SYMBOL and day == DAY
        hits.append(field)
        if field in ('m1', 'm5'):
            if field == 'm1':
                return quotes(1)
            body = quotes(5)
            body['data']['klines'] = [line for d in market.dates[-20:]
                                      for line in quotes(5, d)['data']['klines']]
            return body
        if field == 'intraday':
            return trends(market.dates[-5:])
        if field == 'chips':
            return rates(market)
        spec = provider.request_spec(symbol, day, field)
        return {'items': [dict(title='测试公告', source='cninfo', official_document=True, announcement_id='123',
                               instrument_id=SYMBOL, published_date=DAY,
                               url='https://www.cninfo.com.cn/new/disclosure/detail?stockCode=000818'
                                   '&announcementId=123&announcementTime=' + DAY)],
                'coverage': dict(complete=True, requested_start=spec['start'], requested_end=day, accepted_count=1),
                'raw_pages': [{'announcementId': '123'}]}

    monkeypatch.setattr(provider, 'collect', collect)
    def fallback(*args, **kwargs):
        raise ProviderError('测试未提供补充行情')

    monkeypatch.setattr(tape.stock_extended, 'collect', fallback)
    monkeypatch.setattr(stock_recovery, 'collect', fallback)
    for name in ('sina', 'sohu', 'tencent'):
        monkeypatch.setattr(tape.free_turnover, name, fallback)
    return market, TestClient(main.app), hits


def create(client, scope='all', **changes):
    return client.post(PATH + '/jobs', json={**PARAMS, 'scope': scope, **changes})


def consume():
    job = tasks.claim_next('stock-worker', source_check_operation='stock_tape')
    assert job
    worker.dispatch(job)
    return tasks.task_view(job['job_id'])


@pytest.mark.parametrize('received,reported', [(977, 977), (977, 1205), (1205, 1205)])
def test_rolling_open_session_keeps_only_closed_lines_and_cannot_back_minute_detail(
        local, monkeypatch, received, reported):
    from app.analytics.stock_tape import minute_detail
    from app.core import digest

    market, client, hits = local
    new_day = '2026-10-21'
    whole = trends([*market.dates[-4:], new_day])
    whole['data']['trends'] = whole['data']['trends'][:received]
    whole['data']['trendsTotal'] = reported
    whole['data']['preClose'] = 'today-only-metadata'
    original = digest(whole)
    collect = provider.collect

    def rolling(symbol, day, field, *, guard):
        if field == 'intraday':
            hits.append(field)
            return whole
        return collect(symbol, day, field, guard=guard)

    monkeypatch.setattr(provider, 'collect', rolling)
    create(client, 'minutes')
    consume()
    line = tape.read(market, SYMBOL, DAY)['intraday']
    assert [s['date'] for s in line['sessions']] == market.dates[-4:]
    assert hits.count('intraday') == 1 and not line['complete']
    kept = tape._read_object(line['sessions'][-1]['sha256'])
    with connect() as db:
        records = tape.records(db, SYMBOL, DAY, market.dates, ('intraday',))[0]['intraday']
    assert records[0]['rolling_source'] == {'sha256': original, 'reported': reported, 'count': received}
    assert digest(whole) == original
    assert kept['data']['trendsTotal'] == len(kept['data']['trends']) == 964
    assert new_day not in json.dumps(kept) and 'today-only-metadata' not in json.dumps(kept)
    with pytest.raises(ValueError, match='末日'):
        minute_detail(kept, SYMBOL, DAY, market.stock[DAY])
    # Another quote on the open day changes the receipt, never the stored
    # content address of the four closed days.
    whole['data']['trends'][-1] = whole['data']['trends'][-1].replace(',1000,', ',1001,')
    again, receipt = tape.closed_trend_window(whole, SYMBOL, market.dates[-5], DAY, 5)
    assert digest(again) == digest(kept) == records[0]['sha256']
    assert receipt['rolling_source']['sha256'] != original


@pytest.mark.parametrize('invalid', ['gap', 'clock', 'split', 'total', 'other', 'date', 'late', 'mismatch'])
def test_rolling_capacity_rejects_anything_except_an_extra_open_date(invalid):
    previous, later = '2026-10-19', '2026-10-21'
    body = trends([previous, DAY, later])
    data = body['data']
    rows = data['trends'] = data['trends'][:2 * 241 + 13]
    if invalid == 'gap':
        del rows[20]
    elif invalid == 'clock':
        del rows[-3]
    elif invalid == 'split':
        rows[-1] = rows[-1].replace(later, '2026-10-22')
    elif invalid == 'total':
        data['trendsTotal'] -= 1
    elif invalid == 'other':
        data['code'] = '000001'
    elif invalid == 'date':
        data['trends'] = [r.replace(later, DAY) for r in rows]
    with pytest.raises(ValueError):
        tape.closed_trend_window(body, SYMBOL, previous, later if invalid == 'late' else DAY,
                                 4 if invalid == 'mismatch' else 3)


def test_minutes_only_read_is_bound_to_close_and_skips_unrelated_materials(local, monkeypatch):
    market, client, hits = local
    create(client)
    consume()
    hits.clear()
    full = tape.read(market, SYMBOL, DAY)
    original_merge = tape.merge
    fields = []

    def minutes_only(db, source, instrument, as_of, field, *args, **kwargs):
        assert not db.in_transaction and field in ('m1', 'm5', 'intraday')
        fields.append(field)
        return original_merge(db, source, instrument, as_of, field, *args, **kwargs)

    monkeypatch.setattr(tape, 'merge', minutes_only)
    result = tape.read_minutes(market, SYMBOL, DAY)
    assert fields == ['intraday', 'm1', 'm5']
    assert result == {field: full[field] for field in ('as_of', 'snapshot_id', 'instrument_id', *fields)}
    prior = market.dates[-2]
    earlier = tape.read_minutes(market, SYMBOL, prior)
    assert all(s['date'] <= prior for field in fields for s in earlier[field].get('sessions', []))
    assert not earlier['m1']['available'] and not hits and not tasks.claim_next('worker')
    with pytest.raises(ValueError):
        tape.read_minutes(market, '000001.SH', DAY)
    original_view = tape._view

    def switch_during_read(*args, **kwargs):
        result = original_view(*args, **kwargs)
        market.snapshot = 'different'
        return result

    monkeypatch.setattr(tape, '_view', switch_during_read)
    with pytest.raises(ValueError, match='主行情已变化'):
        tape.read_minutes(market, SYMBOL, DAY)


def test_offline_read_worker_proof_resume_and_cache(local, monkeypatch):
    market, client, hits = local
    empty = client.get(PATH, params=PARAMS).json()
    assert not empty['m1']['available'] and empty['task'] is None and not hits
    first = create(client, request_key='same').json()
    assert create(client, request_key='same').json()['job_id'] == first['job_id']
    assert create(client).json()['job_id'] == first['job_id']
    assert not hits and first['parameters']['requests']['m1']['fqt'] == 0
    assert first['parameters']['snapshot_id'] == market.snapshot
    assert consume()['status'] == 'succeeded'
    assert hits == ['m1', 'm5', 'intraday', 'chips', 'notices']
    monkeypatch.setattr(provider, 'collect', lambda *a, **kw: pytest.fail('unexpected request'))
    assert create(client, request_key='same').json()['job_id'] == first['job_id']
    assert create(client, 'minutes', request_key='same').status_code == 409
    assert create(client).json()['cache_hit']
    result = client.get(PATH, params=PARAMS).json()
    assert result['as_of'] == DAY and result['instrument_id'] == SYMBOL
    assert len(result['m1']['sessions'][0]['bars']) == 240
    assert result['m1']['sessions'][0]['previous_close'] == 10
    assert result['m1']['sessions'][0]['bars'][0]['volume'] == 100
    assert len(result['m5']['sessions'][0]['bars']) == 48
    assert len(result['intraday']['sessions']) == 5
    assert result['intraday']['sessions'][0]['line_only']
    assert len(result['intraday']['sessions'][0]['bars']) == 241
    assert result['chips']['verified'] == 210
    assert result['chips']['days'][-1]['vwap'] == 10
    assert result['notices']['items'][0]['title'] == '测试公告'
    assert 'raw_pages' not in json.dumps(result)
    assert all(len(result[k]['sha256']) == 64 for k in tape.FIELDS)
    with connect() as db:
        assert db.execute('SELECT count(*) FROM published_head').fetchone()[0] == 1
    # The SQLite job row may outlive a new quote generation. Recheck it.
    market.stock[DAY]['close'] = 10.5
    changed = client.get(PATH, params=PARAMS).json()
    assert not changed['m1']['available']
    assert changed['m5']['available'] and not changed['m5']['complete']
    assert len(changed['m5']['sessions']) == 19
    assert changed['m5']['rejected'][0]['date'] == DAY
    assert all(s['date'] < DAY for s in changed['m5']['sessions'])
    assert changed['chips']['verified'] == 209 and 'reason' in changed['chips']['days'][-1]
    assert changed['notices']['available']


def test_tampered_original_never_displayed_and_explicit_repair_does_not_overwrite(local):
    _, client, hits = local
    create(client, 'minutes')
    consume()
    first = client.get(PATH, params=PARAMS).json()
    path = tape._object_path(first['m1']['sha256'])
    path.write_text('corrupt\n')
    second = client.get(PATH, params=PARAMS).json()
    assert not second['m1']['available'] and 'SHA' in second['m1']['reason']
    assert second['m5']['available']
    create(client, 'minutes')
    consume()
    assert hits == ['m1', 'm5', 'intraday', 'm1']
    assert path.read_text() == 'corrupt\n'
    assert client.get(PATH, params=PARAMS).json()['m1']['available']


def test_wrong_day_partial_data_and_independent_public_notices(local, monkeypatch):
    market, client, hits = local
    original = provider.collect

    def mixed(stock, day, key, **options):
        if key == 'm1':
            return quotes(1, '2026-10-21')
        if key == 'notices':
            raise ProviderError('公告不可用')
        return original(stock, day, key, **options)

    monkeypatch.setattr(provider, 'collect', mixed)
    create(client)
    assert consume()['status'] == 'partial'
    result = client.get(PATH, params=PARAMS).json()
    assert '2026-10-21' in result['m1']['reason'] and not result['m1']['available']
    assert result['m5']['available'] and result['chips']['available']
    assert not result['notices']['available']
    assert client.get(PATH, params={**PARAMS, 'date': market.dates[-2]}).json()['task'] is None


@pytest.mark.parametrize('status', ['pause', 'cancel', 'change-head', 'replace-lease'])
def test_mid_request_stop_or_changed_generation_never_publishes(local, monkeypatch, status):
    market, client, _ = local
    identifier = create(client, 'minutes').json()['job_id']
    job = tasks.claim_next('stock-worker', source_check_operation='stock_tape')

    def stopped(*args, **kwargs):
        if status == 'change-head':
            seed_head('next-generation')
        elif status == 'replace-lease':
            with connect() as db:
                db.execute("UPDATE job SET lease_owner='other' WHERE job_id=?", (identifier,))
        else:
            tasks.change_task(identifier, status)
        return quotes(1)

    monkeypatch.setattr(provider, 'collect', stopped)
    expected = {'pause': tasks.TaskPaused, 'cancel': tasks.TaskCancelled,
                'change-head': ValueError, 'replace-lease': tasks.TaskCancelled}[status]
    with pytest.raises(expected):
        worker.dispatch(job)
    assert not client.get(PATH, params=PARAMS).json()['m1']['available']
    assert not (published_dir() / tape.VERSION).exists()


@pytest.mark.parametrize('bad', [
    {'date': None}, {'date': '2026-10-21'}, {'scope': []}, {'scope': 'bulk'}, {'source_id': 'tickflow'},
    {'instrument_id': '000001.SH'}, {'instrument_id': '000818'}, {'request_key': ''},
    {'interval': 120}, {'params': {'url': 'http://invalid/'}}, {'source_id': 'fuyao'},
])
def test_frozen_scope_and_no_arbitrary_source(local, bad):
    _, client, hits = local
    assert create(client, **bad).status_code == 422
    assert not hits


@pytest.mark.parametrize('failure', ['symbol','exchange','future','old','lunch','repeated','short','order',
                                     'shares','amount','prices','negative','malformed','wrong-ohlc',
                                     'boolean-market','boolean-status','empty-trades','offsetting'])
def test_invalid_minutes_are_not_forward_filled(failure):
    market = Market()
    body = quotes(1)
    data = body['data']
    lines = data['klines']
    if failure == 'boolean-market': data['market'] = False
    if failure == 'boolean-status': body['rc'] = False
    if failure == 'empty-trades':
        data['klines'] = [row.replace(',1,1000,', ',0,1000,') for row in lines]
    if failure == 'offsetting':
        lines[0] = lines[0].replace(',1,1000,', ',6,1000,')
        for i in range(1, 6):
            lines[i] = lines[i].replace(',1,1000,', ',0,1000,')
    if failure == 'symbol': data['code'] = '600000'
    if failure == 'exchange': data['market'] = 1
    if failure in ('future','old'): body = quotes(1, '2026-10-21' if failure == 'future' else '2026-10-19')
    if failure == 'lunch': lines[120] = lines[120].replace('13:01', '12:59')
    if failure == 'repeated': lines[1] = lines[0]
    if failure == 'short': lines.pop(0)
    if failure == 'order': lines.reverse()
    if failure == 'shares': lines[0] = lines[0].replace(',1,1000,', ',40000,1000,')
    if failure == 'amount': lines[0] = lines[0].replace(',1000,', ',40000,')
    if failure == 'prices': lines[0] = lines[0].replace(',11,', ',13,')
    if failure == 'negative': lines[0] = lines[0].replace(',1000,', ',-1,')
    if failure == 'malformed': lines[0] = 'x'
    if failure == 'wrong-ohlc': lines[0] = lines[0].replace(',11,', ',9,')
    with pytest.raises(ValueError):
        minute_window(body, SYMBOL, DAY, 'm1', market.stock, market.dates)


def test_orphan_missing_rates_and_action_gaps_are_unknown():
    market = Market()
    body = rates(market)
    lines = body['data']['klines']
    lines[-1] = lines[-1][:-4] + '101'
    lines.pop(-2)
    market.stock[market.dates[-3]]['corporate_action_coverage_known'] = False
    market.stock[market.dates[-4]]['amount'] *= 2
    market.stock[market.dates[-5]]['corporate_action'] = True
    value = rate_window(body, SYMBOL, DAY, market.stock, market.dates, [])
    assert not value['complete'] and value['verified'] == 205
    assert all('reason' in r and 'turnover_pct' not in r for r in value['days'][-5:])
    assert value['days'][-6]['turnover_pct'] == 2.5


def test_cross_market_fixed_request_and_bounded_provider():
    hits = []
    def respond(req):
        hits.append(req)
        return httpx.Response(200, json=quotes(1))
    for symbol, secid in [('600000.SH','1.600000'), ('000818.SZ','0.000818'), ('920002.BJ','0.920002')]:
        provider.collect(symbol, DAY, 'm1', guard=lambda: None, transport=httpx.MockTransport(respond))
        query = hits[-1].url.params
        assert query['secid'] == secid and query['fqt'] == '0' and query['klt'] == '1'
        assert query['end'] == '20261020' and query['lmt'] == '240'
        assert 'authorization' not in hits[-1].headers and 'token' not in query
    for response in (httpx.Response(302, headers={'location': 'https://example.invalid'}),
                     httpx.Response(200, content=b'x'*(1024*1024+1))):
        with pytest.raises(ProviderError):
            provider.collect(SYMBOL, DAY, 'm1', guard=lambda: None,
                             transport=httpx.MockTransport(lambda req: response))

def test_short_native_history_is_explicit_and_cannot_cover_another_date():
    market = Market()
    value = minute_window(quotes(5), SYMBOL, DAY, 'm5', market.stock, market.dates)
    assert value['available'] and not value['complete']
    assert len(value['rejected']) == 19 and '1/20' in value['reason']
    assert value['sessions'][0]['date'] == DAY
    market.stock[DAY]['instrument_id'] = '600000.SH'
    with pytest.raises(ValueError, match='身份'):
        minute_window(quotes(5), SYMBOL, DAY, 'm5', market.stock, market.dates)


def test_independent_receipts_are_retained_across_unrelated_retries(local):
    market, client, hits = local
    create(client, 'notices')
    consume()
    plan = tape._plan(market, SYMBOL, DAY, 'minutes')
    for _ in range(65):
        job = tasks.create_task('source_check', plan, target_date=DAY)
        tasks.finish(job['job_id'], 'failed', '已停止')
    result = client.get(PATH, params=PARAMS).json()
    assert result['notices']['complete'] and result['task']['status'] == 'failed'
    assert create(client, 'notices').json()['cache_hit']
    assert hits == ['notices']


def test_invalid_notice_link_cannot_be_mixed_with_the_correct_stock(local, monkeypatch):
    market, client, hits = local
    original = provider.collect

    def wrong_link(*args, **kwargs):
        response = original(*args, **kwargs)
        item = response['items'][0]
        item['url'] = item['url'].replace('000818', '600000')
        return response

    monkeypatch.setattr(provider, 'collect', wrong_link)
    create(client, 'notices')
    assert consume()['status'] == 'partial'
    value = client.get(PATH, params=PARAMS).json()
    assert not value['notices']['available'] and '原文地址' in value['notices']['reason']


def test_authorized_pause_and_cancel_are_not_consumed_until_resumed(local):
    _, client, hits = local
    item = create(client, 'minutes').json()['job_id']
    tasks.change_task(item, 'pause')
    assert create(client, 'minutes').json()['job_id'] == item
    assert tasks.claim_next('stock-worker', source_check_operation='stock_tape') is None
    assert client.get(PATH, params=PARAMS).json()['task']['status'] == 'paused'
    assert not hits
    tasks.change_task(item, 'resume')
    assert consume()['status'] == 'succeeded'
    notices = create(client, 'notices').json()['job_id']
    tasks.change_task(notices, 'cancel')
    assert tasks.claim_next('stock-worker', source_check_operation='stock_tape') is None
    value = client.get(PATH, params=PARAMS).json()
    assert value['m1']['complete'] and value['task']['status'] == 'cancelled'
    assert not value['notices']['available'] and hits == ['m1', 'm5', 'intraday']

def test_trend_points_do_not_prove_minute_opens_and_exclude_future_sessions():
    market = Market()
    response = trends(market.dates[-5:])
    previous = market.dates[-2]
    result = minute_window(response, SYMBOL, previous, 'intraday', market.stock, market.dates[:-1])
    assert result['line_only'] and not result['complete'] and '4/5' in result['reason']
    assert [s['date'] for s in result['sessions']] == market.dates[-5:-1]
    for session in result['sessions']:
        assert session['bars'][0]['time'] == '09:30' and session['bars'][-1]['time'] == '15:00'
        assert all(r['open'] is None for r in session['bars'])
    with pytest.raises(ValueError):
        minute_window(response, SYMBOL, DAY, 'm1', market.stock, market.dates)
    response['data']['trends'].pop()
    with pytest.raises(ValueError):
        minute_window(response, SYMBOL, DAY, 'intraday', market.stock, market.dates)
    response['data']['trendsTotal'] -= 1
    changed = minute_window(response, SYMBOL, DAY, 'intraday', market.stock, market.dates)
    assert not changed['complete'] and changed['rejected'][0]['date'] == DAY
    assert len(changed['sessions']) == 4
