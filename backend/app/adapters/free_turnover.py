"""Worker-only, bounded public feeds. The API only replays frozen, stock-scoped evidence."""

from datetime import date
from email.utils import parsedate_to_datetime
from hashlib import sha256
import json
import math
import re
import time
from threading import Lock

import httpx

from app.adapters.providers import ProviderError

SDK = 'akshare-1.20.95'
HISTORY = 'stock-rate-history-v1'
CLOSE = 'stock-rate-close-v1'
DAY = 'stock-rate-day-v1'
VALUATION = '东方财富 · 当日流通 A 股'
SINA = '新浪财经 · 按流通股本计算'
SOHU = '搜狐证券'
TENCENT = '腾讯证券'
BATCH = 40
SOHU_DAYS = 90
SINA_RETRY_SECONDS = (10, 30)
_SYMBOL = re.compile(r'[0-9]{6}\.(?:SH|SZ)')
_next = {}
_sina_lock = Lock()


class SinaError(ProviderError):
    """Only the classified status and requested wait may cross the transport boundary."""

    def __init__(self, *, status, part, kind, wait):
        super().__init__('新浪日线或历史流通股本暂不可用', status=status, code=part, failure_kind=kind)
        self.wait_seconds = wait


def _retry_after(response):
    value = (getattr(response, 'headers', {}).get('Retry-After') or '').strip()
    if not value:
        return 0
    if re.fullmatch(r'[0-9]{1,9}', value):
        return int(value)
    try:
        until = parsedate_to_datetime(value)
        if until.tzinfo:
            return max(0, math.ceil(until.timestamp() - time.time()))
    except (TypeError, ValueError, OverflowError, OSError):
        pass
    return 0


def code(symbol):
    if not isinstance(symbol, str) or not _SYMBOL.fullmatch(symbol):
        raise ValueError('换手补充仅支持沪深个股')
    return symbol[-2:].lower() + symbol[:6]


def validate_dates(days):
    if (not isinstance(days, list) or not 1 <= len(days) <= 420 or days != sorted(set(days))
            or any(date.fromisoformat(d).isoformat() != d for d in days)):
        raise ValueError('换手日期范围异常')


def _pace(name, guard):
    # One worker, at most one request group per source per second. No immediate retry.
    guard()
    delay = _next.get(name, 0) - time.monotonic()
    if delay > 1:
        raise ProviderError(name + '稍后再查')
    if delay > 0:
        time.sleep(delay)
        guard()
    _next[name] = time.monotonic() + 1


def _fetch(name, url, params, guard, transport, *, limit=512 * 1024):
    _pace(name, guard)
    start = time.monotonic()
    try:
        with httpx.Client(transport=transport, timeout=httpx.Timeout(5, connect=2),
                          follow_redirects=False) as client:
            with client.stream('GET', url, params=params, headers={'Accept': '*/*'}) as response:
                if response.status_code != 200:
                    error = ProviderError(f'{name}换手暂不可用（HTTP {response.status_code}）', status=response.status_code)
                    error.wait_seconds = max(_retry_after(response),
                                             900 if response.status_code in (401, 403, 412, 429, 451) else 0)
                    if error.wait_seconds:
                        _next[name] = time.monotonic() + error.wait_seconds
                    raise error
                data = bytearray()
                for part in response.iter_bytes(32 * 1024):
                    if len(data) + len(part) > limit or time.monotonic() - start > 7:
                        raise ProviderError(name + '换手响应超出限制')
                    data.extend(part)
    except httpx.HTTPError:
        raise ProviderError(name + '换手连接中断或超时') from None
    guard()
    return data, sha256(data).hexdigest()


def _sina_frame(symbol, days, guard):
    """AKShare 1.20.95 reads two bodies without checking HTTP status on the float response."""
    import akshare as ak
    from akshare.stock.quote import stock_zh_a_sina
    from akshare.utils.context import get_timeout, set_timeout

    # Scope the status check to this SDK module in the single worker. Leave
    # shared requests/AKShare transports untouched, and check the job lease
    # again between the price and share-capital calls.
    with _sina_lock:
        previous = get_timeout()
        transport = stock_zh_a_sina.http

        class CheckedHttp:
            @staticmethod
            def get(*args, **kwargs):
                guard()
                response = transport.get(*args, **kwargs)
                response.raise_for_status()
                # A gateway may return a challenge page with a successful HTTP status.
                # Do not feed it to the parser or retry it as an ordinary bad stock.
                body = (response.content or b'')[:256].removeprefix(b'\xef\xbb\xbf').lstrip().lower()
                if body.startswith((b'<!doctype html', b'<html', b'<head', b'<script')):
                    raise ProviderError('新浪返回网页', failure_kind='challenge')
                return response

        try:
            stock_zh_a_sina.http = CheckedHttp
            set_timeout((2, 5))
            return ak.stock_zh_a_hist_sina(
                symbol=code(symbol), period='daily', adjust='',
                start_date=days[0].replace('-', ''), end_date=days[-1].replace('-', ''),
            )
        finally:
            stock_zh_a_sina.http = transport
            set_timeout(previous)


