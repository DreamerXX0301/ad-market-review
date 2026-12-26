"""One explicit issuer check, with bounded public sources and no account data."""
from __future__ import annotations

from datetime import date, timedelta
import html
import math
import re
from urllib.parse import urlencode

from app.adapters.providers import ProviderError
from app.adapters.research_budget import ResearchPublicBudget
from app.adapters.research_public import ResearchPublicClient, announcement_rows, day
from app.adapters.stock_notices import issuer_index

ANNUAL = 'eastmoney-annual'
KEYWORDS = ('立案', '结案')
PARTS = (ANNUAL, *KEYWORDS)
MAX_ROWS = 30
LIMITS = {'public_max_http_attempts': 4, 'public_deadline_seconds': 24,
          'public_timeout_seconds': 6, 'public_max_response_bytes': 4 * 1024 ** 2}


def spec(as_of):
    end = date.fromisoformat(as_of)
    try:
        start = end.replace(year=end.year - 3)
    except ValueError:  # February 29
        start = end.replace(year=end.year - 3, day=28)
    return {'report': 'RPT_LICO_FN_CPD',
            'dates': [f'{end.year - step}-12-31' for step in range(1, 6)],
            'start': (start + timedelta(days=1)).isoformat(), 'end': as_of,
            'title_keywords': list(KEYWORDS), 'page_size': MAX_ROWS,
            'max_pages': 1, 'budget': dict(LIMITS)}


def annual_rows(body, symbol, request):
    result = body.get('result')
    if (body.get('success') is not True or type(body.get('code')) is not int or body['code'] != 0
            or not isinstance(result, dict) or not isinstance(result.get('data'), list)
            or type(result.get('count')) is not int or not 0 < result['count'] <= len(request['dates'])
            or result['count'] != len(result['data']) or result.get('pages') != 1):
        raise ValueError('年报列表未通过完整性核验')
    years = {}
    for item in result['data']:
        period = day(item.get('REPORTDATE'))
        published, updated = day(item.get('NOTICE_DATE')), day(item.get('UPDATE_DATE'))
        profit = item.get('PARENT_NETPROFIT')
        if (item.get('SECUCODE') != symbol or item.get('SECURITY_CODE') != symbol[:6]
                or period not in request['dates'] or period in years
                or item.get('DATEMMDD') != '年报' or item.get('QDATE') != period[:4] + 'Q4'
                or item.get('CURRENCY') not in (None, 'CNY', '人民币')
                or not published or not updated or not period <= published <= updated
                or (profit is not None and (type(profit) not in (int, float)
                    or abs(profit) > 2**53 - 1 or not math.isfinite(profit)))):
            raise ValueError('年报证券、报告期或归母净利润无法核验')
        years[period] = {'instrument_id': symbol, 'year': int(period[:4]), 'profit': profit,
                         'currency': 'CNY', 'unit': '元', 'published_date': published,
                         'updated_date': updated, 'source': ANNUAL,
                         'url': f'https://data.eastmoney.com/stockcalendar/{symbol[:6]}.html'}
    # Never substitute a restatement that was published after the observation.
    rows = [years[k] for k in sorted(years, reverse=True) if years[k]['updated_date'] <= request['end']]
    if not any(r['profit'] is not None for r in rows):
        raise ValueError('尚无所选收盘日前的年报原值')
    return rows


def notices(body, symbol, request):
    code = symbol[:6]
    org, page = body['org'], body['page']
    if not isinstance(org, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', org):
        raise ValueError('公告发行人无法确认')
    items = announcement_rows(page, first_page=True)
    if len(items) > MAX_ROWS:
        raise ValueError('公告超出约定页数')
    seen, rows = set(), []
    for row in items:
        published = day(row.get('announcementTime'))
        ident = str(row.get('announcementId') or '')
        title = row.get('announcementTitle')
        if (row.get('orgId') != org or row.get('secCode') != code or ident in seen
                or not re.fullmatch(r'[0-9]{1,30}', ident) or not published
                or not request['start'] <= published <= request['end']
                or not isinstance(title, str) or not 1 <= len(title.strip()) <= 1000):
            raise ValueError('公告身份、日期或标题无法核验')
        seen.add(ident)
        url = 'https://www.cninfo.com.cn/new/disclosure/detail?' + urlencode({
            'stockCode': code, 'announcementId': ident, 'orgId': org, 'announcementTime': published})
        rows.append({'instrument_id': symbol, 'announcement_id': ident, 'url': url, 'source': 'cninfo',
                     'title': html.unescape(re.sub('<[^>]+>', '', title)), 'published_date': published})
    complete = (page['totalAnnouncement'] == len(rows) and page.get('hasMore', False) is False
                and page.get('totalpages', 0) in (0, 1))
    return rows, complete


def parse(key, body, symbol, request):
    if key == ANNUAL:
        return annual_rows(body, symbol, request), True
    if key not in KEYWORDS:
        raise ValueError('未知公告查询范围')
    return notices(body, symbol, request)


def collect(symbol, request, missing, *, guard, transport=None):
    """Retain independent parts. A refusal closes the provider for this entire job."""
    client = ResearchPublicClient(transport=transport, retry=False,
                                  budget=ResearchPublicBudget(request['budget'], checkpoint=guard))
    if ANNUAL in missing:
        dates = ','.join("'" + d + "'" for d in request['dates'])
        try:
            yield ANNUAL, client.request('holders', '/api/data/v1/get', params={
                'reportName': request['report'], 'columns': 'ALL', 'pageNumber': 1, 'pageSize': 10,
                'sortColumns': 'REPORTDATE', 'sortTypes': '-1', 'source': 'WEB', 'client': 'WEB',
                'filter': f'(SECUCODE="{symbol}")(REPORTDATE in ({dates}))'})
        except ProviderError:
            pass
    if not set(missing).intersection(KEYWORDS):
        return
    code = symbol[:6]
    try:
        guard()
        org = issuer_index(client.request).get(code)
    except ProviderError:
        return
    if not org:
        return
    for keyword in KEYWORDS:
        if keyword not in missing:
            continue
        try:
            page = client.request('cninfo', '/new/hisAnnouncement/query', data={
                'pageNum': '1', 'pageSize': str(MAX_ROWS), 'column': 'szse', 'tabName': 'fulltext',
                'plate': '', 'stock': code + ',' + org, 'searchkey': keyword, 'secid': '',
                'category': '', 'trade': '', 'seDate': request['start'] + '~' + request['end'],
                'sortName': '', 'sortType': '', 'isHLtitle': 'false'})
        except ProviderError:
            break
        yield keyword, {'org': org, 'page': page}
