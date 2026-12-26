"""Same-day evidence for the comparison viewer. No network access or collection here."""

from __future__ import annotations

import math
import re
from importlib.util import find_spec

from fastapi import HTTPException

from app.core import get_market

from . import desk, detail, members, timing
from .prices import VOLUME, number, pct
from .sources import ERRORS, INDEX, SLOTS, STOCK_CODE, source

# Raw prices only. A receipt, a sampled quote and a closing-minute bar are
# three different clocks; returning separate series prevents a false join.
LABELS = dict(zip(SLOTS, (*desk.LABELS[:5], "11:30", *desk.LABELS[6:9], "15:00")))
MINUTES = tuple(
    f"{at // 60:02d}:{at % 60:02d}"
    for start, end in ((570, 691), (781, 901))
    for at in range(start, end)
)


def symbols(codes):
    ids = codes.split(",")
    if (
        not 1 <= len(ids) <= 4
        or len(set(ids)) != len(ids)
        or any(not STOCK_CODE.fullmatch(x) or x in INDEX for x in ids)
    ):
        raise ValueError("请选择一至四只不同个股")
    return ids


def _matches(left, right):
    return bool(
        type(left) in (int, float)
        and type(right) in (int, float)
        and math.isfinite(left)
        and math.isfinite(right)
        and min(left, right) > 0
        and math.isclose(left, right, abs_tol=0.0001)
    )


def _point(time, price, base, observed=None):
    p = number(pct(price, base), 5)
    if p is None or isinstance(price, bool) or isinstance(base, bool):
        return None
    return {"time": time, "price": number(price, 4), "p": p, "observed": observed}


def _timeline(b, symbol, base):
    days = [*b.live]
    if b.slot == "close":
        days.append(b.selected)
    ceiling = source.local_time(b.selected.frame.available)
    points = []
    for day in days:
        if not day or day.date != b.date:
            continue
        f = day.frame
        if (
            source.local_time(f.available) > ceiling
            or not _matches(f.previous.get(symbol), base)
            or symbol not in f.changes
        ):
            continue
        actual = source.local_time(f.observed).strftime("%H:%M:%S")
        point = _point(LABELS[f.slot], f.prices.get(symbol), base, actual)
        if point:
            # Intraday breadth snapshots retain CNY turnover, not share counts.
            # The closing window is pinned to this day and available only at close.
            point["totalAmount"] = detail.quantity(f.amounts.get(symbol))
            if f.slot == "close" and f.window and symbol in f.window.pos:
                value = f.window.rows[-1][f.window.pos[symbol], VOLUME]
                point["totalVolume"] = detail.quantity(float(value), shares=True)
            points.append(point)
    return points


def _samples(b, symbol, base, following):
    end = b.known if following else None
    last = b.known.strftime("%H:%M") if following else LABELS[b.slot]
    points = []
    for q in detail.minute(b.selected, symbol, through=end, with_basis=True):
        if q["slot"] > last or not _matches(q["base"], base):
            continue
        point = _point(
            q["slot"], q["price"], base, q["quote"] or q["source"] or q["received"]
        )
        if point and abs(q["p"] - point["p"]) <= 0.02:
            points.append(
                dict(
                    point,
                    step=q["step"],
                    continuous=q["continuous"],
                    totalVolume=q["totalVolume"],
                    totalAmount=q["totalAmount"],
                )
            )
    return points


def _bars(bars, base, times):
    if not bars or len(times) != len(bars):
        return []
    result = []
    for bar, expected in zip(bars, times):
        point = _point(expected, bar["close"], base)
        if not point or bar["time"] != expected:
            return []
        point["volume"] = detail.quantity(bar.get("volume"), shares=True)
        point["amount"] = detail.quantity(bar.get("amount"))
        # Supply the same native fields as the full chart. A price-only
        # point has no minute highs/lows and must never become a candle.
        point["price"] = bar["close"]
        for field in ("open", "high", "low"):
            if bar.get(field) is not None:
                point[field] = bar[field]
        result.append(point)
    return result


