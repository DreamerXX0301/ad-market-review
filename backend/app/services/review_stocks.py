"""UI-only point-in-time feedback for the stocks already named by an observation."""
from functools import lru_cache
from math import isfinite
import sqlite3

from fastapi import HTTPException

from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking
from app.services import review_focus, review_height, review_ledger, review_rotation, review_themes
from app.services.noon_analysis import number


def _risk_stocks(conn, position):
    # The most recent risk time can be later than its deduplicated event.
    # Never assign a previous core's signal to today's replacement.
    risk = position['core_risk_at']
    if not risk:
        return []
    topic = position['topic']
    rows = conn.execute('''SELECT * FROM intraday_mainline_direction
        WHERE version=? AND trade_date=? AND topic_key=? AND round_id=? AND event_count>0
        AND ordinal BETWEEN 0 AND ? ORDER BY ordinal DESC''',
                        (archive.VERSION, risk['date'], topic['key'], position['round_id'],
                         sources.SLOTS.index(risk['slot'])))
    results = {}
    for row in rows:
        original = archive._unpack_direction(row)
        if not archive._basis_compatible(original, topic):
            continue
        events = [e for e in original['events'] if e['type'] == 'leader_risk']
        at = original['round'].get('last_core_risk')
        if not events or not review_focus._within(at, risk) or at['date'] != risk['date']:
            continue
        bound = tracking._bound_frame(conn, at['date'], at['slot'], at['snapshot_id'])
        if not bound or bound[0]['ordinal'] != row['ordinal'] or bound[1] != at:
            continue
        members = archive._participants(conn, original['participants_sha256'])
        for event in events:
            code = event['instrument_id']
            member = members.get(code)
            cause = review_ledger.RISK_NAMES.get(event['evidence']['reason'])
            if (not cause or event['at'] != at or code in results or not member
                    or member['instrument_id'] != code or member.get('risk_date') != risk['date']):
                continue
            results[code] = {'instrument_id': code, 'name': (member['name'] or code)[:100],
                             'cause': cause, 'at': at}
            if len(results) == 2:
                return list(results.values())
    return list(results.values())


def _focus_names(conn, focus):
    names = {}
    for key in ('primary', 'challenger'):
        position = focus.get(key)
        if not position:
            continue
        try:
            position['core_risks'] = _risk_stocks(conn, position)
        except (*review_focus.BAD_PROOF, sqlite3.Error):
            position['core_risks'] = []
        for stock in position['roles'] + position['core_risks']:
            names[stock['instrument_id']] = stock['name']
    return names


def _named_stocks(conn, panels):
    names = _focus_names(conn, panels['focus'])
    for item in panels['ledger'].get('items', [])[:tracking.LIMIT]:
        for core in item['cores'][:2]:
            names.setdefault(core['code'], core['name'])
    for item in panels['rotation'].get('items', [])[:review_rotation.MAX_PAIRS]:
        for key in ('original', 'stock'):
            stock = item.get(key)
            if stock:
                names.setdefault(stock['instrument_id'], stock['name'])
    return names


def _pool_feedback(names, market):
    pools = market['pools']
    up = {row['instrument_id']: row['continue_day_cnt'] for row in pools['limit_up']['items']}
    down = {row['instrument_id'] for row in pools['limit_down']['items']}
    complete = all(pools[key]['state'] == 'observed' for key in ('limit_up', 'limit_down'))
    result = {}
    for code, name in names.items():
        quote = market['quotes'].get(code)
        pct = quote and quote['change_pct']
        change = pct if type(pct) in (int, float) and isfinite(pct) else None
        state, height, reason = 'unknown', None, None
        if not quote:
            reason = '缺少所选日正成交量收盘报价'
        elif code in market['conflicts'] or code in up and code in down:
            reason = '所选日来源池记录冲突'
        elif code in up:
            state = 'limit_up'
            if type(up[code]) is int and up[code] > 0:
                height = up[code]
            else:
                reason = '涨停池未核到连板高度'
        elif code in down:
            state = 'limit_down'
        elif complete:
            state = 'normal'
        else:
            reason = '所选日涨跌停池覆盖不完整'
        if quote and change is None:
            reason = (reason + '，' if reason else '') + '前收或权益变动口径不可比'
        result[code] = {'name': name, 'change_pct': change, 'state': state, 'board_count': height,
                        'reason': reason}
    return result


def _feedback(names, market):
    """Display only. The archived pool classifications still drive comparative statistics."""
    result = _pool_feedback(names, market)
    for code, reason in market.get('feedback_conflicts', {}).items():
        if code in result and result[code]['state'] == 'normal':
            result[code].update(state='unknown', reason=reason)
    return result


