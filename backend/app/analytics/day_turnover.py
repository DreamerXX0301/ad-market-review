"""The estimate is a cross-check, never an independent source of chart turnover."""
from decimal import Decimal

from app.adapters import free_turnover as feed
from app.analytics import free_turnover as verify
from app.analytics.stock_tape import _raw_ok

CONFLICT = '同日换手差异超过 0.005 个百分点'
NO_CAP = '当日流通股本、流通市值或收盘价待核'
NO_QUOTE = '同日收盘快照缺失或量价不符'
NO_LOCAL = '本机未复权量价或公司行动待核'
NO_PREVIOUS = '上个交易日缺少可核对的流通股本'
PREVIOUS = '与上个交易日股本口径不一致'
LISTING = '深交所在市股本与本次估值口径待复核'
REVIEW = (NO_PREVIOUS, PREVIOUS, LISTING)
NO_ORIGINAL = '本地换手原件待核'
LIMIT = 0.00500001  # percentage points, matching the existing rounded close feed


def capital(row):
    """Return integral A float shares and cents, only for a consistent same-day valuation."""
    try:
        shares, price, market_cap, total = (row[k] for k in (
            'FREE_SHARES_A', 'CLOSE_PRICE', 'NOTLIMITED_MARKETCAP_A', 'TOTAL_SHARES'))
        if any(type(v) not in (int, Decimal) or not 0 < v < 10**20 for v in (shares, price, market_cap, total)):
            return None
        if (shares != int(shares) or total != int(total) or shares > total or shares > 10**16
                or price * 100 != int(price * 100) or price > 10**8
                or abs(price * shares - market_cap) > Decimal('0.01')):
            return None
        return int(shares), int(price * 100)
    except (KeyError, TypeError, ArithmeticError, ValueError):
        return None


def candidate(cap, raw):
    if (not _raw_ok(raw) or raw.get('corporate_action_coverage_known') is not True
            or not float(raw['volume']).is_integer()
            or not raw['low'] - 1e-6 <= raw['amount'] / raw['volume'] <= raw['high'] + 1e-6):
        raise ValueError(NO_LOCAL)
    if not cap or cap[1] != Decimal(str(raw['close'])) * 100 or raw['volume'] > cap[0]:
        raise ValueError(NO_CAP)
    return 100 * raw['volume'] / cap[0]


def compare(rate, estimate):
    if abs(rate - estimate) > LIMIT:
        raise ValueError(CONFLICT)


def warning(symbol, raw, estimate, rate, screen):
    # These two inputs can only veto admission. Neither is a historical rate.
    previous, listed = screen
    if not previous:
        return NO_PREVIOUS
    prior = 100 * raw['volume'] / previous
    if max(abs(prior - estimate), abs(prior - rate)) > LIMIT:
        return PREVIOUS
    if symbol.endswith('.SZ') and (not listed or abs(100 * raw['volume'] / listed - estimate) > LIMIT):
        return LISTING
    return None


def verified(inputs, symbol, day, raw, cap, screen):
    """Require original evidence on every read, including after a market generation change."""
    if not raw or raw.get('date') != day or raw.get('instrument_id') != symbol:
        raise ValueError(NO_LOCAL)
    estimate = candidate(cap, raw)
    quote, row = inputs.get('quote'), None
    if quote is not None:
        try:
            row = verify.close(quote, symbol, day, raw)
        except ValueError:
            pass
    if row is not None:
        compare(row['turnover_pct'], estimate)
        issue = warning(symbol, raw, estimate, row['turnover_pct'], screen)
        if not issue:
            return {**row, 'confirmed_by': feed.VALUATION}
        if not inputs.get('history'):
            raise ValueError(issue)
    if inputs.get('history'):
        rows, gaps = verify.history(inputs['history'], symbol, [day], {day: raw})
        if day not in rows:
            raise ValueError(gaps[day])
        compare(rows[day]['turnover_pct'], estimate)
        if row is not None:
            compare(rows[day]['turnover_pct'], row['turnover_pct'])
        return {**rows[day], 'confirmed_by': feed.VALUATION}
    raise ValueError(NO_QUOTE)
