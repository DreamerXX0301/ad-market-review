"""SQLite projections and acknowledgements for the global market alert bell."""
from fastapi import HTTPException
from app.core import connect, dumps, now_ms
from app.services.increment_access import require_business_unlocked

from . import automatic_price_alerts, core_observation_alerts as core_alerts, intraday_monitor as monitor, line_alerts

BELL_VERSION = 'bell-opportunity-summary-v1'
STOCK_LIMIT = 20
OPPORTUNITY_LABELS = {
    'pressure_breakout': '突破压力',
    'breakout_pullback': '突破回踩企稳',
}
CORE_OPPORTUNITIES = (
    "e.trade_date=? AND e.instrument_id IS NOT NULL AND e.instrument_id<>'' AND "
    + core_alerts.OPPORTUNITY_FILTER
)
CORE_EVENTS = '''FROM core_observation_alert_event e
    LEFT JOIN core_observation_alert_read r USING(event_id)'''


def _source(items, kind):
    return [{**item, 'source_kind': kind} for item in items]


def _ordered(items):
    return sorted(items, key=lambda item: (item.get('trade_date') or '',
                                          item.get('created_at_ms') or 0,
                                          item.get('event_id') or ''), reverse=True)


def list_alerts(as_of=None, limit=100, scope='all'):
    # Each side is indexed and bounded. At most 2*limit rows are merged; the
    # persistent counts are independent of the list truncation.
    with connect() as connection:
        connection.execute('BEGIN')
        manual = line_alerts.list_alerts(as_of, limit, scope, _connection=connection)
        automatic = automatic_price_alerts.list_alerts(as_of, limit, scope, _connection=connection)
        if (manual['business_date'], manual['as_of']) != (automatic['business_date'], automatic['as_of']):
            raise HTTPException(409, '读取提醒期间业务日已更新，请重新读取')
    return {
        **manual,
        'items': _ordered([*_source(manual['items'], 'manual_line'),
                           *_source(automatic['items'], 'automatic_price_volume')])[:limit],
        **{key: manual.get(key, 0) + automatic.get(key, 0)
           for key in ('total', 'today_total', 'history_total', 'rules_total')},
        'enabled_rules': {'manual_line': manual['rules_total'],
                          'automatic_price_volume': automatic['rules_total']},
        'latest_check': manual['latest_check'] or automatic['latest_check'],
        'latest_checks': {'manual_line': manual['latest_check'],
                          'automatic_price_volume': automatic['latest_check']},
        'unknowns': [*_source(manual['unknowns'], 'manual_line'),
                     *_source(automatic['unknowns'], 'automatic_price_volume')],
    }


def alert_summary():
    with connect() as connection:
        connection.execute('BEGIN')
        manual = line_alerts.alert_summary(_connection=connection)
        automatic = automatic_price_alerts.alert_summary(_connection=connection)
        if manual['business_date'] != automatic['business_date']:
            raise HTTPException(409, '读取提醒期间业务日已更新，请重新读取')
        day = manual['business_date']
        stock_total, stocks = _daily_stocks(connection, day) if day else (0, [])
        tracking = _tracking_digest(connection, day) if day else None
    return {'business_date': day,
            'total': manual['total'] + automatic['total'], 'limit': 5,
            'items': _ordered([*_source(manual['items'], 'manual_line'),
                               *_source(automatic['items'], 'automatic_price_volume')])[:5],
            'stock_total': stock_total, 'stock_items': stocks, 'tracking_digest': tracking}