def build(conn, panels, selected_close):
    names = _named_stocks(conn, panels)
    if not names:
        return {}
    try:
        return _feedback(names, selected_close())
    except (*review_rotation.INVALID, sqlite3.Error, AttributeError, ArithmeticError):
        return {code: {'name': name, 'change_pct': None, 'state': 'unknown', 'board_count': None,
                       'reason': '指定日正式收盘原代际未通过核验'} for code, name in names.items()}


def _slot_names(conn, body):
    names = _focus_names(conn, body['focus'])
    point = body['point']
    for item in body['items'][:tracking.LIMIT]:
        for stock in item['representatives'][:2]:
            if review_focus._within(stock.get('last_at'), point):
                names.setdefault(stock['instrument_id'], stock['name'])

    @lru_cache(maxsize=len(sources.SLOTS))
    def lookup(day, slot, identity):
        return tracking._bound_frame(conn, day, slot, identity)

    # Only dereference named events already projected in the selected day's
    # bounded list. A different theme/round or an unverifiable member is skipped.
    for row in body.get('risks', ()):
        event = row.get('event') or {}
        code = event.get('instrument_id')
        if not code or code in names:
            continue
        try:
            at = event['at']
            if at['date'] != point['date'] or not review_focus._within(at, point):
                continue
            item = tracking._bound_direction(conn, lookup, row['topic']['key'], at, point)
            if (not archive._basis_compatible(item, row['topic']) or item['round']['round_id'] != row['round_id']
                    or event not in item['events']):
                continue
            member = archive._participants(conn, item['participants_sha256']).get(code)
            if member and member['instrument_id'] == code:
                names[code] = (member['name'] or code)[:100]
        except (*review_focus.BAD_PROOF, sqlite3.Error):
            continue
    return names


def _slot_feedback(names, quotes, heights, pools):
    up, up_exact = pools['limit_up']
    down, down_exact = pools['limit_down']
    missing = '涨跌停' if not up_exact and not down_exact else '涨停' if not up_exact else '跌停'
    result = {}
    for code, name in names.items():
        quote = quotes.get(code)
        change, state, height, reason = None, 'unknown', None, None
        if not quote or number(quote.get('amount'), positive=True) is None:
            reason = '缺少当档可核的正成交额报价'
        else:
            change = quote['change_pct']
            down_price = down.get(code, {}).get('latest_price')
            if code in up and (code not in heights or change <= 0):
                reason = '当档涨停记录与报价不符'
            elif code in down and (change >= 0 or (down_price is not None and (
                    number(down_price, positive=True) is None or abs(down_price - quote['latest_price']) > .011))):
                reason = '当档跌停记录与报价不符'
            elif code in heights:
                state, height = 'limit_up', heights[code]
                if height is None:
                    reason = '当档涨停池未核到连板高度'
            elif code in down:
                state = 'limit_down'
            elif up_exact and down_exact:
                state = 'normal'
            else:
                reason = f'当档{missing}池覆盖不完整'
        result[code] = {'name': name, 'change_pct': change, 'state': state, 'board_count': height,
                        'reason': reason}
    return result


def build_slot(conn, frame, body, board_cache, catalog):
    """Only the selected intraday snapshot can price these names, including earlier risk events."""
    point, focus = body['point'], body['focus']
    covered = focus['state'] in ('available', 'empty')
    names = _slot_names(conn, body) if covered else {}
    try:
        quotes, heights, pools = sources.read_frame_slot(conn, frame, point, source=body['source'], with_names=True)
        # Reuse the checked source for the existing archive table in the same request.
        board_cache[point['date'], point['slot'], point['snapshot_id']] = point, (quotes, heights)
        feedback = _slot_feedback(names, quotes, heights, pools)
    except (*review_focus.BAD_PROOF, HTTPException, sqlite3.Error):
        reason = '当档盘口原件或可知时点未通过核验'
        return ({code: {'name': name, 'change_pct': None, 'state': 'unknown', 'board_count': None,
                        'reason': reason} for code, name in names.items()},
                review_height.unavailable(point, focus, reason), review_themes.unavailable(point, reason))

    def selected():
        return quotes, heights, pools

    height = (review_height.build(conn, frame, point, catalog, focus, selected, named=names) if covered else
              review_height.unavailable(point, focus, focus.get('reason') or '本档证据待核'))
    return feedback, height, review_themes.build(conn, frame, body, catalog, selected)