def _sina_error(exc, part):
    """Classify only known SDK/transport failures. Never retain the response or exception text."""
    from requests import exceptions as req
    from akshare.exceptions import DataParsingError, NetworkError, RateLimitError

    response = getattr(exc, 'response', None)
    status = getattr(response, 'status_code', None) or getattr(exc, 'status_code', None)
    if not isinstance(status, int) or not 100 <= status <= 599:
        status = None
    if isinstance(exc, RateLimitError) or status in (401, 403, 412, 429, 451):
        kind = 'denied'
    elif getattr(exc, 'failure_kind', None) == 'challenge':
        kind = 'challenge'
    elif status in (404, 410):
        kind = 'absent'
    elif status in (408, 500, 502, 503, 504):
        kind = 'temporary'
    elif status or isinstance(exc, req.SSLError):
        kind = 'unknown'
    elif isinstance(exc, (req.ConnectTimeout, httpx.ConnectTimeout)):
        kind = 'connect_timeout'
    elif isinstance(exc, (req.Timeout, httpx.TimeoutException, TimeoutError)):
        kind = 'read_timeout'
    elif isinstance(exc, (req.ConnectionError, req.ChunkedEncodingError, httpx.NetworkError,
                          NetworkError, ConnectionError)):
        kind = 'network'
    elif isinstance(exc, (DataParsingError, ValueError, KeyError, IndexError, TypeError)):
        kind = 'format'
    else:
        kind = 'unknown'
    # Keep the per-source guard for single-stock requests as well as the durable
    # worker schedule. No waiting, retry loop or URL logging in the adapter.
    cooldown = (900 if kind in ('denied', 'challenge') else 3 if kind in ('absent', 'format')
                else 60 if kind == 'unknown' else SINA_RETRY_SECONDS[0])
    wait = _retry_after(response) if status in (403, 429, 503) else 0
    _next[SINA] = time.monotonic() + max(wait, cooldown)
    return SinaError(status=status, part=part, kind=kind, wait=wait)


def sina(symbol, days, *, guard):
    query = code(symbol)
    validate_dates(days)
    _pace(SINA, guard)
    calls = 0
    checking = False

    def request_guard():
        nonlocal calls, checking
        checking = True
        guard()
        checking = False
        calls += 1

    try:
        frame = _sina_frame(symbol, days, request_guard)
        fields = ['date', 'open', 'high', 'low', 'close', 'volume', 'amount', 'outstanding_share', 'turnover']
        if len(frame) > 1100:
            raise ValueError()
        rows = {}
        wanted = set(days)
        for row in frame[fields].to_dict('records'):
            day = str(row.pop('date'))
            if day in wanted:
                if day in rows:
                    raise ValueError()
                # Keep the actual SDK values including its ratio and denominator.
                # A missing cell must remain unverifiable, never turn into zero.
                rows[day] = {key: str(value) for key, value in row.items()}
    except Exception as exc:
        if checking:
            raise
        part = 'daily' if calls == 1 else 'shares' if calls == 2 else 'sdk'
        raise _sina_error(exc, part) from None
    guard()
    return {'symbol': query, 'period': 'daily', 'adjust': '', 'rows': rows, 'sdk': SDK}


def sohu(symbol, days, *, guard, transport=None):
    code(symbol)
    validate_dates(days)
    if len(days) > SOHU_DAYS:
        raise ValueError('搜狐单次核对日期过多')
    query = {'code': 'cn_' + symbol[:6], 'start': days[0].replace('-', ''), 'end': days[-1].replace('-', ''),
             'stat': 1, 'order': 'D', 'period': 'd', 'rt': 'json'}
    raw, checksum = _fetch(SOHU, 'https://q.stock.sohu.com/hisHq', query, guard, transport)
    try:
        [body] = json.loads(raw.decode('gb18030'))
        if (type(body['status']) is not int or body['status'] != 0 or body['code'] != query['code']
                or not isinstance(body['hq'], list) or not 0 < len(body['hq']) <= 1100):
            raise ValueError()
        rows = {}
        for row in body['hq']:
            if not isinstance(row, list) or not 10 <= len(row) <= 16 or not isinstance(row[0], str):
                raise ValueError()
            if row[0] in days:
                if row[0] in rows:
                    raise ValueError()
                rows[row[0]] = row
    except (TypeError, ValueError, KeyError, RecursionError):
        raise ProviderError('搜狐历史换手未返回对应股票或日期') from None
    return {'code': query['code'], 'rows': rows, 'response_sha256': checksum}


def tencent(symbols, *, guard, transport=None):
    """A currently quoted close only. Never infer its exchange date from the request."""
    if not 1 <= len(symbols) <= BATCH or len(set(symbols)) != len(symbols):
        raise ValueError('腾讯收盘换手批次异常')
    wanted = {code(s): s for s in symbols}
    raw, checksum = _fetch(TENCENT, 'https://qt.gtimg.cn/q=' + ','.join(wanted), None, guard, transport)
    try:
        result = {}
        for line in raw.decode('gb18030').strip().splitlines():
            match = re.fullmatch(r'v_((?:sh|sz)[0-9]{6})="([^"]+)";', line.strip())
            if match is None:
                continue
            key = match[1]
            if key not in wanted or wanted[key] in result:
                raise ValueError()
            result[wanted[key]] = {'code': key, 'quote': match[2], 'response_sha256': checksum}
    except (UnicodeError, ValueError):
        raise ProviderError('腾讯收盘快照证券不符或重复') from None
    if not result:
        raise ProviderError('腾讯暂无可核对的收盘快照')
    return result
