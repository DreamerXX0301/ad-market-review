"""Latest saved same-day samples stay distinct from each reminder's original quote."""
from contextlib import contextmanager
from datetime import datetime, timedelta
import json

import pytest

from app import core
from app.services import intraday_monitor as service
from app.services import intraday_monitor_levels as price_levels
from app.services.noon_collection import CHINA
from test_intraday_monitor import BASE, SYMBOL, enable, monitored, run_slot
from test_intraday_monitor_summary import insert_event
from test_workspace import ws


FIELDS = {'today_change_pct', 'today_price', 'today_observed_at_ms', 'today_quote_reason'}
DAY = '2026-11-16'
STAMP = int(datetime.fromisoformat(DAY + 'T10:10:00').replace(tzinfo=CHINA).timestamp() * 1000)


def quote(day, stamp, symbol=SYMBOL, **extra):
    return {'instrument_id': symbol, 'trade_date': day, 'valid': True,
            'latest_price': 12.5, 'change_pct': 2.0, 'received_at_ms': stamp, 'reason': None, **extra}


def save_state(connection, day, value, symbol=SYMBOL):
    connection.execute('''INSERT INTO intraday_monitor_state VALUES(?,?,?,1,'{}',?,'[]',?)
        ON CONFLICT(instrument_id) DO UPDATE SET trade_date=excluded.trade_date,
        quote_json=excluded.quote_json,updated_at_ms=excluded.updated_at_ms''',
        (symbol, day, '10:10', json.dumps(value), STAMP))


def test_event_page_latest_quote_is_same_for_all_episodes_and_one_bounded_read(monitored, monkeypatch):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as connection:
        insert_event(connection, 'older', SYMBOL, env.day, stamp - 20_000, kind='pressure_breakout')
        insert_event(connection, 'newer', SYMBOL, env.day, stamp - 10_000, kind='pressure_breakout')
        insert_event(connection, 'other-type', '600002.SH', env.day, stamp, kind='support_breakdown')
        save_state(connection, env.day, quote(env.day, stamp))
        save_state(connection, env.day, ['unrelated malformed shape'], symbol='600002.SH')
        connection.execute('UPDATE intraday_monitor_event SET change_pct=0.75 WHERE event_id=?', ('older',))
        before = [tuple(row) for row in connection.execute('SELECT * FROM intraday_monitor_event ORDER BY event_id')]
    reads = []
    original_connect = core.connect

    @contextmanager
    def traced():
        with original_connect() as connection:
            connection.set_trace_callback(reads.append)
            yield connection

    monkeypatch.setattr(service, 'connect', traced)
    monkeypatch.setattr(service, '_decorate', lambda items, head: items)
    monkeypatch.setattr(service, 'get_market', lambda: pytest.fail('latest quote must not access market history'))
    response = env.client.get(BASE + '/events?type=pressure_breakout&limit=200')
    assert response.status_code == 200
    result = response.json()
    assert len(result['items']) == 2
    latest = {'today_price': 12.5, 'today_change_pct': 2.0,
              'today_observed_at_ms': stamp, 'today_quote_reason': None}
    assert all({key: row[key] for key in FIELDS} == latest for row in result['items'])
    assert all(row['latest_price'] == 10.5 for row in result['items'])
    assert next(row for row in result['items'] if row['event_id'] == 'older')['change_pct'] == 0.75
    state_reads = [query for query in reads if 'FROM intraday_monitor_state' in query]
    assert len(state_reads) == 1
    assert 'WHERE instrument_id IN' in state_reads[0] and SYMBOL in state_reads[0]
    assert '600002.SH' not in state_reads[0]
    with core.connect() as connection:
        assert before == [tuple(row) for row in connection.execute('SELECT * FROM intraday_monitor_event ORDER BY event_id')]
        assert not FIELDS.intersection(service._events(connection, env.day, 5)['items'][0])
    assert not FIELDS.intersection(env.client.get(BASE + '/summary').json()['items'][0])
    reads.clear()
    assert env.client.get(BASE + '/events?type=touch_support').json()['items'] == []
    assert len([query for query in reads if 'FROM intraday_monitor_state' in query]) == 1  # Counts include all signal filters.
    assert env.source.calls == [] and env.market.history_calls == []


