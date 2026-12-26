"""Reconcile each alternative close independently. Never splice quote sources."""

import math
import re
from itertools import groupby

from app.adapters.stock_recovery import SINA, TENCENT, query_for
from app.analytics.stock_tape import (
    _raw_ok,
    _reconcile_minutes,
    _sina_rows,
    previous_close,
    slots,
)

ONE = tuple(slots(1))
TIMES = frozenset(ONE)
TREND = ('09:30', *ONE)
AUCTION = {'14:58', '14:59'}
POINT = re.compile(r'([0-9]{4}) ([0-9]{1,7}(?:\.[0-9]{1,6})?) ([0-9]{1,12}) ([0-9]{1,16}(?:\.[0-9]{1,2})?)')


def _raw(symbol, day, daily):
    row = daily.get(day)
    if not _raw_ok(row) or row.get('instrument_id') != symbol or row.get('date') != day:
        raise ValueError('缺少同一证券、日期的未复权日线')
    return row


def _prices(records, raw):
    if records is None:
        raise ValueError('腾讯证券当前滚动窗口未提供该日分时')
    if not isinstance(records, list) or not 241 <= len(records) <= 267:
        raise ValueError('腾讯证券常规分时点不足或越界')
    previous_time, volume, cents = '', 0, 0
    bars = []
    for item in records:
        point = POINT.fullmatch(item) if isinstance(item, str) else None
        if not point:
            raise ValueError('腾讯证券分时的时间、价格或量额异常')
        stamp, price, hands, money = point.groups()
        time = stamp[:2] + ':' + stamp[2:]
        if time <= previous_time:
            raise ValueError('腾讯证券分时时间倒序或重复')
        previous_time = time
        if '15:06' <= time <= '15:30':
            continue
        price, shares = float(price), int(hands) * 100
        units, _, fraction = money.partition('.')
        total = int(units) * 100 + int(fraction.ljust(2, '0'))
        if time == '13:00':
            if (
                not bars
                or bars[-1]['time'] != '11:30'
                or (bars[-1]['close'], volume, cents) != (price, shares, total)
            ):
                raise ValueError('腾讯证券午间重复值不一致')
            continue
        if (
            len(bars) >= len(TREND)
            or time != TREND[len(bars)]
            or not raw['low'] <= price <= raw['high']
            or not volume <= shares <= 10**13
            or not cents <= total <= 10**17
        ):
            raise ValueError('腾讯证券分时时段、日内价格区间或累计量额异常')
        v, a = shares - volume, (total - cents) / 100
        if max(a / raw['high'] - v, v - a / raw['low']) > 100.01:
            raise ValueError('腾讯证券分钟量额与当日价格区间不符')
        bars.append(
            {'time': time, 'close': price, 'open': None, 'high': None, 'low': None, 'volume': v, 'amount': a}
        )
        volume, cents = shares, total
    if len(bars) != 241 or bars[0]['close'] != raw['open'] or bars[-1]['close'] != raw['close']:
        raise ValueError('腾讯证券分时缺少交易时点或开收盘与日线不符')
    shares, amount = volume - raw['volume'], round(cents / 100 - raw['amount'], 2)
    if not volume or not cents or abs(shares) > 100 or abs(amount) > max(2, raw['high'] * 100):
        raise ValueError('腾讯证券截至 15:00 的累计量额与日线不符')
    return {
        'date': raw['date'],
        'bars': bars,
        'volume_delta': shares,
        'amount_delta': amount,
        'line_only': True,
        'ohlc_match': False,
        'format': TENCENT,
    }


def _candles(rows, raw):
    if (
        not rows
        or rows[0]['time'] != '09:31'
        or rows[-1]['time'] != '15:00'
        or any(row['time'] not in TIMES for row in rows)
    ):
        raise ValueError('新浪财经 1 分钟缺首尾柱或有非交易时点')
    result = _reconcile_minutes(rows, raw)
    actual = {r['time'] for r in rows}
    missing = [t for t in ONE if t not in actual]
    # Some illiquid stocks have no prints for individual minutes. Require
    # exact daily shares and cents-level breakdown tolerance in that case.
    if set(missing) - AUCTION and (result['volume_delta'] or abs(result['amount_delta']) > 2):
        raise ValueError('新浪财经日内缺柱且股数或成交额不能完整核对')
    if not math.isfinite(result['amount_delta']) or any((r['volume'] == 0) != (r['amount'] == 0) for r in rows):
        raise ValueError('新浪财经 1 分钟量额不一致')
    return {**result, 'missing_times': missing, 'format': SINA}


def recover(body, symbol, provider, day, daily, calendar, *, wanted=None):
    """Verify the trimmed raw object on each read, including across snapshot changes."""
    dates, records = body['dates'], body['rows']
    query = query_for(symbol, provider, body['distance'])
    if (
        body['source'] != provider
        or body['query'] != query
        or any(type(body['query'][key]) is not type(v) for key, v in query.items())
        or not re.fullmatch('[a-f0-9]{64}', body['response_sha256'])
        or not isinstance(dates, list)
        or not dates
        or dates != sorted(set(dates))
        or len(dates) > (5 if provider == TENCENT else 2)
        or dates[-1] > day
    ):
        raise ValueError('备用分时原件、股票代码或范围不符')
    if provider == SINA:
        if (
            dates != calendar[-len(dates) :]
            or dates[-1] != day
            or not isinstance(records, list)
            or not 0 < len(records) <= 240 * len(dates)
        ):
            raise ValueError('新浪财经 1 分钟原件超出观察日或预热日')
        groups = {d: list(r) for d, r in groupby(_sina_rows(records, dates, 1), lambda row: row['date'])}
        value = _candles(groups.get(day), _raw(symbol, day, daily))
        value['previous_close'] = previous_close(symbol, day, daily, calendar)
        if len(dates) == 2 and value['previous_close'] and dates[0] in groups:
            try:
                seed = _candles(groups[dates[0]], _raw(symbol, dates[0], daily))
            except ValueError:
                pass
            else:
                if set(seed['missing_times']) in (set(), AUCTION):
                    value['seed'] = {
                        'date': dates[0],
                        'bars': [{k: b[k] for k in ('time', 'high', 'low', 'close')} for b in seed['bars']],
                    }
        return {'sessions': [value], 'rejected': []}
    if not isinstance(records, dict) or not set(records) <= set(dates):
        raise ValueError('腾讯证券分时原件超出目标日期')
    sessions, rejected = [], []
    for stamp in dates:
        if stamp not in calendar or wanted is not None and stamp not in wanted:
            continue
        try:
            result = _prices(records.get(stamp), _raw(symbol, stamp, daily))
        except ValueError as error:
            rejected.append({'date': stamp, 'reason': str(error)})
        else:
            result['previous_close'] = previous_close(symbol, stamp, daily, calendar)
            sessions.append(result)
    if not sessions:
        raise ValueError(rejected[-1]['reason'] if rejected else '腾讯证券未返回目标日分时')
    return {'sessions': sessions, 'rejected': rejected}
