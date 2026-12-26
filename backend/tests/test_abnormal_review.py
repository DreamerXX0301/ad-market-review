"""Synthetic fixtures for dated public evidence and close-only comparisons."""
from __future__ import annotations

from copy import deepcopy
import json

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import core, worker
from app.adapters import abnormal_public as public
from app.adapters.providers import ProviderError
from app.main import app
from app.hosted import restricted
from app.services import task_service as tasks
from app.services.abnormal_review import collect, evidence, jobs, notice, read, rolling, rules, store
from test_platform import isolated as isolated
from test_stock_tape import Market, seed_head, DAY


def test_risk_markers_are_separate_from_direction_and_same_day_rules():
    days = ['2026-10-15', '2026-10-16', '2026-10-19', '2026-10-20']
    full = {'instrument_id': '688001.SH', 'event_type': '严重异动',
            'start_date': days[2], 'end_date': '2026-11-01', 'risk_marker': '*ST'}
    rows = [full.copy(), {**full, 'start_date': days[3]}, {**full, 'start_date': None},
            {**full, 'event_type': '重点监控'}, {**full, 'instrument_id': '688002.SH'},
            {**full, 'end_date': '2026-10-12'}]
    assert rules.risk_marker('＊ＳＴ合成甲') == '*ST'
    assert rules.risk_marker('ST合成') == 'ST'
    assert rules.risk_marker('合成ST') is None
    assert rules.risk_marker(None) is None
    events = [rules.disclosed('688001.SH', '*ST合成甲', days[idx], key, 'sse_star', code)
              for idx, key, code in [(1, 'up_100', '9'), (1, 'up_200', '11'), (2, 'down_50', '10')]]
    rules.attach(rows, events, days, days[3])
    assert [e['rule'] for e in rows[0]['trigger_rules']] == ['up_100', 'up_200']
    assert rows[0]['trigger_direction'] == 'up' and rows[0]['trigger_date'] == '2026-10-16'
    assert rows[1]['trigger_direction'] == 'down' and rows[1]['trigger_label'] == '10日跌幅偏离 -50%'
    assert all(row['trigger_rules'] == [] for row in rows[2:])
    rules.attach(rows, events, days, days[0])
    assert not any(row['trigger_rules'] for row in rows)
    rules.attach(rows, events, days[:2], days[1])
    assert rows[0]['trigger_date'] == days[1] and not rows[1]['trigger_rules']
    clash = {**events[2], 'trigger_date': days[1]}
    rules.attach(rows, [*events, clash], days, days[3])
    assert not rows[0]['trigger_rules']


def test_disclosure_allowlist_preserves_same_day_rules_excludes_bonds_and_short_term():
    star = {'TRADE_DATE': '20261020', 'SEC_CODE': '688001', 'SEC_ABBR': '合成', 'TYPE': '9'}
    verified, events = evidence.sse_events('sse_star', [star, star, {**star, 'TYPE': '2'},
                                          {**star, 'TYPE': '11'}], [DAY])
    assert verified == [DAY]
    assert [e['threshold_pct'] for e in events] == [100, 200]
    main = {'tradeDate': '20261020', 'secCode': '600001', 'secAbbr': '*ST合成',
            'secType': 'A', 'refType': 'Z8', 'abnormalStart': '20260909',
            'abnormalEnd': '20261020', 'secValue': '-70.01'}
    event = evidence.sse_events('sse_main', [main], [DAY])[1][0]
    assert event['measured_pct'] == -70.01 and event['risk_marker'] == '*ST'
    assert event['threshold_pct'] == -70 and event['period_start'] == '2026-09-09'
    for patch in [{'secCode': '113001'}, {'tradeDate': '20261019'}, {'secValue': '-50'},
                  {'secType': 'B'}, {'abnormalEnd': '20261021'}]:
        with pytest.raises(ValueError):
            evidence.sse_events('sse_main', [{**main, **patch}], [DAY])
    assert rules.rule('repeat_down_3')['threshold_pct'] is None
    assert rules.rule('repeat_up_4')['direction'] == 'up'
    assert rules.seat_rule('000001.SZ', '严重异常期间日收盘价格涨幅偏离值累计达到100%的证券') == 'up_100'
    assert rules.seat_rule('300001.SZ', '连续三个交易日内，涨幅偏离值累计达到30%的证券') is None
    assert rules.seat_rule('123001.SZ', '严重异常期间日收盘价格涨幅偏离值累计达到100%的证券') is None
    assert rules.seat_rule('688001.SH', '连续10个交易日内3次出现同负向异常波动的证券') == 'repeat_down_3'
    assert rules.seat_rule('600001.SH', '有价格涨跌幅限制的连续10个交易日内收盘价格跌幅偏离值累计达到-50%的证券') == 'down_50'
    assert rules.seat_rule('600001.SH', 'ST涨幅累计偏离') is None


