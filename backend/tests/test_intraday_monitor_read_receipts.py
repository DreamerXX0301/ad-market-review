"""Explicit read receipts acknowledge only the sampling version actually viewed."""
import pytest

from app import core
from app.services import intraday_monitor as service
from test_intraday_monitor import BASE, monitored
from test_intraday_monitor_summary import insert_event
from test_workspace import ws


def versions(*pairs):
    return {'event_ids': [identifier for identifier, _ in pairs],
            'expected_last_seen_at_ms': dict(pairs)}


def test_read_receipt_rejects_a_capture_newer_than_the_viewed_event(monitored, monkeypatch):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    monkeypatch.setattr(service, '_decorate', lambda rows, head: rows)
    with core.connect() as connection:
        insert_event(connection, 'observed-card', '600001.SH', env.day, stamp)
    viewed = env.client.get(BASE + '/events').json()['items'][0]
    # The worker can retain a new source or holding receipt after the GET but
    # before the click reaches the API. Its new version must remain unread.
    with core.connect() as connection:
        connection.execute('''UPDATE intraday_monitor_event SET last_seen_at_ms=?,phase='holding',
            confirmed_at_ms=? WHERE event_id=?''', (stamp + 600_000, stamp + 600_000, 'observed-card'))
    response = env.client.post(BASE + '/events/read', json=versions(
        (viewed['event_id'], viewed['last_seen_at_ms'])))
    assert response.status_code == 200
    assert response.json() == {'updated': 0, 'stale': 1, 'missing': 0, 'already_read': 0}
    with core.connect() as connection:
        assert connection.execute('SELECT read_at_ms FROM intraday_monitor_event').fetchone()[0] == 0
    current = env.client.get(BASE + '/events').json()['items'][0]
    assert current['unread'] is True and current['last_seen_at_ms'] == stamp + 600_000
    confirmed = env.client.post(BASE + '/events/read', json=versions(
        (current['event_id'], current['last_seen_at_ms'])))
    assert confirmed.json() == {'updated': 1, 'stale': 0, 'missing': 0, 'already_read': 0}
    repeated = env.client.post(BASE + '/events/read', json=versions(
        (current['event_id'], current['last_seen_at_ms'])))
    assert repeated.json() == {'updated': 0, 'stale': 0, 'missing': 0, 'already_read': 1}
    assert env.client.get(BASE + '/summary').json()['unread_count'] == 0
    # A later capture after a successful read becomes unread again as before.
    with core.connect() as connection:
        connection.execute('UPDATE intraday_monitor_event SET last_seen_at_ms=?', (stamp + 1_200_000,))
    assert env.client.get(BASE + '/summary').json()['unread_stock_count'] == 1
    assert env.source.calls == []


def test_mixed_versioned_read_results_are_explicit_and_do_not_expand_stock_scope(monitored):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as connection:
        insert_event(connection, 'current', '600001.SH', env.day, stamp)
        insert_event(connection, 'same-stock-other-episode', '600001.SH', env.day, stamp)
        insert_event(connection, 'stale', '600002.SH', env.day, stamp + 1)
        insert_event(connection, 'already-read', '600003.SH', env.day, stamp, read=True)
    request = versions(('current', stamp), ('stale', stamp), ('already-read', stamp), ('missing', stamp))
    request['event_ids'].append('current')
    response = env.client.post(BASE + '/events/read', json=request)
    assert response.status_code == 200
    assert response.json() == {'updated': 1, 'stale': 1, 'missing': 1, 'already_read': 1}
    with core.connect() as connection:
        rows = dict(connection.execute('SELECT event_id,read_at_ms FROM intraday_monitor_event'))
    assert rows == {'current': stamp, 'same-stock-other-episode': 0, 'stale': 0, 'already-read': stamp}
    summary = env.client.get(BASE + '/summary').json()
    assert summary['unread_count'] == summary['unread_stock_count'] == 2


@pytest.mark.parametrize('expected', [
    None, [], {}, {'other': 100}, {'valid': 100, 'extra': 100},
    {'valid': 0}, {'valid': -1}, {'valid': True}, {'valid': '100'},
    {'valid': 100.5}, {'valid': 9_007_199_254_740_992},
])
def test_invalid_read_versions_reject_the_entire_request_without_writes(monitored, expected):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as connection:
        insert_event(connection, 'valid', '600001.SH', env.day, stamp)
    response = env.client.post(BASE + '/events/read', json={
        'event_ids': ['valid'], 'expected_last_seen_at_ms': expected})
    assert response.status_code == 422
    with core.connect() as connection:
        assert connection.execute('SELECT read_at_ms FROM intraday_monitor_event').fetchone()[0] == 0


def test_future_read_version_is_stale_and_legacy_payload_remains_compatible(monitored):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as connection:
        insert_event(connection, 'valid', '600001.SH', env.day, stamp)
    response = env.client.post(BASE + '/events/read', json=versions(('valid', stamp + 1)))
    assert response.json() == {'updated': 0, 'stale': 1, 'missing': 0, 'already_read': 0}
    invalid = {**versions(('valid', stamp)), 'all_for_stock': '600001.SH'}
    assert env.client.post(BASE + '/events/read', json=invalid).status_code == 422
    legacy = env.client.post(BASE + '/events/read', json={'event_ids': ['valid', 'valid']})
    assert legacy.status_code == 200 and legacy.json() == {'updated': 1}
    assert env.client.post(BASE + '/events/read', json={'event_ids': ['valid']}).json() == {'updated': 0}
