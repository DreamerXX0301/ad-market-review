"""Verified same-day official close data, independent of intraday observations."""
from datetime import datetime
import re

from app.services.noon_collection import CHINA, finite

_GENERATION = re.compile(r'market-[A-Za-z0-9_-]{1,160}\Z')
_MAX_ANCHOR_BYTES = 384 * 1024
_POOL_TYPES = {'limit_up': 'sealed', 'limit_break': 'broken', 'limit_down': 'limit_down'}


def monitor_close_generations(connection, day, head=None):
    """Bind at most the archived close and the exact-date published head."""
    anchor = connection.execute('''SELECT json_extract(body_json,'$.anchor.id')
        FROM market_intraday_brief WHERE trade_date=? AND slot='close'
          AND length(CAST(body_json AS BLOB))<=? AND length(source_sha256)=64
          AND json_extract(body_json,'$.anchor.date')=trade_date
          AND json_extract(body_json,'$.anchor.slot')='close' ''', (day, _MAX_ANCHOR_BYTES)).fetchone()
    if head is None:
        from app.services.intraday_monitor import _head
        head = _head(connection)
    published = head.get('market_snapshot_id') if head and head.get('business_date') == day else None
    return tuple(dict.fromkeys(value for value in (anchor[0] if anchor else None, published)
                              if isinstance(value, str) and _GENERATION.fullmatch(value)))


def read_monitor_close(day, generations, *, now=None):
    """Read verified immutable files outside the business SQLite transaction."""
    if not generations:
        return None
    now = now or datetime.now(CHINA)
    if now.astimezone(CHINA).date().isoformat() < day:
        return None
    from app.services.intraday_close import closing_data

    for generation in generations:
        try:
            source = closing_data(day, generation)
            published = datetime.fromisoformat(source['published_at'])
            if (source['date'] != day or source['generation'] != generation
                    or published.tzinfo is None or published > now):
                continue
            pools = source['pools']
            boards = {}
            for pool, kind in _POOL_TYPES.items():
                for item in pools[pool]['items']:
                    height = item.get('continue_day_cnt')
                    boards[item['instrument_id']] = (kind, height if kind == 'sealed' and type(height) is int and height > 0 else None)
            return {'date': day, 'generation': generation, 'published_at': source['published_at'],
                    'quotes': source['quotes'], 'boards': boards,
                    'all_pools_complete': all(pools[key]['state'] == 'observed' for key in _POOL_TYPES),
                    'conflicts': set(source['conflicts'])}
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return None


def close_for_stock(closing, instrument_id):
    if closing is None:
        return None
    result = {'date': closing['date'], 'published_at': closing['published_at'], 'price': None,
              'change_pct': None, 'board_type': None, 'board_count': None}
    quote = closing['quotes'].get(instrument_id, {})
    if not finite(quote.get('latest_price')) or quote['latest_price'] <= 0:
        return result
    kind, height = closing['boards'].get(instrument_id, (None, None))
    if instrument_id in closing['conflicts']:
        kind, height = None, None
    elif kind is None and closing['all_pools_complete']:
        kind = 'none'
    change = quote.get('change_pct')
    return {**result, 'price': quote['latest_price'],
            'change_pct': change if finite(change) else None, 'board_type': kind,
            'board_count': height}


def close_board_observations(closing):
    if closing is None:
        return None
    items = []
    for code in sorted(closing['boards']):
        evidence = close_for_stock(closing, code)
        if evidence and evidence['board_type'] in _POOL_TYPES.values():
            items.append({'instrument_id': code, 'type': evidence['board_type'], 'close': evidence})
    if not items and not closing['all_pools_complete']:
        return None
    return {'date': closing['date'], 'phase': 'close', 'mode': 'auto',
            'snapshot_id': closing['generation'], 'observed_at': None,
            'published_at': closing['published_at'], 'source_label': '扶摇 · 正式收盘', 'items': items,
            'notice': '显示正式收盘已核验的封板、炸板和跌停。首板须有收盘高度1板的证据。'}