def test_bj_never_assign_direction_without_same_stock_explicit_dated_issuer_text():
    reason = '北交所股票连续10个交易日内日收盘价涨跌幅偏离值累计达到+150%(-60%)'
    key = rules.seat_rule('920001.BJ', reason)
    event = rules.disclosed('920001.BJ', '合成', DAY, key, 'eastmoney_lhb', reason)
    assert event['direction'] == 'unknown' and event['threshold_pct'] is None
    statement = ('证券代码：920001 证券简称：合成 股票交易严重异常波动公告 公司股票连续 5 个交易日'
                 '（2026年10月14日至2026年10月20日）内日收盘价跌幅偏离值累计达到61.37%，'
                 '根据有关规定，属于股票交易严重异常波动情形。')
    parsed = notice.parse(event, statement)
    assert parsed['direction'] == 'down' and parsed['measured_pct'] == -61.37
    assert parsed['threshold_pct'] == -60
    up = statement.replace('跌幅', '涨幅').replace('61.37', '151.12')
    assert notice.parse(event, up)['threshold_pct'] == 150
    for wrong in [statement.replace('920001', '920002'), statement.replace('20日', '19日'),
                  statement.replace('61.37', '59.99'), statement + up, statement.replace('跌幅', '涨跌幅')]:
        with pytest.raises(ValueError):
            notice.parse(event, wrong)
    preferred = {**event, **parsed, 'source': 'cninfo'}
    assert read._unique([event, preferred, deepcopy(event)]) == [preferred]


def test_reference_uses_correct_index_subinterval_tick_and_previous_close_points():
    assert [rolling.benchmark(s) for s in ('688001.SH', '600001.SH', '000001.SZ', '301001.SZ',
                                           '920001.BJ', '123001.SZ')] == [
        '000688.SH', '000002.SH', '399107.SZ', '399102.SZ', None, None]
    days = Market().dates[-11:]
    prices = [700, 500, 610, 670, 725, 784, 853, 907, 924, 960, 955]
    levels = [10000000] * 11
    row = rolling.reference(prices, levels, days, 'up_100', 10)
    assert row['reference_price'] == 10.00 and row['period_sessions'] == 9 and row['base_date'] == days[1]
    assert row['gap_pp'] == pytest.approx((10 - 9.55) / 9.60 * 100)
    assert row['change_pct'] == pytest.approx(-5 / 960 * 100, abs=1e-6)
    assert row['reference_pct'] == pytest.approx(40 / 960 * 100)
    assert row['deviation_pct'] == 91
    # A line a fraction of a cent above 10 must round up. At the line it is
    # no longer a near miss. A high target is outside the displayed range.
    levels[-1] += 1
    assert rolling.reference(prices, levels, days, 'up_100', 10)['reference_price'] == 10.01
    assert rolling.reference([*prices[:-1], 1001], levels, days, 'up_100', 10) is None
    assert rolling.reference([*prices[:-2], 805, 825], levels, days, 'up_100', 10) is None
    with pytest.raises(ValueError):
        rolling.points([{'date': days[0], 'close': 2}] * 2, days)
    with pytest.raises(ValueError):
        rolling.points([{'date': days[0], 'close': 'nan'}], days)


def test_same_stock_30d_rolling_can_cross_an_old_disclosure_but_never_confirms_a_trigger():
    days = Market().dates[-31:]
    prices = [500] + [820] * 10 + [1050] * 18 + [1450, 1420]
    levels = [10000000] * 30 + [10200000]
    row = rolling.reference(prices, levels, days, 'up_200', 20)
    assert row['reference_price'] == 15.10 and row['deviation_pct'] == 182
    measurement = {'items': [{**row, 'instrument_id': '688001.SH', 'date': days[-1]}]}
    event = rules.disclosed('688001.SH', '合成甲', days[13], 'up_100', 'sse_star', '9')
    marked = read._with_reset_note(measurement, [event])
    assert marked['items'][0]['crossed_disclosure_date'] == days[13]
    assert 'crossed_disclosure_date' not in measurement['items'][0]
    assert 'trigger_date' not in marked['items'][0]


