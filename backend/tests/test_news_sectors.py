"""News navigation only uses the selected close and its published identities."""
from datetime import datetime
from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest

from app.main import app
from app.services import news_sectors as sectors


BASE = '/api/v1/market/news-events/'
DAYS = ['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21']
DAY = DAYS[-2]
CODE = '886037.TI'
HEAD = 'published-1'
IDS = [f'{n:06}.SZ' for n in range(1, 7)]


@pytest.fixture
def state(monkeypatch, tmp_path):
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    source = SimpleNamespace(
        status={'data_begin': DAYS[0], 'data_end': DAY, 'snapshot_id': HEAD},
        ref={'master': {symbol: {'instrument_id': symbol, 'name': '留档' + str(i)} for i, symbol in enumerate(IDS)},
             'industry_catalog': [{'thscode': '881001.TI', 'name': '示例行业'}],
             'concept_catalog': [{'thscode': CODE, 'name': '6G概念'}]},
        group={'topic_code': CODE, 'name': '6G概念', 'kind': 'concept', 'instrument_ids': IDS[:5],
               'members_complete': True, 'observed_date': DAYS[0]},
        coverage={'selected_date_available': True}, calls=[], reads=[], quotes={}, member_dates=[],
        now=datetime.fromisoformat('2026-12-21T09:10:00+08:00'),
        prices=[{'topic_id': 'fuyao-' + CODE, 'topic_code': CODE, 'name': '6G概念', 'kind': 'concept',
                 'change_pct': -1.25, 'quote_date': DAY}],
        monitor={'data_coverage': {'selected_date_available': True}, 'monitor_observed_date': DAY,
                 'items': [{'instrument_id': i, 'name': i, 'event_type': '示例监控'} for i in (IDS[0], IDS[5])]},
    )

    def prices(day, *, event_flags):
        assert event_flags is True
        source.reads.append(day)
        return source.quotes.get(day, []), {}

    def members(kind, day, status, reference):
        assert kind == 'sectors'
        source.member_dates.append(day)
        return {'topics': [source.group]}, source.coverage

    def supplement(head, *, dates, fields):
        source.calls.append((head, dates, fields))
        return {}

    market = SimpleNamespace(calendar=lambda: DAYS, reference=lambda: source.ref,
                             status=lambda: dict(source.status), session_quotes=prices)
    monkeypatch.setattr(sectors, 'load_supplement_with_fingerprint',
                        lambda head, **kw: (supplement(head, **kw), 'pool-proof'))
    monkeypatch.setattr(sectors.news_events, 'now_china', lambda: source.now)
    monkeypatch.setattr(sectors.market_service, 'context', lambda: (market, market.status(), source.status['data_end']))
    monkeypatch.setattr(sectors.market_service, 'load_supplement', supplement)
    monkeypatch.setattr(sectors.market_service, 'sector_prices_for_date', lambda doc, day: {'items': source.prices})
    monkeypatch.setattr(sectors.market_service, 'resolve_reference', members)
    monkeypatch.setattr(sectors, 'monitor_view', lambda *a: source.monitor)
    return source


def test_date_and_one_index_read_per_directory(state):
    state.status['data_end'] = DAYS[-1]
    for date in ['2026-12-19', '2026-12-20', '2026-12-21']:
        result = TestClient(app).get(BASE + 'sectors', params={'date': date})
        assert result.status_code == 200 and result.headers['cache-control'] == 'no-store'
        data = result.json()
        assert data['as_of'] == DAY and data['date'] == date
        assert data['items'] == [{'topic_code': CODE, 'name': '6G概念', 'kind': 'concept', 'change_pct': -1.25}]
        assert state.calls.pop() == (HEAD, (DAY,), ('sector_index_history',))
    state.now = state.now.replace(hour=17)
    assert sectors.directory(DAYS[-1])['as_of'] == DAYS[-1]
    assert sectors.directory(DAYS[-1], previous=True)['as_of'] == DAY
    assert sectors.directory(DAY, previous=True)['as_of'] == DAYS[-3]
    assert state.member_dates == [] and state.reads == []


