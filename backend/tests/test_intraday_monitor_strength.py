"""Focused long-side projections use the complete saved day without changing receipts."""
from datetime import timedelta

from app import core
from test_intraday_monitor import BASE, monitored
from test_intraday_monitor_summary import insert_event
from test_intraday_monitor_today_quotes import quote, save_state
from test_workspace import ws


def test_strength_scope_matches_events_counts_groups_and_preserves_all_events(monitored):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as db:
        for index, kind in enumerate(('touch_support', 'support_reclaim', 'pressure_breakout',
                                      'support_breakdown', 'risk_breakdown', 'pressure_fallback')):
            insert_event(db, kind, '600001.SH' if index < 3 else '600002.SH',
                         env.day, stamp - index, kind=kind)
        before = [tuple(row) for row in db.execute('SELECT * FROM intraday_monitor_event ORDER BY event_id')]
    event = env.client.get(BASE + '/events', params={'date': env.day, 'scope': 'day', 'type': 'strength'})
    assert event.status_code == 200
    result = event.json()
    assert result['type'] == 'strength' and result['complete'] is True
    assert result['total'] == 6 and result['filtered_total'] == 2
    assert {row['type'] for row in result['items']} == {'support_reclaim', 'pressure_breakout'}
    assert set(result['stock_facts']) == {'600001.SH'}
    recent = env.client.get(BASE + '/events', params={'type': 'strength', 'limit': 1}).json()
    assert len(recent['items']) == 1 and recent['filtered_total'] == 2
    summary = env.client.get(BASE + '/summary', params={'type': 'strength'}).json()
    assert summary['type'] == 'strength'
    assert summary['all_total'] == 6 and summary['total'] == summary['unread_count'] == 2
    assert summary['stock_total'] == summary['unread_stock_count'] == 1
    assert sum(summary['type_counts'].values()) == 2
    assert len(summary['stock_items']) == 1
    group = summary['stock_items'][0]
    assert group['event_count'] == group['unread_count'] == 2
    assert {item['type'] for item in group['types']} == {'support_reclaim', 'pressure_breakout'}
    env.client.post(BASE + '/events/read', json={
        'event_ids': [row['event_id'] for row in result['items']],
        'expected_last_seen_at_ms': {row['event_id']: row['last_seen_at_ms'] for row in result['items']},
    }).raise_for_status()
    after = env.client.get(BASE + '/summary', params={'type': 'strength'}).json()
    assert after['unread_count'] == after['unread_stock_count'] == 0
    assert env.client.get(BASE + '/summary').json()['unread_count'] == 4
    with core.connect() as db:
        persisted = [tuple(row) for row in db.execute('SELECT * FROM intraday_monitor_event ORDER BY event_id')]
    assert len(persisted) == len(before) == 6


def test_strength_summary_rejects_unknown_scope(monitored):
    for value in ('all', 'buy', '', 'support_reclaim,pressure_breakout'):
        assert monitored.client.get(BASE + '/summary', params={'type': value}).status_code == 422


def test_status_filters_use_later_samples_before_limit_and_keep_immutable_events(monitored):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as c:
        for symbol, kind in [('600001.SH', 'pressure_breakout'), ('600001.SH', 'breakout_pullback'),
                             ('600002.SH', 'support_reclaim'), ('600003.SH', 'support_reclaim'),
                             ('600003.SH', 'risk_breakdown'), ('600004.SH', 'pressure_breakout')]:
            insert_event(c, symbol + kind, symbol, env.day, stamp - 1000, kind=kind)
        save_state(c, env.day, quote(env.day, stamp, latest_price=10.5))
        save_state(c, env.day, quote(env.day, stamp, symbol='600002.SH', latest_price=9.9), symbol='600002.SH')
        retained = quote(env.day, stamp, symbol='600004.SH', latest_price=12)
        save_state(c, env.day, {**retained, 'valid': False}, symbol='600004.SH')
        c.execute('UPDATE intraday_monitor_state SET state_json=? WHERE instrument_id=?',
                      (core.dumps({'last_quote': retained, 'weakness': {'code': 'pressure_fallback',
                            'reference_price': 11, 'observed_at_ms': stamp}}), '600004.SH'))
    for key, expected in {'active_strength': 0, 'breakout_only': 0, 'support_only': 1, 'faded_or_weak': 5}.items():
        for scope in ('day', 'recent'):
            result = env.client.get(BASE + '/events', params={'type': key, 'scope': scope, 'limit': 1}).json()
            assert result['filtered_total'] == result['filtered_unread_count'] == expected
            assert result['signal_counts'][key] == expected
            assert len(result['items']) == (expected if scope == 'day' else min(expected, 1))
            if scope == 'day':
                assert result['complete']
                assert all('setup_stage' in row and 'setup_label' in row for row in result['stock_facts'].values())
    faded = env.client.get(BASE + '/events?type=faded_or_weak').json()['items']
    assert {row['signal_status'] for row in faded} == {'faded', 'weak'}
    assert {row['signal_status_reason'] for row in faded} == {'已回落关键位下', '已跌破支撑下沿', None}
    assert all(row['latest_price'] == 10.5 and row['unread'] for row in faded)
    assert env.client.get(BASE + '/summary?type=active_strength').json()['unread_count'] == 0
    with core.connect() as c:
        c.execute('UPDATE intraday_monitor_state SET state_json=? WHERE instrument_id=?',
                  (core.dumps({'last_quote': retained, 'weakness': {'code': 'pressure_fallback',
                        'reference_price': 13, 'observed_at_ms': stamp}}), '600004.SH'))
    assert env.client.get(BASE + '/summary?type=active_strength').json()['unread_count'] == 0

    historical = env.clock[0]
    env.clock[0] += timedelta(days=1)
    prior = env.client.get(BASE + '/events', params={'date': env.day, 'type': 'active_strength'}).json()
    assert prior['filtered_total'] == 2
    env.clock[0] = historical
