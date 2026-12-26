"""End-to-end frozen chart jobs and verified close batches. No network in these tests."""

from datetime import date
import json

import httpx
import pandas as pd
import pytest

from app import worker
from app.adapters import baostock_access, free_turnover as feed
from app.adapters.providers import ProviderError
from app.analytics import free_turnover as verify
from app.core import connect, digest
from app.services import stock_close_turnover as closes, stock_prepare as prep, stock_tape as tape
from app.services import task_service as tasks
from test_platform import isolated as isolated
from test_stock_tape import DAY, SYMBOL, PATH, Market, local as local, consume, create
from test_stock_evening import register, same_day as same_day
from test_stock_prepare import enable, open_chart, read


def _cell(rate='0.025'):
    return dict(open='10', close='10', high='11', low='9', volume='24000', amount='240000',
                outstanding_share='960000', turnover=rate)


def _sina(dates):
    return {'symbol': 'sz000818', 'sdk': 'akshare-1.20.95', 'period': 'daily', 'adjust': '',
            'rows': {d: _cell() for d in dates}}


def _sohu(dates, rate='2.50%'):
    return {'code': 'cn_000818', 'response_sha256': 'a' * 64,
            'rows': {d: [d, '10', '10', '0', '0%', '9', '11', '240', '24', rate] for d in dates}}


def _quote(symbol=SYMBOL, *, count=240, rate=2.5, clock='161445'):
    fields = [''] * 60
    fields[2:7] = [symbol[:6], '10', '10', '10', str(count)]
    fields[30] = DAY.replace('-', '') + clock
    fields[33:39] = ['11', '9', f'10/{count}/240000', str(count), '24', str(rate)]
    return dict(code=feed.code(symbol), quote='~'.join(fields), response_sha256='b' * 64)


def _body():
    return dict(instrument_id=SYMBOL, provider=feed.HISTORY, dates=[DAY], sina=_sina([DAY]), sohu=[_sohu([DAY])])


@pytest.mark.parametrize('fault', ['bad-date', 'wrong-stock', 'duplicated-day', 'denominator', 'zero',
                                    'amount', 'wrong-adjustment', 'nan', 'ratio-unit', 'sohu-amount', 'both', 'conflict'])
def test_disagreement_and_independent_rejection(fault):
    body = _body()
    row = body['sina']['rows'][DAY]
    if fault == 'bad-date':
        body['dates'][0] = '2026-10-19'
    if fault == 'wrong-stock':
        body['instrument_id'] = '000001.SZ'
    if fault == 'duplicated-day':
        body['dates'].append(DAY)
    if fault in ('wrong-stock', 'bad-date', 'duplicated-day'):
        with pytest.raises(ValueError):
            verify.history(body, SYMBOL, [DAY], Market().stock)
        return
    if fault == 'denominator':
        row['outstanding_share'] = '1200000'
    if fault == 'zero':
        row['outstanding_share'] = '0'
    if fault == 'amount':
        row['amount'] = '24'
    if fault == 'wrong-adjustment':
        body['sina']['adjust'] = 'qfq'
    if fault in ('nan', 'both'):
        row['turnover'] = 'nan'
    if fault == 'ratio-unit':
        row['turnover'] = '2.50'
    if fault in ('sohu-amount', 'both'):
        body['sohu'][0]['rows'][DAY][8] = '24.01'
    if fault == 'conflict':
        body['sohu'] = [_sohu([DAY], '2.51%')]
    rows, gaps = verify.history(body, SYMBOL, [DAY], Market().stock)
    if fault in ('both', 'conflict'):
        assert not rows and gaps[DAY] == (verify.CONFLICT if fault == 'conflict' else verify.UNVERIFIED)
    else:
        assert not gaps and rows[DAY]['turnover_pct'] == 2.5
        assert rows[DAY]['source'] == (feed.SINA if fault == 'sohu-amount' else feed.SOHU)


@pytest.mark.parametrize('index,bad', [(2, '000001'), (30, '20261019161500'), (30, '20261020145959'),
                                       (30, '20261020159905'), (30, '20261020'), (35, '10/240/239998'),
                                       (5, '11'), (6, '239'), (36, '24000'), (38, '-1'), (38, ''),
                                       (38, 'NaN'), (38, '100.1'), (38, '0')])
