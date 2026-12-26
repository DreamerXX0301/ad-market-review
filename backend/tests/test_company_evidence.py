"""All values and titles here are offline fixtures. Product reads have no collection side effects."""
from contextlib import contextmanager
from datetime import datetime
import json

from fastapi import HTTPException
from fastapi.testclient import TestClient
import pytest

from app import main
from app.analytics.company_evidence import ANNUAL_SOURCE, CHINA, Material, filing_kind
from app.core import connect, digest, dumps
from app.services import company_evidence as service, market_service
from test_platform import isolated
from test_stock_notices import desk
from test_stock_tape import local, consume, create

DAY = '2026-10-20'
SYMBOL = '000818.SZ'
STAMP = DAY + 'T18:30:00+08:00'
PATH = '/api/v1/market/company-evidence'
LETTER = '关于公司收到中国证券监督管理委员会《立案告知书》的公告'
PENDING = '关于本公司被中国证监会立案调查尚未结案的风险提示公告'
CLOSING = '关于公司收到中国证监会《结案通知书》的公告'


def millis(value):
    return int(datetime.fromisoformat(value).replace(tzinfo=CHINA).timestamp() * 1000)


def annual(year, profit, **changes):
    return {'year': year, 'profit': profit, 'published_date': f'{year + 1}-03-02', 'source': ANNUAL_SOURCE,
            'url': f'https://data.eastmoney.com/stockcalendar/{SYMBOL[:6]}.html', **changes}


def notice(title, day='2026-09-12', key='1234', **changes):
    return {'announcement_id': key, 'title': title, 'published_date': day,
            'url': f'https://www.cninfo.com.cn/new/disclosure/detail?stockCode={SYMBOL[:6]}'
                   f'&announcementId={key}&orgId=fixture&announcementTime={day}', **changes}


def receipt(**changes):
    return {'instrument_id': SYMBOL, 'as_of': DAY, 'fetched_at': STAMP, 'annual': [], 'notices': [],
            'notice_start': '2023-10-21', 'notice_end': DAY, 'notice_complete': False, **changes}


def project(*, day=DAY, latest=False, **changes):
    return service._item(SYMBOL, day, 'snapshot', [], receipt(as_of=day, **changes),
                         latest=latest, writable=latest, now='2026-11-01T00:00:00.000+08:00')


@pytest.mark.parametrize('profits,expected,years,risk', [
    ([], 'unknown', 0, []), ([0, -2], 'flat', 0, []), ([0.01, -2], 'profit', 1, []),
    ([-0.01, 0], 'loss', 1, []), ([-1, -2], 'loss_streak', 2, ['loss_streak']),
    ([-1, -2, -3, -4, -5], 'loss_streak', 5, ['loss_streak']),
    ([200, 100], 'profit_streak', 2, []), ([144, 120, 100], 'outstanding', 3, []),
    ([144, 120, 100, -1], 'outstanding', 3, []), ([144, 120, 101], 'profit_streak', 3, []),
    ([143.999, 120, 100], 'profit_streak', 3, []), ([144, 120, 0, 99], 'profit_streak', 2, []),
])
def test_annual_streaks_use_only_consecutive_years_and_unrounded_positive_bases(profits, expected, years, risk):
    result = project(annual=[annual(2025 - i, value) for i, value in enumerate(profits)])['dated']
    assert (result['annual']['state'], result['annual']['streak'], result['risk_reasons']) == (expected, years, risk)
    assert [r['profit'] for r in result['annual']['rows']] == profits