def test_original_quotes_gaps_and_ex_dates_are_never_filled(monkeypatch):
    market = Market()
    days = market.dates[-31:]
    symbol = '600001.SH'
    stock = {'instrument_id': symbol, 'kind': 'stock', 'asset_type': 'a-share', 'list_date': '2018-10-01', 'name': '合成'}
    monkeypatch.setattr(market, 'instruments', lambda limit: [stock], raising=False)
    quotes = {d: 9.6 for d in days}
    quotes[days[-11]] = 5
    monkeypatch.setattr(rolling, '_closes', lambda *_: {symbol: quotes})
    actions = []
    monkeypatch.setattr(market, 'action_dates_for_instruments', lambda symbols: {symbol: actions}, raising=False)
    def calculate():
        return rolling.calculate(market, days, {'000002.SH': {'levels': [10000000]*31}})
    assert calculate()['items'][0]['reference_price'] == 10
    actions.append(days[-5])
    result = calculate()
    assert result['items'] == [] and result['coverage']['up_100']['action_gap'] == 1
    actions.clear()
    quotes.pop(days[-4])
    assert calculate()['coverage']['up_100']['quote_gap'] == 1
    assert not calculate()['items']


def test_public_transport_verifies_bounds_pagination_and_callback():
    plan = public.QUERIES['sse_star'][1]
    item = {'TYPE': '9', 'SEC_CODE': '688001', 'SEC_ABBR': '合成', 'TRADE_DATE': '20261020'}
    page = {'sqlId': plan, 'pageHelp': {'data': [item], 'pageSize': 1000, 'pageNo': 1, 'pageCount': 1, 'total': 1}}

    def response(req):
        assert req.url.host == 'query.sse.com.cn' and req.url.params['sqlId'] == plan
        assert req.url.params['endDate'] == '20261020'
        return httpx.Response(200, text='callback(' + json.dumps(page) + ');')

    guards = []
    rows, receipts = public.disclosures('sse_star', [DAY], guard=lambda: guards.append(1),
                                         transport=httpx.MockTransport(response))
    assert rows == [item] and len(receipts[0]) == 64 and len(guards) == 2
    page['pageHelp']['total'] = 2
    with pytest.raises(ValueError):
        public.disclosures('sse_star', [DAY], guard=lambda: None, transport=httpx.MockTransport(response))
    with pytest.raises(ValueError):
        public.disclosures('sse_star', [DAY], guard=lambda: None, transport=httpx.MockTransport(
            lambda _: httpx.Response(200, text='callback({});other()')))
    with pytest.raises(ProviderError):
        public.disclosures('sse_star', [DAY], guard=lambda: None, transport=httpx.MockTransport(
            lambda _: httpx.Response(302, headers={'Location': 'https://example.invalid/other'})))


def test_lhb_refuses_duplicate_records_and_rejects_out_of_scope_index():
    row = {'SECUCODE': '000001.SZ', 'SECURITY_CODE': '000001', 'TRADE_ID': 'fixture',
           'SECURITY_NAME_ABBR': '合成', 'TRADE_DATE': DAY, 'EXPLANATION': '严重异常期间日收盘价格涨幅偏离值累计达到100%的证券'}
    def answer(req):
        return httpx.Response(200, json={'success': True, 'code': 0, 'result': {
            'count': 2, 'pages': 1, 'data': [row, row]}})
    with pytest.raises(ValueError):
        public.leaderboard([DAY], guard=lambda: None, transport=httpx.MockTransport(answer))
    valid, reasons = evidence.leaderboard_events([row])
    assert valid == [DAY] and reasons[0]['threshold_pct'] == 100
    with pytest.raises(KeyError):
        public.index_bars('000001.SH', [DAY], guard=lambda: None)
    with pytest.raises(ValueError):
        public.index_bars('399107.SZ', [DAY], guard=lambda: None, transport=httpx.MockTransport(
            lambda _: httpx.Response(200, json={'code': 1})))


def test_notice_does_not_follow_untrusted_directory_links(monkeypatch):
    from app.adapters import stock_notices
    seen = []
    item = {'instrument_id': '920001.BJ', 'published_date': DAY, 'title': '股票交易严重异常波动公告',
            'announcement_id': '1000000001', 'document_url': 'https://example.invalid/from-directory.pdf'}
    monkeypatch.setattr(stock_notices, 'collect', lambda *a, **kwargs: {'items': [item]})
    with pytest.raises(ValueError):
        public.issuer_notice('920001.BJ', DAY, guard=lambda: None, transport=httpx.MockTransport(seen.append))
    assert not seen