def test_tencent_is_strictly_an_exact_day_close(index, bad):
    body = dict(_quote(), instrument_id=SYMBOL, provider=feed.CLOSE, dates=[DAY])
    fields = body['quote'].split('~')
    fields[index] = bad
    body['quote'] = '~'.join(fields)
    with pytest.raises(ValueError):
        verify.close(body, SYMBOL, DAY, Market().stock[DAY])


@pytest.mark.parametrize('count', [240, 24000])
def test_tencent_resolves_unique_unit_only(count):
    body = dict(_quote(count=count), instrument_id=SYMBOL, provider=feed.CLOSE, dates=[DAY])
    row = verify.close(body, SYMBOL, DAY, Market().stock[DAY])
    assert row['volume'] == 24000 and row['turnover_pct'] == 2.5 and row['amount'] == 240000
    with pytest.raises(ValueError):
        verify.close(body, SYMBOL, DAY, dict(Market().stock[DAY], price_basis='qfq'))


def test_feed_requests_are_fixed_clipped_and_sanitized(monkeypatch):
    monkeypatch.setattr(feed, '_next', {})
    calls = []

    def transport(req):
        calls.append(req.url.host)
        if req.url.host == 'qt.gtimg.cn':
            assert req.url.path == '/q=sz000818'
            return httpx.Response(200, text=f'v_sz000818="{_quote()["quote"]}";')
        assert req.url.host == 'q.stock.sohu.com' and req.url.params['start'] == '20261020'
        return httpx.Response(200, json=[{'code': 'cn_000818', 'status': 0,
                                        'hq': list(_sohu([DAY, '2026-10-19'])['rows'].values())}])

    args = dict(guard=lambda: None, transport=httpx.MockTransport(transport))
    quote = feed.tencent([SYMBOL], **args)
    assert quote[SYMBOL]['quote'] == _quote()['quote']
    assert feed.sohu(SYMBOL, [DAY], **args)['rows'] == _sohu([DAY])['rows']
    for symbols in ([SYMBOL] * 2, ['920001.BJ'], ['600000.SH&foo'], [f'{i:06d}.SZ' for i in range(41)]):
        with pytest.raises(ValueError):
            feed.tencent(symbols, **args)
    assert len(calls) == 2


def test_sina_sdk_slice_and_timeout_restored(monkeypatch):
    import akshare as ak
    from akshare.utils.context import get_timeout

    before = get_timeout()
    monkeypatch.setattr(feed, '_next', {})

    def collect(**kwargs):
        assert kwargs == dict(symbol='sz000818', period='daily', adjust='', start_date='20261020', end_date='20261020')
        assert get_timeout() == (2, 5)
        return pd.DataFrame([dict(_cell(), date=date.fromisoformat(d)) for d in ['2026-10-19', DAY, '2026-10-21']])

    monkeypatch.setattr(ak, 'stock_zh_a_hist_sina', collect)
    assert feed.sina(SYMBOL, [DAY], guard=lambda: None) == _sina([DAY])
    assert get_timeout() == before
    monkeypatch.setattr(feed, '_next', {})
    monkeypatch.setattr(ak, 'stock_zh_a_hist_sina', lambda **_: (_ for _ in ()).throw(ValueError('secret')))
    with pytest.raises(ProviderError, match='股本') as exc:
        feed.sina(SYMBOL, [DAY], guard=lambda: None)
    assert 'secret' not in str(exc.value) and get_timeout() == before
    with pytest.raises(ProviderError, match='稍后'):
        feed.sina(SYMBOL, [DAY], guard=lambda: None)