def test_real_capture_without_new_reminder_updates_today_fields_only(monitored, monkeypatch):
    env = monitored
    baseline = price_levels.automatic_baseline(SYMBOL, env.market.bars(SYMBOL, env.market.entry),
        previous_day=env.market.entry, calendar=env.market.days, snapshot='raw', primary_snapshot='raw')
    zone = next(item for item in baseline['levels'] if item['kind'] == 'resistance'
                and item['source_kind'] == 'automatic_zone')
    enable(env)
    run_slot(env, '09:30:05', zone['lower'] - .5)
    run_slot(env, '09:40:05', zone['upper'] + .5)
    run_slot(env, '09:50:05', zone['upper'] + .7)
    monkeypatch.setattr(service, '_decorate', lambda items, head: items)
    before = env.client.get(BASE + '/events?type=pressure_breakout').json()['items']
    assert before
    with core.connect() as connection:
        original_events = [tuple(row) for row in connection.execute('SELECT * FROM intraday_monitor_event ORDER BY event_id')]
        original_evidence = [tuple(row) for row in connection.execute('SELECT * FROM intraday_monitor_evidence ORDER BY receipt_id')]
    _, batch = run_slot(env, '10:00:05', zone['upper'] + .9)
    assert batch['event_count'] == 0
    after = env.client.get(BASE + '/events?type=pressure_breakout').json()['items']
    assert [{key: value for key, value in row.items() if key not in FIELDS} for row in after] == [
        {key: value for key, value in row.items() if key not in FIELDS} for row in before]
    assert all(row['today_price'] == pytest.approx(zone['upper'] + .9) for row in after)
    assert all(row['today_observed_at_ms'] > before[0]['today_observed_at_ms'] for row in after)
    with core.connect() as connection:
        assert original_events == [tuple(row) for row in connection.execute('SELECT * FROM intraday_monitor_event ORDER BY event_id')]
        assert original_evidence == [tuple(row) for row in connection.execute('SELECT * FROM intraday_monitor_evidence ORDER BY receipt_id')]
        # A failed latest sample replaces the previous valid projection. The API
        # must not search old events/evidence for a more flattering valid value.
        stamp = int(env.clock[0].timestamp() * 1000)
        save_state(connection, env.day, quote(env.day, stamp, valid=False, reason='最新一轮缺报'))
    failed = env.client.get(BASE + '/events?type=pressure_breakout').json()['items']
    assert all(row['today_price'] is None and row['today_change_pct'] is None for row in failed)
    assert all(row['today_quote_reason'] == '最新一轮缺报' and row['today_observed_at_ms'] == stamp for row in failed)


