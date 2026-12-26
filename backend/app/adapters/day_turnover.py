"""One read per sorted page of a single trading day, owned by the worker."""
from hashlib import sha256
import json
import re
from decimal import Decimal

from app.adapters import free_turnover as feed
from app.adapters.providers import ProviderError

ENDPOINT = 'https://datacenter-web.eastmoney.com/api/data/v1/get'
SIZE = 5000
LIMIT = 2_000_000
COLUMNS = ('SECUCODE,SECURITY_CODE,TRADE_DATE,CLOSE_PRICE,NOTLIMITED_MARKETCAP_A,'
           'FREE_SHARES_A,TOTAL_SHARES,TOTAL_MARKET_CAP')
SYMBOL = re.compile(r'[0-9]{6}\.(?:SH|SZ|BJ)')


def params(day, number):
    feed.validate_dates([day])
    return dict(sortColumns='SECURITY_CODE', sortTypes='1', pageSize=SIZE, pageNumber=number,
                reportName='RPT_VALUEANALYSIS_DET', columns=COLUMNS, source='WEB', client='WEB',
                filter=f"(TRADE_DATE='{day}')")


def _reject(_):
    raise ValueError()


def _page(page, day, number, total):
    try:
        if page['params'] != params(day, number):
            raise ValueError()
        raw = page['text'].encode('utf-8')
        if len(raw) > LIMIT or sha256(raw).hexdigest() != page['sha256']:
            raise ValueError()
        payload = json.loads(raw, parse_float=Decimal, parse_constant=_reject)
        result = payload['result']
        count, pages, rows = result['count'], result['pages'], result['data']
        if (payload['success'] is not True or type(payload['code']) is not int or payload['code'] != 0
                or type(count) is not int or not 0 < count <= 3 * SIZE or total not in (None, count)
                or type(pages) is not int or pages != (count + SIZE - 1) // SIZE
                or not 1 <= number <= pages or not isinstance(rows, list)
                or len(rows) != min(SIZE, count - (number - 1) * SIZE)):
            raise ValueError()
        return count, pages, rows
    except (KeyError, ValueError, TypeError, AttributeError, ArithmeticError, RecursionError):
        raise ProviderError('东财当日估值尚未齐备或分页核验未通过') from None


def rows(body, day):
    """Replay the request, pagination, day and code identities before trusting any denominator."""
    pages = body.get('pages')
    if (body.get('provider') != feed.VALUATION or body.get('day') != day
            or not isinstance(pages, list) or not 1 <= len(pages) <= 3):
        raise ProviderError('东财估值日期或页数不符')
    count, last, result = None, '', {}
    for number, page in enumerate(pages, 1):
        count, n, items = _page(page, day, number, count)
        if n != len(pages):
            raise ProviderError('东财估值缺页')
        for row in items:
            symbol = row.get('SECUCODE') if isinstance(row, dict) else None
            if (not isinstance(symbol, str) or not SYMBOL.fullmatch(symbol) or symbol[:6] <= last
                    or row.get('SECURITY_CODE') != symbol[:6] or row.get('TRADE_DATE') != day + ' 00:00:00'):
                raise ProviderError('东财估值日期、证券或跨页顺序不符')
            last = symbol[:6]
            result[symbol] = row
    return result


def fetch(day, *, guard, transport=None):
    pages, count, total = [], None, 1
    while len(pages) < total:
        query = params(day, len(pages) + 1)
        raw, checksum = feed._fetch(feed.VALUATION, ENDPOINT, query, guard, transport, limit=LIMIT)
        try:
            page = dict(params=query, sha256=checksum, text=raw.decode('utf-8'))
        except UnicodeError:
            raise ProviderError('东财当日估值无法解码') from None
        pages.append(page)
        count, total, _ = _page(page, day, len(pages), count)
    return dict(provider=feed.VALUATION, day=day, pages=pages)


LISTING = '深交所 · 在市 A 股列表'
LISTING_URL = 'https://www.szse.cn/api/report/ShowReport'
LISTING_QUERY = dict(SHOWTYPE='xlsx', CATALOGID='1110', TABKEY='tab1')


def listing_shares(raw):
    """A present-day discrepancy is a review signal only, never a historical denominator."""
    from io import BytesIO
    import warnings
    from zipfile import BadZipFile, ZipFile

    import openpyxl

    try:
        if not 0 < len(raw) <= LIMIT:
            raise ValueError()
        with ZipFile(BytesIO(raw)) as book:
            if len(book.infolist()) > 128 or sum(v.file_size for v in book.infolist()) > 32 * 1024**2:
                raise ValueError()
        with warnings.catch_warnings():
            warnings.filterwarnings('ignore', message='Workbook contains no default style.*', category=UserWarning)
            book = openpyxl.load_workbook(BytesIO(raw), read_only=True, data_only=True, keep_links=False)
        try:
            sheet = book.worksheets[0]
            # The exchange workbook currently reports A1 as its entire dimension.
            sheet.reset_dimensions()
            rows = sheet.iter_rows(max_col=9, values_only=True)
            header = next(rows)
            if (header[4], header[7], header[8]) != ('A股代码', 'A股总股本', 'A股流通股本'):
                raise ValueError()
            result = {}
            for index, row in enumerate(rows):
                code = str(row[4])
                if index >= 10000 or not re.fullmatch('[0-9]{6}', code) or code + '.SZ' in result:
                    raise ValueError()
                values = [str(v).replace(',', '') for v in row[7:9]]
                if not all(re.fullmatch(r'[0-9]{1,16}', v) for v in values):
                    raise ValueError()
                total, free = map(int, values)
                if not 0 <= free <= total:
                    raise ValueError()
                result[code + '.SZ'] = free
            if not result:
                raise ValueError()
            return result
        finally:
            book.close()
    except (BadZipFile, KeyError, IndexError, ValueError, StopIteration, TypeError, AttributeError,
            OSError, OverflowError, SyntaxError, openpyxl.utils.exceptions.InvalidFileException):
        raise ProviderError('深交所在市列表未能核验，未采用当前股本补历史换手') from None


def listing(*, guard, transport=None):
    from base64 import b64encode
    raw, checksum = feed._fetch(LISTING, LISTING_URL, LISTING_QUERY, guard, transport, limit=LIMIT)
    shares = listing_shares(raw)
    return dict(sha256=checksum, content=b64encode(raw).decode('ascii'), shares=shares)
