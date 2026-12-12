"""UI-only ladders from the selected pool and its frozen membership catalog."""
from collections import defaultdict
from datetime import date, time
from functools import lru_cache
import re
import sqlite3

from fastapi import HTTPException

from app.core import digest
from app.services import intraday_mainline_rules as rules
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking
from app.services import review_focus
from app.services.noon_analysis import number

UNVERIFIED = (*review_focus.BAD_PROOF, HTTPException, sqlite3.Error)


def _unknown(reason, position=None):
    return {'state': 'unknown', 'reason': reason, 'topic': position and position['topic'],
            'round_id': position and position.get('round_id'), 'sealed_count': None,
            'highest': None, 'unknown_count': None, 'levels': []}


def unavailable(point, focus, reason):
    return {'point': point, 'market': _unknown(reason),
            **{key: _unknown(reason, focus[key]) if focus.get(key) else None for key in ('primary', 'challenger')}}


def _clock(value, observed):
    if not isinstance(value, str) or not re.fullmatch(r'\d{2}:\d{2}(:\d{2})?|\d{6}', value):
        return None
    try:
        stamp = time.fromisoformat(value)
    except ValueError:
        return None
    if stamp <= observed and (time(9, 25) <= stamp <= time(11, 30) or time(13) <= stamp <= time(15)):
        return stamp.strftime('%H:%M')
    return None


def _seals(point, selected):
    """Prices and heights have already been reconciled with this frame's source events."""
    observed = sources.local_time(point['observed_at']).time()
    closing = point['slot'] == 'close'
    if closing:
        pool = selected['pools']['limit_up']
        quotes = selected['quotes']
        up = {row['instrument_id']: row for row in pool['items']}
        exact = pool['state'] == 'observed'
        if len(up) != len(pool['items']):
            raise ValueError('收盘涨停池重复')
        conflicts = set(selected['conflicts'])
        heights = {code: event.get('continue_day_cnt') for code, event in up.items() if code not in conflicts}
    else:
        quotes, heights, pools = selected
        up, exact = pools['limit_up']
    seals = {}
    for code, row in up.items():
        quote = quotes.get(code)
        if not quote or code not in heights:
            exact = False
            continue
        change = number(quote.get('change_pct'))
        if not closing and (number(quote.get('amount'), positive=True) is None
                            or change is None or change <= 0):
            exact = False
            continue
        count = heights[code]
        first = {_clock(row[k], observed) for k in ('first_limit_time', 'first_seal_time') if row.get(k)}
        name = row.get('name') or quote.get('name') or code
        seals[code] = {'instrument_id': code, 'name': name[:100] if isinstance(name, str) else code,
                       'height': count if type(count) is int and count > 0 else None, 'change_pct': change,
                       'first_time': first.pop() if len(first) == 1 else None,
                       'limit_time': _clock(row.get('limit_up_time'), observed)}
    return seals, exact


def _structure(seals, exact, independent):
    """Member breadth is distinct from independent participation."""
    if not exact or any(s['height'] is None for s in seals.values()):
        return None
    heights = {code: stock['height'] for code, stock in seals.items()}
    high = max(heights.values(), default=None)
    top = {code for code, count in heights.items() if count == high}
    result = {'sealed': len(seals), 'highest': high, 'top_count': len(top),
              'independent_top': len(top.intersection(independent)),
              'first': sum(h == 1 for h in heights.values()),
              'second': sum(h == 2 for h in heights.values()),
              'third': sum(h == 3 for h in heights.values()), 'timing': None}
    # Only compare a unique high with other currently sealed members.
    # Snapshots give minute precision. Last seal or row order cannot break ties.
    if high and high >= 3 and len(top) == 1:
        code, = top
        start = seals[code]['first_time']
        if start:
            times = [stock['first_time'] for other, stock in seals.items() if other != code]
            result['timing'] = {'at': start, 'before': sum(bool(t) and t < start for t in times),
                                'after': sum(bool(t) and t > start for t in times),
                                'unknown': sum(not t or t == start for t in times)}
    return result


