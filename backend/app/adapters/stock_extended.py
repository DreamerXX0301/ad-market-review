"""One bounded fallback for missing SH/SZ five-minute bars."""

from __future__ import annotations

import hashlib
import json
import re
import time

import httpx

from app.adapters.providers import ProviderError

SOURCE = 'sina-stock-five-v1'
URL = 'https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData'
SESSION_DAYS = 40
# 20 visible days and 9 earlier sessions (36 hourly bars) for chart indicators.
STUDY_DAYS = 29


def spec(symbol, count, *, single=False, study=False, trailing=False):
    # One extra rolling day covers a live session after the last local close.
    maximum = (SESSION_DAYS + 1) * 48 if single or study else (1008 if trailing else 960)
    if (not re.fullmatch(r'[0-9]{6}\.(?:SH|SZ)', symbol) or type(count) is not int
            or not 48 <= count <= maximum or count % 48):
        raise ValueError('新浪财经沪深 5 分钟原价请求超出范围')
    return {'symbol': symbol[-2:].lower() + symbol[:6], 'scale': 5, 'ma': 'no', 'datalen': count}


def _fetch(url, query, label, referer, *, guard, transport):
    """One bounded request. Never follow a redirect or log a response."""
    guard()
    started = time.monotonic()
    try:
        with httpx.Client(transport=transport, follow_redirects=False,
                          timeout=httpx.Timeout(4, connect=2)) as client:
            with client.stream('GET', url, params=query,
                               headers={'Accept': 'application/json', 'Referer': referer,
                                        'User-Agent': 'Mozilla/5.0'}) as response:
                if response.status_code != 200:
                    raise ProviderError(f'{label}资料暂不可用（HTTP {response.status_code}）')
                raw = bytearray()
                for chunk in response.iter_bytes(64 * 1024):
                    if len(raw) + len(chunk) > 1024 * 1024 or time.monotonic() - started > 5:
                        raise ProviderError(label + '响应超出本次限制')
                    raw.extend(chunk)
        rows = json.loads(raw, parse_constant=lambda _: None)
    except ProviderError:
        raise
    except (httpx.HTTPError, ValueError, RecursionError):
        raise ProviderError(label + '连接或格式异常') from None
    guard()
    return rows, hashlib.sha256(raw).hexdigest()


def collect(symbol, dates, count, *, guard, transport=None, single=False, study=False, trailing=False):
    """The rolling endpoint cannot request a specific date. Retain only target rows."""
    query = spec(symbol, count, single=single, study=study, trailing=trailing)
    if (not dates or sorted(set(dates)) != dates or 48 * len(dates) > count
            or single and len(dates) != 1 or study and len(dates) > STUDY_DAYS):
        raise ValueError('5 分钟补充窗口异常')
    rows, sha = _fetch(URL, query, '新浪财经 5 分钟', 'https://finance.sina.com.cn/',
                       guard=guard, transport=transport)
    selected = _select(rows, dates, count, '新浪财经 5 分钟')
    return {'source': SOURCE, 'query': query, 'dates': dates, 'rows': selected, 'response_sha256': sha}


def _select(rows, dates, count, label):
    if not isinstance(rows, list) or not 0 < len(rows) <= count:
        raise ProviderError(label + '未返回有效窗口')
    selected = []
    last = ''
    for row in rows:
        stamp = row.get('day') if isinstance(row, dict) else None
        if (not isinstance(stamp, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00', stamp)
                or stamp <= last):
            raise ProviderError(label + '时间或次序无效')
        last = stamp
        if stamp[:10] in dates:
            selected.append(row)
    return selected
