"""Project explicit reasons from trade disclosures, never from price moves."""
from __future__ import annotations

from datetime import date
from functools import lru_cache
from math import isfinite
import re

from app.services.dragon_tiger import Store
from app.services.supplement_storage import _object_identity
from .rules import SH_RULES, DEVIATIONS, disclosed, seat_rule


def _date(value):
    if not isinstance(value, str) or not re.fullmatch('[0-9]{8}', value):
        raise ValueError('交易公开信息日期无效')
    return date.fromisoformat(value).isoformat()


def sse_events(source, rows, days):
    """The main board also supplies the measured value and the interval."""
    valid, events = set(), {}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('交易公开信息行格式不符')
        star = source == 'sse_star'
        day = _date(row['TRADE_DATE' if star else 'tradeDate'])
        if day not in days:
            raise ValueError('交易公开信息日期越出请求范围')
        valid.add(day)
        raw_type = str(row['TYPE' if star else 'refType'])
        key = SH_RULES[source].get(raw_type)
        if not key:
            continue
        code = row['SEC_CODE' if star else 'secCode']
        name = row['SEC_ABBR' if star else 'secAbbr']
        if (not isinstance(name, str) or not 0 < len(name) <= 32
                or not re.fullmatch(r'68[89]\d{3}' if star else r'60[0135]\d{3}', code)
                or (not star and row.get('secType') != 'A')):
            raise ValueError('交易公开信息证券与板块不符')
        extra = {}
        if not star:
            start = _date(row['abnormalStart'])
            if _date(row['abnormalEnd']) != day or start > day:
                raise ValueError('交易公开信息区间不符')
            extra['period_start'] = start
            if key in DEVIATIONS and row.get('secValue') not in ('-', None, ''):
                measured = float(row['secValue'])
                threshold = DEVIATIONS[key][1]
                if not isfinite(measured) or (measured < threshold if threshold > 0 else measured > threshold):
                    raise ValueError('披露值与类型冲突')
                extra['measured_pct'] = measured
        entry = disclosed(code + '.SH', name, day, key, source, raw_type, **extra)
        identity = (day, code, key)
        if identity in events and events[identity] != entry:
            raise ValueError('同一规则的公开信息不一致')
        events[identity] = entry
    # A missing session cannot be treated as an empty disclosure day.
    return sorted(valid), list(events.values())


def seat_events(record, day):
    result = {}
    for symbol, stock in record['seats']['instruments'].items():
        if stock['code'] != symbol[:6]:
            raise ValueError('龙虎榜与上榜证券不一致')
        for group in stock['periods'].values():
            for event in group:
                reason = event.get('reason')
                key = seat_rule(symbol, reason)
                if key:
                    result[symbol, key] = disclosed(symbol, stock['name'], day, key,
                                                    'eastmoney_lhb', reason)
    return list(result.values())


@lru_cache(maxsize=90)
def _seats(root, day, name, sha, identity):
    # Cache only the compact immutable projection. Re-check file identity on
    # every read, including when a dated archive has been pruned or replaced.
    pointer = {'record_ref': name, 'sha256': sha}
    record = Store(root).day({'days': {day: pointer}}, day)
    return [{**event, 'evidence_sha256': sha} for event in seat_events(record, day)]


INVALID = (OSError, KeyError, ValueError, AttributeError, TypeError, RecursionError, OverflowError)


def local_seats(days):
    store = Store()
    verified, events = [], []
    try:
        index = store.index()
    except INVALID:
        return verified, events
    for day in days:
        try:
            pointer = index['days'].get(day)
            if not pointer:
                continue
            ref, sha = pointer['record_ref'], pointer['sha256']
            _, identity = _object_identity(store.root, {'record_ref': ref, 'sha256': sha})
            events.extend(_seats(store.root, day, ref, sha, identity))
            verified.append(day)
        except INVALID:
            continue
    return verified, events


def leaderboard_events(rows):
    result, valid = {}, set()
    for row in rows:
        day, symbol = row['TRADE_DATE'][:10], row['SECUCODE']
        valid.add(day)
        reason = row['EXPLANATION']
        key = seat_rule(symbol, reason)
        if key:
            name = row['SECURITY_NAME_ABBR']
            if not isinstance(name, str) or not name or len(name) > 32:
                raise ValueError('上榜证券名称异常')
            result[symbol, day, key] = disclosed(symbol, name, day, key, 'eastmoney_lhb', reason)
    return sorted(valid), list(result.values())
