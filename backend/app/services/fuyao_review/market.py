"""Validate identity, period and units before any historical review data is published."""
from __future__ import annotations

import re
from datetime import date, timedelta
from urllib.parse import parse_qs, urlsplit

from .fields import (check, china_day, digits, iso_day, number, rows, stock, text, timestamp, unique, url)

SPECIAL = '/api/a-share/special-data/'
REVERSE = '/api/a-share-index/constituents/ths-index-list-by-stock'
AUCTION_SIZE = 20


def _stock_name(code, master):
    record = master.get(code, {})
    return record.get('name') if record.get('kind') == 'stock' else None


def boards(fetch, plan, master):
    requested = plan['instrument_ids'] or [plan['instrument_id']]
    data = fetch(REVERSE, thscode=','.join(requested))
    found = {}
    for source in rows(data, 'item', 100):
        symbol = stock(source)
        check(symbol in requested and symbol not in found, '板块反查返回其他股票或重复股票')
        indexes = []
        for idx in rows(source, 'index_list', 500):
            code = text(idx.get('thscode'), 40, required=True)
            check(re.fullmatch(r'[A-Za-z0-9_-]+\.[A-Z]{1,8}', code))
            indexes.append({'code': code, 'name': text(idx.get('name'), required=True),
                            'type': text(idx.get('type'), 60, required=True)})
        found[symbol] = unique(indexes, 'code')
    check(found, '来源未返回所查股票的板块归属')
    missing = [symbol for symbol in requested if symbol not in found]
    return {'items': [{'id': symbol, 'name': _stock_name(symbol, master), 'indexes': found.get(symbol)}
                      for symbol in requested], 'missing': missing,
            'warning': f'{len(missing)} 只股票未返回，归属未知' if missing else None}


def hot(fetch, plan):
    day = plan['date']
    data = fetch(SPECIAL + 'hot-stock-list-history', date=day)
    check(data.get('date') == day, '热榜日期与观察日不符')
    items = [{'id': stock(row), 'name': text(row.get('name')),
              'rank': number(row.get('rank'), integer=True, positive=True, required=True)}
             for row in rows(data, 'item', 100)]
    return {'items': sorted(unique(unique(items), 'rank'), key=lambda row: row['rank'])}


def trend(fetch, plan):
    symbol, day = plan['instrument_id'], plan['date']
    start = (date.fromisoformat(day) - timedelta(days=29)).isoformat()
    data = fetch(SPECIAL + 'hot-stock-rank-trend', thscode=symbol, start_date=start, end_date=day)
    points = []
    for row in rows(data, 'item', 30):
        point = iso_day(row.get('date'))
        check(stock(row) == symbol and start <= point <= day, '热度走势含其他股票或越界日期')
        points.append({'id': point, 'rank': number(row.get('rank'), integer=True, positive=True)})
    return {'items': sorted(unique(points), key=lambda row: row['id']), 'start': start, 'end': day}


def institution(fetch, plan):
    symbol, day = plan['instrument_id'], plan['date']
    data = fetch(SPECIAL + 'dragon-tiger-stock-institution', thscode=symbol, date=day)
    check(stock(data) == symbol and data.get('trade_date') == day, '机构明细股票或日期不符')
    items = []
    for row in rows(data, 'item', 2):
        days = number(row.get('range_days'), integer=True, required=True)
        start = iso_day(row.get('start_date'))
        check(days in (1, 3) and row.get('end_date') == day and start <= day
              and (days != 1 or start == day), '机构明细起止日或上榜周期不符')
        amounts = {key: number(row.get('org_' + key)) for key in ('buy_value', 'sell_value', 'net_value', 'net_rate')}
        buy, sell, net = (amounts[key] for key in ('buy_value', 'sell_value', 'net_value'))
        if None not in (buy, sell, net):
            check(abs(buy - sell - net) <= 0.02, '机构净额与买卖金额无法对账')
        record = {'id': str(days), 'start': start, 'end': day, **amounts}
        for side in ('buy', 'sell'):
            record[side + '_num'] = number(row.get('org_' + side + '_num'), integer=True)
            record[side + '_seats'] = [text(seat.get('name'), required=True)
                                       for seat in rows(row, side + '_departments', 100)]
        items.append(record)
    return {'items': unique(items)}


