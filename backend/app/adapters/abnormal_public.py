"""Public, read-only trade disclosures and the four SH/SZ A-share benchmarks."""
from __future__ import annotations

from datetime import date
import hashlib
import json
import re
import time

import httpx

from app.adapters.providers import ProviderError
from app.adapters.stock_extended import _fetch

QUERIES = {
    'sse_main': ('commonSoaQuery.do', 'JYGKXX_ZL', 'inquirydata'),
    'sse_star': ('commonQuery.do', 'COMMON_SSE_PL_JYXXPL_KCBJYGKXX_GGCX_L', 'inquirydatatib'),
}
BENCHMARKS = {'000002.SH': '上证A股', '000688.SH': '科创50',
              '399107.SZ': '深证A指', '399102.SZ': '创业板综'}
SIZE = 1000
MAX_PAGES = 4


def _page(client, url, params, referer, guard):
    guard()
    started = time.monotonic()
    data = bytearray()
    with client.stream('GET', url, params=params,
                       headers={'User-Agent': 'Mozilla/5.0', 'Referer': referer}) as response:
        if response.status_code != 200:
            raise ProviderError(f'上交所交易公开信息暂不可用（HTTP {response.status_code}）')
        for chunk in response.iter_bytes(65536):
            if len(data) + len(chunk) > 2 * 1024 * 1024 or time.monotonic() - started > 35:
                raise ProviderError('交易公开信息超过单页读取上限')
            data.extend(chunk)
    guard()
    # Only decode the JSON payload of the fixed public JSONP callback.
    match = re.fullmatch(rb'\s*callback\s*\((.*)\)\s*;?\s*', data, re.S)
    if not match:
        raise ValueError('交易公开信息返回格式变化')
    doc = json.loads(match[1])
    if (not isinstance(doc, dict) or doc.get('sqlId') != params['sqlId']
            or doc.get('actionErrors') or doc.get('fieldErrors')
            or not isinstance(doc.get('pageHelp'), dict)):
        raise ValueError('交易公开信息查询类型或状态异常')
    return doc['pageHelp'], hashlib.sha256(data).hexdigest()


def disclosures(source, days, *, guard, transport=None):
    endpoint, sql, ref = QUERIES[source]
    url = 'https://query.sse.com.cn/' + endpoint
    referer = 'https://www.sse.com.cn/disclosure/diclosure/public/' + ref + '/'
    bounds = ({'tradeDateStart': days[0], 'tradeDateEnd': days[-1]} if source == 'sse_main'
              else {'beginDate': days[0].replace('-', ''), 'endDate': days[-1].replace('-', '')})
    rows, hashes, expected = [], [], None
    with httpx.Client(transport=transport, follow_redirects=False,
                      timeout=httpx.Timeout(30, connect=4)) as client:
        for page in range(1, MAX_PAGES + 1):
            params = {'jsonCallBack': 'callback', 'isPagination': 'true',
                      'pageHelp.pageSize': SIZE, 'pageHelp.pageNo': page,
                      'pageHelp.beginPage': page, 'pageHelp.cacheSize': 1,
                      'pageHelp.endPage': page, 'sqlId': sql, **bounds, 'secCode': '', 'refType': ''}
            result, sha = _page(client, url, params, referer, guard)
            total = int(result['total'])
            batch = result['data']
            if (not 0 < total <= SIZE * MAX_PAGES or int(result['pageNo']) != page
                    or int(result['pageSize']) != SIZE or not isinstance(batch, list)
                    or int(result['pageCount']) != (total + SIZE - 1) // SIZE
                    or (expected is not None and expected != total)
                    or len(batch) != min(SIZE, total - len(rows)) or sha in hashes):
                raise ValueError('交易公开信息分页不完整')
            expected = total
            hashes.append(sha)
            rows.extend(batch)
            if len(rows) == total:
                break
    return rows, hashes


