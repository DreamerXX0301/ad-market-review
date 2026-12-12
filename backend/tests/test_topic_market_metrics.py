from datetime import date, timedelta
import sys
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.routers.workspace import router
from app.services import topic_market_metrics as metrics


def test_market_metrics_route_resolves_by_source_and_keeps_local_ids(monkeypatch, tmp_path):
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    monday, tuesday = '2026-12-07', '2026-12-08'
    generation = 'market-test'
    market = SimpleNamespace(
        status=lambda: {'ready': True, 'snapshot_id': generation, 'data_begin': monday, 'data_end': tuesday},
        calendar=lambda: [monday, tuesday],
        reference=lambda: {'concept_catalog': [{'thscode': '886001.TI', 'name': '板块'}],
                           'industry_catalog': [{'thscode': '886002.TI', 'name': '板块'}]},
    )
    monkeypatch.setattr(metrics, 'get_market', lambda: market)
    monkeypatch.setattr(metrics, '_directory', lambda: [
        {'topic_id': 'local-concept', 'provider_code': 'fuyao', 'origin': 'provider', 'provider_topic_key': 'fuyao-886001.TI'},
        {'topic_id': 'local-industry', 'provider_code': 'fuyao', 'origin': 'provider', 'provider_topic_key': '886002.TI'},
        {'topic_id': 'local-manual', 'provider_code': None, 'origin': 'manual', 'provider_topic_key': None},
        {'topic_id': 'local-cross-source', 'provider_code': 'other', 'origin': 'provider', 'provider_topic_key': '886001.TI'},
    ])
    price_requests, event_requests = [], []

    def index_metrics(_market, _status, calendar, day, start, identities, *, day_only=False, include_30d=True):
        price_requests.append((calendar, day, start, identities, include_30d, day_only))
        return {'886001.TI': {'daily_return_pct': 1.25, 'range_return_pct': 1.25,
                             'daily_return_pending': False, 'return_7d_pct': 7.25, 'return_30d_pct': 30.5}}

    def limit_metrics(_market, _status, days, identities):
        event_requests.append((days, identities))
        return {'886001.TI': {'daily_limit_up_count': 0, 'range_limit_up_count': 0, 'range_complete_days': 1}}

    monkeypatch.setitem(sys.modules, 'app.services.topic_market_prices', SimpleNamespace(index_metrics=index_metrics))
    monkeypatch.setitem(sys.modules, 'app.services.topic_market_limits', SimpleNamespace(limit_metrics=limit_metrics))
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    route = '/api/v1/topics/market-metrics'

    result = client.get(route, params={'as_of': tuesday, 'range_start': tuesday, 'snapshot_id': generation})
    assert result.status_code == 200
    data = result.json()
    assert (data['date'], data['snapshot_id'], data['range_expected_days']) == (tuesday, generation, 1)
    by_id = {item['topic_id']: item for item in data['items']}
    assert by_id['local-concept']['daily_return_pct'] == by_id['local-concept']['range_return_pct'] == 1.25
    assert by_id['local-concept']['daily_limit_up_count'] == by_id['local-concept']['range_limit_up_count'] == 0
    assert by_id['local-industry']['topic_code'] == '886002.TI'
    for ident in ('local-manual', 'local-cross-source'):
        assert by_id[ident]['identity_reason']
        assert by_id[ident]['topic_code'] is by_id[ident]['daily_limit_up_count'] is None
    assert set(price_requests[0][3]) == {'886001.TI', '886002.TI'}
    assert event_requests[0][0] == [tuesday]

    plain = client.get(route).json()
    assert plain['date'] == tuesday and plain['range_expected_days'] is None
    assert 'range_return_pct' not in plain['items'][0]
    assert 'revision' not in plain
    assert client.get(route, params={'snapshot_id': 'older'}).status_code == 409
    assert client.get(route, params={'range_start': '2026-12-06'}).status_code == 422
    assert client.get(route, params={'as_of': monday, 'range_start': tuesday}).status_code == 422

    preview = client.get(route, params={'as_of': tuesday, 'view': 'day', 'snapshot_id': generation}).json()
    assert preview['date'] == tuesday and preview['snapshot_id'] == generation
    concept = next(item for item in preview['items'] if item['topic_id'] == 'local-concept')
    assert concept['daily_limit_up_count'] == 0 and concept['daily_return_pct'] == 1.25
    assert concept['daily_return_pending'] is False and 'return_7d_pct' not in concept
    assert price_requests[-1][2] is None and price_requests[-1][-1] is True
    assert event_requests[-1][0] == [tuesday]
    assert client.get(route, params={'view': 'day', 'range_start': monday}).status_code == 422
    week = client.get(route, params={'as_of': tuesday, 'view': '7d', 'snapshot_id': generation}).json()
    assert week['date'] == tuesday and week['revision'] == preview['revision']
    concept = next(item for item in week['items'] if item['topic_id'] == 'local-concept')
    assert concept['daily_limit_up_count'] == 0 and concept['return_7d_pct'] == 7.25
    assert 'daily_return_pending' not in concept and 'return_30d_pct' not in concept
    assert price_requests[-1][-2:] == (False, False)
    assert event_requests[-1][0] == [tuesday]
    assert client.get(route, params={'view': '7d', 'range_start': monday}).status_code == 422
    assert client.get(route, params={'view': '7d', 'revision': 'a'*64}).status_code == 409
    assert client.get(route, params={'view': '7d', 'snapshot_id': 'older'}).status_code == 409
    assert client.get(route, params={'view': 'bad'}).status_code == 422
    matching = client.get(route, params={'as_of': tuesday, 'range_start': monday, 'revision': preview['revision']}).json()
    assert matching['revision'] == preview['revision'] and matching['range_expected_days'] == 2
    assert price_requests[-1][-2:] == (True, False)
    assert next(i for i in matching['items'] if i['topic_id'] == 'local-concept')['return_30d_pct'] == 30.5
    assert client.get(route, params={'revision': '0'*64}).status_code == 409

    def updated_limit_metrics(*args):
        directory = tmp_path / 'published' / 'market-supplement'
        directory.mkdir(parents=True)
        (directory / 'head.json').write_text('changed', encoding='utf-8')
        return {}

    monkeypatch.setitem(sys.modules, 'app.services.topic_market_limits', SimpleNamespace(limit_metrics=updated_limit_metrics))
    assert client.get(route).status_code == 409
    mismatched = client.get(route, params={'revision': preview['revision']})
    assert mismatched.status_code == 409


def test_market_range_bounds_count_trading_sessions_inclusively():
    first = date(2026, 10, 12)
    weeks = [first + timedelta(days=offset) for offset in range(50)]
    days = [day.isoformat() for day in weeks if day.weekday() < 5]
    status = {'data_begin': days[0], 'data_end': days[-1]}
    assert metrics._session_range(days, status, days[29], days[0]) == (days[29], days[:30])
    with pytest.raises(HTTPException, match='最多 30'):
        metrics._session_range(days, status, days[30], days[0])
    with pytest.raises(HTTPException, match='日历未通过'):
        metrics._session_range([days[0], days[0]], status, days[0], None)