@pytest.mark.parametrize('failure', ['sina', 'sohu', 'conflict', None])
def test_local_reading_after_fill_stops_retries_and_never_recounts_market(local, monkeypatch, failure):
    market, client, hits = local
    enable(client)
    baostock_access.record_denial()
    calls = []

    def fetch(name):
        def run(symbol, dates, *, guard):
            assert symbol == SYMBOL
            guard()
            calls.append((name, len(dates)))
            if failure == name:
                raise ProviderError('暂不可用')
            if name == 'sina':
                return _sina(dates)
            return _sohu(dates, '4.03%' if failure == 'conflict' else '2.50%')
        return run

    for name in ('sina', 'sohu'):
        monkeypatch.setattr(feed, name, fetch(name))
    assert read(client)['opening']['missing'][-1] == 'chips' and not hits and not calls
    assert open_chart(client, market).json()['parameters']['turnover_policy'] == feed.HISTORY
    result = consume()
    value = read(client)
    assert value['baostock_paused'] and baostock_access.restriction()
    expected = [('sina', 420), ('sohu', 90)]
    if failure == 'sina':
        expected.extend([('sohu', 90), ('sohu', 30)])
    assert calls == expected and 'chips' not in hits
    assert not value['opening']['missing'] and open_chart(client, market).json()['cache_hit']
    assert not tasks.claim_next('unused') and not prep.view(market)['covered']
    chips = value['chips']
    if failure == 'conflict':
        assert result['status'] == 'partial'
        assert chips['days'][-1]['reason'] == verify.CONFLICT
        assert chips['verified'] == 120
    else:
        assert chips['days'][-1]['source'] == (feed.SOHU if failure == 'sina' else feed.SINA)
        assert ('confirmed_by' in chips['days'][-1]) == (failure is None)
        assert chips['verified'] == 210 and result['status'] == 'succeeded'
        assert chips['days'][-1]['turnover_pct'] == 2.5
    assert calls == expected


def test_single_job_is_frozen_and_sha_guarded(local, monkeypatch):
    market, client, hits = local
    enable(client)
    monkeypatch.setattr(feed, 'sina', lambda s, ds, *, guard: _sina(ds))
    params = tape._plan(market, SYMBOL, DAY, 'chips')
    assert 'turnover_policy' not in params
    tasks.create_task('source_check', params, target_date=DAY)
    assert consume()['status'] == 'succeeded' and hits == ['chips']
    assert read(client)['chips']['source'] == '东方财富'
    assert create(client, 'chips').json()['cache_hit']
    tape._object_path(read(client)['chips']['sha256']).write_bytes(b'damaged')
    assert open_chart(client, market).status_code == 200
    assert consume()['status'] == 'succeeded'
    chips = read(client)['chips']
    assert chips['source'] == feed.SINA
    tape._object_path(chips['sha256']).write_bytes(b'damaged')
    assert not read(client)['chips']['available']


def test_one_request_for_disjoint_gaps_preserves_direct_evidence(local, monkeypatch):
    market, client, _ = local
    days = market.dates[-4:]
    calls = []

    def first(s, dates, *, guard):
        calls.append(dates)
        return _sina([d for d in dates if d not in days[1::2]])

    monkeypatch.setattr(feed, 'sina', first)
    create(client, 'chips')
    assert consume()['status'] == 'partial'
    old = read(client)['chips']['days']
    monkeypatch.setattr(feed, 'sina', lambda s, dates, *, guard: calls.append(dates) or _sina(dates))
    create(client, 'chips')
    assert consume()['status'] == 'succeeded'
    new = read(client)['chips']['days']
    assert calls == [market.dates[-420:], days[1::2]]
    assert new[-4::2] == old[-4::2]
    assert all(row.get('turnover_pct') == 2.5 for row in new)


@pytest.mark.parametrize('cause', ['restriction', 'unavailable', 'incomplete', 'success', 'cancel', 'revoked'])
def test_evening_backup_and_unrestricted_primary_remain_separate(same_day, monkeypatch, cause):
    day, client, hits = same_day
    # The previous focus-only freeze must still stop at the old grant boundary.
    register(backup=feed.CLOSE)
    calls = []

    def fetch(symbols, *, guard):
        guard()
        calls.append(symbols)
        return {SYMBOL: _quote()}

    monkeypatch.setattr(feed, 'tencent', fetch)
    if cause == 'restriction':
        baostock_access.record_denial()
    if cause == 'unavailable':
        monkeypatch.setattr(rates_source(), 'collect', lambda d: (_ for _ in ()).throw(ProviderError('断连')))
    if cause == 'incomplete':
        monkeypatch.setattr(rates_source(), 'collect', lambda d: [])
    day.at('17:45')
    if cause == 'cancel':
        job_id = prep.view(day.market)['jobs']['turnover']['job_id']
        tasks.change_task(job_id, 'cancel')
    elif cause != 'restriction':
        day.run('stock_turnover')
    if cause == 'revoked':
        prep.save({'on_open': False, 'after_close': False})
    day.at('18:15')
    if cause == 'incomplete':
        day.run('stock_turnover')
    day.at('18:44:59')
    assert not tasks.claim_next('too_early')
    day.at('18:45', restart=True)
    if cause in ('success', 'cancel', 'revoked'):
        assert not tasks.claim_next('nothing') and not calls
        return
    assert day.run(closes.OPERATION)['status'] == 'succeeded'
    assert calls == [[SYMBOL]] and not prep.view(day.market)['covered']
    row = read(client)['chips']['days'][-1]
    assert row['source'] == feed.TENCENT and row['turnover_pct'] == 2.5
    assert day.view()['next']['slot'] == 'focus'
    day.at('19:30', restart=True)
    assert not tasks.claim_next('unused')
    day.at('21:00')
    assert not day.view()['review']['turnover'] and not day.view()['review']['fields']['chips']
    assert calls == [[SYMBOL]]