@pytest.mark.parametrize('changes', [
    {'profit': False}, {'profit': '123'}, {'profit': None}, {'profit': float('nan')}, {'profit': float('inf')},
    {'source': 'other'}, {'unit': '万元'}, {'currency': 'USD'}, {'year': 2025.0},
    {'period': 'quarterly', 'basis': 'Q4'}, {'period': 'forecast'}, {'basis': 'H1'},
    {'published_date': '2026-02-30'}, {'published_date': '2025-11-05'}, {'published_date': '2026-10-21'},
    {'updated_date': '2026-10-21'}, {'updated_date': '2026-01-01'}, {'instrument_id': '000819.SZ'},
    {'url': 'https://data.eastmoney.com/stockcalendar/000819.html'}, {'url': 'javascript:alert(1)'},
    {'fetched_at': '2026-10-21T00:00:00+08:00'},
])
def test_missing_or_noncomparable_latest_fy_never_inherits_a_label(changes):
    rows = [{**annual(2025, -99), **changes}, annual(2024, -10), annual(2023, -20)]
    value = project(annual=rows)['dated']
    assert value['annual']['state'] == 'unknown' and value['risk_reasons'] == []
    assert '2025' in value['annual']['reason']
    assert all(item['year'] != 2025 for item in value['annual']['rows'])


def test_gaps_duplicates_and_report_season():
    rows = [annual(2025, -50), annual(2023, -100)]
    series = project(annual=rows)['dated']['annual']
    assert series['state'] == 'loss' and '2024' in series['reason']
    duplicate = project(annual=rows + [annual(2025, 2)])['dated']['annual']
    assert duplicate['state'] == 'unknown' and '重复' in duplicate['reason']
    invalid = project(annual=rows + [annual(2025, None)])['dated']['annual']
    assert invalid == duplicate
    inverted = project(annual=rows + [annual(2024, -1, published_date='2026-04-01')])['dated']['annual']
    assert inverted['state'] == 'loss' and '顺序' in inverted['reason']
    old = [annual(2024, 10), annual(2023, 9)]
    early = dict(day='2026-03-23', fetched_at='2026-03-18T16:00:00+08:00')
    assert project(**early, annual=old)['dated']['annual']['state'] == 'profit_streak'
    assert project(**early, annual=old + [annual(2025, -1)])['dated']['annual']['state'] == 'loss'
    assert project(**early, annual=old + [annual(2025, None)])['dated']['annual']['state'] == 'unknown'
    future = annual(2025, -1, published_date='2026-04-01')
    assert project(**early, annual=old + [future])['dated']['annual']['state'] == 'profit_streak'
    mismatch = [annual(2025, 9), annual(2024, 8, basis='Q4')]
    assert project(annual=mismatch)['dated']['annual']['state'] == 'unknown'
    assert project(day='2026-05-06', fetched_at='2026-05-06T12:00:00+08:00', annual=old)['dated']['annual']['state'] == 'unknown'


@pytest.mark.parametrize('title', [
    '关于公司控股股东被中国证监会立案调查的公告', '关于参股子公司收到立案告知书的公告',
    '关于公司董事长收到中国证券监督管理委员会立案告知书的公告', '关于公司实控人被立案调查的公告',
    '关于公司收到对控股股东立案告知书的公告', '关于收到中国证券监督管理委员会立案告知书的公告',
    '关于控股股东公司被中国证监会立案调查的公告', '关于公司收到年报问询函的公告',
    '关于公司被中国证监会立案调查的澄清公告', '关于公司未收到立案告知书的公告',
    '关于公司被中国证监会立案调查的传闻说明公告', '关于公司收到中国证监会行政处罚决定书的公告',
    '关于公司对侵权行为提起诉讼并获法院立案的公告', '关于公司报案公安机关立案调查的公告',
    '关于公司收到立案通知书的公告', '关于公司收到结案通知书的公告',
    '关于公司近五年不存在被证监会立案调查的说明', '关于公司被中国证监会立案调查的公告（更正）',
    '关于公司收到监管函暨股东增持的公告', '关于公司股东及董事收到立案告知书的公告',
    '关于公司及董事收到中国证监会立案告知书的公告', None, 123,
])
def test_regulatory_topic_or_non_company_subject_never_proves_a_filing(title):
    assert filing_kind(title) is None


@pytest.mark.parametrize('title', [
    LETTER, '关于公司及相关人员收到立案告知书的公告', '关于本公司收到中国证监会下发的《立案告知书》的公告',
    '关于中国证监会对公司立案调查的公告', '关于公司被证监会立案调查的进展暨风险提示公告',
])
def test_exact_company_title_alone_does_not_prove_an_open_case(title):
    result = project(notices=[notice(title)])['dated']
    assert result['investigation']['state'] == 'filed' and result['risk_reasons'] == []


