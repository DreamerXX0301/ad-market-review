"""Delayed measurement on already frozen lists. Returns do not flow into signal selection."""

import itertools
from collections import Counter
from statistics import median

from . import cohort
from .desk import LABELS
from .prices import HIGH, LOW, OPEN, number, pct
from .sources import ERRORS, SLOTS, load_capture, source

WINDOWS = ((0, 1, 2), (1, 2, 3), (2, 3, 4), (6, 7, 8))


def contrast(v):
    q = v["orders"]
    chosen = q["focus"]
    if len(chosen) == 3 and all(v["stages"][x]["seal"] is False for x in chosen):
        cap = next((x for x in v["rank"]["solo"] if v["stages"][x]["seal"]), None)
        if cap:
            return {"id": cap, "rule": "原榜封板对照"}
    extra = next((x for x in q["strength"] if x not in chosen), None)
    return {"id": extra, "rule": "强度优先对照"} if extra else None


def quote(f, middle, x, base):
    if not f:
        return {"error": "缺快照"}
    item = {
        "price": f.prices.get(x),
        "open": f.opens.get(x),
        "p": number(f.changes.get(x), 4),
        "mid": number(middle, 4),
        "available": f.available,
        "slot": f.slot,
    }
    if (
        not f.coverage
        or middle is None
        or not item["price"]
        or not item["open"]
        or item["open"] <= 0
        or not base
        or x not in f.previous
        or abs(f.previous[x] - base) > 1e-6
        or item["p"] is None
    ):
        item["error"] = "报价或全场缺档"
    elif x in f.up:
        item["error"] = "档内涨停"
    elif x in f.down:
        item["error"] = "档内跌停"
    elif not (f.up_exact and f.down_exact):
        item["error"] = "涨跌停榜不全"
    return item


def connection(a, b):
    if not a:
        return "等待相邻两档"
    if a.get("error") or b.get("error"):
        return a.get("error") or b.get("error")
    t1 = source.local_time(a["available"])
    t2 = source.local_time(b["available"])
    if not t1 < t2 or t1.strftime("%H%M") >= b["slot"]:
        return "发布过晚"
    if a["open"] != b["open"]:
        return "开盘价不一致"
    return ""


def phase(left, right, base):
    if reason := right.get("error") or connection(left, right):
        return reason, reason
    before = left["p"] > 0 and left["p"] - left["mid"] >= 1
    now = right["p"] > 0 and right["p"] - right["mid"] >= 1
    if now:
        return ("两档领先" if before else "收复昨收" if left["p"] <= 0 else "红盘转强"), ""
    if right["open"] > base and right["p"] <= 0:
        return "高开失守", ""
    return ("领先减弱" if before else "其余走势"), ""


def crowd(b):
    return crowd_view(b, cohort.series(b.history))


def crowd_view(b, series):
    view = series[-1] if series else None
    if view and (
        (b.slot == "close" and not b.selected)
        or (b.slot != "close" and (not b.prior or b.prior.day != view["date"]))
    ):
        view = None
    live = []
    if view and b.slot != "close" and b.prior and b.prior.day == view["date"]:
        for i, a in enumerate(b.live):
            samples = {}
            for x in view["rank"]["solo"]:
                base = view["stages"][x].get("close")
                q = quote(a.frame, a.market["median"], x, base) if a else {"error": "缺快照"}
                previous = live[-1]["quotes"].get(x) if live and i not in (5, 6) else None
                status, _error = phase(previous, q, base)
                samples[x] = dict(**q, status=status)
            live.append({"slot": SLOTS[i], "label": LABELS[i], "quotes": samples})
    coverage = [
        {"date": v["date"], "counts": {k: len(xs) for k, xs in v["rank"].items()}, "soft": v["soft"]}
        if v
        else None
        for v in series
    ]
    return {
        "date": b.date,
        "slot": b.slot,
        "view": view,
        "contrast": contrast(view) if view else None,
        "live": live,
        "history": coverage,
        "asOf": view["date"] if view else None,
        "basis": "收盘" if b.slot == "close" else "昨日名单 · 当档核验",
    }


def results(days, i, x):
    closing = days[i].frame.prices.get(x)
    data = {
        "base": closing,
        "op": None,
        "c1": None,
        "c2": None,
        "op2": None,
        "next": None,
        "entry": None,
        "error": "",
    }
    for step, label in [(1, "次日"), (2, "第 2 日")]:
        if i + step >= len(days):
            data["error"] = label + "超出观察期"
            break
        f = days[i + step].frame
        w = f.window
        j = w.pos.get(x) if w else None
        if not f.calendar or len(f.calendar) < 2 or f.calendar[-2] != days[i + step - 1].date:
            data["error"] = label + "缺少相邻交易日"
            break
        if j is None or x not in f.changes or not closing:
            data["error"] = label + "无可比收盘"
            break
        if w.blocked[-1, j] or not f.previous.get(x) or abs(f.previous[x] - closing) > 1e-6:
            data["error"] = label + "价格基准不连续"
            break
        row = w.rows[-1][j]
        if step == 1:
            data.update(op=number(row[OPEN], 4), c1=f.prices[x], next=number(pct(f.prices[x], closing), 5))
            if not data["op"]:
                data["error"] = "开盘缺价"
                break
        if not row[HIGH] > row[LOW]:
            data["error"] = label + "无价格区间"
            break
        if step == 2:
            data.update(
                op2=number(row[OPEN], 4), c2=f.prices[x], entry=number(pct(f.prices[x], data["op"]), 5)
            )
        closing = f.prices[x]
    return data


