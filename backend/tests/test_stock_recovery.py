"""The only artificial minute feeds below are local test fixtures."""

from copy import deepcopy

import httpx
import pytest
from test_platform import isolated as isolated  # noqa: PLC0414 - pytest fixture used by local
from test_stock_tape import DAY, PARAMS, PATH, SYMBOL, Market, consume, create
from test_stock_tape import local as local  # noqa: PLC0414 - pytest fixture

from app.adapters import stock_recovery as alt
from app.adapters import stock_tape as east
from app.adapters.providers import ProviderError
from app.analytics.stock_recovery import recover
from app.analytics.stock_tape import slots
from app.services import stock_tape as tape

fetch = alt.collect
PREV = Market().dates[-2]


def line(day):
    clock = ['09:30', *slots(1)]
    data = [f'{t.replace(":", "")} 10.00 {i} {i * 1000}.00' for i, t in enumerate(clock)]
    data.insert(121, '1300 10.00 120 120000.00')
    data.append('1506 10.50 245 245250.00')
    return {'date': day.replace('-', ''), 'data': data}


def candles(day, *, thin=False):
    omit = {'14:58', '14:59'}
    if thin:
        omit.add('10:11')
    return [
        {
            'day': day + ' ' + t + ':00',
            'open': '10',
            'high': '11',
            'low': '9',
            'close': '10',
            'amount': 1000 * (1 + len(omit)) if t == '15:00' else 1000,
            'volume': 100 * (1 + len(omit)) if t == '15:00' else 100,
        }
        for t in slots(1)
        if t not in omit
    ]


def sample(provider, dates=None, *, thin=False, guard=lambda: None):
    dates = dates or [PREV, DAY]
    later = '2026-10-21'

    def send(r):
        if provider == alt.TENCENT:
            assert r.url.host == 'web.ifzq.gtimg.cn' and dict(r.url.params) == {'code': 'sz000818'}
            days = [line(d) for d in [later, DAY, PREV]]
            return httpx.Response(200, json={'code': 0, 'data': {'sz000818': {'data': days}}})
        assert r.url.host == 'quotes.sina.cn'
        assert dict(r.url.params) == {'symbol': 'sz000818', 'scale': '1', 'ma': 'no', 'datalen': '720'}
        return httpx.Response(200, json=candles(PREV) + candles(DAY, thin=thin) + candles(later))

    return fetch(SYMBOL, provider, dates, 1, guard=guard, transport=httpx.MockTransport(send))


def resolve(provider, obj, market=None, **kwargs):
    market = market or Market()
    return recover(obj, SYMBOL, provider, DAY, market.stock, market.dates, **kwargs)


def outage(monkeypatch):
    original = east.collect
    calls = []

    def primary(symbol, day, field, *, guard, **kwargs):
        if field in ('intraday', 'm1'):
            guard()
            calls.append(field)
            raise east.QuoteInterrupted(east.INTERRUPTED)
        return original(symbol, day, field, guard=guard, **kwargs)

    def alternate(symbol, provider, dates, distance, *, guard):
        assert distance == 1 and symbol == SYMBOL
        calls.append(provider)
        return sample(provider, dates, guard=guard)

    monkeypatch.setattr(east, 'collect', primary)
    monkeypatch.setattr(alt, 'collect', alternate)
    return calls, original


