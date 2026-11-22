"""Evening candidate reads preserve saved prices and await a certified session."""
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timedelta
from unittest.mock import Mock

import pytest

from app import core
from app.services import intraday_core_plan as plans, intraday_monitor as monitor
from app.services import intraday_monitor_metadata as metadata
from app.services.noon_collection import CHINA
from test_intraday_monitor import BASE, SYMBOL, enable, monitored
from test_workspace import ws


SECOND = '000001.SZ'


@pytest.fixture
def prepared(monitored, monkeypatch):
    env = monitored
    enable(env, legacy_core_plan=True)
    basis = env.head['business_date']
    env.clock[0] = datetime.fromisoformat(basis + 'T20:05:00').replace(tzinfo=CHINA)
    payload = {'version': plans.VERSION, 'basis_date': basis, 'source_snapshot_id': env.head['market_snapshot_id'],
               'source_fingerprint': 'd' * 64, 'topic': {'id': 'fuyao-885001.TI', 'name': '依据日原题材',
               'kind': 'concept', 'reason': '依据日已核验成员', 'membership_sha256': 'b' * 64},
               'candidates': [{'instrument_id': symbol, 'code': symbol[:6], 'name': '原候选' + symbol,
                   'reason': '依据日封板样本', 'board_count': number,
                   'observation_price': price, 'maximum_price': price + .5,
                   'invalidation_price': price - .5, 'levels_reason': '已保存价格依据', 'prior_close': price + .1}
                   for symbol, number, price in ((SYMBOL, 2, 14.5), (SECOND, 1, 10.0))],
               'reason': None}
    monkeypatch.setattr(plans, '_build_seed', lambda head: deepcopy(payload))
    assert plans.prepare_core_seed(env.head, guard=lambda: None) == payload
    with core.connect() as connection:
        stored = connection.execute('SELECT value_json,updated_at_ms FROM platform_setting WHERE key=?', (plans.SEED_KEY,)).fetchone()
        env.seed_raw = stored['value_json']
        env.prepared_at_ms = stored['updated_at_ms']
    env.payload = payload
    env.receipt = {'date': basis, 'state': 'ready', 'source_id': 'fuyao',
                   'source_sha256': 'a' * 64, 'days': [day for day in env.market.days if day <= basis]}
    with core.connect() as connection:
        monitor._save(connection, monitor.CALENDAR_KEY, env.receipt)
    return env


@pytest.mark.parametrize('when', ['evening', 'preopen'])
def test_saved_evening_candidates_are_readable_with_unknown_next_date_before_open(prepared, monkeypatch, when):
    env = prepared
    now = (env.clock[0] + timedelta(minutes=1) if when == 'evening'
           else datetime.fromisoformat(env.day + 'T08:15:00').replace(tzinfo=CHINA))
    seed_work = Mock(side_effect=AssertionError('GET must not prepare or fetch'))
    monkeypatch.setattr(plans, 'prepare_core_seed', seed_work)
    monkeypatch.setattr(plans, 'get_market', seed_work)
    monkeypatch.setattr(monitor, 'get_market', seed_work)
    observed = []
    actual_connect = core.connect

    @contextmanager
    def readonly():
        with actual_connect() as connection:
            connection.execute('PRAGMA query_only=ON')
            connection.set_trace_callback(observed.append)
            yield connection

    monkeypatch.setattr(plans, 'connect', readonly)
    response = plans.read_core_plan(view='next', now=now)
    assert response['view'] == 'next' and response['stage'] == 'preview'
    assert response['date'] is None and response['calendar']['state'] == 'unknown'
    assert response['preparation'] == {'state': 'ready', 'basis_date': env.head['business_date'],
        'source_snapshot_id': env.head['market_snapshot_id'], 'prepared_at_ms': env.prepared_at_ms, 'reason': None}
    preview = response['plan']
    assert preview['stage'] == 'preview' and preview['date'] is None and preview['created_at_ms'] is None
    assert preview['prepared_at_ms'] == env.prepared_at_ms
    assert preview['topic'] == env.payload['topic']
    for actual, original in zip(preview['candidates'], env.payload['candidates']):
        assert {key: actual[key] for key in original} == original
        assert actual['status']['state'] == 'unknown' and actual['status']['quote'] is None
        assert actual['status']['topic'] is None and actual['close'] is None and actual['review'] is None
        assert actual['history']['basis_date'] == env.head['business_date']
        assert actual['history']['change_30d_pct'] is None
    assert not any(query.lstrip().upper().startswith(('INSERT', 'DELETE', 'UPDATE', 'REPLACE')) for query in observed)
    assert not any('intraday_core_sample' in query for query in observed)
    seed_work.assert_not_called()
    with actual_connect() as connection:
        assert connection.execute('SELECT count(*) FROM intraday_core_plan').fetchone()[0] == 0
        assert connection.execute('SELECT value_json FROM platform_setting WHERE key=?', (plans.SEED_KEY,)).fetchone()[0] == env.seed_raw
    assert env.source.calls == []


