"""The rolling fallback can contribute only reconciled missing days."""

from copy import deepcopy

import httpx
import pytest

from app.adapters import stock_extended as extra, stock_tape as source
from app.adapters.providers import ProviderError
from app.analytics.stock_tape import minute_window, slots
from app.services import stock_tape as tape
from test_platform import isolated as isolated
from test_stock_tape import DAY, SYMBOL, PARAMS, PATH, Market, consume, create, local as local

fetch = extra.collect


def raw(day):
    return [dict(day=day + ' ' + t + ':00', open='10', high='11', low='9', close='10',
                 amount='5000.00', volume=500) for t in slots(5)]


def example(dates, rows=None, *, count=960, single=False, trailing=False):
    def request(r):
        assert str(r.url).startswith(extra.URL + '?')
        assert dict(r.url.params) == {'symbol': 'sz000818', 'ma': 'no', 'scale': '5', 'datalen': str(count)}
        return httpx.Response(200, json=rows if rows is not None else [r for d in dates for r in raw(d)])

    return fetch(SYMBOL, dates, count, guard=lambda: None, transport=httpx.MockTransport(request),
                 single=single, trailing=trailing)


@pytest.mark.parametrize('policy', ['stock-tape-gaps-v4', tape.POLICY])
def test_manual_missing_windows_only_no_automatic_download_or_old_job_expansion(local, monkeypatch, policy):
    market, client, hits = local
    days = market.dates[-20:]
    original = source.collect

    def primary(symbol, day, field, *, guard, **kwargs):
        obj = original(symbol, day, field, guard=guard)
        if field == 'm5':
            obj['data']['klines'] = obj['data']['klines'][12 * 48:]
        return obj

    def backup(s, dates, count, *, guard):
        hits.append((s, dates, count))
        guard()
        return example(dates, [r for d in days for r in raw(d)])

    monkeypatch.setattr(source, 'collect', primary)
    monkeypatch.setattr(extra, 'collect', backup)
    for old, scope in [('stock-tape-gaps-v3', 'minutes'), (tape.POLICY, 'chart')]:
        plan = tape._plan(market, SYMBOL, DAY, scope, policy=old)
        assert tape._sina_five('x', plan, market, tape._context(market, SYMBOL, DAY), [None], set(),
                               lambda: None) is None
    assert not hits
    plan = tape._plan(market, SYMBOL, DAY, 'minutes', policy=policy)
    tape.tasks.create_task('source_check', plan, target_date=DAY)
    assert consume()['status'] == 'succeeded'
    assert hits == ['m1', 'm5', (SYMBOL, days[:12], 960), 'intraday']
    data = client.get(PATH, params=PARAMS).json()['m5']
    assert data['complete'] and len(data['sessions']) == 20
    assert [s['source'] for s in data['sessions']] == ['新浪财经'] * 12 + ['东方财富'] * 8
    first = data['sessions'][0]
    assert first['volume_delta'] == first['amount_delta'] == 0 and first['bars'][0]['volume'] == 500
    stored = tape._read_object(first['sha256'])
    assert stored['dates'] == days[:12] and len(stored['rows']) == 48 * 12
    assert create(client, 'minutes').json()['cache_hit'] is True
    assert len(hits) == 4


def test_single_open_can_recover_the_missing_five_minute_dates_once(local, monkeypatch):
    from test_stock_prepare import enable, open_chart, read

    market, client, _ = local
    enable(client)
    initial = source.collect
    dates = market.dates[-20:]
    supplements = []

    def truncated(*args, **kwargs):
        body = initial(*args, **kwargs)
        if args[2] == 'm5':
            body['data']['klines'] = body['data']['klines'][12 * 48:]
        return body

    def backup(symbol, needed, count, *, guard, trailing):
        guard()
        supplements.append((symbol, needed, count, trailing))
        return example(needed, count=count, trailing=trailing)

    monkeypatch.setattr(source, 'collect', truncated)
    monkeypatch.setattr(extra, 'collect', backup)
    open_chart(client, market)
    assert consume()['status'] == 'succeeded'
    data = read(client)['m5']
    assert data['complete'] and [r['date'] for r in data['sessions']] == dates
    assert [r['source'] for r in data['sessions']] == ['新浪财经'] * 12 + ['东方财富'] * 8
    assert open_chart(client, market).json()['cache_hit']
    assert supplements == [(SYMBOL, dates[:12], 1008, True)]