def _daily_stocks(c, day):
    groups = c.execute('''SELECT instrument_id,count(*) event_count,max(created_at_ms) latest_at_ms,
        count(*) OVER () stock_total FROM (
            SELECT instrument_id,created_at_ms FROM line_alert_event WHERE trade_date=?
            UNION ALL
            SELECT instrument_id,created_at_ms FROM automatic_price_alert_event WHERE trade_date=?
        )
        GROUP BY instrument_id ORDER BY latest_at_ms DESC,instrument_id LIMIT ?''', (day, day, STOCK_LIMIT)).fetchall()
    if not groups:
        return 0, []
    stocks = {row['instrument_id']: {key: row[key] for key in ('instrument_id', 'event_count', 'latest_at_ms')}
              for row in groups}
    ids = dumps(list(stocks))
    rows = c.execute('''WITH events AS (
        SELECT instrument_id,created_at_ms,event_id,event_json,rule,'manual_line' source_kind
        FROM line_alert_event WHERE trade_date=? AND instrument_id IN (SELECT value FROM json_each(?))
        UNION ALL
        SELECT instrument_id,created_at_ms,event_id,event_json,rule,'automatic_price_volume'
        FROM automatic_price_alert_event WHERE trade_date=? AND instrument_id IN (SELECT value FROM json_each(?))
    )
    SELECT instrument_id,source_kind,json_extract(event_json,'$.name') name,
        rule,json_extract(event_json,'$.title') title
    FROM events ORDER BY created_at_ms DESC,event_id DESC''', (day, ids, day, ids))
    rules = {symbol: {} for symbol in stocks}
    for row in rows:
        symbol = row['instrument_id']
        stock = stocks[symbol]
        stock.setdefault('name', row['name'] or symbol)
        stock.setdefault('code', symbol.split('.')[0])
        kind, rule, title = row['source_kind'], row['rule'], row['title']
        rules[symbol].setdefault((kind, rule, title), {'source_kind': kind, 'rule': rule, 'title': title})
    for symbol, stock in stocks.items():
        stock['rules'] = list(rules[symbol].values())
        stock['sources'] = list(dict.fromkeys(item['source_kind'] for item in stock['rules']))
    return groups[0]['stock_total'], list(stocks.values())


def _tracking_digest(c, day):
    rows = c.execute('''WITH changes AS (
        SELECT r.instrument_id,e.round_id,CASE
            WHEN e.event_code IN ('level_watch_started','resistance_watch_to_level_watch') THEN 'entered_level_watch'
            WHEN e.event_code='resistance_watch_started' THEN 'entered_resistance_watch'
            WHEN e.event_code IN ('level_recovered','resistance_recovered') THEN 'recovered_normal'
        END category
        FROM tracking_event e JOIN tracking_round r USING(round_id)
        WHERE e.event_type='note' AND e.business_date=? AND e.event_code IS NOT NULL
    )
    SELECT category,count(DISTINCT instrument_id) stocks,count(DISTINCT round_id) rounds
    FROM changes WHERE category IS NOT NULL GROUP BY category''', (day,))
    counts = {key: 0 for category in ('entered_level_watch', 'entered_resistance_watch', 'recovered_normal')
              for key in (category + '_stocks', category + '_rounds')}
    for category, stocks, rounds in rows:
        counts.update({category + '_stocks': stocks, category + '_rounds': rounds})
    return counts