def _tape(b, day, prior, window):
    ticks = []
    for n in window:
        try:
            f = load_capture(day.date, SLOTS[n], prior.frame, b.known)
        except ERRORS:
            f = None
        middle = median(f.changes.values()) if f and f.coverage and f.changes else None
        ticks.append((f, middle))
    return ticks


def measure(b, window=1):
    if window not in range(len(WINDOWS)):
        raise ValueError("验证时段无效")
    days = b.history
    views = cohort.series(days)
    span = WINDOWS[window]
    items = []
    for i, v in enumerate(views):
        if not v or not v["rank"]["solo"]:
            continue
        raw = _tape(b, days[i + 1], days[i], span) if i + 1 < len(days) else [(None, None)] * 3
        middle = raw[1][0]
        changes = middle.changes if middle and middle.coverage else {}
        rising = number(100 * sum(x > 0 for x in changes.values()) / len(changes), 3) if changes else None
        comparison, peers = benchmark(raw, days, i)
        extra = contrast(v)
        for rank, x in enumerate(v["rank"]["solo"], 1):
            record = v["stages"][x]
            closing = record.get("close")
            left, right, later = [quote(f, m, x, closing) for f, m in raw]
            decision, skip = phase(left, right, closing)
            data = results(days, i, x)
            skip = (
                "未到次日"
                if i + 1 >= len(days)
                else skip or later.get("error") or connection(right, later) or data["error"]
            )
            valid = later.get("price") if not skip else None
            items.append(
                dict(
                    x=x,
                    n=record["n"],
                    venue=record["venue"],
                    rank=rank,
                    date=v["date"],
                    review=days[i + 1].date if i + 1 < len(days) else None,
                    priority=record.get("priority"),
                    contrast=extra["rule"] if extra and extra["id"] == x else "",
                    orders=[k for k, ids in v["orders"].items() if x in ids],
                    phase=decision,
                    skip=skip,
                    left=left,
                    right=right,
                    later=later,
                    market=comparison,
                    width=rising,
                    number=peers,
                    day1=number(pct(data["c1"], valid), 5),
                    overnight=number(pct(data["op2"], valid), 5),
                    day2=number(pct(data["c2"], valid), 5),
                    **data,
                )
            )
    return {
        "date": b.date,
        "slot": b.slot,
        "window": window,
        "labels": [LABELS[i] for i in span],
        "at": SLOTS[span[1]],
        "start": days[0].date if days else None,
        "end": days[-1].date if days else None,
        "days": len(days),
        "rows": items,
        "excluded": Counter(q["skip"] for q in items if q["skip"]),
    }


def benchmark(ticks, days, index):
    """Use the same three quotes, release boundaries and daily eligibility for the control market."""
    if index + 2 >= len(days) or len(ticks) != 3:
        return None, None
    first, second = days[index + 1].frame, days[index + 2].frame
    frames = [frame for frame, _ in ticks]
    if any(not f or not f.coverage or not f.up_exact or not f.down_exact for f in frames):
        return None, None
    for prior, next_frame in itertools.pairwise(frames):
        when = source.local_time(prior.available)
        if when >= source.local_time(next_frame.available) or when.strftime("%H%M") >= next_frame.slot:
            return None, None
    symbols = set(first.changes) & set(second.changes)
    for f in frames:
        symbols.intersection_update(f.changes)
        symbols.difference_update(f.up, f.down)
    peers = []
    for x in symbols:
        if (
            not frames[0].opens.get(x)
            or any(
                f.opens.get(x) != frames[0].opens[x]
                or abs(f.previous.get(x, 0) - first.previous.get(x, -1)) > 1e-6
                for f in frames
            )
            or abs(first.prices.get(x, 0) - second.previous.get(x, -1)) > 1e-6
        ):
            continue
        if any(
            not f.window
            or x not in f.window.pos
            or not f.window.rows[-1][f.window.pos[x], HIGH] > f.window.rows[-1][f.window.pos[x], LOW]
            for f in (first, second)
        ):
            continue
        gain = pct(second.prices.get(x), frames[-1].prices.get(x))
        if gain is not None:
            peers.append(gain)
    return (number(median(peers), 6), len(peers)) if len(peers) > 1000 else (None, None)


def daily(b):
    """Independent of intraday coverage. Keep prices even when a later comparison is unavailable."""
    days = b.history
    rows = []
    for i, v in enumerate(cohort.series(days)):
        if not v:
            continue
        for rank, x in enumerate(v["rank"]["solo"], 1):
            fields = results(days, i, x)
            rows.append(
                dict(
                    date=v["date"],
                    x=x,
                    n=v["stages"][x]["n"],
                    rank=rank,
                    orders={k: ids.index(x) + 1 for k, ids in v["orders"].items() if x in ids},
                    **fields,
                )
            )
    return {
        "days": len(days),
        "start": days[0].date if days else None,
        "end": days[-1].date if days else None,
        "rows": rows,
    }