def test_historical_confirmation_keeps_original_receipt_after_same_day_state_is_replaced(monitored):
    from app.routers.watchlist import router

    env = monitored
    env.client.app.include_router(router)
    baseline = price_levels.automatic_baseline(SYMBOL, env.market.bars(SYMBOL, env.market.entry),
        previous_day=env.market.entry, calendar=env.market.days, snapshot='raw', primary_snapshot='raw')
    zone = next(level for level in baseline['levels'] if level['kind'] == 'resistance'
                and level['source_kind'] == 'automatic_zone')
    enable(env)
    run_slot(env, '09:30:05', zone['lower'] - .5)
    run_slot(env, '09:40:05', zone['upper'] + .5)
    run_slot(env, '09:50:05', zone['upper'] + .7)

    def history(scope='recent', **params):
        return env.client.get(BASE + '/events', params={'date': env.day, 'scope': scope, **params}).json()

    original, = history(type='active_strength')['items']
    assert original['sources'][0]['evidence']['rules_version'] == service.RULES_VERSION
    bell = '/api/v1/watchlist/bell-summary'
    assert env.client.get(bell).json()['unread_stock_ids'] == [SYMBOL]
    event_id, stamp = original['event_id'], original['last_seen_at_ms']
    env.client.post(BASE + '/events/read', json={
        'event_ids': [event_id], 'expected_last_seen_at_ms': {event_id: stamp},
    }).raise_for_status()
    run_slot(env, '10:00:05', zone['upper'] - .05)
    env.clock[0] += timedelta(days=1)
    retained = history(type='faded_or_weak')
    faded, = retained['items']
    assert faded['signal_status'] == 'faded' and faded['today_price'] == zone['upper'] - .05
    assert retained['signal_counts']['faded_or_weak'] == 1

    next_day, next_stamp = env.clock[0].date().isoformat(), int(env.clock[0].timestamp() * 1000)
    with core.connect() as connection:
        save_state(connection, next_day, quote(next_day, next_stamp, latest_price=zone['upper'] + 1))
        insert_event(connection, 'legacy', '600002.SH', env.day, stamp, kind='breakout_pullback')
        assert connection.execute('SELECT read_at_ms FROM intraday_monitor_event WHERE event_id=?', (event_id,)).fetchone()[0] == stamp

    for scope in ('recent', 'day'):
        result = history(scope)
        items = {item['event_id']: item for item in result['items']}
        pending = items[event_id]
        assert result['total'] == result['filtered_total'] == 2
        assert result['signal_counts'] == dict(active_strength=1, breakout_only=1, support_only=0, faded_or_weak=0)
        assert pending['signal_status'] == 'pending' and '曾确认' in pending['signal_status_reason']
        assert all(pending[key] == original[key] for key in (
            'first_seen_at_ms', 'last_seen_at_ms', 'latest_price', 'change_pct', 'sources'))
        assert not pending['unread']
        sampled = pending if scope == 'recent' else result['stock_facts'][SYMBOL]
        assert sampled['today_price'] is sampled['today_change_pct'] is sampled['today_observed_at_ms'] is None
        assert items['legacy']['signal_status'] == 'active'
        current = history(scope, type='active_strength')
        assert current['filtered_total'] == current['filtered_unread_count'] == 1
        assert [item['event_id'] for item in current['items']] == ['legacy']
    assert env.client.get(bell).json()['unread_stock_count'] == 0


def test_event_and_latest_quote_use_one_sqlite_snapshot(monitored, monkeypatch):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as connection:
        insert_event(connection, 'event', SYMBOL, env.day, stamp - 1)
        save_state(connection, env.day, quote(env.day, stamp))
    original = service._events

    def concurrent_capture(connection, day, limit, event_type=None, **options):
        assert connection.in_transaction
        result = original(connection, day, limit, event_type, **options)
        with core.connect() as writer:
            save_state(writer, env.day, quote(env.day, stamp + 1, latest_price=13, change_pct=6))
        return result

    monkeypatch.setattr(service, '_events', concurrent_capture)
    monkeypatch.setattr(service, '_decorate', lambda items, head: items)
    first = env.client.get(BASE + '/events').json()['items'][0]
    assert first['today_price'] == 12.5 and first['today_observed_at_ms'] == stamp
    monkeypatch.setattr(service, '_events', original)
    second = env.client.get(BASE + '/events').json()['items'][0]
    assert second['today_price'] == 13 and second['today_observed_at_ms'] == stamp + 1