def test_clicked_close_recovers_and_reopens_without_fetch_or_overwriting_5m(local, monkeypatch):
    _market, client, _ = local
    calls, original = outage(monkeypatch)
    request = create(client, 'minutes', request_key='repair')
    assert request.status_code == 200 and request.json()['parameters']['policy'] == tape.RECOVERY_POLICY
    assert consume()['status'] == 'partial'
    assert calls == ['m1', 'intraday', alt.TENCENT, alt.SINA]
    data = client.get(PATH, params=PARAMS).json()
    m, t, f = data['m1'], data['intraday'], data['m5']
    assert m['available'] and not m['complete'] and m['source'] == '新浪财经'
    assert t['available'] and not t['complete'] and t['source'] == '腾讯证券'
    assert f['complete'] and len(f['sessions']) == 20
    one = m['sessions'][0]
    assert one['missing_times'] == ['14:58', '14:59'] and len(one['bars']) == 238
    assert one['seed']['date'] == PREV and len(one['seed']['bars']) == 238
    assert one['bars'][-1]['time'] == '15:00'
    assert [s['date'] for s in t['sessions']] == [PREV, DAY]
    assert t['sessions'][1]['ohlc_match'] is False
    assert all(
        len(s['bars']) == 241
        and s['bars'][0]['high'] is None
        and s['bars'][1]['volume'] == 100
        and s['bars'][1]['amount'] == 1000
        and s['bars'][-1]['time'] == '15:00'
        for s in t['sessions']
    )
    assert not any('2026-10-21' in str(tape._read_object(proof['sha256'])) for proof in [t, m])
    stored = tape._read_object(t['sha256'])['rows'][DAY]
    assert len(stored) == 241 and stored[-1].startswith('1500 ')
    assert client.get(PATH, params=PARAMS).json()['m1'] == m
    earlier = client.get(PATH, params={**PARAMS, 'date': PREV}).json()
    assert not earlier['m1']['available'] and [s['date'] for s in earlier['intraday']['sessions']] == [PREV]
    detail = client.get(PATH + '/session', params={**PARAMS, 'through': '09:45'}).json()
    assert detail['format'] == alt.TENCENT and detail['points'] == t['sessions'][1]['bars'][:16]
    assert 'seed' not in detail
    assert create(client, 'minutes', request_key='repair').json()['job_id'] == request.json()['job_id']
    assert len(calls) == 4
    # An explicit further attempt can recover originals; failed requests
    # never write a duplicate partial archive or displace accepted bars.
    calls.clear()
    create(client, 'minutes')
    assert consume()['status'] == 'partial' and calls == ['m1', 'intraday']
    again = client.get(PATH, params=PARAMS).json()
    assert all(again[key] == data[key] for key in ('m1', 'm5', 'intraday'))
    monkeypatch.setattr(east, 'collect', original)
    create(client, 'minutes')
    assert consume()['status'] == 'succeeded'
    better = client.get(PATH, params=PARAMS).json()
    assert better['m5'] == f and len(better['m1']['sessions'][0]['bars']) == 240
    assert better['m1']['complete'] and better['intraday']['complete']
    assert all(s['source'] == '东方财富' for s in better['intraday']['sessions'])


def test_only_manual_new_plans_use_alternatives_and_previous_requests_are_frozen(local, monkeypatch):
    market, client, _ = local
    calls, _ = outage(monkeypatch)
    monkeypatch.setattr(east.time, 'sleep', lambda _: None)
    plan = tape._plan(market, SYMBOL, DAY, 'minutes', policy='stock-tape-gaps-v5')
    old = tape.tasks.create_task('source_check', plan, target_date=DAY, request_key='before')
    consume()
    assert calls == ['m1', 'm1', 'intraday', 'intraday']
    assert create(client, 'minutes', request_key='before').json()['job_id'] == old['job_id']
    assert not client.get(PATH, params=PARAMS).json()['m1']['available']
    for scope in ['chart', 'chips', 'notices']:
        with pytest.raises(ValueError):
            tape._plan(market, SYMBOL, DAY, scope, policy=tape.RECOVERY_POLICY)
    with pytest.raises(ValueError):
        alt.query_for('830001.BJ', alt.SINA, 1)


@pytest.mark.parametrize('legacy', [False, True])
def test_enabled_chart_recovers_once_without_clicking_even_after_old_open_gap(local, monkeypatch, legacy):
    from test_stock_prepare import enable, open_chart, read
    from app.services.stock_prepare import options

    market, client, _ = local
    calls, _ = outage(monkeypatch)
    monkeypatch.setattr(east.time, 'sleep', lambda _: None)
    enable(client)
    if legacy:
        plan = tape._plan(market, SYMBOL, DAY, 'chart', policy=tape.POLICY,
                          trigger='open', open_id=options()['open_id'])
        tape.tasks.create_task('source_check', plan, target_date=DAY,
                              request_key=f'stock-open-v1:{SYMBOL}:{DAY}:{market.snapshot}')
        assert consume()['status'] == 'partial'
        assert calls == ['m1', 'm1', 'intraday', 'intraday']
        calls.clear()
    assert 'intraday' in read(client)['opening']['missing']
    task = open_chart(client, market).json()
    assert task['parameters']['policy'] == tape.OPEN_POLICY
    assert task['parameters']['distance'] == 1 and task['parameters']['trigger'] == 'open'
    assert open_chart(client, market).json()['cache_hit']
    assert consume()['status'] == 'partial'
    assert calls == ['m1', 'intraday', alt.TENCENT, alt.SINA]
    data = read(client)
    assert data['intraday']['sessions'][-1]['source'] == '腾讯证券'
    assert len(data['intraday']['sessions'][-1]['bars']) == 241
    assert data['m1']['sessions'][0]['missing_times'] == ['14:58', '14:59']
    assert not data['opening']['missing'] and not data['notices']['available']
    assert open_chart(client, market).json()['cache_hit']
    assert not tape.tasks.claim_next('extra')


def test_open_alternates_do_not_widen_focus_manual_or_history(local, monkeypatch):
    from test_stock_prepare import enable, open_chart

    market, client, _ = local
    enable(client)
    for scope, trigger in [('minutes', None), ('chart', None), ('notices', 'open')]:
        with pytest.raises(ValueError):
            tape._plan(market, SYMBOL, DAY, scope, policy=tape.OPEN_POLICY, trigger=trigger)
    assert open_chart(client, market, market.dates[-6]).json()['parameters']['policy'] == tape.POLICY


