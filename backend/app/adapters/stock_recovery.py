"""Single-stock SH/SZ closing-chart alternatives. No live or bulk collection."""

import re
from datetime import date

from app.adapters import stock_extended as sina
from app.adapters.providers import ProviderError

TENCENT = 'tencent-stock-trend-v1'
SINA = 'sina-stock-one-v1'
TREND_URL = 'https://web.ifzq.gtimg.cn/appstock/app/day/query'
NAMES = {TENCENT: '腾讯证券', SINA: '新浪财经'}


def query_for(symbol, provider, distance):
    if (
        not re.fullmatch(r'[0-9]{6}\.(?:SH|SZ)', symbol)
        or type(distance) is not int
        or not 1 <= distance <= 5
        or provider not in NAMES
    ):
        raise ValueError('只支持近期沪深个股收盘资料')
    code = symbol[-2:].lower() + symbol[:6]
    if provider == TENCENT:
        return {'code': code}
    # The source counts actual bars. Allow for the preceding warm-up session
    # and one rolling day after the latest local close. Never store that tail.
    return {'symbol': code, 'scale': 1, 'ma': 'no', 'datalen': (distance + 2) * 240}


def _trend_days(body, code, dates):
    data = body.get('data') if isinstance(body, dict) else None
    if (
        not isinstance(data, dict)
        or set(data) != {code}
        or type(body.get('code')) is not int
        or body['code'] != 0
        or not isinstance(data[code], dict)
    ):
        raise ProviderError('腾讯证券分时的市场或证券不符')
    days = data[code].get('data')
    if not isinstance(days, list) or not 1 <= len(days) <= 5:
        raise ProviderError('腾讯证券分时未返回五日范围内的资料')
    result = {}
    last = None
    for item in days:
        key = item.get('date') if isinstance(item, dict) else None
        if not isinstance(key, str) or not re.fullmatch('[0-9]{8}', key):
            raise ProviderError('腾讯证券分时日期异常')
        try:
            day = date.fromisoformat(key).isoformat()
        except ValueError:
            raise ProviderError('腾讯证券分时日期异常') from None
        if last is not None and last <= day:
            raise ProviderError('腾讯证券分时日期重复或倒序')
        last = day
        if day in dates:
            result[day] = item.get('data')
    return result


def collect(symbol, provider, dates, distance, *, guard, transport=None):
    query = query_for(symbol, provider, distance)
    if (
        not isinstance(dates, list)
        or not dates
        or sorted(set(dates)) != dates
        or len(dates) > (5 if provider == TENCENT else 2)
        or any(date.fromisoformat(d).isoformat() != d for d in dates)
    ):
        raise ValueError('备用分钟资料目标日期异常')
    if provider == TENCENT:
        body, sha = sina._fetch(
            TREND_URL, query, '腾讯证券分时', 'https://gu.qq.com/', guard=guard, transport=transport
        )
        rows = _trend_days(body, query['code'], dates)
    else:
        body, sha = sina._fetch(
            sina.URL, query, '新浪财经 1 分钟', 'https://finance.sina.com.cn/', guard=guard, transport=transport
        )
        rows = sina._select(body, dates, query['datalen'], '新浪财经 1 分钟')
    return {
        'source': provider,
        'query': query,
        'distance': distance,
        'dates': dates,
        'rows': rows,
        'response_sha256': sha,
    }