def test_pending_and_closure_require_literally_disclosed_evidence_with_unambiguous_dates():
    a, b = notice(LETTER), notice(PENDING, '2026-09-22', '2')
    c = notice(CLOSING, '2026-09-23', '3')
    assert project(notices=[c])['dated']['investigation']['state'] == 'unknown'
    open_case = project(notices=[b, a], annual=[annual(2025, -2), annual(2024, -3)])['dated']
    assert open_case['risk_reasons'] == ['loss_streak', 'pending']
    closed = project(notices=[c, a, b, a])['dated']
    assert closed['investigation']['state'] == 'closed'
    assert closed['risk_reasons'] == [] and closed['investigation']['count'] == 3
    assert closed['investigation']['events'][0]['url'] == c['url']
    assert project(notices=[a, b, notice(CLOSING, '2026-09-22', '3')])['dated']['investigation']['state'] == 'filed'
    assert project(notices=[notice('关于公司被中国证监会立案调查已结案的公告')])['dated']['investigation']['state'] == 'closed'
    future = notice(CLOSING, '2026-10-21', '4')
    assert project(notices=[b, future])['dated']['investigation']['state'] == 'pending'
    conflicting = project(notices=[b, notice('关于公司股东被立案的公告', '2026-09-22', '2')])['dated']
    assert conflicting['investigation']['state'] == 'unknown' and not conflicting['risk_reasons']


def test_later_receipt_cannot_merge_profits_across_sources_or_mutate_the_archive():
    prior = Material('fuyao', STAMP, annual=[
        annual(2024, -22, source='fuyao', url=None),
        annual(2023, -31, source='fuyao', url=None),
    ])
    original = [prior]
    value = service._item(SYMBOL, DAY, 'snapshot', original, receipt(annual=[annual(2025, -10)]),
                          latest=True, writable=True, now='2026-10-21T00:00:00.000+08:00')
    assert value['dated']['annual']['state'] == 'loss'
    assert [r['year'] for r in value['dated']['annual']['rows']] == [2025]
    assert original == [prior] and prior.fetched_at == STAMP
    wrong = project(latest=True, snapshot_id='stale', annual=[annual(2025, -10)])
    assert wrong['dated']['fetched_at'] is None


@pytest.mark.parametrize('status,can_verify', [
    ('queued', False), ('running', False), ('paused', False), ('succeeded', False),
    ('no_change', False), ('cancelled', True), ('partial', True), ('failed', True),
])
def test_current_receipt_limits_actions_even_if_an_old_client_omitted_the_flag(status, can_verify):
    job = {'job_id': 'test_1', 'status': status}
    item = project(latest=True, task=job)
    assert item['task'] == job and item['can_verify'] is can_verify
    assert project(latest=True, task=job, can_verify=False)['can_verify'] is False
    assert project(latest=True, task=job, cache_hit=True)['can_verify'] is False


@pytest.mark.parametrize('changes', [
    {'url': 'https://www.cninfo.com.cn.example.org/'}, {'source': 'unknown'}, {'announcement_id': '12A'},
    {'instrument_id': '000819.SZ'}, {'official_document': False}, {'published_date': '2026-09-10'},
    {'url': notice(LETTER)['url'].replace('000818', '000819')},
    {'url': notice(LETTER)['url'] + '&stockCode=000818'}, {'url': notice(LETTER)['url'] + '&key=private'},
])
def test_notice_identity_and_link_are_not_trusted_from_an_arbitrary_title(changes):
    x = {**notice(LETTER), **changes}
    assert project(notices=[x])['dated']['investigation']['events'] == []