@pytest.mark.parametrize('new', [False, True])
def test_manual_rolling_request_fills_five_disjoint_gaps_and_keeps_all_old_evidence(local, monkeypatch, new):
    market, client, hits = local
    days = market.dates[-20:]
    keep = [days[i] for i in (1, 2, 5, 9, 10, 15, 16, 19)]
    original = source.collect

    def partial(symbol, day, field, *, guard, **kwargs):
        body = original(symbol, day, field, guard=guard)
        if field == 'm5':
            rows = body['data']['klines']
            body['data']['klines'] = [row for row in rows if row[:10] in keep]
        return body

    monkeypatch.setattr(source, 'collect', partial)
    plan = tape._plan(market, SYMBOL, DAY, 'minutes', policy='stock-tape-gaps-v3')
    tape.tasks.create_task('source_check', plan, target_date=DAY)
    assert consume()['status'] == 'partial'
    prior = client.get(PATH, params=PARAMS).json()['m5']['sessions']
    assert [s['date'] for s in prior] == keep
    hits.clear()

    def rolling(symbol, dates, count, *, guard, trailing=False):
        guard()
        assert trailing is new
        hits.append((symbol, dates, count))
        return example(dates, [row for d in days for row in raw(d)], count=count, trailing=trailing)

    monkeypatch.setattr(extra, 'collect', rolling)
    if new:
        assert create(client, 'minutes').status_code == 200
    else:
        plan = tape._plan(market, SYMBOL, DAY, 'minutes', policy='stock-tape-gaps-v5')
        tape.tasks.create_task('source_check', plan, target_date=DAY)
    assert consume()['status'] == 'succeeded'
    assert hits == [(SYMBOL, [d for d in days if d not in keep], 1008 if new else 960)]
    after = client.get(PATH, params=PARAMS).json()['m5']
    assert after['complete'] and [s['date'] for s in after['sessions']] == days
    assert [s for s in after['sessions'] if s['date'] in keep] == prior
    assert create(client, 'minutes').json()['cache_hit']
    assert len(hits) == 1


@pytest.mark.parametrize('error', ['code', 'exchange', 'interval', 'count', 'day', 'sequence', 'time', 'ohlc',
                                   'volume', 'amount', 'precision', 'future', 'invalid', 'empty', 'm1'])
def test_unverified_sina_rows_cannot_supply_a_session(error):
    market = Market()
    body = deepcopy(example([DAY]))
    row = body['rows'][0]
    if error in ('code', 'exchange'):
        body['query']['symbol'] = 'sz000001' if error == 'code' else 'sh000818'
    elif error == 'interval':
        body['query']['scale'] = 1
    elif error == 'count':
        body['query']['datalen'] = 961
    elif error == 'day':
        body['dates'] = [market.dates[-2]]
    elif error == 'sequence':
        body['rows'].reverse()
    elif error == 'time':
        row['day'] = DAY + ' 09:33:00'
    elif error == 'ohlc':
        row['high'] = 11.1
    elif error == 'volume':
        row['volume'] = 5
    elif error == 'amount':
        row['amount'] = -1
    elif error == 'precision':
        row['volume'] = 500.1
    elif error == 'future':
        row['day'] = '2100-01-01 09:35:00'
    elif error == 'invalid':
        row['close'] = 'nan'
    elif error == 'empty':
        body['rows'] = []
    with pytest.raises(ValueError):
        minute_window(body, SYMBOL, DAY, 'm1' if error == 'm1' else 'm5', market.stock, market.dates, sina=True)


@pytest.mark.parametrize('status', [302, 429, 503, 200])
def test_no_retry_redirect_or_oversized_data(status):
    hits = []

    def reply(r):
        hits.append(True)
        return httpx.Response(status, headers={'location': 'https://example.com'}, content=b'X' * 1048577)

    with pytest.raises(ProviderError):
        fetch(SYMBOL, [DAY], 48, guard=lambda: None, transport=httpx.MockTransport(reply))
    assert hits == [True]