def _ladder(seals, exact, *, topic=None, round_id=None, independent=(), roles=()):
    if not exact and not seals:
        return _unknown('当档涨停池或报价覆盖不足', {'topic': topic, 'round_id': round_id})
    role_map = {role['instrument_id']: role for role in roles}
    grouped = defaultdict(list)
    for code, stock in seals.items():
        role = role_map.get(code, {})
        row = {**stock, 'core': bool(role.get('core')), 'leader': role.get('role') == 'leader',
               'independent': code in independent}
        grouped[row.pop('height')].append(row)
    # The original pool already bounds this read. Never recover a truncated
    # tier from a different capture, an independent-response list or a quote.
    for stocks in grouped.values():
        stocks.sort(key=lambda s: (not s['core'], not s['leader'], s['first_time'] or '99:99', s['instrument_id']))
    unranked = grouped.pop(None, [])
    levels = []
    for height, stocks in sorted(grouped.items(), reverse=True):
        levels.append({'height': height, 'count': len(stocks), 'stocks': stocks})
    reason = None
    if not exact:
        reason = '当档涨停池或报价覆盖不足，仅列已核样本'
    elif unranked:
        reason = '部分封板缺少连板高度'
    return {'topic': topic, 'round_id': round_id, 'state': 'partial' if reason else 'available',
            'reason': reason, 'levels': levels, 'highest': max(grouped, default=None),
            'sealed_count': len(seals), 'unknown_count': len(unranked) if exact else None,
            'unranked': unranked}


def _roster(catalog, key, day):
    row = catalog[key]
    topic, members = row['topic'], row['members']
    basis = (topic['source'], topic['kind'], topic['code'])
    observed = topic['membership_date']
    if (key != topic['key'] or key != ':'.join(basis) or basis[0] != 'fuyao'
            or basis[1] not in ('concept', 'industry') or not sources.TOPIC_CODE.fullmatch(basis[2])
            or topic['complete'] is not True or date.fromisoformat(observed).isoformat() != observed
            or observed > day or not isinstance(members, list) or not 0 < len(members) <= sources.MAX_MEMBERS
            or members != sorted(set(members)) or any(not sources.STOCK_CODE.fullmatch(s) for s in members)
            or digest([basis, observed, members]) != topic['membership_sha256']):
        raise ValueError('归属原档待核')
    return topic, set(members)


def frozen_topics(catalog, symbols, day):
    """Share one dated index across the market, both positions and their evidence tables."""
    if not symbols:
        return []
    result = []
    for key, row in catalog.items():
        try:
            if symbols.isdisjoint(row['members']):
                continue
            topic, members = _roster(catalog, key, day)
            name = topic['name']
            if not isinstance(name, str) or not 0 < len(name.strip()) <= 100:
                continue
            result.append({'key': key, 'kind': topic['kind'], 'source': topic['source'],
                           'name': name, 'code': topic['code'], 'membership_date': topic['membership_date'],
                           'historical_membership': topic['historical_membership'],
                           'symbols': sorted(members & symbols)})
        except UNVERIFIED:
            # A missing classification cannot invalidate an independently verified seal.
            continue
    return result


def _bound_independent(item, topic, members, point):
    obs = item['observation']
    if (item['topic'] != topic or not obs or obs['at'] != point or obs['coverage'][1] != len(members)
            or not max(2, len(members) * rules.MIN_COVERAGE) <= obs['coverage'][0] <= len(members)
            or not set(obs['independent']) <= members):
        raise ValueError('当档观察与冻结归属不符')
    return set(obs['independent'])


