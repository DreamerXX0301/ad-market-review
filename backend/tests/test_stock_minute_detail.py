"""A real opening field is required for every minute, even in a retained multi-day file."""

from types import SimpleNamespace

import httpx
import pytest

from app.adapters import stock_tape as provider
from app.adapters.providers import ProviderError
from app.analytics.stock_tape import minute_detail, DETAIL_FORMAT
from app.core import published_dir
from app.services import stock_tape as tape, task_service as tasks
from test_platform import isolated as isolated
from test_stock_tape import DAY, SYMBOL, PARAMS, PATH, local as local, consume, create, quotes, trends


def detail(days):
    value = trends(days)
    points = value['data']['trends']
    for i in range(len(points) - 241, len(points)):
        fields = points[i].split(',')
        fields[1] = '10'
        points[i] = ','.join(fields)
    points[-241] = f'{DAY} 09:30,10,10,10,10,1,1000,10'
    points[-240] = f'{DAY} 09:31,10.2,10,11,9,1,1000,10'
    points[-239] = f'{DAY} 09:32,9.5,10,11,9,0,0,10'
    return value


def test_derive_from_rechecked_full_fields_only_preserve_first_auction_and_primary_reason(local, monkeypatch):
    market, client, calls = local
    base = provider.collect

    def fetch(symbol, day, field, **opts):
        if field == 'm1':
            calls.append(field)
            raise ProviderError('一分钟接口未返回资料')
        if field == 'intraday':
            calls.append(field)
            return detail(market.dates[-5:])
        return base(symbol, day, field, **opts)

    monkeypatch.setattr(provider, 'collect', fetch)
    create(client, 'minutes')
    assert consume()['status'] == 'succeeded'
    result = client.get(PATH, params=PARAMS).json()
    one = result['m1']
    assert one['complete'] and one['format'] == DETAIL_FORMAT
    assert one['primary_reason'] == '一分钟接口未返回资料'
    line = result['intraday']['sessions'][-1]
    assert one['sha256'] == line['sha256'] and line['line_only'] and len(line['bars']) == 241
    assert all(b['open'] is None for b in line['bars'])
    session = one['sessions'][0]
    assert session['date'] == DAY and not session['line_only'] and session['format'] == DETAIL_FORMAT
    assert len(session['bars']) == 240 and session['volume_delta'] == session['amount_delta'] == 0
    assert session['bars'][0] == dict(time='09:31', open=10, high=11, low=9, close=10, volume=200, amount=2000)
    assert session['bars'][1]['open'] == 9.5 and session['bars'][1]['volume'] == 0
    assert session['previous_close'] == 10
    assert create(client, 'minutes').json()['cache_hit']
    earlier = client.get(PATH, params={**PARAMS, 'date': market.dates[-2]}).json()
    assert not earlier['m1']['available'] and earlier['intraday']['available']
    assert calls == ['m1', 'm5', 'intraday']
    original = published_dir() / tape.VERSION / (one['sha256'] + '.json')
    original.write_bytes(b'wrong')
    after = client.get(PATH, params=PARAMS).json()
    assert not after['m1']['available'] and not after['intraday']['available'] and after['m5']['complete']
    assert calls == ['m1', 'm5', 'intraday']


def test_valid_native_candles_are_preferred(local, monkeypatch):
    market, client, _ = local
    base = provider.collect

    def fetch(symbol, day, field, **opts):
        if field == 'intraday':
            return detail(market.dates[-5:])
        return base(symbol, day, field, **opts)

    monkeypatch.setattr(provider, 'collect', fetch)
    create(client, 'minutes')
    consume()
    item = client.get(PATH, params=PARAMS).json()
    assert item['m1']['sha256'] != item['intraday']['sha256']
    assert 'format' not in item['m1'] and item['m1']['sessions'][0]['bars'][0]['volume'] == 100