def test_known_calendar_assigns_only_exact_next_trading_day_and_eventual_plan_keeps_prices(prepared):
    env = prepared
    receipt = {**env.receipt, 'days': list(env.market.days)}
    with core.connect() as connection:
        monitor._save(connection, monitor.CALENDAR_KEY, receipt)
    now = datetime.fromisoformat(env.head['business_date'] + 'T21:00:00').replace(tzinfo=CHINA)
    preview = plans.read_core_plan(view='next', now=now)
    assert preview['date'] == env.day and preview['calendar'] == {'state': 'ready',
        'receipt_date': env.head['business_date'], 'source_sha256': 'a' * 64, 'reason': None}
    plans.prepare_core_plan(env.day, env.head, receipt, guard=lambda: None)
    with core.connect() as connection:
        before = tuple(plans._plan_row(connection, env.day))
        assert plans.core_members(connection, env.day, env.head) == [SYMBOL, SECOND]
    later = plans.read_core_plan(view='next', now=now + timedelta(minutes=1))
    assert later['plan']['candidates'] == preview['plan']['candidates']
    with core.connect() as connection:
        assert tuple(plans._plan_row(connection, env.day)) == before
        frozen = __import__('json').loads(plans._plan_row(connection, env.day)['payload_json'])
    assert frozen['candidates'] == env.payload['candidates']
    assert plans.read_core_plan(env.day, now=now)['plan']['created_at_ms'] == frozen['created_at_ms']


@pytest.mark.parametrize('damage', ['state', 'source', 'sha', 'unsorted', 'duplicate', 'stale', 'future_receipt', 'bad_day'])
def test_next_date_requires_valid_original_calendar_evidence(prepared, damage):
    env = prepared
    receipt = {**env.receipt, 'days': list(env.market.days)}
    if damage == 'state': receipt['state'] = 'checking'
    elif damage == 'source': receipt['source_id'] = 'other'
    elif damage == 'sha': receipt['source_sha256'] = 'a' * 63
    elif damage == 'unsorted': receipt['days'] = list(reversed(receipt['days']))
    elif damage == 'duplicate': receipt['days'].append(env.day)
    elif damage == 'stale': receipt['date'] = env.market.days[69]
    elif damage == 'future_receipt': receipt['date'] = env.market.days[73]
    else: receipt['days'][0] = '2026-02-31'
    with core.connect() as connection:
        monitor._save(connection, monitor.CALENDAR_KEY, receipt)
    response = plans.read_core_plan(view='next', now=env.clock[0] + timedelta(minutes=1))
    assert response['date'] is None and response['calendar']['state'] == 'unknown'
    assert response['preparation']['state'] == 'ready' and response['plan']['candidates']


def test_stale_head_or_missing_seed_stays_pending_and_never_rebuilds(prepared, monkeypatch):
    env = prepared
    build = Mock(side_effect=AssertionError('read must not build a seed'))
    monkeypatch.setattr(plans, 'prepare_core_seed', build)
    env.head['market_snapshot_id'] = 'market-' + 'f' * 24
    response = plans.read_core_plan(view='next', now=env.clock[0] + timedelta(minutes=1))
    assert response['plan'] is None and response['preparation']['state'] == 'preparing'
    with core.connect() as connection:
        connection.execute('DELETE FROM platform_setting WHERE key=?', (plans.SEED_KEY,))
    assert plans.read_core_plan(view='next', now=env.clock[0])['plan'] is None
    build.assert_not_called()


def test_preview_reuses_only_matching_metadata_and_preserves_unknowns(prepared, monkeypatch):
    env = prepared
    available = {'change_30d_pct': 0., 'return_ytd_pct': -3.5, 'limit_up_ytd': None,
                 'limit_up_ytd_observed': 1, 'limit_up_ytd_reason': '年内来源缺档',
                 'last_limit_up_date': env.head['business_date']}
    calls = []

    def metadata_read(connection, head):
        calls.append(dict(head))
        return {SYMBOL: available}

    monkeypatch.setattr(metadata, 'read_metadata', metadata_read)
    result = plans.read_core_plan(view='next', now=env.clock[0])
    first, second = result['plan']['candidates']
    assert first['history']['change_30d_pct'] == 0 and first['history']['return_ytd_pct'] == -3.5
    assert first['history']['limit_up_ytd'] is None and first['history']['limit_up_ytd_observed'] == 1
    assert first['history']['limit_up_ytd_reason'] == '年内来源缺档'
    assert second['history']['change_30d_pct'] is None and second['history']['reason']
    assert calls == [env.head]


def test_preview_route_is_explicit_and_legacy_default_is_compatible(prepared, monkeypatch):
    env = prepared
    original = plans.read_next_core_plan
    monkeypatch.setattr(plans, 'read_next_core_plan', lambda **kwargs: original(now=env.clock[0]))
    initial = env.client.get(BASE + '/core-plan')
    assert initial.status_code == 200 and set(initial.json()) == {'date', 'available_dates', 'plan', 'reason'}
    response = env.client.get(BASE + '/core-plan?view=next')
    assert response.status_code == 200 and response.json()['stage'] == 'preview'
    assert env.client.get(BASE + '/core-plan?view=tomorrow').status_code == 422
    assert env.client.get(BASE + '/core-plan', params={'view': 'next', 'date': env.day}).status_code == 422


def test_disabled_legacy_plan_does_not_claim_unprepared_preview_is_running(monitored):
    env = monitored
    enable(env, legacy_core_plan=False)
    response = plans.read_core_plan(view='next', now=env.clock[0])
    assert response['plan'] is None
    assert response['preparation']['state'] == 'disabled'
    assert '旧双股核心计划' in response['preparation']['reason']
    assert env.source.calls == []