def test_local_visibility_is_distinct_from_published_date_and_current_lookup():
    late = dict(fetched_at='2026-10-20T16:00:00Z', annual=[annual(2025, -1)], notices=[notice(LETTER)])
    latest = project(latest=True, **late)
    assert latest['dated']['annual']['state'] == 'unknown' and not latest['dated']['investigation']['events']
    assert latest['latest']['fetched_at'].startswith('2026-10-21T00:00:00')
    assert latest['latest']['annual']['state'] == 'loss'
    assert latest['latest']['investigation']['state'] == 'filed'
    for stamp in ('2026-10-20T16:00:00Z', '2026-10-20T15:00:00', 'not-a-date', '2026-12-03T11:00:00+08:00'):
        past = project(**{**late, 'fetched_at': stamp})
        assert past['latest'] is None and past['dated']['fetched_at'] is None
        assert not past['can_verify'] and LETTER not in dumps(past)


def test_reused_receipt_does_not_extend_its_frozen_dates_or_task_to_the_next_close():
    r = receipt(as_of='2026-10-19', annual=[annual(2025, -1, updated_date=DAY)],
                notices=[notice(LETTER, DAY)], task={'job_id': 'test', 'status': 'succeeded'})
    row = service._item(SYMBOL, DAY, 'snapshot', [], r, latest=True, writable=True,
                        now='2026-10-21T00:00:00.000+08:00')
    assert row['can_verify'] and row['task'] is None
    assert not row['dated']['annual']['rows'] and not row['dated']['investigation']['events']


class Market:
    snapshot = 'published'

    def __init__(self):
        self.master = {f'{n:06d}.SZ': {'instrument_id': f'{n:06d}.SZ', 'kind': 'stock'} for n in range(810, 830)}
        self.master['000001.SH'] = {'instrument_id': '000001.SH', 'kind': 'index'}

    def status(self):
        return {'snapshot_id': self.snapshot, 'data_end': DAY, 'ready': True}

    def reference(self):
        return {'master': self.master}

    def calendar(self):
        return ['2026-10-19', DAY]


@pytest.fixture
def api(isolated, monkeypatch):
    market = Market()
    monkeypatch.setattr(market_service, 'get_market', lambda: market)
    monkeypatch.setattr(service, 'now_ms', lambda: millis('2026-10-21T10:00:00'))
    return market, TestClient(main.app)


def test_router_is_read_only_and_rejects_missing_or_wrong_scope(api):
    market, client = api
    response = client.get(PATH, params={'date': DAY, 'instrument_ids': SYMBOL})
    assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
    view = response.json()
    assert view['date'] == DAY and view['snapshot_id'] == market.snapshot and view['version'] == service.VERSION
    row = view['items'][SYMBOL]
    assert row['dated']['annual']['state'] == 'unknown' and row['dated']['investigation']['state'] == 'unknown'
    assert view['data_end'] == DAY and isinstance(view['verification_available'], bool)
    without_provider = service.read(DAY, SYMBOL)
    assert not without_provider['verification_available'] and not without_provider['items'][SYMBOL]['can_verify']
    for invalid, code in [('000001.SH', 422), ('000818', 422), ('000818.SZ,000818.SZ', 422),
                          ('000888.SZ', 404), (','.join(f'{i:06d}.SZ' for i in range(21)), 422)]:
        assert client.get(PATH, params={'date': DAY, 'instrument_ids': invalid}).status_code == code
    mixed = client.get(PATH, params={'date': DAY, 'instrument_ids': SYMBOL + ',000888.SZ,000001.SH'})
    assert mixed.status_code == 200 and list(mixed.json()['items']) == [SYMBOL]
    assert client.get(PATH, params={'date': '2026-10-18', 'instrument_ids': SYMBOL}).status_code == 422
    with connect() as db:
        assert db.execute('SELECT COUNT(*) FROM job').fetchone()[0] == 0