def test_price_and_membership_independent_and_exact(state):
    state.coverage['selected_date_available'] = False
    assert sectors.directory(DAY)['items'][1]['change_pct'] == -1.25
    original = state.prices[0]
    for fields in [dict(quote_date=DAYS[-3]), dict(kind='industry'), dict(name='同名异码'),
                   dict(topic_id='other'), dict(change_pct=float('nan')), dict(change_pct=True)]:
        state.prices = [{**original, **fields}]
        current = sectors.directory(DAY)
        assert all(r['change_pct'] is None for r in current['items']) and current['reason']
    state.prices = [original, original]
    assert sectors.directory(DAY)['items'][1]['change_pct'] is None
    state.status['data_end'] = DAYS[-1]
    assert sectors.directory(DAY)['items'] == []  # no present-day fallback on historical views


def test_uses_verified_index_not_stock_basket_or_fund_flows(state, monkeypatch):
    state.ref.update(sectors_snapshot_date_semantics='verified_trade_date', sectors_snapshot_trade_date=DAY)
    candidate = state.prices[0]
    monkeypatch.setattr(sectors.market_service, 'sector_view', lambda *a: {
        'items': [{**candidate, 'quote_basis': 'provider_index', 'change_pct': 0.0},
                  {**candidate, 'quote_basis': 'member_average', 'change_pct': 9.0}]})
    assert sectors.directory(DAY)['items'][1]['change_pct'] == 0.0
    assert state.member_dates == [DAY] and not state.reads


def test_moves_dedupe_latest_five_closes_and_separate_provider_labels(state):
    def quote(n, day, change, limit=False, close=12.0):
        return {'date': day, 'instrument_id': IDS[n], 'name': '样本' + str(n),
                'close': close, 'limit_up': limit, 'change_pct': change}
    state.quotes = {
        DAY: [quote(0, DAY, 5), quote(1, DAY, -6), quote(2, DAY, None, True), quote(3, DAY, 4.99),
              quote(4, DAY, 8, close=None), quote(5, DAY, 9)],
        DAYS[-3]: [quote(0, DAYS[-3], 9), quote(3, DAYS[-3], -5), quote(4, DAYS[-1], 7)],
        DAYS[-4]: [quote(4, DAYS[-4], None)],
        DAYS[0]: [quote(4, DAYS[0], 12)],
    }
    response = TestClient(app).get(BASE + 'sector-moves', params={'date': DAY, 'topic_code': CODE, 'snapshot_id': HEAD})
    assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
    data = response.json()
    assert data['dates'] == DAYS[1:-1] and state.reads == DAYS[-2:0:-1] and state.member_dates == [DAY]
    assert data['members_complete'] and data['membership_observed_date'] == DAYS[0] and data['members'] == 5
    assert [(r['instrument_id'], r['date'], r['change_pct']) for r in data['items']] == [
        (IDS[1], DAY, -6), (IDS[0], DAY, 5), (IDS[2], DAY, None), (IDS[3], DAYS[-3], -5)]
    assert data['items'][2]['limit_up'] and data['coverage'][0] == {'date': DAY, 'known': 3}
    assert data['monitor_date'] == DAY and data['monitor'] == state.monitor['items'][:1]
    state.monitor['monitor_observed_date'] = DAYS[-1]
    state.group['instrument_ids'] = [IDS[0], IDS[0], 'bad']
    reduced = sectors.moves(DAY, CODE, HEAD)
    assert reduced['members'] == 1 and not reduced['members_complete']
    assert reduced['monitor'] == [] and reduced['monitor_date'] is None


@pytest.mark.parametrize('patch', [{'observed_date': DAYS[-1]}, {'observed_date': '01'}, {'observed_date': None},
                                   {'topic_code': '886038.TI'}, {'kind': 'industry'}, {'instrument_ids': []}])
def test_no_current_or_ambiguous_membership_fallback(state, patch):
    state.group.update(patch)
    data = sectors.moves(DAY, CODE, HEAD)
    assert data['reason'] and data['items'] == data['stocks'] == [] and data['members'] is None and not state.reads


