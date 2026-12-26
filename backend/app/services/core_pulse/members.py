"""Whole-roster stock observations and their bounded rolling short list."""

from __future__ import annotations

from math import ceil
from statistics import median

import numpy as np

from .prices import AMOUNT, CLOSE, HIGH, LOW, VOLUME, number, pct
from .sources import st


def basic(f, x):
    event = f.up.get(x, {})
    name = f.names.get(x) or event.get("name")
    p = f.changes.get(x)
    check = (
        "缺可比报价"
        if p is None
        else "缺证券名称"
        if not name or name == x
        else "ST / 退市标记"
        if st(name) or event.get("is_st")
        else "异动清单待核"
        if f.closed and f.banned is None
        else "异动清单"
        if x in (f.banned or ())
        else ""
    )
    return {
        "id": x,
        "name": name or x,
        "venue": f.venues.get(x, "待核"),
        "p": number(p, 3),
        "close": f.prices.get(x),
        "amount": number(f.amounts[x] / 1e8, 3) if x in f.amounts else None,
        "height": event.get("continue_day_cnt"),
        "time": event.get("limit_up_time"),
        "reason": event.get("limit_up_reason") or "",
        "hit": True if x in f.up else False if f.up_exact else None,
        "check": check,
        "tags": [],
        "role": "",
        "focus": False,
        "change": "",
        "volume": None,
        "multiple": None,
        "position": None,
        "high": None,
        "low": None,
        "ma": None,
        "lag": None,
        "avg": None,
        "lowVolume": False,
        "double": False,
        "heavy": False,
        "relay": False,
    }


def metrics(day, x, prior=None):
    f = day.frame
    row = basic(f, x)
    if prior and x in day.good and x in prior.good and prior.frame.up_exact:
        row["relay"] = (
            f.closed
            or x in f.previous
            and x in prior.frame.prices
            and abs(f.previous[x] - prior.frame.prices[x]) < 1e-6
        )
    w = f.window
    if not w:
        row["low"], row["high"] = f.ranges.get(x, (None, None))
        return row
    j = w.pos.get(x)
    if j is None or x not in f.prices:
        return row
    today = w.rows[-1][j]
    row.update(low=number(today[LOW], 4), high=number(today[HIGH], 4))
    if row["check"] or len(w.rows) < 2:
        return row
    previous = w.rows[-2][j]
    if w.continuous(x, 2) and previous[VOLUME] > 0 and np.isfinite(today[VOLUME]):
        multiple = today[VOLUME] / previous[VOLUME]
        row.update(multiple=number(multiple, 3), double=bool(multiple >= 2))
    if w.continuous(x, 6):
        a = w.column(x, 6)
        base = np.mean(a[:-1, VOLUME])
        if base > 0 and np.isfinite(today[VOLUME]):
            ratio = today[VOLUME] / base
            row.update(volume=number(ratio, 3), heavy=bool(ratio >= 3))
        row.update(avg=number(np.mean(a[:-1, AMOUNT]) / 1e8, 4), ma=number(np.mean(a[1:, CLOSE]), 3))
    if w.continuous(x, 7):
        row["lag"] = number(pct(previous[CLOSE], w.rows[-7][j, CLOSE]), 3)
    if w.continuous(x, 21):
        a = w.column(x, 21)[:-1]
        lo, hi = np.min(a[:, LOW]), np.max(a[:, HIGH])
        if hi > lo:
            pos = (previous[CLOSE] - lo) / (hi - lo)
            row.update(
                position=number(100 * pos, 1), lowVolume=bool(pos <= 0.35 and (row["double"] or row["heavy"]))
            )
    return row


