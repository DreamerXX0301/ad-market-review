"""Match disclosed rule codes only. A name marker never determines a rule."""
from __future__ import annotations

from bisect import bisect_left
from collections import defaultdict
from datetime import date, timedelta
import re
import unicodedata

# The SSE main and STAR trading disclosure pages publish different type codes.
SH_RULES = {
    'sse_main': {'Z3': 'repeat_up_4', 'Z4': 'repeat_down_4',
                 'Z5': 'up_100', 'Z6': 'down_50', 'Z7': 'up_200', 'Z8': 'down_70'},
    'sse_star': {'7': 'repeat_up_3', '8': 'repeat_down_3',
                 '9': 'up_100', '10': 'down_50', '11': 'up_200', '12': 'down_70'},
}
DEVIATIONS = {'up_100': (10, 100), 'up_200': (30, 200),
              'down_50': (10, -50), 'down_70': (30, -70)}
SEAT_RULES = {
    '严重异常期间日收盘价格涨幅偏离值累计达到100%的证券': 'up_100',
    '严重异常期间日收盘价格涨幅偏离值累计达到200%的证券': 'up_200',
    '严重异常期间日收盘价格跌幅偏离值累计达到50%的证券': 'down_50',
    '严重异常期间日收盘价格跌幅偏离值累计达到70%的证券': 'down_70',
}
BJ_RULES = {
    '北交所股票连续10个交易日内日收盘价涨跌幅偏离值累计达到+150%(-60%)': 'bj_10',
    '北交所股票连续30个交易日内日收盘价涨跌幅偏离值累计达到+300%(-75%)': 'bj_30',
}


def risk_marker(name):
    """Only describe the source's name; do not infer historical ST status."""
    if not isinstance(name, str):
        return None
    prefix = re.match(r'^(?:S\*?ST|\*?ST)', unicodedata.normalize('NFKC', name).strip().upper())
    return prefix.group() if prefix else None


def rule(key):
    threshold = None
    if key in DEVIATIONS:
        window, threshold = DEVIATIONS[key]
        direction = 'up' if threshold > 0 else 'down'
        label = f"{window}日{'涨' if threshold > 0 else '跌'}幅偏离 {threshold:+d}%"
    elif key in ('bj_10', 'bj_30'):
        window = 10 if key == 'bj_10' else 30
        direction = 'unknown'
        label = '北交所' + ('10日偏离 +150% / −60%' if window == 10 else '30日偏离 +300% / −75%')
    elif re.fullmatch(r'repeat_(up|down)_[34]', key):
        _, direction, count = key.split('_')
        window = 10
        label = f"10日内{count}次同{'正' if direction == 'up' else '负'}向异动"
    else:
        raise ValueError('无法识别的严重异动类型')
    return {'rule': key, 'window': window, 'threshold_pct': threshold,
            'direction': direction, 'label': label}


def seat_rule(symbol, reason):
    reason = ''.join(unicodedata.normalize('NFKC', reason or '').split())
    if re.fullmatch(r'(?:00[0123]|30[01])\d{3}\.SZ', symbol):
        return SEAT_RULES.get(reason)
    if re.fullmatch(r'(?:60[0135]|68[89])\d{3}\.SH', symbol):
        for key, (window, pct) in DEVIATIONS.items():
            label = '涨' if pct > 0 else '跌'
            if reason == f'有价格涨跌幅限制的连续{window}个交易日内收盘价格{label}幅偏离值累计达到{pct}%的证券':
                return key
        count = 3 if symbol.startswith('68') else 4
        for direction, label in [('up', '正'), ('down', '负')]:
            if reason == f'连续10个交易日内{count}次出现同{label}向异常波动的证券':
                return f'repeat_{direction}_{count}'
    if re.fullmatch(r'[489]\d{5}\.BJ', symbol):
        return BJ_RULES.get(reason)
    return None


def disclosed(symbol, name, day, key, source, raw_type, **extra):
    return {'instrument_id': symbol, 'code': symbol[:6], 'name': name,
            'risk_marker': risk_marker(name), 'trigger_date': day, **rule(key),
            'source': source, 'source_type': raw_type, **extra}


def _previous_session(start, sessions):
    if not start or not sessions:
        return None
    index = bisect_left(sessions, start)
    if index == 0:
        return None
    if index == len(sessions):
        # The vendor can list a future start on the preceding close. Without a
        # published next session, only allow the immediate next weekday.
        end = date.fromisoformat(sessions[-1])
        if start != (end + timedelta(days=3 if end.weekday() == 4 else 1)).isoformat():
            return None
    elif sessions[index] != start:
        return None
    return sessions[index - 1]


def attach(items, events, sessions, observed):
    """Disclosures are independent evidence, never a vendor cause or an end date."""
    by_date = defaultdict(list)
    for event in events:
        if observed and event['trigger_date'] <= observed:
            by_date[event['instrument_id'], event['trigger_date']].append(event)
    for item in items:
        start = item['start_date']
        anchor = _previous_session(start, sessions)
        matches = []
        if (anchor and item['event_type'] == '严重异动'
                and (not item['end_date'] or item['end_date'] >= start)):
            matches = by_date.get((item['instrument_id'], anchor), [])
        directions = {event['direction'] for event in matches}
        if len(directions) > 1:
            matches = []
        item.update(trigger_rules=matches, trigger_date=anchor if matches else None,
                    trigger_direction=matches[0]['direction'] if matches else 'unknown',
                    trigger_label='、'.join(e['label'] for e in matches) or None,
                    trigger_match='prior_session_disclosure' if matches else None)
