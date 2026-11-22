"""Stock-level bell summaries retain every event and use one SQLite snapshot."""
from datetime import timedelta

from app import core
from app.services import intraday_monitor as service
from test_intraday_monitor import BASE, monitored
from test_workspace import ws


def insert_event(connection, identifier, symbol, day, stamp, *, kind='support_reclaim',
                 read=False, name=None, phase='observed'):
    connection.execute('''INSERT INTO intraday_monitor_event(
        event_id,instrument_id,name,trade_date,type,phase,lower_price,upper_price,
        first_seen_at_ms,last_seen_at_ms,latest_price,read_at_ms)
        VALUES(?,?,?,?,?,?,10,11,?,?,10.5,?)''',
        (identifier, symbol, name or symbol, day, kind, phase, stamp, stamp, stamp if read else 0))


def test_bell_stock_summary_covers_all_events_without_stock_history(monitored, monkeypatch):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    yesterday = (env.clock[0].date() - timedelta(days=1)).isoformat()
    with core.connect() as connection:
        insert_event(connection, 'a-old', '600001.SH', env.day, stamp - 3,
                     kind='support_breakdown', name='原名称')
        insert_event(connection, 'a-new', '600001.SH', env.day, stamp,
                     kind='risk_breakdown', read=True, name='最新名称', phase='holding')
        insert_event(connection, 'a-other-rule', '600001.SH', env.day, stamp - 1,
                     kind='risk_breakdown')
        insert_event(connection, 'b-custom', '600002.SH', env.day, stamp,
                     kind='future_observation', read=True)
        for index in range(3, 9):
            insert_event(connection, f'stock-{index}', f'{600000 + index}.SH', env.day,
                         stamp - index, read=index != 8)
        insert_event(connection, 'previous-day-same-stock', '600001.SH', yesterday,
                     stamp + 999, kind='pressure_breakout')
        insert_event(connection, 'previous-day-only-stock', '600999.SH', yesterday,
                     stamp + 999, kind='touch_support')
        before = [tuple(row) for row in connection.execute(
            'SELECT * FROM intraday_monitor_event ORDER BY event_id')]

    def forbidden(*args, **kwargs):
        raise AssertionError('bell summary must not read market history or decorate stocks')

    monkeypatch.setattr(service, 'get_market', forbidden)
    monkeypatch.setattr(service, '_names', forbidden)
    monkeypatch.setattr(service, '_decorate', forbidden)
    response = env.client.get(BASE + '/summary')
    assert response.status_code == 200
    result = response.json()
    assert result['date'] == env.day
    assert result['total'] == 10 and result['unread_count'] == 3
    assert len(result['items']) == 5
    assert result['stock_total'] == 8 and result['unread_stock_count'] == 2
    assert [row['instrument_id'] for row in result['stock_items']] == [
        '600001.SH', '600002.SH', '600003.SH', '600004.SH', '600005.SH']
    first, second = result['stock_items'][:2]
    assert first == {'instrument_id': '600001.SH', 'name': '最新名称', 'code': '600001',
                     'event_count': 3, 'unread_count': 2, 'last_seen_at_ms': stamp,
                     'latest_event_id': 'a-new', 'types': [
                         {'type': 'risk_breakdown', 'title': service.TITLES['risk_breakdown'],
                          'count': 2, 'unread_count': 1},
                         {'type': 'support_breakdown', 'title': service.TITLES['support_breakdown'],
                          'count': 1, 'unread_count': 1}]}
    assert second['types'] == [{'type': 'future_observation', 'title': 'future_observation',
                               'count': 1, 'unread_count': 0}]
    assert second['unread_count'] == 0
    for group in result['stock_items']:
        assert sum(item['count'] for item in group['types']) == group['event_count']
        assert sum(item['unread_count'] for item in group['types']) == group['unread_count']
    with core.connect() as connection:
        assert [tuple(row) for row in connection.execute(
            'SELECT * FROM intraday_monitor_event ORDER BY event_id')] == before
    assert env.source.calls == [] and env.market.history_calls == []


def test_bell_stock_summary_keeps_old_event_projection_and_event_id_ties(monitored):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as connection:
        insert_event(connection, 'b-tied', '600001.SH', env.day, stamp, name='次序B')
        insert_event(connection, 'a-tied', '600001.SH', env.day, stamp,
                     kind='support_breakdown', name='次序A')
        legacy = service._events(connection, env.day, 5)
    result = env.client.get(BASE + '/summary').json()
    assert {key: result[key] for key in legacy} == legacy
    assert result['stock_total'] == result['unread_stock_count'] == 1
    assert result['stock_items'][0]['latest_event_id'] == 'a-tied'
    assert result['stock_items'][0]['name'] == '次序A'
    env.client.post(BASE + '/events/read', json={'event_ids': ['a-tied']}).raise_for_status()
    partial = env.client.get(BASE + '/summary').json()
    assert partial['unread_count'] == 1 and partial['unread_stock_count'] == 1
    env.client.post(BASE + '/events/read', json={'event_ids': ['b-tied']}).raise_for_status()
    read = env.client.get(BASE + '/summary').json()
    assert read['stock_total'] == 1 and read['unread_stock_count'] == 0
    assert read['stock_items'][0]['event_count'] == 2