def test_stale_or_unpublished_request_never_reads_stocks(state):
    client = TestClient(app)
    for query in [{'date': DAYS[-1]}, {'date': '2026-12-19'}, {'date': '2026-12-35'},
                  {'date': '2026-12-22'}, {'topic_code': '6G概念'}, {'topic_code': '123456.TI'}]:
        params = {'date': DAY, 'topic_code': CODE, 'snapshot_id': HEAD, **query}
        assert client.get(BASE + 'sector-moves', params=params).status_code == 422
    assert client.get(BASE + 'sectors', params={'date': DAYS[0], 'previous': True}).status_code == 422
    assert client.get(BASE + 'sector-moves', params={'date': DAY, 'topic_code': CODE, 'snapshot_id': 'old'}).status_code == 409
    assert not state.reads and not state.member_dates


def test_reject_racing_publication(state, monkeypatch):
    def republish(*args):
        state.status['snapshot_id'] = 'new'
        return {'items': state.prices}
    monkeypatch.setattr(sectors.market_service, 'sector_prices_for_date', republish)
    assert TestClient(app).get(BASE + 'sectors', params={'date': DAY}).status_code == 409


def test_all_members_share_one_verified_projection_independent_of_recent_moves(state, monkeypatch):
    state.quotes = {
        DAY: [{'instrument_id': symbol, 'date': DAY, 'close': 10, 'change_pct': change}
              for symbol, change in [(IDS[0], 1.0), (IDS[1], -6.0), (IDS[2], None), (IDS[-1], 9.0)]],
        DAYS[-3]: [{'instrument_id': IDS[3], 'date': DAYS[-3], 'close': 8, 'change_pct': -5.0}],
    }
    inputs = []

    def metrics(market, day, symbols, master, quotes, supplement, **options):
        inputs.append((day, set(symbols), set(quotes), options))
        return {
            IDS[0]: {'change_30d_pct': 12.34, 'limit_up_30d': 2, 'limit_up_30d_observed': 2,
                     'limit_up_30d_complete': True, 'limit_up_ytd': 11, 'limit_up_1y_observed': 13,
                     'limit_up_1y_complete': False, 'last_limit_up_date': DAYS[0],
                     'last_limit_up_complete': False},
            IDS[1]: {'limit_up_30d': 0, 'limit_up_30d_observed': 0, 'limit_up_30d_complete': True},
        }

    monkeypatch.setattr(sectors, 'member_metrics', metrics)
    resp = TestClient(app).get(BASE + 'sector-moves', params={'date': DAY, 'topic_code': CODE, 'snapshot_id': HEAD})
    assert resp.status_code == 200
    data = resp.json()
    assert inputs == [(DAY, set(IDS[:5]), set(IDS[:3]),
                       {'supplement_fingerprint': 'pool-proof', 'rolling_start': '2025-12-18'})]
    assert state.calls == [(HEAD, DAYS[:-1], ('public_pools', 'annual_pools', 'annual_down_pools'))]
    assert [r['instrument_id'] for r in data['items']] == [IDS[1], IDS[3]]
    assert [r['instrument_id'] for r in data['stocks']] == IDS[:5]
    first, second, _, older, unknown = data['stocks']
    assert first['limit_up_30d'] == 2 and first['change_30d_pct'] == 12.34
    assert first['limit_up_1y'] is None and first['limit_up_1y_observed'] == 13
    assert first['last_limit_up_date'] == DAYS[0] and first['last_limit_up_complete'] is False
    assert second['limit_up_30d'] == 0 and second['limit_up_30d_complete'] is True
    assert older['change_pct'] is None and older['name'] == '留档3'
    assert unknown['limit_up_30d'] is None and unknown['change_30d_pct'] is None
    assert data['limit_up_1y_start'] == '2025-12-18'
    assert data['change_30d_start'] is None and data['limit_up_30d_start'] is None


def test_rejects_generation_change_while_computing_member_metrics(state, monkeypatch):
    def republish(*args, **kwargs):
        state.status['snapshot_id'] = 'new'
        return {}

    monkeypatch.setattr(sectors, 'member_metrics', republish)
    resp = TestClient(app).get(BASE + 'sector-moves', params={'date': DAY, 'topic_code': CODE, 'snapshot_id': HEAD})
    assert resp.status_code == 409