def test_enabled_chart_revocation_during_backup_stops_before_store(local, monkeypatch):
    from test_stock_prepare import enable, open_chart
    from app.services.stock_prepare import save

    market, client, _ = local
    outage(monkeypatch)
    enable(client)
    open_chart(client, market)

    def revoke(symbol, provider, dates, distance, *, guard):
        assert provider == alt.TENCENT
        save({'on_open': False, 'after_close': False})
        guard()
        pytest.fail('revoked authority')

    monkeypatch.setattr(alt, 'collect', revoke)
    with pytest.raises(ValueError, match='已关闭'):
        consume()
    assert not client.get(PATH, params=PARAMS).json()['intraday']['available']


@pytest.mark.parametrize('provider', [alt.TENCENT, alt.SINA])
@pytest.mark.parametrize(
    'bad', ['code', 'source', 'distance', 'hash', 'window', 'basis', 'market', 'close', 'quantity', 'order']
)
def test_recheck_format_date_issuer_raw_snapshot_and_totals(provider, bad):
    body, market = sample(provider), Market()
    if bad == 'code':
        body['query']['symbol' if provider == alt.SINA else 'code'] = 'sh000818'
    elif bad == 'source':
        body['source'] = 'other'
    elif bad == 'distance':
        body['distance'] = 6
    elif bad == 'hash':
        body['response_sha256'] = 'x' * 64
    elif bad == 'window':
        body['dates'][-1] = '2026-10-21'
    elif bad == 'order':
        if provider == alt.SINA:
            body['rows'][-2] = body['rows'][-3]
        else:
            body['rows'][DAY][75] = body['rows'][DAY][74]
    elif bad == 'basis':
        market.stock[DAY]['price_basis'] = 'qfq'
    elif bad == 'market':
        market.stock[DAY]['instrument_id'] = '000818.SH'
    elif bad == 'quantity':
        market.stock[DAY]['volume'] *= 2
    else:
        market.stock[DAY]['close'] = 10.1
    with pytest.raises(ValueError):
        resolve(provider, body, market, wanted={DAY})


def test_lunch_duplicates_out_of_session_and_cumulative_deltas():
    obj = sample(alt.TENCENT)
    for index, txt in [
        (121, '1300 10.01 120 120000.00'),
        (121, '1259 10 120 120000'),
        (20, '0950 10 16 20000'),
        (20, '0950 10 20 190.00'),
        (2, '0932 12 2 2000.00'),
        (-1, '1501 10 240 240000.00'),
    ]:
        bad = deepcopy(obj)
        bad['rows'][DAY][index] = txt
        result = resolve(alt.TENCENT, bad)
        assert [s['date'] for s in result['sessions']] == [PREV]
        assert result['rejected'][0]['date'] == DAY
    result = resolve(alt.TENCENT, obj)['sessions'][-1]
    assert result['volume_delta'] == result['amount_delta'] == 0
    assert all(r['open'] is r['high'] is r['low'] is None for r in result['bars'])


def test_spotty_session_requires_daily_shares_no_filling_and_validated_seed():
    body = sample(alt.SINA, thin=True)
    s = resolve(alt.SINA, body)['sessions'][0]
    assert len(s['bars']) == 237 and s['missing_times'] == ['10:11', '14:58', '14:59']
    assert '10:11' not in [v['time'] for v in s['bars']]
    market = Market()
    market.stock[DAY]['corporate_action'] = True
    assert 'seed' not in resolve(alt.SINA, body, market)['sessions'][0]
    body['rows'][-1]['volume'] += 1
    with pytest.raises(ValueError):
        resolve(alt.SINA, body)


@pytest.mark.parametrize('provider', [alt.TENCENT, alt.SINA])
@pytest.mark.parametrize('bad', ['invalid', 'timeout', 'status', 'redirect', 'oversized'])
def test_single_request_errors_are_bounded_and_sanitized(provider, bad):
    called = []

    def reply(request):
        called.append(request.url.host)
        if bad == 'timeout':
            raise httpx.ReadTimeout('sensitive info')
        if bad == 'redirect':
            return httpx.Response(302, headers={'location': 'https://example.com/private'})
        if bad == 'oversized':
            return httpx.Response(200, content=b'x' * 1048577)
        return httpx.Response(403 if bad == 'status' else 200, json={'code': 0, 'data': {'sh000818': {}}})

    with pytest.raises(ProviderError) as e:
        fetch(SYMBOL, provider, [DAY], 1, guard=lambda: None, transport=httpx.MockTransport(reply))
    assert len(called) == 1 and 'sensitive' not in str(e.value) and 'example.com' not in str(e.value)