def rates_source():
    from app.adapters import baostock_public
    return baostock_public


def test_batch_stops_after_denial_and_rejects_arbitrary_targets(same_day, monkeypatch):
    day, client, _ = same_day
    calls = []
    baostock_access.record_denial()

    def fetch(symbols, *, guard):
        calls.append(symbols)
        raise ProviderError('腾讯换手暂不可用')

    monkeypatch.setattr(feed, 'tencent', fetch)
    monkeypatch.setattr(prep, '_roster', lambda *_: [SYMBOL] + [f'{i:06d}.SZ' for i in range(100)])
    payload = {'scope': 'close_turnover', 'request_key': 'check-close'}
    assert client.post(PATH + '/prepare', json={**payload, 'symbols': [SYMBOL]}).status_code == 422
    response = client.post(PATH + '/prepare', json=payload)
    assert response.status_code == 200, response.text
    job = response.json()
    assert len(job['parameters']['symbols']) == 100
    assert client.post(PATH + '/prepare', json=payload).json()['job_id'] == job['job_id']
    assert day.run(closes.OPERATION)['status'] == 'partial'
    assert not tasks.claim_next('unused') and calls == [[SYMBOL]]
    assert baostock_access.restriction() and not read(client)['chips']['available']


def _fake_universe(day, monkeypatch):
    symbols = [SYMBOL, *(f'{i:06d}.SZ' for i in range(1, 100))]
    monkeypatch.setattr(prep, '_roster', lambda *_: symbols)

    def snapshot(batch, dates):
        return {s: [dict(day.market.stock[d], instrument_id=s) for d in dates] for s in batch}

    monkeypatch.setattr(day.market, 'stock_closes_for_turnover', snapshot, raising=False)
    return symbols


def test_bounded_full_roster_yields_and_replays_separate_proofs(same_day, monkeypatch):
    day, client, _ = same_day
    names = _fake_universe(day, monkeypatch)
    calls = []

    def quotes(symbols, *, guard):
        guard()
        calls.append(symbols)
        return {s: _quote(s) for s in symbols}

    monkeypatch.setattr(feed, 'tencent', quotes)
    job = closes.create(day.market)
    assert closes.create(day.market)['job_id'] == job['job_id']
    assert day.run(closes.OPERATION)['status'] == 'queued'
    tasks.change_task(job['job_id'], 'pause')
    assert not tasks.claim_next('paused')
    assert prep.view(day.market)['close_progress'] == {'checked': 40, 'added': 40, 'reused': 0}
    assert read(client)['chips']['days'][-1]['source'] == feed.TENCENT
    tasks.change_task(job['job_id'], 'resume')
    assert day.run(closes.OPERATION)['status'] == 'queued'
    assert day.run(closes.OPERATION)['status'] == 'succeeded'
    assert calls == [names[:40], names[40:80], names[80:]]
    assert prep.view(day.market)['close_progress'] == {'checked': 100, 'added': 100, 'reused': 0}
    assert not prep.view(day.market)['covered']
    # Reuse receipts from the original 40-stock batches on a new check.
    calls.clear()
    closes.create(day.market)
    for status in ['queued', 'queued', 'succeeded']:
        assert day.run(closes.OPERATION)['status'] == status
    assert not calls
    assert prep.view(day.market)['close_progress'] == {'checked': 100, 'added': 0, 'reused': 100}
    with connect() as db:
        proof, = closes.receipts(db, SYMBOL, [DAY])
    tape._object_path(proof['sha256']).write_bytes(b'damaged')
    assert not read(client)['chips']['available']
    assert prep.view(day.market, verify=True)['close_progress']['reused'] == 99 and not calls
    closes.create(day.market)
    assert day.run(closes.OPERATION)['status'] == 'queued'
    assert calls == [[SYMBOL]]
    assert read(client)['chips']['days'][-1]['source'] == feed.TENCENT


