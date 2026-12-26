"""Bounded, date-correct reads of existing noon and daily evidence."""
from __future__ import annotations

from datetime import datetime
from functools import lru_cache

from fastapi import HTTPException

from app import core
from app.services import noon_service
from app.services.fuyao_review import store
from app.services.fuyao_review.fields import check
from app.services.market_service import dated_events
from app.services.market_supplement import load_supplement
from app.services.sync_clock import CHINA
from .model import LIMIT, checked_items


def daily(day, sha):
    section = store.daily_sections(day, sha, part='hot').get('hot')
    if not section:
        return None
    records = [{'instrument_id': item['id'], 'name': item.get('name'), 'rank': item['rank']}
               for item in section['items'][:LIMIT]]
    return {'items': checked_items('ths', records), 'source_ms': None,
            'received_ms': section['fetched_at_ms'], 'source_sha256': section['source_sha256'], 'error': None}


@lru_cache(maxsize=24)
def _noon(day, sha):
    with core.connect() as db:
        record = db.execute('''SELECT content_sha256, payload_json FROM market_noon_snapshot
            WHERE trade_date=? AND content_sha256=?''', (day, sha)).fetchone()
    if not record:
        return None
    payload = noon_service._verified_snapshot_payload(record)
    check(payload.get('date') == day and payload.get('version') == 'noon-snapshot-v1')
    data = next((s for s in payload['sources'] if s.get('name') == 'hot_hour'
                 and s.get('state') == 'received' and s.get('params', {}).get('period') == 'hour'), None)
    if not data or not payload.get('hot_stocks'):
        return None
    stamp = data.get('source_timestamp') or {}
    received = datetime.fromisoformat(data['received_at']).astimezone(CHINA)
    check(received.date().isoformat() == day)
    return {'items': checked_items('ths', payload['hot_stocks']), 'received_ms': int(received.timestamp() * 1000),
            'source_ms': stamp.get('value_ms') if stamp.get('state') == 'observed' else None,
            'source_sha256': data['sha256'], 'error': None}


def noon_records(days, warnings):
    if not days:
        return {}
    placeholders = ','.join('?' for _ in days)
    with core.connect() as db:
        refs = db.execute(f'''SELECT trade_date,content_sha256 FROM market_noon_snapshot
            WHERE trade_date IN ({placeholders})''', days).fetchall()
    result = {}
    for day, sha in refs:
        try:
            entry = _noon(day, sha)
            if entry:
                result[day] = entry
        except (ValueError, HTTPException, KeyError, TypeError, OverflowError):
            warnings.append(day + ' 的午间小时榜无法核验')
    return result


def noon_history(days, archives):
    """Never bridge a missing session or substitute a later day for the comparison."""
    result = {}
    for i in range(len(days) - 1, max(-1, len(days) - 6), -1):
        day = days[i]
        if day not in archives:
            continue
        previous = archives.get(days[i - 1]) if i else None
        ranks = {x['instrument_id']: x['rank'] for x in previous['items']} if previous else {}
        for item in archives[day]['items']:
            symbol = item['instrument_id']
            result.setdefault(symbol, []).append({'date': day, 'rank': item['rank'], 'heat': item['heat'],
                                                   'previous_rank': ranks.get(symbol),
                                                   'new': len(ranks) >= LIMIT and symbol not in ranks})
    return result


def _clock(value, day):
    if type(value) is int and 946684800000 <= value < 4102444800000:
        instant = datetime.fromtimestamp(value / 1000, CHINA)
        return instant.strftime('%H:%M:%S') if instant.date().isoformat() == day else None
    if isinstance(value, str):
        for fmt in ('%H:%M:%S', '%H:%M'):
            try:
                return datetime.strptime(value, fmt).strftime(fmt)
            except ValueError:
                continue
    return None


def enrich(market, status, rows, sessions, warnings):
    if not rows or not sessions:
        return []
    reference = market.reference()
    master = reference.get('master', {})
    days = sessions[-5:]
    symbols = {r['instrument_id'] for r in rows}
    quotes = market.popularity_quotes(symbols, days[-1])
    supplementary = load_supplement(status['snapshot_id'], dates=days, fields=('public_pools', 'annual_pools'))
    if supplementary.get('failure_reason'):
        warnings.append('补充涨停池暂时无法核验')
    joined = {**reference, '_supplement': supplementary}
    events, coverage = {}, []
    for day in reversed(days):
        pools = dated_events(joined, day)
        coverage.append({'date': day, 'limit_up': 'limitup' in pools, 'broken': 'breakpool' in pools})
        for key in ('limitup', 'breakpool'):
            for event in pools.get(key, []):
                symbol = event.get('thscode')
                quote = quotes.get((day, symbol))
                if not quote or not quote['traded'] or symbol not in symbols:
                    continue
                if (day, symbol) in events:
                    events[day, symbol] = None
                    continue
                entry = {'date': day, 'kind': key, 'close': quote['close'], 'change_pct': quote['change_pct'],
                         'source': event.get('source') or 'fuyao'}
                if key == 'limitup':
                    count = event.get('continue_day_cnt')
                    entry.update(boards=count if type(count) is int and count > 0 else None,
                                 reason=event.get('limit_up_reason') or None,
                                 first=_clock(event.get('first_limit_time'), day),
                                 last=_clock(event.get('last_limit_time'), day),
                                 limit_time=_clock(event.get('limit_up_time'), day),
                                 details_source=event.get('details_source'))
                else:
                    high = quote['high']
                    entry.update(from_high_pct=(quote['close'] / high - 1) * 100 if high else None)
                events[day, symbol] = entry
    if None in events.values():
        warnings.append('个别同日异动重复或冲突，已留空')
    for row in rows:
        symbol = row['instrument_id']
        security = master.get(symbol, {})
        quote = quotes.get((days[-1], symbol)) or {}
        row['name'] = row['name'] or security.get('name') or symbol
        row['chart_available'] = security.get('kind') == 'stock'
        if not quote.get('traded'):
            quote = {}
        row.update(close=quote.get('close'), change_pct=quote.get('change_pct'),
                   events=[events[d, symbol] for d in reversed(days) if events.get((d, symbol))])
    return coverage
