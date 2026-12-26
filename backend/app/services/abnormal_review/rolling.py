"""Close-only, unreset rolling references. Never identify official events here."""
from __future__ import annotations

from collections import Counter
from decimal import Decimal, InvalidOperation
import re

import duckdb

from app.adapters.abnormal_public import BENCHMARKS
from .rules import rule


def benchmark(symbol):
    for pattern, index in ((r'60[0135]\d{3}\.SH', '000002.SH'), (r'68[89]\d{3}\.SH', '000688.SH'),
                           (r'00[0123]\d{3}\.SZ', '399107.SZ'), (r'30[01]\d{3}\.SZ', '399102.SZ')):
        if re.fullmatch(pattern, symbol):
            return index
    return None


def _scaled(value, scale):
    try:
        price = Decimal(str(value)) * scale
        if price.is_finite() and 0 < price < 10**13 and price == price.to_integral_value():
            return int(price)
    except (InvalidOperation, TypeError, OverflowError):
        pass
    raise ValueError('缺少有效的原价或指数点位')


def points(rows, days):
    values = {}
    for row in rows:
        day = row['date']
        if day not in days:
            continue
        if day in values:
            raise ValueError('对应指数交易日重复')
        values[day] = _scaled(row['close'], 10000)
    if len(values) != len(days):
        raise ValueError('对应指数交易日覆盖不完整')
    return [values[day] for day in days]


def _pct(difference, base):
    return round(100 * difference / base, 6)


def reference(prices, levels, days, key, band):
    """Choose the lowest price satisfying an N-session-or-shorter interval.

    All prices in cents, benchmark levels in ten-thousandths. Integer ceiling
    preserves a boundary that already lies exactly on a cent.
    """
    spec = rule(key)
    n, threshold = spec['window'], spec['threshold_pct']
    if len(prices) != n + 1 or len(levels) != len(prices) or len(days) != len(prices):
        raise ValueError('测算窗口不完整')
    boundaries = []
    for i, p in enumerate(prices[:-1]):
        numerator = p * (threshold * levels[i] + 100 * levels[-1])
        denominator = 100 * levels[i]
        boundaries.append((numerator + denominator - 1) // denominator)
    target = min(boundaries)
    close, prev = prices[-1], prices[-2]
    # A display filter only. This is not a check of actual trading eligibility.
    if target <= close or target > (prev * (100 + band) + 50) // 100:
        return None
    i = boundaries.index(target)
    return {**spec, 'base_date': days[i], 'base_close': prices[i] / 100,
            'period_start': days[i + 1], 'period_sessions': n - i,
            'index_base': levels[i] / 10000, 'index_close': levels[-1] / 10000,
            'deviation_pct': _pct(close * levels[i] - prices[i] * levels[-1], prices[i] * levels[i]),
            'prev_close': prev / 100, 'close': close / 100, 'reference_price': target / 100,
            'change_pct': _pct(close - prev, prev), 'reference_pct': _pct(target - prev, prev),
            'gap_pp': _pct(target - close, prev)}


def _closes(market, days):
    inputs = market.parquet_input(start=days[0], end=days[-1])
    with duckdb.connect(':memory:') as con:
        rows = con.execute("""SELECT instrument_id, date, close, price_basis, volume
            FROM read_parquet(?) WHERE date BETWEEN ? AND ?""", [inputs, days[0], days[-1]]).fetchall()
    closes = {}
    for symbol, day, value, basis, volume in rows:
        stock = closes.setdefault(symbol, {})
        # Never forward-fill suspended, duplicate, or non-original quotes.
        stock[day] = value if (day not in stock and basis == 'none' and volume and volume > 0) else None
    return closes


def calculate(market, days, benchmarks):
    """Worker only. No cross-asset fallback, adjusted prices, or future bars."""
    if len(days) < 11:
        raise ValueError('测算至少需要11个市场交易日')
    stocks = {item['instrument_id']: item for item in market.instruments(limit=10000)
              if item.get('kind') == 'stock' and item.get('asset_type') == 'a-share'
              and (not item.get('end_date') or item['end_date'] >= days[-1])
              and (not item.get('list_date') or item['list_date'] <= days[-1])
              and benchmark(item['instrument_id']) in benchmarks}
    actions = market.action_dates_for_instruments(stocks)
    if actions is None:
        raise ValueError('公司行动档案缺失')
    closes = _closes(market, days)
    rows, coverage = [], {}
    calendar = market.calendar()
    for key in ('up_100', 'up_200'):
        window = rule(key)['window']
        if len(days) < window + 1:
            coverage[key] = {'unavailable_reason': '上市日历不足以覆盖完整窗口'}
            continue
        scope = days[-window-1:]
        earliest = calendar.index(scope[0])
        cutoff = calendar[earliest - 4] if earliest >= 4 else None
        counts = Counter()
        for symbol, stock in stocks.items():
            index = benchmark(symbol)
            # Require all five initial unrestricted sessions to be behind us.
            if not cutoff or not stock.get('list_date') or stock['list_date'] > cutoff:
                counts['listing_gap'] += 1
                continue
            dates = actions.get(symbol)
            if dates is None or any(scope[0] < day <= scope[-1] for day in dates):
                counts['action_gap'] += 1
                continue
            values = closes.get(symbol, {})
            try:
                prices = [_scaled(values.get(day), 100) for day in scope]
            except ValueError:
                counts['quote_gap'] += 1
                continue
            counts['verified'] += 1
            band = 20 if index in ('000688.SH', '399102.SZ') else 10
            ref = reference(prices, benchmarks[index]['levels'][-window-1:], scope, key, band)
            if ref:
                rows.append({**ref, 'instrument_id': symbol, 'code': symbol[:6], 'name': stock['name'],
                             'benchmark': index, 'benchmark_name': BENCHMARKS[index], 'date': days[-1]})
        coverage[key] = {'considered': len(stocks), **counts}
    rows.sort(key=lambda row: (row['gap_pp'], row['instrument_id'], row['window']))
    return {'items': rows, 'coverage': coverage, 'date': days[-1], 'method': 'rolling_unreset',
            'benchmarks': benchmarks, 'price_basis': 'none'}