@pytest.mark.parametrize('change', ['cancel', 'revoke', '21:00', 'next-day'])
def test_lost_authorization_while_waiting_for_close_never_publishes(same_day, monkeypatch, change):
    day, client, _ = same_day
    register()
    baostock_access.record_denial()
    day.at('18:45')
    job = tasks.claim_next('chart')
    assert json.loads(job['parameters_json'])['operation'] == closes.OPERATION

    def change_during_request(symbols, *, guard):
        guard()
        if change == 'cancel':
            tasks.change_task(job['job_id'], 'cancel')
        elif change == 'revoke':
            prep.save({'on_open': True, 'after_close': False})
        elif change == '21:00':
            day.clock[0] = day.clock[0].replace(hour=21)
        else:
            from datetime import timedelta
            day.clock[0] += timedelta(days=1)
        return {SYMBOL: _quote()}

    monkeypatch.setattr(feed, 'tencent', change_during_request)
    with pytest.raises(tasks.TaskCancelled if change == 'cancel' else ValueError):
        worker.dispatch(job)
    with connect() as db:
        assert not closes.receipts(db, SYMBOL, [DAY])
    assert not read(client)['chips']['available']


@pytest.mark.parametrize('failure', ['stale', 'missing-action', 'vwap'])
def test_no_usable_close_stops_remaining_batches(same_day, monkeypatch, failure):
    day, client, _ = same_day
    _fake_universe(day, monkeypatch)
    if failure == 'missing-action':
        day.market.stock[DAY]['corporate_action'] = True
    if failure == 'vwap':
        day.market.stock[DAY]['amount'] = 480000
    calls = []

    def quotes(symbols, *, guard):
        calls.append(len(symbols))
        rows = {s: _quote(s) for s in symbols}
        for r in rows.values():
            if failure == 'stale':
                r['quote'] = r['quote'].replace(DAY.replace('-', ''), '20261019')
            elif failure == 'vwap':
                r['quote'] = r['quote'].replace('/240000~', '/480000~')
        return rows

    monkeypatch.setattr(feed, 'tencent', quotes)
    closes.create(day.market)
    assert day.run(closes.OPERATION)['status'] == 'partial'
    assert calls == [40] and not tasks.claim_next('again')
    assert prep.view(day.market)['close_progress']['checked'] == 40
    assert not read(client)['chips']['available']
    assert not prep.view(day.market)['close_progress']['added']


def test_sohu_denial_stops_earlier_pages_but_retains_verified_chunk(local, monkeypatch):
    market, client, _ = local
    calls = []

    def earlier(symbol, dates, *, guard):
        calls.append(dates)
        if len(calls) > 1:
            raise ProviderError('来源不可用')
        return _sohu(dates)

    monkeypatch.setattr(feed, 'sohu', earlier)
    create(client, 'chips')
    assert consume()['status'] == 'partial'
    assert calls == [market.dates[-90:], market.dates[-180:-90]]
    chips = read(client)['chips']
    assert chips['verified'] == 90 and chips['days'][-1]['source'] == feed.SOHU


def test_http_backoff_does_not_disable_other_providers(monkeypatch):
    monkeypatch.setattr(feed, '_next', {})
    calls = []

    def denied(request):
        calls.append(request.url.host)
        return httpx.Response(429)

    opts = {'guard': lambda: None, 'transport': httpx.MockTransport(denied)}
    with pytest.raises(ProviderError, match='429'):
        feed.tencent([SYMBOL], **opts)
    with pytest.raises(ProviderError, match='稍后'):
        feed.tencent([SYMBOL], **opts)
    with pytest.raises(ProviderError, match='429'):
        feed.sohu(SYMBOL, [DAY], **opts)
    assert calls == ['qt.gtimg.cn', 'q.stock.sohu.com']


