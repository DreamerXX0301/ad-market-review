"""Combine only identical, already validated benchmark tail windows."""
from __future__ import annotations

from app.adapters.providers import INDEX_TAIL_BATCH_VERSION, SECTOR_TAIL_BATCH_PATH, sector_tail_request_scope
from app.analytics.market import INDEX_NAMES
from app.core import digest
from .sector_chart_groups import select_group
from .three_year_calendar import index_dates, index_window_begin, _midnight


def groups(windows):
    by_window = {}
    for symbol in INDEX_NAMES:
        scope = windows[symbol]
        if not scope['start']:
            continue
        key = (index_window_begin(symbol, scope['start']), scope['end'],
               scope['expected_count'], scope['dates_sha256'])
        by_window.setdefault(key, []).append(symbol)
    return [{'codes': sorted(codes), 'start': start, 'end': end, 'count': count, 'dates_sha256': sha}
            for (start, end, count, sha), codes in by_window.items() if len(codes) > 1]


def unpack(payload, group):
    codes = group['codes']
    if (not isinstance(payload, dict) or type(payload.get('code')) is not int or payload['code'] != 0
            or any(s not in INDEX_NAMES for s in codes)):
        raise ValueError('大盘指数批量日线业务响应或证券范围无效')
    parts = {}
    for symbol in codes:
        try:
            raw = select_group(payload.get('data'), codes, symbol)
        except ValueError:
            raise ValueError('批量来源未返回可核验的完整大盘指数分组，已保留原行情') from None
        observed = index_dates({'data': raw}, symbol, group['start'], group['end'])
        stamps = [s['date_ms'] for s in raw['item']]
        if (len(observed) != group['count'] or digest(observed) != group['dates_sha256']
                or stamps != sorted(stamps)):
            raise ValueError(symbol + '批量指数日期不符合冻结的交易日范围')
        parts[symbol] = {'code': 0, 'data': raw}
    return parts


def collect(collector, frozen, pct):
    """One immutable receipt per group. A resume revalidates it before any new call."""
    payloads, evidence = {}, []
    for i, group in enumerate(frozen):
        codes = group['codes']
        key = 'index-group-' + codes[0] + '.json'
        query = {'thscodes': ','.join(codes), 'interval': '1d', 'start': _midnight(group['start']),
                 'end': _midnight(group['end']) + 86400000 - 1}
        with sector_tail_request_scope(None, collector.check_running, index_batch=INDEX_TAIL_BATCH_VERSION):
            body = collector.request(key, SECTOR_TAIL_BATCH_PATH, query, pct + i,
                                     validate=lambda value: unpack(value, group))
        payloads.update(unpack(body, group))
        record = collector.state['files'][key]
        evidence.append({**group, 'batch': key, 'endpoint': SECTOR_TAIL_BATCH_PATH,
                         'request_signature': record['signature'], 'raw_sha256': record['sha256']})
    return payloads, evidence
