"""Bounded notice and article windows with provider-owned continuation tokens."""
from __future__ import annotations

import re
from urllib.parse import urlsplit

from .fields import check, digits, plain, rows, text, timestamp, url
from .store import DETAIL, MORE

LIMIT = 300


def _flash(row):
    link = url(row.get('encoded_url'))
    leaf = urlsplit(link).path.rsplit('/', 1)[-1] if link else ''
    matched = re.fullmatch(r'([a-zA-Z0-9._~+=-]{1,200})\.shtml', leaf)
    encoded = matched[1] if matched and matched[1] not in ('.', '..') else None
    at = timestamp(row.get('create_time_ms'), True)
    check(at % 1000 == 0)
    return {'id': digits(row.get('id')), '_seq': digits(row.get('seq')), 'time': at,
            'updated': timestamp(row.get('update_time_ms')), '_encoded': encoded,
            'title': text(row.get('title'), 2000, required=True), 'url': link,
            'summary': text(row.get('summary'), 50_000)}


def _topic(row):
    return {'id': digits(row.get('id')), 'title': text(row.get('title'), 2000, required=True),
            'date': text(row.get('source_updated_at') or row.get('source_created_at'), 80),
            'pinned': row.get('pinned_flag') == 1, 'important': row.get('important_flag') == 1,
            'url': url(row.get('url'))}


def _notice(row):
    return {'id': digits(row.get('seq')), 'title': text(row.get('title'), 2000, required=True),
            'date': text(row.get('date'), 80), 'url': url(row.get('pc_url'))}


def _timeline(row):
    return {'id': text(row.get('id'), 200, required=True), 'title': text(row.get('title'), 2000, required=True),
            'time': timestamp(row.get('publish_time_ms')), 'summary': text(row.get('summary'), 50_000),
            'source': text(row.get('source')), 'url': url(row.get('jump_url'))}


def _next(data, key):
    check(type(data.get('has_more')) is bool, '未返回有效的后续页标记')
    return text(data.get(key), 1024, required=True) if data['has_more'] else None


def _page(fetch, name, plan, old):
    symbol = plan['instrument_id']
    more = plan['action'] in MORE
    cursor = old['_cursor'] if more else None
    if name == 'flash':
        previous = old.get('items', [])
        if not more and previous:
            latest = previous[0]
            data = fetch('/api/news/flash/refresh', tag_id=21103, seq=latest['_seq'],
                         create_time_ms=latest['time'])
            return [_flash(row) for row in rows(data)], old.get('_cursor'), 'refresh'
        data = fetch('/api/news/flash/list', tag_id=21103, seq=cursor or '0')
        records = [_flash(row) for row in rows(data)]
        token = records[-1]['_seq'] if records else None
    elif name == 'topics':
        data = fetch('/api/news/topic/hot-list', limit=10, **({'cursor': cursor} if more else {}))
        records = [_topic(row) for row in rows(data, limit=100)]
        token = _next(data, 'next_cursor')
    elif name == 'notices':
        data = fetch('/api/news/notice/list', thscode=symbol, ctime=cursor or '0', limit=20)
        page = rows(data, limit=100)
        check(all(row.get('thscode', symbol) == symbol and row.get('ticker', symbol[:6]) == symbol[:6]
                  for row in [data, *page]), '公告与请求的股票代码不符')
        records = [_notice(row) for row in page]
        # A page can contain 20 records regardless of the requested limit. Never parse ctime as a float.
        token = text(data.get('next_ctime'), 1024, required=True) if records else None
    else:
        data = fetch('/api/news/stock/timeline-list', thscode=symbol, offset=cursor or 'first', size=20)
        records = [_timeline(row) for row in rows(data, limit=100)]
        token = _next(data, 'offset')
    check(not token or token != cursor, '来源重复返回同一游标，已停止向前翻页')
    return records, token, 'more' if more else 'first'


def listing(fetch, name, plan, old, now=None):
    records, token, mode = _page(fetch, name, plan, old)
    previous = {row['id']: row for row in old.get('items', [])}
    if name == 'flash' and now:
        captured = now()
        # Preserve the first time this version was observed across incremental refreshes.
        # Legacy rows without a per-item time get the last verified list retrieval time.
        previous = {key: {**row, '_captured': row.get('_captured') or old['fetched_at_ms']}
                    for key, row in previous.items()}
        for row in records:
            prior = previous.get(row['id'])
            unchanged = prior and all(prior.get(k) == row.get(k) for k in
                                      ('title', 'summary', 'url', 'time', 'updated'))
            row['_captured'] = prior['_captured'] if unchanged else captured
    combined = {} if mode == 'first' else previous.copy()
    for row in records:
        prior = previous.get(row['id'])
        if prior and mode == 'more':
            continue
        if prior and prior.get('detail') and all(prior.get(field) == row.get(field)
                                                 for field in ('title', '_encoded', 'updated')):
            row['detail'] = prior['detail']
        combined[row['id']] = row
    items = list(combined.values())
    if name == 'flash':
        items.sort(key=lambda x: (x['time'], int(x['_seq'])), reverse=True)
    capped = len(items) > LIMIT or (bool(token) and len(items) == LIMIT)
    if mode == 'refresh' and old.get('capped'):
        capped = True
    return {'items': items[:LIMIT], 'mode': mode, '_cursor': None if capped else token, 'capped': capped,
            'new_count': sum(row['id'] not in previous for row in items[:LIMIT]),
            'received': len(records), 'warning': f'仅保留最近 {LIMIT} 条' if capped else None}


def _interpretation(data):
    paragraphs = []
    summary, monthly = data.get('summary'), data.get('monthly_report_interpretation')
    if summary is not None:
        check(isinstance(summary, dict))
        for row in rows(summary, limit=100):
            paragraphs.append({'title': text(row.get('title'), 1000), 'content': plain(row.get('content'))})
    if monthly is not None:
        check(isinstance(monthly, dict))
        if overview := plain(monthly.get('summary_html')):
            paragraphs.append({'title': '月度摘要', 'content': overview})
        for finding in rows(monthly, 'findings', 100):
            for block in rows(finding, 'blocks', 100):
                title = ' · '.join(filter(None, (text(finding.get('title')), text(block.get('sub_title')))))
                paragraphs.append({'title': title, 'content': plain(block.get('content_html'))})
    return [row for row in paragraphs if row['content']]


def detail(fetch, plan, old, at_ms):
    record = next((item for item in old['items'] if item['id'] == plan['item_id']), None)
    check(record is not None and plan['action'] in DETAIL, '所选资料不在本机当前列表')
    if plan['action'] == 'article':
        encoded = record.get('_encoded')
        check(encoded, '这条快讯没有可核验的正文标识')
        data = fetch('/api/news/article/detail', client_type='WEB', encoded_seq=encoded)
        check(data.get('encoded_seq') == encoded, '正文与快讯标识不符')
        content = plain(data.get('content'))
        check(content, '来源未返回正文')
        result = {'content': content, 'source': text(data.get('source')),
                  'time': timestamp(data.get('publish_time_ms'))}
    else:
        data = fetch('/api/news/notice/detail', seq=record['id'])
        check(data.get('seq') == record['id'], '公告详情与所选序号不符')
        result = {'paragraphs': _interpretation(data), 'period': text(data.get('report_period'))}
    check(text(data.get('title'), 2000, required=True) == record['title'], '详情标题已变动，请刷新列表后核对')
    updated = {**record, 'detail': {**result, 'fetched_at_ms': at_ms()}}
    return {**old, 'items': [updated if item is record else item for item in old['items']]}