def test_missing_restored_and_wrong_day_state_never_falls_back_to_event_quote(monitored, monkeypatch):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    yesterday = (env.clock[0].date() - timedelta(days=1)).isoformat()
    with core.connect() as connection:
        insert_event(connection, 'event', SYMBOL, env.day, stamp - 1)
    monkeypatch.setattr(service, '_decorate', lambda items, head: items)
    def row():
        value = env.client.get(BASE + '/events').json()['items'][0]
        assert value['latest_price'] == 10.5
        assert value['today_price'] is None and value['today_change_pct'] is None
        return value
    missing = row()
    assert missing['today_observed_at_ms'] is None and '没有留存' in missing['today_quote_reason']
    with core.connect() as connection:
        save_state(connection, yesterday, quote(yesterday, stamp - 86_400_000))
    wrong_day = row()
    assert wrong_day['today_observed_at_ms'] is None and '日期不一致' in wrong_day['today_quote_reason']
    with core.connect() as connection:
        connection.execute('DELETE FROM intraday_monitor_state')
    assert row() == missing
    for bad_shape in ([], None, 'bad object'):
        with core.connect() as connection:
            save_state(connection, env.day, bad_shape)
        assert '结构无法核验' in row()['today_quote_reason']


@pytest.mark.parametrize('changes,reason,retain_stamp', [
    ({'valid': False, 'reason': '来源缺报'}, '来源缺报', True),
    ({'valid': 1}, '未通过核验', True),
    ({'valid': 'true'}, '未通过核验', True),
    ({'valid': None}, '未通过核验', True),
    ({'latest_price': 0}, '价格或涨幅', True),
    ({'latest_price': -1}, '价格或涨幅', True),
    ({'latest_price': True}, '价格或涨幅', True),
    ({'latest_price': '12.5'}, '价格或涨幅', True),
    ({'latest_price': float('inf')}, '价格或涨幅', True),
    ({'change_pct': None}, '价格或涨幅', True),
    ({'change_pct': True}, '价格或涨幅', True),
    ({'change_pct': '2'}, '价格或涨幅', True),
    ({'change_pct': float('nan')}, '价格或涨幅', True),
    ({'change_pct': float('-inf')}, '价格或涨幅', True),
    ({'received_at_ms': None}, '接收时间缺失或无效', False),
    ({'received_at_ms': True}, '接收时间缺失或无效', False),
    ({'received_at_ms': str(STAMP)}, '接收时间缺失或无效', False),
    ({'received_at_ms': float(STAMP)}, '接收时间缺失或无效', False),
    ({'received_at_ms': 0}, '接收时间缺失或无效', False),
    ({'received_at_ms': -1}, '接收时间缺失或无效', False),
    ({'received_at_ms': STAMP - 86_400_000}, '不属于所选上海日期', False),
    ({'received_at_ms': STAMP + 6000}, '晚于当前服务时间', False),
    ({'received_at_ms': 9_007_199_254_740_991}, '接收时间缺失或无效', False),
    ({'received_at_ms': 9_007_199_254_740_992}, '接收时间缺失或无效', False),
    ({'instrument_id': '600002.SH'}, '证券或日期', False),
    ({'trade_date': '2026-11-13'}, '证券或日期', False),
])
def test_latest_quote_boundary_validation(changes, reason, retain_stamp):
    saved = {'instrument_id': SYMBOL, 'trade_date': DAY, 'quote_json': json.dumps(quote(DAY, STAMP, **changes))}
    result = service._event_today_quote(saved, DAY, STAMP)
    assert result['today_price'] is None and result['today_change_pct'] is None
    assert reason in result['today_quote_reason']
    assert result['today_observed_at_ms'] == (STAMP if retain_stamp else None)


def test_real_zero_shanghai_day_and_missing_levels_are_valid_quote_displays():
    # UTC's previous date is already the requested Shanghai date.
    midnight = int(datetime.fromisoformat('2026-11-15T16:01:00+00:00').timestamp() * 1000)
    saved = {'instrument_id': SYMBOL, 'trade_date': DAY,
             'quote_json': json.dumps(quote(DAY, midnight, change_pct=0, monitoring_reason='暂无可用提醒价位'))}
    assert service._event_today_quote(saved, DAY, STAMP) == {
        'today_price': 12.5, 'today_change_pct': 0, 'today_observed_at_ms': midnight, 'today_quote_reason': None}
    saved['quote_json'] = '{invalid'
    assert '结构无法核验' in service._event_today_quote(saved, DAY, STAMP)['today_quote_reason']