def index_bars(symbol, days, *, guard, transport=None):
    label = BENCHMARKS[symbol]
    code = symbol[-2:].lower() + symbol[:6]
    payload, sha = _fetch('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',
                          {'param': f'{code},day,{days[0]},{days[-1]},90,'}, label,
                          'https://gu.qq.com/', guard=guard, transport=transport)
    if not isinstance(payload, dict) or payload.get('code') != 0:
        raise ValueError('基准指数查询失败')
    data = payload['data'][code]['day']
    if not isinstance(data, list) or len(data) > 100:
        raise ValueError('基准指数范围不符')
    rows = []
    for row in data:
        if not isinstance(row, list) or len(row) < 3 or date.fromisoformat(row[0]).isoformat() != row[0]:
            raise ValueError('基准指数日线格式不符')
        if row[0] in days:
            rows.append({'date': row[0], 'close': row[2]})
    return rows, sha


def leaderboard(days, *, guard, transport=None):
    """Only requested trading days and reason fields, no orders or seat details."""
    from app.adapters.dragon_tiger import DragonTigerPublicClient, REPORTS, _identity
    if not 0 < len(days) <= 30 or any(date.fromisoformat(d).isoformat() != d for d in days):
        raise ValueError('交易日范围无效')
    rows, seen, hashes, total = [], set(), [], None
    for page in range(1, 13):
        params = {'reportName': REPORTS['disclosures'],
                  'columns': 'TRADE_ID,SECURITY_CODE,SECUCODE,SECURITY_NAME_ABBR,TRADE_DATE,EXPLANATION',
                  'filter': "(TRADE_DATE in ('" + "','".join(days) + "'))",
                  'pageNumber': page, 'pageSize': 500,
                  'sortTypes': '-1,1,1', 'sortColumns': 'TRADE_DATE,SECURITY_CODE,TRADE_ID',
                  'source': 'WEB', 'client': 'WEB'}
        payload, sha = _fetch(DragonTigerPublicClient.endpoint, params, '龙虎榜交易公开信息',
                              'https://data.eastmoney.com/', guard=guard, transport=transport)
        if not isinstance(payload, dict) or payload.get('success') is not True or payload.get('code') != 0:
            raise ValueError('交易公开信息响应异常')
        result = payload['result']
        count, batch = int(result['count']), result['data']
        if (not 0 < count <= 6000 or not isinstance(batch, list)
                or int(result['pages']) != (count + 499) // 500
                or len(batch) != min(500, count - len(rows)) or (total and total != count)):
            raise ValueError('交易公开信息分页不完整')
        total = count
        for row in batch:
            day = row['TRADE_DATE'][:10]
            identity = (day, *_identity(row, day))
            if day not in days or identity in seen:
                raise ValueError('交易公开信息记录重复或越界')
            seen.add(identity)
        rows.extend(batch)
        hashes.append(sha)
        if len(rows) == count:
            return rows, hashes
        time.sleep(0.6)
    raise ValueError('交易公开信息超出本次范围')


def issuer_notice(symbol, day, *, guard, transport=None):
    """A single, same-day BJ filing for an explicitly two-sided disclosure."""
    from app.adapters import stock_notices

    if not re.fullmatch(r'[489]\d{5}\.BJ', symbol):
        raise ValueError('未指定可核验的北交所证券')
    directory = stock_notices.collect(symbol, day, guard=guard, transport=transport)
    found = [row for row in directory['items'] if row['instrument_id'] == symbol
             and row['published_date'] == day and row['title'] == '股票交易严重异常波动公告']
    if len(found) != 1 or not re.fullmatch(r'\d{8,16}', found[0]['announcement_id']):
        raise ValueError('未找到唯一的同日严重异动公告')
    # Construct the URL locally; the directory cannot redirect the worker.
    url = f"https://static.cninfo.com.cn/finalpage/{day}/{found[0]['announcement_id']}.PDF"
    if found[0]['document_url'] != url:
        raise ValueError('公告文档与索引不符')
    guard()
    started = time.monotonic()
    data = bytearray()
    with httpx.Client(transport=transport, follow_redirects=False,
                      timeout=httpx.Timeout(5, connect=3)) as client, client.stream('GET', url) as response:
        if response.status_code != 200:
            raise ProviderError('公告正文暂不可读')
        for chunk in response.iter_bytes(65536):
            if len(data) + len(chunk) > 2 * 1024 * 1024 or time.monotonic() - started > 7:
                raise ProviderError('公告正文超过核对范围')
            data.extend(chunk)
    guard()
    return bytes(data), url