def _closing_series(item, key, day, base, close):
    from app.adapters.stock_recovery import NAMES, SINA, TENCENT
    from app.analytics.stock_tape import DETAIL_FORMAT

    step = 5 if key == "m5" else 1
    line = key == "intraday"
    if (
        not item.get("available")
        or item.get("step") != step
        or item.get("price_basis") != "none"
    ):
        return None
    session = next((s for s in item["sessions"] if s["date"] == day), None)
    if (
        not session
        or session.get("line_only") is not line
        or not _matches(session.get("previous_close"), base)
        or not re.fullmatch("[0-9a-f]{64}", session.get("sha256") or "")
    ):
        return None
    fmt = session.get("format")
    price_only = fmt == TENCENT
    require_ohlc = not price_only
    # Each recovery source has its own proof. Tencent verifies 241 prices,
    # the opening/closing prices and cumulative trades, not OHLC candles.
    if (
        fmt not in (None, TENCENT, SINA, DETAIL_FORMAT)
        or item.get("format") != (DETAIL_FORMAT if fmt == DETAIL_FORMAT else None)
        or session.get("ohlc_match") is not require_ohlc
        or (price_only and not line)
        or (fmt in (SINA, DETAIL_FORMAT) and (
            key != "m1" or session["sha256"] != item.get("sha256")
        ))
        or (fmt in NAMES and session.get("source") != NAMES[fmt])
    ):
        return None
    times = MINUTES if line else MINUTES[step::step]
    missing = session.get("missing_times")
    if fmt == SINA:
        # Only remove exactly the absence list independently checked against
        # the daily receipt. Keep positions empty, including closing auctions.
        if (
            not isinstance(missing, list)
            or len(missing) > len(times) - 2
            or missing != [t for t in times[1:-1] if t in missing]
        ):
            return None
        times = tuple(t for t in times if t not in missing)
    elif missing:
        return None
    if price_only and any(
        bar.get(field) is not None
        for bar in session["bars"]
        for field in ("open", "high", "low")
    ):
        return None
    bars = _bars(session["bars"], base, times)
    if (
        not bars
        or not _matches(bars[-1]["price"], close)
        or any(p["volume"] is None or p["amount"] is None for p in bars)
    ):
        return None
    return {
        "points": bars,
        "step": step,
        "provider": session.get("source") or item.get("source") or "个股分时",
        "received": item.get("fetched_at"),
        "issue": "",
        # The chart rebuilds the verified session from points, never from
        # a second independent read. Omit the prior-day indicator seed.
        "receipt": {
            field: session[field]
            for field in (
                "date", "source", "format", "sha256", "previous_close",
                "line_only", "ohlc_match", "amount_delta", "volume_delta", "missing_times",
            )
            if field in session
        },
    }


def _archive(market, symbol, f, base):
    # The chart service owns SHA, OHLCV and immutable receipt verification.
    # Query the minute fields only; a comparison does not need news or chips.
    from app.services import stock_tape

    views = stock_tape.read_minutes(market, symbol, f.day)
    if (
        views["instrument_id"] != symbol
        or views["as_of"] != f.day
        or views["snapshot_id"] != market.status()["snapshot_id"]
    ):
        raise ValueError("个股资料代际已变化")

    def series(key):
        return _closing_series(views[key], key, f.day, base, f.prices.get(symbol))

    finest = series("intraday") or series("m1")
    five = series("m5")
    if finest and five:
        return {**finest, "five": five}
    return finest or five or {"points": [], "issue": "本日无与昨收、收盘价相符的分钟档案"}


def _current(market, symbol, f, base):
    from app.services import stock_today

    anchor = f.calendar[-2]
    info = stock_today.read(market, symbol, anchor)
    if (
        info.get("version") != "stock-today-v1"
        or info["trade_date"] != f.day
        or info["as_of"] != anchor
        or info["instrument_id"] != symbol
        or info["snapshot_id"] != market.status()["snapshot_id"]
    ):
        raise ValueError("盘中日期或证券已变化")
    quote, task = info["quote"], info["task"] or {}
    points = []
    if quote and info["calendar_checked"]:
        times = tuple(t for t in MINUTES if t <= quote["through"])
        if (
            quote["through"] <= info["minute"]
            and times
            and times[-1] == quote["through"]
        ):
            points = _bars(quote["points"], base, times)
    return {
        "points": points,
        "step": 1,
        "provider": quote.get("source") if quote else None,
        "received": quote.get("fetched_at") if quote else None,
        "issue": info.get("reason") or ("" if points else "尚无当前交易日的分时回执"),
        "request": {
            "asOf": anchor,
            "snapshot": info["snapshot_id"],
            "minute": info["minute"],
            "allowed": info["can_request"],
            "status": task.get("status"),
            "last": task.get("minute"),
        },
    }


def _tape(b, symbol, base, following):
    if not following and b.slot != "close":
        return {"points": [], "issue": "历史盘中档只读当时可见的留样和快照"}
    module = "stock_today" if following else "stock_tape"
    if not find_spec("app.services." + module):
        return {"points": [], "issue": "此版本未接入个股分时档案"}
    try:
        read = _current if following else _archive
        return read(get_market(), symbol, b.selected.frame, base)
    except (*ERRORS, HTTPException, ImportError):
        return {"points": [], "issue": "分时日期、来源或报价未核验通过"}


def compare(b, ids, follow=False):
    if follow and (b.date != b.known.date().isoformat() or b.slot == "close"):
        raise ValueError("仅限当日盘中跟随")
    result = dict(
        **desk.stamp(b),
        rows=[],
        following=follow,
        through=b.known.isoformat() if follow else None,
    )
    if not b.selected:
        return result
    f = b.selected.frame
    seals = timing.seals(b)
    result["order"] = timing.order([x for x in ids if x in f.up or x in seals], seals)
    for symbol in ids:
        if symbol not in f.venues:
            raise ValueError("当前档位没有该证券")
        row = members.basic(f, symbol)
        base = number(f.previous.get(symbol), 5)
        if not base or base <= 0 or symbol not in f.changes:
            base = None
        result["rows"].append(
            {
                "id": symbol,
                "name": row["name"],
                "venue": row["venue"],
                "seal": seals.get(symbol),
                "hit": row["hit"],
                "base": base,
                "snapshots": _timeline(b, symbol, base) if base else [],
                "samples": _samples(b, symbol, base, follow) if base else [],
                "tape": _tape(b, symbol, base, follow)
                if base
                else {"points": [], "issue": "昨收或本档报价不可比"},
            }
        )
    return result
