"""SQLite projections and acknowledgements for the global market alert bell."""
import json

from fastapi import HTTPException
from app.core import connect, dumps, now_ms
from app.services.increment_access import require_business_unlocked
from app.services.noon_collection import finite

from . import automatic_price_alerts, core_observation_alerts as core_alerts, intraday_monitor as monitor, line_alerts

BELL_VERSION = 'bell-opportunity-summary-v1'
STOCK_LIMIT = 20
OPPORTUNITY_LABELS = {
    'pressure_breakout': '突破压力',
    'breakout_pullback': '突破回踩企稳',
    'support_reclaim': '回踩企稳',
    'core_5m_trigger': '5分钟观察已触发',
    'auction_comparison': '竞价偏强',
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


def _opportunity_groups(c, day, core_ready, faded):
    predicate, args = monitor._event_where(day, 'active_strength', faded)
    select = f'''SELECT instrument_id,last_seen_at_ms at_ms,last_seen_at_ms>read_at_ms unread
        FROM intraday_monitor_event WHERE {predicate}'''
    if core_ready:
        select += f''' UNION ALL SELECT e.instrument_id,e.observed_at_ms,r.event_id IS NULL
            {CORE_EVENTS} WHERE {CORE_OPPORTUNITIES}'''
        args.append(day)
    return c.execute(f'''SELECT instrument_id,max(at_ms) latest_at_ms,sum(unread) unread_count
        FROM ({select}) GROUP BY instrument_id
        ORDER BY unread_count>0 DESC,latest_at_ms DESC,instrument_id''', args).fetchall()


def _opportunity_rows(c, day, selected, core_ready, faded):
    marks = ','.join('?' for _ in selected)
    predicate, args = monitor._event_where(day, 'active_strength', faded)
    select = f'''SELECT event_id,instrument_id,name,type,last_seen_at_ms at_ms,
        last_seen_at_ms>read_at_ms unread,latest_price,change_pct,
        printf('观察区间 %.2f–%.2f 元，采样价 %.2f 元',lower_price,upper_price,latest_price) detail,
        NULL evidence_json,'intraday_monitor' source
        FROM intraday_monitor_event WHERE {predicate} AND instrument_id IN ({marks})'''
    args.extend(selected)
    if core_ready:
        select += f''' UNION ALL SELECT e.event_id,e.instrument_id,e.name,e.type,e.observed_at_ms,
            r.event_id IS NULL,NULL,NULL,e.detail,e.evidence_json,'core_observation'
            {CORE_EVENTS} WHERE {CORE_OPPORTUNITIES} AND e.instrument_id IN ({marks})'''
        args.extend((day, *selected))
    return c.execute(select + ' ORDER BY at_ms DESC,source,event_id', args)


def _opportunity_quote(row):
    if row['type'] == 'auction_comparison':
        actual = json.loads(row['evidence_json']).get('actual')
        return (actual.get('auction_price'), actual.get('auction_pct')) if isinstance(actual, dict) else (None, None)
    if row['type'] == 'core_5m_trigger':
        windows = json.loads(row['evidence_json']).get('windows')
        latest = windows[-1] if isinstance(windows, list) and windows else None
        sample = latest.get('sample') if isinstance(latest, dict) else None
        if not isinstance(sample, dict):
            return None, None
        price, previous = sample.get('latest_price'), sample.get('previous_close')
        return price, (price / previous - 1) * 100 if finite(price) and finite(previous) and previous > 0 else None
    return row['latest_price'], row['change_pct']


def bell_summary():
    observed = monitor.now_china()
    day = observed.date().isoformat()
    with connect() as c:
        c.execute('BEGIN')
        meta = core_alerts._load(c, 'meta')
        core_ready = meta is not None
        health = core_alerts._health(c, observed)
        enabled = monitor._config(c)['enabled']
        faded = monitor._faded_signals(c, day, int(observed.timestamp() * 1000))
        groups = _opportunity_groups(c, day, core_ready, faded)
        unread_ids = [row['instrument_id'] for row in groups if row['unread_count']]
        stocks = {
            row['instrument_id']: {
                **dict(row), 'code': row['instrument_id'].split('.')[0], 'name': '',
                'unread': bool(row['unread_count']), 'latest_price': None, 'change_pct': None,
                'sources': [], 'signals': [], 'ack_tokens': {'monitor_events': {}, 'core_event_ids': []},
            } for row in groups[:STOCK_LIMIT]
        }
        for row in _opportunity_rows(c, day, stocks, core_ready, faded) if stocks else ():
            stock = stocks[row['instrument_id']]
            source, kind = row['source'], row['type']
            stock['name'] = stock['name'] or row['name']
            price, change = _opportunity_quote(row)
            if stock['latest_price'] is None and finite(price) and price > 0:
                stock['latest_price'] = price
            if stock['change_pct'] is None and finite(change):
                stock['change_pct'] = change
            stock['signals'].append({'event_id': row['event_id'], 'source': source, 'type': kind, 'label': OPPORTUNITY_LABELS[kind],
                                     'detail': row['detail'], 'at_ms': row['at_ms'], 'unread': bool(row['unread']),
                                     **({'signal_status': 'active'} if source == 'intraday_monitor' else {})})
            if source not in stock['sources']:
                stock['sources'].append(source)
            if row['unread']:
                if source == 'intraday_monitor':
                    stock['ack_tokens']['monitor_events'][row['event_id']] = row['at_ms']
                else:
                    stock['ack_tokens']['core_event_ids'].append(row['event_id'])
    return {'version': BELL_VERSION, 'date': day, 'unread_stock_count': len(unread_ids),
            'unread_stock_ids': unread_ids, 'stock_total': len(groups), 'stock_items': list(stocks.values()),
            'monitor_enabled': enabled, 'core_sampling_enabled': health['enabled'], 'core_health': health,
            'core_stream_id': meta.get('stream_id') if meta else None}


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
        if set(payload) != {'scope', 'date'} or payload['scope'] != 'all_today' or not monitor._day(payload['date']):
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
        faded = monitor._faded_signals(c, day, int(observed.timestamp() * 1000))
        predicate, args = monitor._event_where(day, 'active_strength', faded)
        updated = c.execute(f'''UPDATE intraday_monitor_event SET read_at_ms=last_seen_at_ms
            WHERE {predicate} AND read_at_ms<last_seen_at_ms''', args).rowcount
        if core_ready:
            updated += c.execute(f'''INSERT INTO core_observation_alert_read
                SELECT e.event_id,? {CORE_EVENTS} WHERE {CORE_OPPORTUNITIES} AND r.event_id IS NULL''',
                (now_ms(), day)).rowcount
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
