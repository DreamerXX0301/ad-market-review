"""Recheck public turnover inputs against the exact local, unadjusted session on every read."""

from datetime import datetime
import math
import re

from app.adapters import free_turnover as feed
from app.analytics.stock_tape import OHLC, rate_matches

CONFLICT = '新浪与搜狐换手率不一致，保留待核'
UNVERIFIED = '备用换手缺失或与本地量价不符'
_HEX = re.compile('[a-f0-9]{64}')
_BAD = (KeyError, ValueError, TypeError, ArithmeticError, IndexError)


def _positive(cell):
    if not isinstance(cell, str) or not re.fullmatch(r'[0-9]{1,18}(?:\.[0-9]{1,20})?(?:e[-+][0-9]{1,3})?', cell):
        raise ValueError()
    number = float(cell)
    if not math.isfinite(number) or number <= 0:
        raise ValueError()
    return number


def _checked(raw, row, symbol, source):
    if (not raw or raw.get('instrument_id') != symbol or not rate_matches(raw, row)
            or not 0 < row['turnover_pct'] <= 100):
        raise ValueError()
    return {**row, 'source': source}


class _SinaGap(ValueError):
    """A safe, per-session reason for the single-provider market pass."""


def _sina(data, symbol, day, raw):
    if (data['symbol'] != feed.code(symbol) or data['sdk'] != feed.SDK
            or data['period'] != 'daily' or data['adjust'] != ''):
        raise _SinaGap('新浪证券代码、周期或复权方式不符')
    if day not in data['rows']:
        raise _SinaGap('新浪未返回当日日线')
    cells = data['rows'][day]
    try:
        row = {key: _positive(cells[key]) for key in (*OHLC, 'volume', 'amount')}
    except _BAD:
        raise _SinaGap('新浪当日价格、成交量或金额缺失或无效') from None
    try:
        denominator = _positive(cells['outstanding_share'])
    except _BAD:
        raise _SinaGap('新浪当日流通股本缺失或无效') from None
    ratio = row['volume'] / denominator
    try:
        reported = _positive(cells['turnover'])
    except _BAD:
        raise _SinaGap('新浪当日换手率缺失或无效') from None
    if not 0 < ratio <= 1 or not math.isclose(reported, ratio, rel_tol=1e-10):
        raise _SinaGap('换手率超出有效范围或与成交量、流通股本不符')
    try:
        return _checked(raw, dict(row, date=day, turnover_pct=ratio * 100), symbol, feed.SINA)
    except _BAD:
        raise _SinaGap('新浪当日价格、成交量或金额与本机未复权行情不符') from None


def _sohu(data, symbol, day, raw):
    if not isinstance(data, list) or not 1 <= len(data) <= 3:
        raise ValueError()
    [data] = [page for page in data if day in page['rows']]
    cells = data['rows'][day]
    if (data['code'] != 'cn_' + symbol[:6] or cells[0] != day or not _HEX.fullmatch(data['response_sha256'])
            or not isinstance(cells[9], str) or not cells[9].endswith('%')):
        raise ValueError()
    row = dict(date=day, open=_positive(cells[1]), close=_positive(cells[2]),
               low=_positive(cells[5]), high=_positive(cells[6]),
               volume=_positive(cells[7]) * 100, amount=_positive(cells[8]) * 10000,
               turnover_pct=_positive(cells[9][:-1]))
    return _checked(raw, row, symbol, feed.SOHU)


def history(body, symbol, days, daily):
    """One value per date, no averaging or composition of partial provider rows."""
    feed.validate_dates(days)
    if (body['provider'] != feed.HISTORY or body['instrument_id'] != symbol or body['dates'] != days
            or not symbol.endswith(('.SH', '.SZ'))):
        raise ValueError('历史换手证券或日期不符')
    rows, gaps = {}, {}
    for day in days:
        candidates, reason = [], UNVERIFIED
        for name, parse in (('sina', _sina), ('sohu', _sohu)):
            try:
                candidates.append(parse(body[name], symbol, day, daily.get(day)))
            except _SinaGap as error:
                if 'sohu' not in body:
                    # Existing chart clients recognise missing turnover through
                    # this category, even when the specific gap is share capital.
                    reason = '换手待核 · ' + str(error)
            except _BAD:
                continue
        if not candidates:
            gaps[day] = reason
        elif len(candidates) == 2 and abs(candidates[0]['turnover_pct'] - candidates[1]['turnover_pct']) > 0.00500001:
            gaps[day] = CONFLICT
        else:
            rows[day] = candidates[0]
            if len(candidates) == 2:
                rows[day]['confirmed_by'] = feed.SOHU
    return rows, gaps


def close(body, symbol, day, raw):
    try:
        if (body['provider'] != feed.CLOSE or body['instrument_id'] != symbol or body['dates'] != [day]
                or body['code'] != feed.code(symbol) or not _HEX.fullmatch(body['response_sha256'])):
            raise ValueError()
        cells = body['quote'].split('~')
        if (cells[2] != symbol[:6] or not re.fullmatch('[0-9]{14}', cells[30])
                or datetime.strptime(cells[30], '%Y%m%d%H%M%S').date().isoformat() != day
                or cells[30][8:] < '150000'):
            raise ValueError()
        price, count, amount = map(_positive, cells[35].split('/'))
        if (price != _positive(cells[3]) or count != _positive(cells[6]) or count != _positive(cells[36])
                or not count.is_integer()):
            raise ValueError()
        # Some boards quote shares here, others lots. Only an unambiguous match
        # against the original share count is allowed. Field 37 is rounded to 万元.
        row = dict(date=day, open=_positive(cells[5]), close=price,
                   high=_positive(cells[33]), low=_positive(cells[34]), amount=amount,
                   turnover_pct=_positive(cells[38]))
        [volume] = [n for n in (count, count * 100) if abs(n - raw['volume']) <= 50]
        return _checked(raw, dict(row, volume=volume), symbol, feed.TENCENT)
    except (*_BAD, AttributeError):
        raise ValueError('腾讯收盘快照的日期、证券、价格或量额未通过核对') from None