def _confirmation_stocks(c, day, observed):
    confirmed = set()
    statuses = monitor._signal_statuses(c, day, observed, confirmed_ids=confirmed)
    if not confirmed:
        return []
    rows = c.execute("""SELECT event.* FROM json_each(?) ids
        CROSS JOIN intraday_monitor_event event ON event.event_id=ids.value
        ORDER BY event.last_seen_at_ms DESC,event.event_id""", (dumps(sorted(confirmed)),)).fetchall()
    stocks = {}
    for row in rows:
        symbol = row['instrument_id']
        if not monitor.SYMBOL.fullmatch(symbol):
            continue
        stock = stocks.setdefault(symbol, {
            'instrument_id': symbol, 'code': symbol.split('.')[0], 'name': row['name'],
            'latest_at_ms': row['last_seen_at_ms'], 'latest_price': None, 'change_pct': None,
            'confirmed': False, 'unread': False, 'unread_count': 0, 'sources': ['intraday_monitor'],
            'signals': [], 'ack_tokens': {'monitor_events': {}, 'core_event_ids': []},
        })
        active = row['event_id'] not in statuses
        unread = row['last_seen_at_ms'] > row['read_at_ms']
        if active:
            stock['confirmed'] = True
            stock['unread_count'] += int(unread)
            stock['unread'] |= unread
            if stock['latest_price'] is None:
                stock['latest_price'], stock['change_pct'] = row['latest_price'], row['change_pct']
        if unread:
            stock['ack_tokens']['monitor_events'][row['event_id']] = row['last_seen_at_ms']
        stock['signals'].append(row)
    ordered = sorted(stocks.values(), key=lambda row: (not row['ack_tokens']['monitor_events'], not row['confirmed'],
                                                      -row['latest_at_ms'], row['instrument_id']))
    visible = ordered[:STOCK_LIMIT]
    views = {item['event_id']: item for item in monitor._event_views(c, [
        row for stock in visible for row in stock['signals']])}
    for stock in visible:
        stock['signals'] = [
            {'event_id': item['event_id'], 'source': 'intraday_monitor', 'type': item['type'],
             'label': OPPORTUNITY_LABELS[item['type']],
             'detail': f"观察区间 {item['lower_price']:.2f}–{item['upper_price']:.2f} 元，采样价 {item['latest_price']:.2f} 元",
             'at_ms': item['last_seen_at_ms'], 'unread': item['unread'],
             'signal_status': statuses.get(item['event_id'], ('active', None))[0],
             'signal_status_reason': statuses.get(item['event_id'], ('active', None))[1],
             'evidence_sources': [{'rule_key': proof['rule_key'], 'label': proof['label'],
                                   'at_ms': proof['observed_at_ms']} for proof in item['sources']]}
            for item in (views[row['event_id']] for row in stock['signals'])
        ]
    return ordered


def bell_summary():
    observed = monitor.now_china()
    day = observed.date().isoformat()
    with connect() as c:
        c.execute('BEGIN')
        meta = core_alerts._load(c, 'meta')
        health = core_alerts._health(c, observed)
        enabled = monitor._config(c)['enabled']
        groups = _confirmation_stocks(c, day, observed)
        batch = c.execute("""SELECT slot_key,status,valid_count,reason FROM intraday_monitor_batch
            WHERE trade_date=? ORDER BY slot_key DESC LIMIT 1""", (day,)).fetchone()
        archive = _monitor_archive(c, day, observed) if not groups else None
    unread_ids = [row['instrument_id'] for row in groups if row['unread']]
    return {'version': BELL_VERSION, 'date': day, 'unread_stock_count': len(unread_ids),
            'unread_stock_ids': unread_ids, 'observed_stock_ids': [row['instrument_id'] for row in groups],
            'stock_total': sum(row['confirmed'] for row in groups), 'record_stock_total': len(groups),
            'record_unread_stock_count': sum(bool(row['ack_tokens']['monitor_events']) for row in groups),
            'stock_items': groups[:STOCK_LIMIT], 'monitor_batch': dict(batch) if batch else None,
            'monitor_archive': archive,
            'monitor_enabled': enabled, 'core_sampling_enabled': health['enabled'], 'core_health': health,
            'core_stream_id': meta.get('stream_id') if meta else None}


def _monitor_archive(connection, today, observed):
    day = monitor._default_event_date(connection, observed, monitor._head(connection))
    if day >= today:
        return None
    count = connection.execute('SELECT count(*) FROM intraday_monitor_event WHERE trade_date=?', (day,)).fetchone()[0]
    if not count:
        return None
    stocks = monitor._stock_event_summary(connection, day)
    return {'date': day, 'event_count': count, 'stock_count': stocks['stock_total'],
        'stocks': [{**{key: row[key] for key in ('instrument_id', 'name', 'code', 'event_count')},
                    'types': list(dict.fromkeys(OPPORTUNITY_LABELS.get(item['type'], item['title'])
                        for item in row['types']))} for row in stocks['stock_items']]}