def _leaders(rows):
    tier = max((s["height"] or 0 for s in rows), default=0)
    heads = {s["id"] for s in rows if tier >= 2 and s["height"] == tier}
    times = [s["time"] for s in rows if s["hit"] and s["time"]]
    early = min(times) if times else None
    valid = [s for s in rows if s["avg"] and s["amount"] and s["ma"]]
    n = ceil(0.2 * len(valid))
    long = sorted(valid, key=lambda s: (-s["avg"], s["id"]))[:n]
    front = {r["id"] for r in sorted(valid, key=lambda s: (-s["amount"], s["id"]))[:n]}
    middle = median(s["p"] for s in rows) if rows else None
    mid = next(
        (
            s["id"]
            for s in long
            if s["id"] in front and s["p"] > 0 and s["p"] >= middle and s["close"] >= s["ma"]
        ),
        None,
    )
    return heads, mid, early


def _role(row, main, original):
    heads, mid, clock = main
    if row["check"]:
        return "仅核对"
    if row["venue"] == "主板":
        if row["id"] in heads:
            return "龙头候选"
        if row["id"] == mid:
            return "中军候选"
        return "成交前排" if original == "中军候选" else original
    if row["venue"] == "待核":
        return "上市板待核"
    if row["hit"]:
        if row["relay"]:
            return "弹性接力"
        if not row["time"] or not clock:
            return "弹性封板"
        if row["time"] == clock:
            return "同步封板"
        return "弹性先封" if row["time"] < clock else "弹性后封"
    return {"中军候选": "成交前排", "龙头候选": "成交前排", "补涨候选": "弹性补涨"}.get(original, original)


def roster(day, key, past):
    prior = past[-1] if past else None
    signal = day.signals[key]
    if signal.get("total") is None:
        return [], _leaders([])
    rows = [metrics(day, x, prior) for x in sorted(day.frame.topics.get(key, {}).get("symbols", ()))]
    pool = [r for r in rows if not r["check"]]
    heads, mid, clock = _leaders(pool)
    main = _leaders([r for r in pool if r["venue"] == "主板"])
    old = prior.signals.get(key, {}) if prior else {}
    active = old.get("p") and old["p"] > 0 and sum(bool(old.get(k)) for k in ("high", "wide", "reach")) >= 2
    lag = None
    if active and len(past) >= 5 and (signal.get("p") or 0) > 0:
        lag = pct(prior.bars.get(key, {}).get("close"), past[-5].bars.get(key, {}).get("previous_close"))
    for r in rows:
        if r["check"]:
            r["role"] = "仅核对"
            continue
        x = r["id"]
        new = bool(
            day.frame.closed
            and lag is not None
            and r["lag"] is not None
            and r["lag"] < lag
            and r["p"] > signal["p"]
            and (r["hit"] or (r["volume"] or 0) >= 1.5)
            and (r["height"] or 0) < 2
        )
        early = r["time"] and r["time"] == clock
        tags = r["tags"]
        for on, tag in (
            (x in heads, "龙头候选"),
            (early, "封板靠前"),
            (x == mid, "中军候选"),
            (r["lowVolume"], "低位放量"),
            (new, "补涨候选"),
            (r["heavy"], "巨量"),
            (r["double"], "倍量"),
            (r["relay"], "昨日接力"),
        ):
            if on:
                tags.append(tag)
        primary = (
            "龙头候选"
            if x in heads
            else "早封先锋"
            if early
            else "涨停"
            if r["hit"]
            else "中军候选"
            if x == mid
            else "补涨候选"
            if new
            else "低位观察"
            if r["lowVolume"] and r["p"] > 0
            else "放量下跌"
            if r["p"] < 0 and (r["double"] or r["heavy"])
            else "跑赢板块"
            if r["p"] > max(0, signal["p"] or 0)
            else "成员"
        )
        r["role"] = _role(r, main, primary)

    def order(r):
        return (
            bool(r["check"]),
            *[t not in r["tags"] for t in ("龙头候选", "封板靠前", "中军候选", "低位放量", "补涨候选")],
            not r["hit"],
            -(r["p"] or 0),
            r["id"],
        )

    return sorted(rows, key=order), main