def test_one_bounded_batch_no_per_symbol_queries_and_no_metadata_exposure(api, monkeypatch):
    market, _ = api
    statements, calls = [], []

    @contextmanager
    def traced():
        with connect() as db:
            db.execute('PRAGMA query_only=ON')
            db.set_trace_callback(statements.append)
            yield db
    monkeypatch.setattr(service, 'connect', traced)

    def read_many(db, symbols, day, snapshot):
        assert db.execute('PRAGMA query_only').fetchone()[0] == 1
        calls.append((symbols, day, snapshot))
        return {SYMBOL: receipt(annual=[annual(2025, -1)], private_field='must-never-appear',
                                task={'job_id': 'job_1', 'status': 'running', 'token': 'not-public'})}

    ids = list(market.master)[:20]
    result = service.read(DAY, ','.join(ids), read_many=read_many)
    assert result['verification_available']
    assert calls == [(ids, DAY, market.snapshot)] and len(result['items']) == 20
    assert len([s for s in statements if s.lstrip().upper().startswith(('WITH', 'SELECT'))]) == 4
    row = result['items'][SYMBOL]
    assert row['dated']['annual']['state'] == 'loss'
    assert not row['can_verify'] and row['task'] == {'job_id': 'job_1', 'status': 'running'}
    assert not any(s in dumps(result) for s in ('must-never-appear', 'not-public'))
    assert result['items'][ids[0]]['can_verify']
    monkeypatch.setenv('SHIXU_HOSTED', '1')
    assert not service.read(DAY, SYMBOL, read_many=read_many)['items'][SYMBOL]['can_verify']
    monkeypatch.setenv('SHIXU_HOSTED', '0')
    older = service.read('2026-10-19', SYMBOL, read_many=read_many)['items'][SYMBOL]
    assert not older['can_verify'] and not older['task'] and not older['dated']['annual']['rows']

    def switched(*args):
        market.snapshot = 'new-generation'
        return {}
    with pytest.raises(HTTPException) as conflict:
        service.read(DAY, SYMBOL, read_many=switched)
    assert conflict.value.status_code == 409


def test_research_evidence_hash_period_and_expiry_are_checked_without_renewal(api):
    _, client = api
    fetched = millis('2026-10-20T09:00:00')
    published = millis('2026-03-30')
    income = {'report_period': '2025-12-31', 'period': 'annual', 'currency': 'CNY', 'source': 'fuyao',
              'thscode': SYMBOL, 'fiscal_period': 'FY', 'fiscal_year': 2025,
              'period_end_ms': millis('2025-12-31'), 'published_at_ms': published, 'report_date_ms': published,
              'parent_holder_net_profit': -1000001.25, 'net_profit': 999, 'unit': 'CNY；basic_eps为元/股'}
    item = {'kind': 'financial_income', 'source': 'fuyao', 'instrument_id': SYMBOL, 'data': income,
            'content_hash': digest(income), 'fetched_at_ms': fetched, 'published_at_ms': published,
            'report_period': '2025-12-31'}
    raw = notice(LETTER, instrument_id=SYMBOL, official_document=True, published_at_ms=millis('2026-09-12'), source='cninfo')
    announcement = {'kind': 'announcement', 'data': raw, 'content_hash': digest(raw),
                    'fetched_at_ms': fetched, **raw}
    report = {'schema_version': 2, 'instrument': {'instrument_id': SYMBOL}, 'research_as_of_ms': fetched,
              'created_at_ms': fetched, 'data_cutoff': DAY, 'frozen_plan': {'target_date': DAY, 'instrument_id': SYMBOL},
              'announcements': {'coverage': {'requested_start': '2025-10-21', 'requested_end': DAY,
                                              'accepted_count': 1, 'complete': True}},
              'evidence': [item, announcement], 'private_notes': 'must-never-appear'}

    def check(expiry=millis('2026-10-26')):
        with connect() as db:
            db.execute('DELETE FROM research_report')
            db.execute("""INSERT INTO research_report(report_id,instrument_id,data_cutoff,created_at_ms,report_json,
                       snapshot_refs_json,last_accessed_at_ms,expires_at_ms) VALUES ('saved',?,?,?,?, '{}',?,?)""",
                       (SYMBOL, DAY, fetched, dumps(report), fetched, expiry))
        response = client.get(PATH, params={'date': DAY, 'instrument_ids': SYMBOL})
        assert response.status_code == 200 and 'must-never-appear' not in response.text
        with connect() as db:
            row = db.execute('SELECT last_accessed_at_ms,expires_at_ms FROM research_report').fetchone()
            assert tuple(row) == (fetched, expiry)
        return response.json()['items'][SYMBOL]['dated']

    result = check()
    assert result['annual']['state'] == 'loss'
    assert result['annual']['rows'][0]['profit'] == -1000001.25
    assert result['investigation']['state'] == 'filed'
    assert check(expiry=fetched)['annual']['state'] == 'unknown'
    income['parent_holder_net_profit'] = -999999
    assert check()['annual']['state'] == 'unknown'
    income.update(period='quarterly', fiscal_period='Q4')
    item['content_hash'] = digest(income)
    assert check()['annual']['state'] == 'unknown'
    raw['title'] = PENDING
    assert check()['investigation']['state'] == 'unknown'


