"""Incomplete trading sessions are never eligible for the EOD chart store."""

from __future__ import annotations

from datetime import date, timedelta

from app.analytics.stock_tape import _rows, slots

TIMES = ('09:30', *slots(1))


def trading_days(rows, trade_date):
    """An incomplete calendar cannot prove that a weekday is a trading day."""
    today = date.fromisoformat(trade_date)
    expected = [today - timedelta(days=n) for n in range(28, -1, -1)]
    if not isinstance(rows, list) or len(rows) != len(expected):
        raise ValueError('交易日历未覆盖今天及前 28 个自然日')
    accepted = []
    for row, stamp in zip(rows, expected, strict=True):
        if (
            not isinstance(row, list)
            or len(row) != 2
            or row[0] != stamp.isoformat()
            or row[1] not in ('0', '1')
            or row[1] == '1'
            and stamp.weekday() >= 5
        ):
            raise ValueError('交易日历日期或开市状态异常')
        if row[1] == '1':
            accepted.append(row[0])
    return accepted


def trend(body, symbol, day, through):
    """Require the exact exchange-time prefix. Never infer an intervening tick."""
    rows = _rows(body, symbol, 'intraday', capacity=len(TIMES))
    if (
        any(r['date'] != day for r in rows)
        or len(rows) > len(TIMES)
        or [r['time'] for r in rows] != list(TIMES[: len(rows)])
    ):
        raise ValueError('当日分时时间不连续、交易日不符或缺少开盘点')
    ready = [r for r in rows if r['time'] <= through]
    # The provider can label the one unfinished bar by its closing minute.
    # Never use that point, nor accept a historical response full of later prices.
    if not ready or len(rows) - len(ready) > 1:
        raise ValueError('尚无可显示的当日分时点或来源包含未来时刻')
    if any(
        max(r['amount'] / r['high'] - r['volume'], r['volume'] - r['amount'] / r['low'])
        > max(100, r['volume'] * 0.005)
        for r in ready
    ):
        raise ValueError('当日分时的手数或金额与价格区间不符')
    return [{k: v for k, v in r.items() if k != 'date'} for r in ready]