@pytest.mark.parametrize(
    'bad',
    [
        'no_open',
        'outside',
        'wrong_auction',
        'no_auction_trade',
        'missing',
        'identity',
        'amount',
        'next_day',
        'later',
        'unfinished',
        'wrong_raw',
        'wrong_basis',
    ],
)
def test_partial_or_mismatched_opening_never_builds_a_candle(bad):
    body = detail([DAY])
    rows = body['data']['trends']
    raw = dict(
        date=DAY,
        instrument_id=SYMBOL,
        price_basis='none',
        open=10,
        high=11,
        low=9,
        close=10,
        amount=240000,
        volume=24000,
    )
    if bad in ('no_open', 'outside', 'amount'):
        parts = rows[100].split(',')
        if bad == 'amount':
            parts[6] = '90000'
        else:
            parts[1] = '0' if bad == 'no_open' else '11.01'
        rows[100] = ','.join(parts)
    if bad == 'wrong_auction':
        rows[0] = f'{DAY} 09:30,9,10,10,9,1,1000,10'
    if bad == 'no_auction_trade':
        rows[0] = f'{DAY} 09:30,10,10,10,10,0,0,10'
        rows[1] = f'{DAY} 09:31,10.2,10,11,9,2,2000,10'
    if bad == 'missing':
        rows.pop(8)
    if bad == 'identity':
        body['data']['code'] = '000819'
    if bad == 'next_day':
        rows[-1] = rows[-1].replace(DAY, '2026-10-21')
    if bad == 'later':
        rows.append('2026-10-21 09:30,10,10,10,10,1,1000,10')
    if bad == 'unfinished':
        rows.pop()
    if bad == 'wrong_raw':
        raw['instrument_id'] = '000819.SZ'
    if bad == 'wrong_basis':
        raw['price_basis'] = 'qfq'
    body['data']['trendsTotal'] = len(rows)
    with pytest.raises(ValueError):
        minute_detail(body, SYMBOL, DAY, raw)


@pytest.mark.parametrize(
    'failure', ['disconnect', 'twice', 'timeout', 'rate_limit', 'access', 'bad_json', 'cancel']
)
def test_one_bounded_reconnect_after_interruption_only(failure, monkeypatch):
    attempts = []
    waits = []
    monkeypatch.setattr(provider, 'time', SimpleNamespace(sleep=waits.append))

    def access():
        if failure == 'cancel' and attempts:
            raise tasks.TaskCancelled()

    def request(req):
        attempts.append(req.url)
        if failure == 'bad_json':
            return httpx.Response(200, text='bad')
        if failure == 'rate_limit':
            return httpx.Response(429)
        if failure == 'access':
            return httpx.Response(403)
        if failure == 'timeout' and len(attempts) == 1:
            raise httpx.ReadTimeout('no body')
        if failure == 'twice' or len(attempts) == 1:
            raise httpx.RemoteProtocolError('closed')
        return httpx.Response(200, json=quotes(5))

    def run():
        return provider.collect_chart(
            SYMBOL, DAY, 'm5', guard=access, window=[DAY, DAY, 1], transport=httpx.MockTransport(request)
        )

    if failure in ('disconnect', 'timeout'):
        assert run() == quotes(5)
    else:
        with pytest.raises(tasks.TaskCancelled if failure == 'cancel' else ProviderError):
            run()
    count = 2 if failure in ('disconnect', 'twice', 'timeout') else 1
    assert len(attempts) == count and len(set(attempts)) == 1
    assert len(waits) == count - 1


def test_previous_gap_policy_keeps_original_transport_budget(local, monkeypatch):
    market, _, calls = local
    original = provider.collect

    def unavailable(s, d, field, **options):
        if field == 'm1':
            calls.append(field)
            raise provider.QuoteInterrupted('请求中断')
        return original(s, d, field, **options)

    monkeypatch.setattr(provider, 'collect', unavailable)
    plan = tape._plan(market, SYMBOL, DAY, 'minutes', policy='stock-tape-gaps-v2')
    tasks.create_task('source_check', plan, target_date=DAY)
    assert consume()['status'] == 'partial'
    assert calls == ['m1', 'm5', 'intraday']