def _read_tokens(payload):
    versions = payload.get('monitor_events', {})
    core_ids = payload.get('core_event_ids', [])
    if (not set(payload) <= {'monitor_events', 'core_event_ids'}
            or not isinstance(versions, dict) or not isinstance(core_ids, list)
            or not (versions or core_ids)
            or any(not isinstance(key, str) or not 1 <= len(key) <= 100
                   or type(value) is not int or not 0 < value <= 9_007_199_254_740_991
                   for key, value in versions.items())
            or any(not isinstance(key, str) or not 1 <= len(key) <= 128 for key in core_ids)):
        raise HTTPException(422, '请提交盘中机会的有效已读令牌')
    return versions, list(dict.fromkeys(core_ids))


def _read_selected(c, predicate, args, core_ready, versions, core_ids):
    result = dict(updated=0, stale=0, missing=0, already_read=0)
    if versions:
        saved = {r['event_id']: r for r in c.execute(f'''SELECT event_id,last_seen_at_ms,read_at_ms
            FROM intraday_monitor_event WHERE {predicate}
            AND event_id IN (SELECT value FROM json_each(?))''', (*args, dumps(list(versions))))}
        for identifier, expected in versions.items():
            row = saved.get(identifier)
            if row is None:
                result['missing'] += 1
            elif row['last_seen_at_ms'] != expected:
                result['stale'] += 1
            elif row['read_at_ms'] >= expected:
                result['already_read'] += 1
            else:
                result['updated'] += c.execute('''UPDATE intraday_monitor_event SET read_at_ms=last_seen_at_ms
                    WHERE event_id=? AND last_seen_at_ms=? AND read_at_ms<last_seen_at_ms''',
                    (identifier, expected)).rowcount
    if core_ids:
        saved = list(c.execute(f'''SELECT e.event_id,r.event_id IS NULL unread {CORE_EVENTS}
            WHERE {CORE_OPPORTUNITIES} AND e.event_id IN (SELECT value FROM json_each(?))''',
            (args[0], dumps(core_ids)))) if core_ready else []
        result['missing'] += len(core_ids) - len(saved)
        unread = [row['event_id'] for row in saved if row['unread']]
        result['already_read'] += len(saved) - len(unread)
        stamp = now_ms()
        result['updated'] += c.executemany('INSERT INTO core_observation_alert_read VALUES(?,?)',
                                           ((identifier, stamp) for identifier in unread)).rowcount
    return result


def bell_read(payload):
    all_today = 'scope' in payload
    if all_today:
        if (set(payload) != {'scope', 'date'} or payload['scope'] not in ('all_today', 'all_day_records')
                or not monitor._day(payload['date'])):
            raise HTTPException(422, '全部已读需明确指定当日日期')
    else:
        versions, core_ids = _read_tokens(payload)
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        require_business_unlocked(c)
        observed = monitor.now_china()
        day = observed.date().isoformat()
        if all_today and payload['date'] != day:
            raise HTTPException(409, '盘中机会日期已变化，请重新读取')
        core_ready = core_alerts._load(c, 'meta') is not None
        predicate, args = monitor._event_where(day, 'strength')
        if not all_today:
            return _read_selected(c, predicate, args, core_ready, versions, core_ids)
        if payload['scope'] == 'all_day_records':
            confirmed_ids = set()
            monitor._signal_statuses(c, day, observed, confirmed_ids=confirmed_ids)
            predicate, args = 'event_id IN (SELECT value FROM json_each(?))', [dumps(sorted(confirmed_ids))]
        else:
            statuses = monitor._signal_statuses(c, day, observed)
            predicate, args = monitor._event_where(day, 'active_strength', statuses)
        updated = c.execute(f'''UPDATE intraday_monitor_event SET read_at_ms=last_seen_at_ms
            WHERE {predicate} AND read_at_ms<last_seen_at_ms''', args).rowcount
        return dict(updated=updated, stale=0, missing=0, already_read=0)


def latest_by_stock(connection, identifiers, day):
    manual = line_alerts.latest_by_stock(connection, identifiers, day)
    automatic = automatic_price_alerts.latest_by_stock(connection, identifiers, day)
    combined = _ordered([*_source(manual.values(), 'manual_line'),
                         *_source(automatic.values(), 'automatic_price_volume')])
    result = {}
    for event in combined:
        result.setdefault(event['instrument_id'], event)
    return result