@pytest.fixture
def manual(isolated, monkeypatch):
    market = Market()
    seed_head(market.snapshot)
    monkeypatch.setattr(core, 'get_market', lambda: market)
    monkeypatch.setattr(market, 'verify_condition_sources', lambda: True, raising=False)
    requests = []

    def disclosures(board, days, **kwargs):
        kwargs['guard']()
        requests.append(board)
        if board == 'sse_main':
            raise ProviderError('合成缺档')
        records = [{'TYPE': '9' if day == DAY else '2', 'SEC_CODE': '688001',
                    'SEC_ABBR': '合成', 'TRADE_DATE': day.replace('-', '')} for day in days]
        return records, ['a'*64]

    def seats(days, **kwargs):
        kwargs['guard']()
        requests.append('eastmoney_lhb')
        return [{'TRADE_DATE': day, 'SECUCODE': '000001.SZ', 'SECURITY_NAME_ABBR': '合成乙',
                 'EXPLANATION': '严重异常期间日收盘价格涨幅偏离值累计达到100%的证券'
                 if day == DAY else '日振幅值达到15%的前5只证券'} for day in days], ['b'*64]

    def measurements(market, days, benchmarks):
        requests.append('measure')
        return {'date': days[-1], 'items': [], 'benchmarks': benchmarks, 'coverage': {}}

    monkeypatch.setattr(public, 'disclosures', disclosures)
    monkeypatch.setattr(public, 'leaderboard', seats)
    monkeypatch.setattr(collect, '_benchmark', lambda *args: {'levels': [100] * 31})
    monkeypatch.setattr(rolling, 'calculate', measurements)
    return market, requests


def _execute(expected):
    row = tasks.claim_next('review-test', source_check_operation=store.OPERATION)
    assert row['job_id'] == expected
    worker.dispatch(row)
    return tasks.task_view(expected, view='workbench')


def test_manual_grant_dedup_snapshot_no_future_and_skip_accepted_on_retry(manual, monkeypatch):
    market, calls = manual
    client = TestClient(app)
    route = '/api/v1/market/abnormal/jobs'
    assert restricted('POST', route) and not restricted('GET', '/api/v1/market/abnormal')
    body = {'date': DAY, 'request_key': 'manual-proof-1'}
    assert client.post(route, json={**body, 'operation': 'other'}).status_code == 422
    assert client.post(route, json={**body, 'date': '2026-10-18'}).status_code == 422
    first = client.post(route, json=body)
    assert first.status_code == 200, first.text[:300]
    task = first.json()['task_id']
    assert client.post(route, json=body).json()['task_id'] == task and not calls
    assert _execute(task)['status'] == 'partial'
    assert calls == ['sse_main', 'sse_star', 'eastmoney_lhb', 'measure']
    calls.clear()
    base = {'items': [], 'monitor_observed_date': None}
    read.enrich(base, market, market.status(), DAY)
    report = base['abnormal_review']
    assert len(report['recent']) == 2 and report['rolling']['date'] == DAY
    assert report['coverage']['sse_main']['verified_days'] == []
    assert len(report['coverage']['sse_star']['verified_days']) == 30
    old = {'items': [], 'monitor_observed_date': None}
    read.enrich(old, market, market.status(), market.dates[-2])
    assert not old['abnormal_review']['recent'] and old['abnormal_review']['rolling'] is None
    assert not calls
    assert not store.load([DAY], 'other-snapshot')[2]
    assert client.post(route, json={**body, 'date': market.dates[-2]}).status_code == 409
    again = client.post(route, json={**body, 'request_key': 'manual-proof-2'}).json()
    assert _execute(again['task_id'])['status'] == 'partial' and calls == ['sse_main']
    assert store.load([DAY], market.snapshot)[2] is not None
    # Only the damaged board is suppressed; no retrieval during reads.
    with core.connect() as db:
        pointer = store.head(db, store.slot(DAY))['sse_star']
    (store.store().root / pointer['record_ref']).write_text('{}')
    checked, events, measured, _ = store.load([DAY], market.snapshot)
    assert not checked['sse_star'] and len(events) == 1 and measured
    assert calls == ['sse_main']
    monkeypatch.setenv('SHIXU_HOSTED', '1')
    with pytest.raises(HTTPException) as exc:
        jobs.create(jobs.Request(**body))
    assert exc.value.status_code == 403


def test_changed_generation_and_expired_owner_cannot_dispatch_or_publish(manual):
    market, calls = manual
    request = jobs.Request(date=DAY, request_key='frozen')
    task = jobs.create(request)
    row = tasks.claim_next('owner-a', source_check_operation=store.OPERATION)
    assert task['task_id'] == row['job_id']
    with pytest.raises(tasks.TaskCancelled):
        collect.execute({**row, 'lease_owner': 'other'})
    with core.connect() as db:
        db.execute("UPDATE job SET lease_expires_at_ms=1 WHERE job_id=?", (row['job_id'],))
    with pytest.raises(tasks.TaskCancelled):
        collect.execute(row)
    market.snapshot = 'market-next'
    with pytest.raises(ValueError):
        collect.execute(row)
    assert not calls and not store.load([DAY], market.snapshot)[1]