def _shortlist(day, key, past):
    rows, main = roster(day, key, past)
    eligible = [s for s in rows if not s["check"]]
    prior = past[-1].stocks if past else {}
    hits = sorted(
        (s for s in eligible if s["hit"]),
        key=lambda s: (-(s["height"] or 0), s["time"] or "99:99", -s["p"], s["id"]),
    )
    keep = {}

    def add(s, role):
        if len(keep) < 6 and s["id"] not in keep:
            keep[s["id"]] = (s, role, _role(s, main, role))

    for s in hits[:3]:
        add(
            s,
            "龙头候选" if "龙头候选" in s["tags"] else "早封先锋" if "封板靠前" in s["tags"] else "封板核心",
        )
    if not day.frame.closed:
        for s in sorted(eligible, key=lambda r: (-r["p"], r["id"])):
            if s["p"] > 0:
                add(s, "盘中前排")
        return keep
    for s in eligible:
        if "中军候选" in s["tags"]:
            add(s, "中军候选")
    for s in eligible:
        if "补涨候选" in s["tags"] and not s["hit"]:
            add(s, "补涨候选")
            break
    lows, stayed = [], []
    for s in eligible:
        if s["hit"]:
            continue
        old = prior.get(s["id"], {})
        if old.get("key") == key and old["origin"] == "低位观察":
            if not old["entryLow"] or s["close"] < old["entryLow"] or old["age"] >= 3:
                continue
            stayed.append(s)
        if s["lowVolume"] and s["p"] > 0:
            lows.append(s)
    if lows:
        add(min(lows, key=lambda s: (-(s["amount"] or 0), s["id"])), "低位观察")
    for s in [*stayed, *sorted(lows, key=lambda s: (-(s["volume"] or 0), s["id"]))]:
        add(s, "低位观察")
    return keep


def roll(day, past):
    if day.issue:
        return
    y = past[-1] if past else None
    old = y.stocks if y else {}
    seen = {x for item in past for x in item.stocks}
    for key in day.active:
        for x, (row, origin, role) in _shortlist(day, key, past).items():
            if x in day.stocks:
                day.stocks[x]["also"].append(key)
                continue
            b = old.get(x)
            change = (
                "盘中"
                if not day.frame.closed
                else "恢复重点"
                if y and x in y.held
                else "换方向"
                if b and b["key"] != key
                else "换角色"
                if b and b["role"] != role
                else "保留"
                if b
                else "回归"
                if x in seen
                else "新增"
                if y
                else "首日"
            )
            low = b and b["origin"] == origin == "低位观察"
            day.stocks[x] = {
                "id": x,
                "name": row["name"],
                "key": key,
                "also": [],
                "role": role,
                "origin": origin,
                "p": row["p"],
                "change": change,
                "before": b["role"] if b else None,
                "since": b["since"] if b else day.date,
                "age": b["age"] + 1 if b else 1,
                "entryLow": b["entryLow"] if low else row["low"],
                "entryHigh": b["entryHigh"] if low else row["high"],
            }
    if not day.frame.closed:
        return
    for x, b in old.items():
        if x in day.stocks:
            continue
        k, f = b["key"], day.frame
        r = basic(f, x)
        if k in day.watch and x in day.good and x in y.good:
            day.held[x] = {**b, "p": r["p"], "change": "分歧观察"}
            continue
        why = (
            "方向转入观察"
            if k in day.watch
            else "方向移出重点"
            if k not in day.active
            else r["check"]
            if r["check"]
            else "跌破放量日低点"
            if b["origin"] == "低位观察" and b["entryLow"] and r["close"] < b["entryLow"]
            else "两天内未升级"
            if b["origin"] == "低位观察" and b["age"] >= 3
            else "未再封板"
            if x in y.good and not r["hit"]
            else "排名或角色变化"
        )
        day.out.append({**b, "p": r["p"], "change": why})
    for x, b in (y.held if y else {}).items():
        if x not in day.stocks:
            day.out.append({**b, "p": number(day.frame.changes.get(x)), "change": "分歧观察到期"})
