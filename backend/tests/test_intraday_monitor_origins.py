"""Reminder groups use the frozen membership of each first captured event."""
from app import core
from app.services import intraday_monitor as service
from test_intraday_monitor import BASE, monitored
from test_intraday_monitor_summary import insert_event
from test_intraday_monitor_today_quotes import quote, save_state
from test_workspace import ws


def save_batch(connection, batch_id, day, slot, universe):
    parameters = {'operation': service.OPERATION, 'batch_id': batch_id,
                  'date': day, 'universe': universe}
    connection.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,target_date,
        parameters_json,parameters_hash,status,created_at_ms)
        VALUES(?,?,?,'source_check',?,?,?,'succeeded',1)''',
        (batch_id, batch_id, batch_id, day, core.dumps(parameters), core.digest(parameters)))
    connection.execute('''INSERT INTO intraday_monitor_batch
        (batch_id,job_id,trade_date,slot_key,config_revision,status)
        VALUES(?,?,?,?,1,'succeeded')''', (batch_id, batch_id, day, slot))


def save_proof(connection, event, batch_id, stamp, phase='observed'):
    rule_key = event + '-line'
    evidence = {'rule_key': rule_key, 'source_kind': 'automatic_zone',
                'observed_at_ms': stamp, 'phase': phase}
    connection.execute('''INSERT INTO intraday_monitor_evidence
        (receipt_id,event_id,batch_id,rule_key,episode,type,phase,observed_at_ms,evidence_json)
        VALUES(?,?,?,?,'first','pressure_breakout',?,?,?)''',
        (event + '-' + phase, event, batch_id, rule_key, phase, stamp, core.dumps(evidence)))


def test_origins_use_first_evidence_batch_and_filter_before_limit(monitored, monkeypatch):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    symbol = '600001.SH'
    monkeypatch.setattr(service, '_decorate', lambda rows, head: rows)
    with core.connect() as connection:
        save_batch(connection, 'first-batch', env.day, '09:40', [
            {'instrument_id': symbol, 'origins': ['gainers_30d', 'tracking']},
        ])
        save_batch(connection, 'later-batch', env.day, '09:50', [
            {'instrument_id': symbol, 'origins': ['watchlist']},
            {'instrument_id': '600002.SH', 'origins': ['manual_lines', 'core_plan']},
            {'instrument_id': '600003.SH', 'origins': ['bad-source']},
        ])
        insert_event(connection, 'first', symbol, env.day, stamp - 1000,
                     kind='pressure_breakout', read=True)
        save_proof(connection, 'first', 'first-batch', stamp - 1000)
        save_proof(connection, 'first', 'later-batch', stamp - 900, 'holding')
        for index in range(205):
            identifier = f'newer-{index:03d}'
            insert_event(connection, identifier, symbol, env.day, stamp + index,
                         kind='pressure_breakout')
            save_proof(connection, identifier, 'later-batch', stamp + index)
        insert_event(connection, 'matched-other-type', '600002.SH', env.day, stamp - 800)
        save_proof(connection, 'matched-other-type', 'later-batch', stamp - 800)
        insert_event(connection, 'bad-membership', '600003.SH', env.day, stamp - 700)
        save_proof(connection, 'bad-membership', 'later-batch', stamp - 700)
        insert_event(connection, 'no-proof', symbol, env.day, stamp - 600)
        save_batch(connection, 'previous-batch', env.market.entry, '09:40', [
            {'instrument_id': symbol, 'origins': ['gainers_30d']},
        ])
        insert_event(connection, 'previous-day', symbol, env.market.entry, stamp - 86_400_000)
        save_proof(connection, 'previous-day', 'previous-batch', stamp - 86_400_000)
    all_events = env.client.get(BASE + '/events?limit=200').json()
    assert all_events['origin'] is None
    assert all_events['total'] == all_events['filtered_total'] == 209
    assert len(all_events['items']) == 200
    assert all(row['monitor_origins'] == ['watchlist'] for row in all_events['items'])
    assert all_events['origin_counts'] == {'tracking': 1, 'gainers_30d': 1, 'watchlist': 205,
                                           'manual_lines': 1, 'core_plan': 1, 'unknown': 2}
    assert all_events['origin_type_counts'] == all_events['type_counts']
    for origin in ('gainers_30d', 'tracking'):
        response = env.client.get(BASE + '/events', params={'origin': origin, 'type': 'pressure_breakout', 'limit': 1})
        assert response.status_code == 200
        result = response.json()
        assert result['origin'] == origin and result['filtered_total'] == 1 and result['filtered_unread_count'] == 0
        assert result['items'][0]['event_id'] == 'first'
        assert result['items'][0]['monitor_origins'] == ['tracking', 'gainers_30d']
        assert result['origin_type_counts']['pressure_breakout'] == 1
        assert result['type_counts'] == all_events['type_counts']
        assert result['origin_counts'] == all_events['origin_counts']
    empty = env.client.get(BASE + '/events?origin=manual_lines&type=pressure_breakout').json()
    assert empty['items'] == [] and empty['filtered_total'] == 0
    assert empty['origin_type_counts']['support_reclaim'] == 1
    manual = env.client.get(BASE + '/events?origin=core_plan').json()
    assert manual['items'][0]['monitor_origins'] == ['manual_lines', 'core_plan']
    unclear = env.client.get(BASE + '/events?origin=unknown').json()
    assert {row['event_id'] for row in unclear['items']} == {'no-proof', 'bad-membership'}
    assert all(row['monitor_origins'] == ['unknown'] for row in unclear['items'])
    history = env.client.get(BASE + '/events', params={'date': env.market.entry, 'origin': 'gainers_30d'}).json()
    assert [row['event_id'] for row in history['items']] == ['previous-day']
    assert env.source.calls == []


def test_unknown_origin_parameter_is_rejected(monitored):
    for origin in ('', 'all', 'automatic_zone', 'new-source'):
        assert monitored.client.get(BASE + '/events', params={'origin': origin}).status_code == 422


def test_day_scope_reaches_oldest_matching_reminder_and_keeps_read_versions(monitored, monkeypatch):
    env = monitored
    stamp = int(env.clock[0].timestamp() * 1000)
    symbol, fastest, other = '600001.SH', '600002.SH', '600003.SH'
    decoration_calls = []

    def decorate(items, head):
        decoration_calls.append([row['instrument_id'] for row in items])
        return [{**row, 'limit_up_ytd': 1} for row in items]

    monkeypatch.setattr(service, '_decorate', decorate)
    with core.connect() as connection:
        save_batch(connection, 'day-scope', env.day, '09:40', [
            {'instrument_id': symbol, 'origins': ['watchlist']},
            {'instrument_id': fastest, 'origins': ['watchlist']},
            {'instrument_id': other, 'origins': ['tracking']},
        ])
        for index in range(510):
            identifier = f'newer-{index:03d}'
            insert_event(connection, identifier, symbol, env.day, stamp - index, kind='pressure_breakout')
            save_proof(connection, identifier, 'day-scope', stamp - index)
        for identifier, stock, kind, event_stamp in (
            ('old-fastest', fastest, 'pressure_breakout', stamp - 2000),
            ('wrong-type', symbol, 'support_reclaim', stamp - 3000),
            ('wrong-origin', other, 'pressure_breakout', stamp - 3000),
        ):
            insert_event(connection, identifier, stock, env.day, event_stamp, kind=kind, name='股票名')
            save_proof(connection, identifier, 'day-scope', event_stamp)
        save_state(connection, env.day, quote(env.day, stamp, symbol, change_pct=1), symbol)
        save_state(connection, env.day, quote(env.day, stamp, fastest, change_pct=9), fastest)

    pathname = BASE + '/events'
    params = {'date': env.day, 'type': 'pressure_breakout', 'origin': 'watchlist'}
    recent = env.client.get(pathname, params={**params, 'limit': 500}).json()
    assert recent['filtered_total'] == 511 and len(recent['items']) == 500
    assert 'stock_facts' not in recent and 'complete' not in recent
    assert all(row['instrument_id'] == symbol for row in recent['items'])
    decoration_calls.clear()

    response = env.client.get(pathname, params={**params, 'scope': 'day'})
    assert response.status_code == 200
    result = response.json()
    assert result['scope'] == 'day' and result['complete'] is True
    assert result['total'] == 513
    assert len(result['items']) == result['filtered_total'] == result['filtered_unread_count'] == 511
    matches = result['items']
    oldest = matches[-1]
    assert oldest['event_id'] == 'old-fastest' and oldest['search_pinyin'] == 'gupiaoming'
    assert oldest['sources'][0]['rule_key'] == 'old-fastest-line'
    assert oldest['monitor_origins'] == ['watchlist'] and 'today_change_pct' not in oldest
    assert decoration_calls == [[symbol, fastest]]
    assert set(result['stock_facts']) == {symbol, fastest}
    assert result['stock_facts'][fastest]['today_change_pct'] == 9
    assert result['stock_facts'][fastest]['limit_up_ytd'] == 1

    with core.connect() as connection:
        connection.execute("UPDATE intraday_monitor_event SET last_seen_at_ms=? WHERE event_id='old-fastest'", (stamp,))

    def mark(rows):
        versions = {row['event_id']: row['last_seen_at_ms'] for row in rows}
        response = env.client.post(pathname + '/read', json={'event_ids': list(versions), 'expected_last_seen_at_ms': versions})
        assert response.status_code == 200
        return response.json()

    responses = [mark(matches[start:start + 200]) for start in range(0, len(matches), 200)]
    assert sum(row['updated'] for row in responses) == 510 and sum(row['stale'] for row in responses) == 1
    all_events = env.client.get(pathname, params={'date': env.day, 'scope': 'day'}).json()
    unread = [row for row in all_events['items'] if row['unread']]
    assert {row['event_id'] for row in unread} == {'old-fastest', 'wrong-type', 'wrong-origin'}
    assert mark(unread)['updated'] == 3
    assert env.client.get(BASE + '/summary').json()['unread_stock_count'] == 0
    assert env.client.get(pathname, params={'scope': 'day', 'limit': 501}).status_code == 422