def test_manual_archive_uses_original_sha_without_issuing_or_touching_jobs(local, monkeypatch):
    from app.adapters import stock_tape
    from app.services import stock_tape as tape, stock_tape_objects, task_service
    market, client, hits = local
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromisoformat(STAMP).astimezone(tz)

    monkeypatch.setattr(task_service, 'now_ms', lambda: millis(STAMP))
    monkeypatch.setattr(service, 'now_ms', lambda: millis(STAMP))
    monkeypatch.setattr(tape, 'datetime', Clock)
    monkeypatch.setattr(market, 'reference', lambda: {'master': {SYMBOL: market.instrument(SYMBOL)}}, raising=False)
    collect = stock_tape.collect

    def with_filing(*args, **kwargs):
        value = collect(*args, **kwargs)
        value['items'][0]['title'] = LETTER
        return value
    monkeypatch.setattr(stock_tape, 'collect', with_filing)
    assert create(client, 'notices').status_code == 200
    consume()
    assert hits == ['notices']
    response = client.get(PATH, params={'date': DAY, 'instrument_ids': SYMBOL}).json()['items'][SYMBOL]
    assert (response['latest'] or response['dated'])['investigation']['state'] == 'filed'
    with connect() as db:
        sha = db.execute("""SELECT json_extract(details_json,'$.notices.sha256')
                            FROM job_event WHERE stage='stock-tape-v1'""").fetchone()[0]
    stock_tape_objects.object_path(sha).write_bytes(b'invalid')
    value = client.get(PATH, params={'date': DAY, 'instrument_ids': SYMBOL}).json()['items'][SYMBOL]
    assert value['latest'] is None and value['dated']['investigation']['state'] == 'unknown'
    assert hits == ['notices']


def test_recent_notices_recheck_the_only_receipt_and_expire_without_reissuing_it(desk, monkeypatch):
    from app.services import stock_notices, stock_view_cache as cache, task_service
    from test_stock_notices import request, run

    market, client, seen, page, hits = desk
    now = millis(STAMP)
    for module in (service, stock_notices, cache, task_service):
        monkeypatch.setattr(module, 'now_ms', lambda: now)
    monkeypatch.setattr(market, 'reference', lambda: {'master': {SYMBOL: market.instrument(SYMBOL)}}, raising=False)
    page['announcements'][0]['announcementTitle'] = '关于公司及相关人员收到立案告知书的公告'

    def lookup():
        result = client.get(PATH, params={'date': DAY, 'instrument_ids': SYMBOL})
        assert result.status_code == 200
        return result.json()['items'][SYMBOL]['dated']['investigation']

    assert lookup()['windows'] == [] and not seen
    assert request(market, client).status_code == 200
    assert run(stock_notices.OPERATION)['status'] == 'succeeded'
    assert lookup()['state'] == 'filed'
    assert lookup()['windows'][0]['source'] == 'recent'
    monkeypatch.setenv('SHIXU_HOSTED', '1')
    assert not lookup()['events']
    monkeypatch.setenv('SHIXU_HOSTED', '0')
    now += 7 * 86400 * 1000
    assert not lookup()['events'] and len(seen) == 2 and not hits