def auction(fetch, plan, old):
    day, symbol = plan['date'], plan['instrument_id']
    page = old['_cursor'] if plan['action'] in ('auction_more', 'stock_auction_more') else 1
    available = fetch(SPECIAL + 'auction-opportunity-dates').get('dates')
    check(isinstance(available, list) and available and len(available) <= 2000,
          '来源未提供历史竞价可选日期')
    dates = sorted(iso_day(x) for x in available)
    check(day in dates, f'所选日不在来源可选交易日内，当前范围 {dates[0]} 至 {dates[-1]}')
    params = {'thscodes': symbol} if symbol else {}
    data = fetch(SPECIAL + 'auction-stock-opportunities', date=day, page=page, size=AUCTION_SIZE, **params)
    check(data.get('trade_date') == day and data.get('mode') == 'history',
          '竞价返回的交易日或历史模式不符，未使用实时快照')
    meta = data.get('pagination')
    check(isinstance(meta, dict) and meta.get('page') == page and meta.get('size') == AUCTION_SIZE
          and type(meta.get('has_next')) is bool, '竞价分页核验失败')
    total = number(meta.get('total'), integer=True, required=True)
    check(total >= 0 and (page == 1 or total == old['total']), '竞价条数已变化，请重新采集首屏')
    items = []
    for row in rows(data, 'item', AUCTION_SIZE):
        code = stock(row)
        check(not symbol or code == symbol, '竞价机会与所选股票不符')
        at = timestamp(row.get('warn_timestamp'), True)
        check(china_day(at) == day, '竞价机会时间越过所选日')
        kind = digits(row.get('warn_type'))
        items.append({'id': f'{code}-{kind}-{at}', 'symbol': code, 'name': text(row.get('name')),
                      'time': at, 'type': kind, 'label': text(row.get('warn_name')),
                      'price': number(row.get('bid_price')), 'change': number(row.get('bid_change_ratio')),
                      'amount': number(row.get('bid_amount'))})
    # The upstream sort has ties at second resolution. Two adjacent pages can
    # contain identical events. Validate raw offsets independently of unique coverage.
    offset = (page - 1) * AUCTION_SIZE
    consumed = offset + len(items)
    check(consumed == min(page * AUCTION_SIZE, total) and meta['has_next'] == (consumed < total),
          '竞价返回页不连续，未覆盖已验数据')
    combined = {r['id']: r for r in old['items']} if page > 1 else {}
    for row in items:
        prior = combined.setdefault(row['id'], row)
        check(prior == row, '同一竞价机会的金额或内容发生变化，请重新采集首屏')
    overlap = consumed - len(combined)
    check(overlap >= 0)
    warning = f'来源分页重叠，已去重 {overlap} 条，仍可能有缺档。' if overlap else None
    return {'items': list(combined.values()), 'page': page, 'total': total, 'overlap': overlap,
            'warning': warning, '_cursor': page + 1 if meta['has_next'] else None,
            'start': dates[0], 'end': dates[-1], 'available_days': len(dates)}


def _linked_stock(link, codes):
    if not link:
        return None
    parsed = urlsplit(link)
    if parsed.hostname != 'flow.10jqka.com.cn' or parsed.path.rstrip('/') != '/app/anomaly_analysis':
        return None
    ticker = parse_qs(parsed.query).get('thsHqCode', [])
    return codes.get(ticker[0]) if len(ticker) == 1 else None


def anomaly(fetch, plan, master):
    day, symbol = plan['date'], plan['instrument_id']
    start = (date.fromisoformat(day) - timedelta(days=2)).isoformat() if symbol else day
    params = {'thscode': symbol} if symbol else {}
    data = fetch('/api/news/anomaly/analysis', begin_date=start, end_date=day, **params)
    check(type(data.get('was_truncated')) is bool)
    codes = {}
    for code, record in master.items():
        if record.get('kind') == 'stock':
            codes[code[:6]] = code if code[:6] not in codes else None
    items, ignored, skipped = [], 0, 0
    for row in rows(data, limit=5000):
        if row.get('domain') != 'A_SHARES':
            ignored += 1
            continue
        published = timestamp(row.get('first_publish_time'))
        event, last = timestamp(row.get('create_time')), timestamp(row.get('last_anomaly_time'))
        updated = timestamp(row.get('tag_code_update_time'))
        # Source may publish today about an earlier event or revise a tag later.
        if (not published or not start <= china_day(published) <= day or
                any(at and china_day(at) > day for at in (event, last, updated))):
            skipped += 1
            continue
        link = url(row.get('link_url'))
        linked = _linked_stock(link, codes)
        check(not symbol or not linked or linked == symbol, '异动解读与所选股票不符')
        code = symbol or linked
        keywords = row.get('key_word_list') or []
        check(isinstance(keywords, list) and len(keywords) <= 100)
        items.append({'id': text(row.get('analysis_id'), 100, required=True),
                      'symbol': code, 'name': _stock_name(code, master), 'url': link,
                      'label': text(row.get('tag_name')), 'type': text(row.get('tag_code')),
                      'summary': text(row.get('analysis_content'), 30_000),
                      'keywords': [text(word) for word in keywords], 'time': event, 'last': last,
                      'published': published, 'updated': updated})
    warnings = []
    if data['was_truncated']:
        warnings.append('来源已截断结果')
    if skipped:
        warnings.append(f'{skipped} 条时间缺失或越界，未展示')
    return {'items': sorted(unique(items), key=lambda row: row['published'], reverse=True),
            'start': start, 'end': day, 'other_domains': ignored, 'skipped': skipped,
            'warning': '，'.join(warnings) or None}