def test_second_batch_outage_has_one_stop_record_and_no_phantom_checks(same_day, monkeypatch):
    day, _, _ = same_day
    _fake_universe(day, monkeypatch)
    calls = []

    def quotes(symbols, *, guard):
        calls.append(len(symbols))
        if len(calls) > 1:
            raise ProviderError('腾讯连接中断')
        return {s: _quote(s) for s in symbols}

    monkeypatch.setattr(feed, 'tencent', quotes)
    job = closes.create(day.market)
    assert day.run(closes.OPERATION)['status'] == 'queued'
    assert day.run(closes.OPERATION)['status'] == 'partial'
    assert calls == [40, 40] and not tasks.claim_next('again')
    view = prep.view(day.market)
    assert view['close_progress'] == {'checked': 40, 'added': 40, 'reused': 0}
    assert '待核 60 只' in view['jobs']['close_turnover']['message']
    with connect() as db:
        event, = db.execute('SELECT details_json FROM job_event WHERE job_id=? AND stage=?',
                            (job['job_id'], closes.STOPPED))
        assert json.loads(event[0]) == {'unchecked': 60}


def test_baostock_recovery_fills_market_days_while_retaining_verified_alternative(same_day, monkeypatch):
    from app.services import stock_turnover as rates
    from test_stock_turnover import session

    day, client, _ = same_day
    seen = []
    clock = [1_810_000_000_000]
    monkeypatch.setattr(baostock_access, 'now_ms', lambda: clock[0])
    monkeypatch.setattr(rates, 'HISTORY', 3)
    baostock_access.record_denial()
    monkeypatch.setattr(feed, 'tencent', lambda *a, **kw: {SYMBOL: _quote()})
    closes.create(day.market)
    assert day.run(closes.OPERATION)['status'] == 'succeeded'
    saved = read(client)['chips']['days'][-1]
    assert saved['source'] == feed.TENCENT and saved['turnover_pct'] == 2.5

    def primary(stamp, **options):
        seen.append((stamp, 'probe' in options))
        return session(stamp)

    monkeypatch.setattr(rates_source(), 'collect', primary)
    clock[0] += baostock_access.QUIET_MS
    rates.create(day.market, verify_access=True)
    for status in ['queued', 'queued', 'succeeded']:
        assert day.run(rates.OPERATION)['status'] == status
    first, second, last = day.market.dates[-3:]
    assert seen == [(first, True), (last, False), (second, False)]
    assert not baostock_access.restriction() and prep.view(day.market, verify=True)['covered'] == 3
    values = read(client)['chips']['days']
    assert values[-1] == saved and values[-2]['source'] == 'BaoStock'
    assert closes.create(day.market)['cache_hit'] and not tasks.claim_next('no_duplicate')


def test_opening_receipt_separates_the_existing_minute_gap(local, monkeypatch):
    market, client, _ = local
    enable(client)
    monkeypatch.setattr(feed, 'sina', lambda s, dates, *, guard: _sina(dates))
    # The earlier request already attempted minute data. Opening can only
    # request missing turnover, as when an old one-minute file is incomplete.
    old = tape.source.collect

    def no_minute(symbol, stamp, field, **options):
        if field in ('m1', 'intraday'):
            raise ProviderError('分钟不可用')
        return old(symbol, stamp, field, **options)

    monkeypatch.setattr(tape.source, 'collect', no_minute)
    create(client, 'minutes')
    assert consume()['status'] == 'partial'
    assert read(client)['opening']['missing'] == ['chips']
    assert open_chart(client, market).status_code == 200
    task = consume()
    assert task['status'] == 'partial' and read(client)['chips']['complete']
    with connect() as db:
        summary = db.execute('SELECT message FROM job_event WHERE job_id=? ORDER BY seq DESC LIMIT 1',
                             (task['job_id'],)).fetchone()[0]
    assert '换手已齐' in summary and '1 分钟' in summary and '资料仍有缺项' in summary
    assert '搜狐交叉核对' not in summary and '5 分钟' not in summary