def detail_structure(conn, frame, point, source, catalog, item, cache):
    """Selected round only. Prime the per-request stock cache from the very same verified source."""
    try:
        topic, members = _roster(catalog, item['topic']['key'], point['date'])
        independent = _bound_independent(item, topic, members, point)
        if point['slot'] == 'close':
            selected = sources.read_frame_close(conn, frame, point, source)
            quotes = selected['quotes']
        else:
            selected = sources.read_frame_slot(conn, frame, point, source=source)
            quotes = selected[0]
        seals, exact = _seals(point, selected)
        cache[point['date'], point['slot'], point['snapshot_id']] = (
            point, (quotes, {code: stock['height'] for code, stock in seals.items()}))
        return _structure({code: seals[code] for code in members & seals.keys()}, exact, independent)
    except UNVERIFIED:
        return None


def _broader(catalog, topic, members, day):
    """Strict containment in one frozen source, not an inferred sector taxonomy."""
    if topic['kind'] != 'industry':
        return None
    candidates = []
    for key, row in catalog.items():
        other = row['topic']
        if (other['kind'] != 'industry' or other['source'] != topic['source']
                or other['membership_date'] != topic['membership_date']
                or other['historical_membership'] != topic['historical_membership']
                or len(row['members']) <= len(members) or not members.issubset(row['members'])):
            continue
        candidates.append(_roster(catalog, key, day))
    # Two intersecting supersets may differ in size yet neither contains the other.
    if candidates:
        closest = min(candidates, key=lambda pair: len(pair[1]))
        if all(closest[1] < other[1] for other in candidates if other is not closest):
            return closest
    return None


def build(conn, frame, point, catalog, focus, selected, *, named=()):
    """Reuse request-scoped observations. No later frame, price or role can fill a gap."""
    try:
        seals, exact = _seals(point, selected())
        market = _ladder(seals, exact)
    except UNVERIFIED:
        return unavailable(point, focus, '所选档涨停池或原始报价未通过核验')

    @lru_cache(maxsize=32)
    def lookup(day, slot, identity):
        if (day, slot, identity) == (point['date'], point['slot'], point['snapshot_id']):
            return frame, point
        return tracking._bound_frame(conn, day, slot, identity)

    def group(topic, members, position=None):
        scoped = {code: seals[code] for code in members & seals.keys()}
        item = tracking._bound_direction(conn, lookup, topic['key'], point, point)
        # A wider roster can exist before any round has been established.
        if not item and not position:
            return _ladder(scoped, exact, topic=topic)
        state = item['round']
        independent = _bound_independent(item, topic, members, point)
        if position and (state['round_id'] != position['round_id'] or topic != position['topic']
                         or item['observation']['coverage'] != position['coverage']):
            raise ValueError('当档观察与跟踪轮次不符')
        eligible = independent & scoped.keys()
        roles = []
        active = state['status'] == 'open'
        if eligible and active and review_focus._within(state['confirmed_at'], point):
            try:
                roles = review_focus._roles(conn, item, eligible, None, point, lookup)
            except UNVERIFIED:
                pass  # Unavailable role proofs do not invalidate independently verified heights.
        result = _ladder(scoped, exact, topic=topic, round_id=state['round_id'] if active else None,
                         independent=independent, roles=roles)
        if position:
            result['board_structure'] = _structure(scoped, exact, independent)
        return result

    def side(position):
        if not position:
            return None
        try:
            topic, members = _roster(catalog, position['topic']['key'], point['date'])
            result = group(topic, members, position)
        except UNVERIFIED:
            return _unknown('当档方向与冻结成员未通过核验', position)
        try:
            broader = _broader(catalog, topic, members, point['date'])
            if broader:
                result['broader'] = group(*broader)
        except UNVERIFIED:
            pass  # A bad cross-reference cannot suppress the direct ladder.
        return result

    return {'point': point, 'market': market,
            'frozen_topics': frozen_topics(catalog, set(seals).union(named), point['date']),
            'primary': side(focus.get('primary')),
            'challenger': side(focus.get('challenger'))}
