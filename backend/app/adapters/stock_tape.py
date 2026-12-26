"""Bounded requests for one security. Only the market worker calls this adapter."""
from datetime import date, timedelta
import json
import time

import httpx

from app.adapters.providers import ProviderError

SOURCE = 'eastmoney-stock-public'
LIMITS = {'m1': (1, 240), 'm5': (5, 960), 'intraday': (1, 1205), 'chips': (101, 420)}
URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get'
TREND_URL = 'https://push2his.eastmoney.com/api/qt/stock/trends2/get'
INTERRUPTED = '东方财富公开行情连接中断或超时，请稍后手动重试'


class QuoteInterrupted(ProviderError):
    """Transport was interrupted. HTTP statuses and invalid data are final."""


def collect_chart(symbol, day, field, *, guard, **options):
    """One reconnect within the same authorized request, never a job retry."""
    try:
        return collect(symbol, day, field, guard=guard, **options)
    except QuoteInterrupted:
        guard()
        time.sleep(0.4)
        guard()
        return collect(symbol, day, field, guard=guard, **options)


def request_spec(symbol, day, field):
    if field == 'notices':
        return {'source': 'cninfo', 'start': (date.fromisoformat(day) - timedelta(days=89)).isoformat(),
                'end': day, 'max_pages': 2}
    identity = {'source': SOURCE, 'secid': ('1.' if symbol.endswith('.SH') else '0.') + symbol[:6]}
    if field == 'intraday':
        return {**identity, 'ndays': 5, 'iscr': 0, 'fields1': 'f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13',
                'fields2': 'f51,f52,f53,f54,f55,f56,f57,f58'}
    interval, limit = LIMITS[field]
    return {**identity,
            'klt': interval, 'end': day.replace('-', ''), 'lmt': limit, 'fqt': 0,
            'fields1': 'f1,f2,f3,f4,f5,f6', 'fields2': 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61'}


def slice_spec(symbol, day, field, window=None):
    spec = request_spec(symbol, day, field)
    if window is None:
        return spec
    start, end, count = window
    limit = {'chips': 420, 'm5': 20, 'intraday': 5}.get(field)
    if (not limit or not start <= end <= day or type(count) is not int
            or not 0 < count <= limit):
        raise ValueError('增量请求超出个股资料窗口')
    if field == 'intraday':
        return {**spec, 'ndays': count}
    return {**spec, 'beg': start.replace('-', ''), 'end': end.replace('-', ''),
            'lmt': count * (48 if field == 'm5' else 1)}


def collect(symbol, day, field, *, guard, transport=None, window=None):
    spec = slice_spec(symbol, day, field, window)
    guard()
    if field == 'notices':
        from app.adapters.research_public import ResearchPublicClient

        class GuardedResearch(ResearchPublicClient):
            def request(self, *args, **kwargs):
                guard()
                return super().request(*args, **kwargs)

        client = GuardedResearch(transport=transport)
        return client.announcements(symbol, spec['start'], day, max_pages=spec['max_pages'])
    params = {key: value for key, value in spec.items() if key != 'source'}
    try:
        with httpx.Client(transport=transport, follow_redirects=False,
                          timeout=httpx.Timeout(10, connect=5)) as client:
            with client.stream('GET', TREND_URL if field == 'intraday' else URL, params=params,
                               headers={'Accept': 'application/json', 'Referer': 'https://quote.eastmoney.com/',
                                        'User-Agent': 'Mozilla/5.0'}) as response:
                if response.status_code != 200:
                    raise ProviderError(f'东方财富公开行情暂不可用（HTTP {response.status_code}）')
                body = bytearray()
                for chunk in response.iter_bytes(64 * 1024):
                    if len(body) + len(chunk) > 1024 * 1024:
                        raise ProviderError('东方财富单次响应超过 1 MiB 上限')
                    body.extend(chunk)
        return json.loads(body, parse_constant=lambda _: None)
    except ProviderError:
        raise
    except (httpx.TimeoutException, httpx.ReadError, httpx.WriteError, httpx.RemoteProtocolError):
        raise QuoteInterrupted(INTERRUPTED) from None
    except (httpx.HTTPError, ValueError, RecursionError):
        raise ProviderError('东方财富公开行情连接或格式异常，请稍后手动重试') from None