def test_bell_stock_summary_empty_day_does_not_include_another_day(monitored):
    env = monitored
    with core.connect() as connection:
        insert_event(connection, 'old-event', '600001.SH', env.market.entry,
                     int(env.clock[0].timestamp() * 1000))
    result = env.client.get(BASE + '/summary').json()
    assert result['total'] == result['unread_count'] == result['stock_total'] == result['unread_stock_count'] == 0
    assert result['items'] == result['stock_items'] == []


def test_bell_stock_and_event_totals_share_the_same_read_transaction(monitored, monkeypatch):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as connection:
        insert_event(connection, 'before-read', '600001.SH', env.day, stamp)
    original = service._events

    def after_events(connection, day, limit, event_type=None):
        assert connection.in_transaction
        result = original(connection, day, limit, event_type)
        with core.connect() as writer:
            insert_event(writer, 'concurrent', '600002.SH', env.day, stamp + 1)
        return result

    monkeypatch.setattr(service, '_events', after_events)
    result = env.client.get(BASE + '/summary').json()
    assert result['total'] == result['stock_total'] == 1
    assert result['items'][0]['instrument_id'] == result['stock_items'][0]['instrument_id'] == '600001.SH'
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM intraday_monitor_event').fetchone()[0] == 2


def test_event_type_filter_is_applied_before_limit_and_preserves_day_totals(monitored, monkeypatch):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    monkeypatch.setattr(service, '_decorate', lambda rows, head: rows)
    with core.connect() as connection:
        for index in range(205):
            insert_event(connection, f'reclaim-{index:03d}', '600001.SH', env.day, stamp + index)
        insert_event(connection, 'risk-read', '600002.SH', env.day, stamp - 10,
                     kind='risk_breakdown', read=True)
        insert_event(connection, 'risk-unread', '600003.SH', env.day, stamp - 5,
                     kind='risk_breakdown')
        insert_event(connection, 'custom', '600004.SH', env.day, stamp - 3,
                     kind='new_saved_type')
        insert_event(connection, 'other-day-risk', '600005.SH', env.market.entry, stamp + 1000,
                     kind='risk_breakdown')
    all_events = env.client.get(BASE + '/events?limit=200').json()
    assert len(all_events['items']) == 200
    assert all(item['type'] == 'support_reclaim' for item in all_events['items'])
    assert all_events['type'] is None
    assert all_events['total'] == all_events['filtered_total'] == 208
    assert all_events['unread_count'] == all_events['filtered_unread_count'] == 207
    assert all_events['type_counts'] == {
        'touch_support': 0, 'support_reclaim': 205, 'support_breakdown': 0,
        'pressure_breakout': 0, 'pressure_fallback': 0, 'risk_breakdown': 2, 'unknown': 1}
    filtered = env.client.get(BASE + '/events?type=risk_breakdown&limit=1').json()
    assert filtered['type'] == 'risk_breakdown'
    assert filtered['filtered_total'] == 2 and filtered['filtered_unread_count'] == 1
    assert filtered['total'] == 208 and filtered['unread_count'] == 207
    assert filtered['type_counts'] == all_events['type_counts']
    assert [item['event_id'] for item in filtered['items']] == ['risk-unread']
    unknown = env.client.get(BASE + '/events?type=unknown').json()
    assert unknown['type'] == 'unknown'
    assert unknown['filtered_total'] == unknown['filtered_unread_count'] == 1
    assert [item['event_id'] for item in unknown['items']] == ['custom']
    empty = env.client.get(BASE + '/events?type=touch_support').json()
    assert empty['total'] == 208 and empty['items'] == []
    assert empty['filtered_total'] == empty['filtered_unread_count'] == 0
    previous = env.client.get(BASE + '/events', params={'date': env.market.entry, 'type': 'risk_breakdown'}).json()
    assert previous['total'] == previous['filtered_total'] == 1
    assert [item['event_id'] for item in previous['items']] == ['other-day-risk']
    for invalid in ('all', '', 'made_up', '盘中采样风险线失守', 'risk_breakdown OR 1=1'):
        assert env.client.get(BASE + '/events', params={'type': invalid}).status_code == 422
    assert env.source.calls == []
