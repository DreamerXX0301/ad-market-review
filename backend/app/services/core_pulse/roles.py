"""每日角色按当时证据重建，冻结名册与随后的表现分开计算。"""

from collections import defaultdict
from dataclasses import replace

import numpy as np

from . import detail, members, reasons
from .prices import CLOSE, number, pct


def _state(day, x, n):
    w = day.frame.window
    if not w or not w.continuous(x, n):
        return None
    series = w.column(x, n)[:, CLOSE]
    return bool(series[-1] >= round(np.mean(series), 4))


def _first_break(days, x, n):
    if len(days) == 1:
        return "未到次日"
    for day in days[1:]:
        ok = _state(day, x, n)
        if ok is None:
            return "待核"
        if not ok:
            return day.date
    return "未见"


def follow(days, x):
    """Breaks refer to the first known loss, including when the stock later recovered."""
    end = days[-1]
    rows = [d.frame.prices.get(x) for d in days]
    aligned = all(v and v > 0 for v in rows) and all(
        abs(day.frame.previous.get(x, 0) - value) < 1e-6 for day, value in zip(days[1:], rows[:-1])
    )
    ret = loss = worst = None
    if aligned:
        peak = rows[0]
        worst = 0.0
        for value in rows:
            peak = max(peak, value)
            worst = min(worst, pct(value, peak))
        ret = number(pct(rows[-1], rows[0]), 4)
        loss = number(pct(rows[-1], peak), 4)
    short, long = _state(end, x, 5), _state(end, x, 10)
    state = (
        "待核"
        if short is None or long is None
        else "失守 MA10"
        if not long
        else "失守 MA5"
        if not short
        else "守住 MA5"
    )
    return {
        "ret": ret,
        "loss": loss,
        "worst": number(worst, 4),
        "ma5": _first_break(days, x, 5),
        "ma10": _first_break(days, x, 10),
        "state": state,
    }


def _pool(rows, info):
    ids = defaultdict(lambda: {"local": [], "direct": []})

    def mark(scope, x, role):
        if x:
            ids[x][scope].append(role)

    for i, x in enumerate(info["member_top"], 1):
        mark("local", x, f"成员第 {i}")
    mark("local", info["trend"], "趋势")
    mark("local", info["member_early"], "成员先行")
    late = 0
    for row in rows:
        x = row["id"]
        if "中军候选" in row["tags"]:
            mark("local", x, "全组成交")
        if "龙头候选" in row["tags"]:
            mark("local", x, "全组连板")
        if "补涨候选" in row["tags"] and late < 3:
            late += 1
            mark("local", x, "补涨候选" if row["venue"] == "主板" else "弹性补涨")
    for i, x in enumerate(info["direct_top"], 1):
        mark("direct", x, f"理由第 {i}")
    for x in info["repeat"]:
        mark("direct", x, "反复提及")
    for x in info["relay"]:
        mark("direct", x, "题材接力")
    return ids


def _names(day, keys):
    return [{"id": x, "name": day.frame.names.get(x) or x} for x in keys if x]


def history(b, k, anchor=None, broad=True):
    days = b.history
    known = [a.date for a in days[-20:] if a.signals.get(k, {}).get("total") is not None and a.frame.window]
    if anchor is not None and anchor not in known:
        raise ValueError("起点超出限定区间")
    if not known:
        return {"rows": [], "fixed": [], "dates": [], "anchor": None, "end": None}
    if anchor is None:
        anchor = (
            next(
                (
                    d.date
                    for d in reversed(days[-20:])
                    if d.date in known and d.signals.get(k, {}).get("stage") == "爆发确认"
                ),
                None,
            )
            or next(
                (
                    d.date
                    for d in reversed(days[-20:])
                    if d.date in known and d.signals.get(k, {}).get("full")
                ),
                None,
            )
            or known[max(0, len(known) - 6)]
        )
    early = reasons.warmup(days, positives=True)
    fixed = []
    rows = []
    for i, day in enumerate(days):
        if day.signals.get(k, {}).get("total") is None or not day.frame.window:
            rows.append({"date": day.date, "issue": "缺少当时名册或行情"})
            continue
        prefix = days[: i + 1]
        as_known = replace(
            b, date=day.date, slot="close", history=prefix, live=[], prior=days[i - 1].frame if i else None
        )
        records = list(reasons.reasons_for(day, prefix[:-1], early))
        signal = day.signals[k]
        roster, main = members.roster(day, k, prefix[:-1])
        info = {}
        detail.leaders(as_known, k, roster, records, main, broad=broad, freeze=info)
        elastic = [r for r in roster if r["venue"] not in ("主板", "待核") and r["hit"] and not r["check"]]
        clock = min((r["time"] for r in elastic), default=None) if all(r["time"] for r in elastic) else None
        slots = [
            [info["trend"]],
            sorted(main[0]),
            [main[1]],
            [r["id"] for r in elastic if clock and r["time"] == clock],
            [info["early"]],
            info["direct_top"][:1],
            [info["active"]],
        ]
        rows.append(
            {
                "date": day.date,
                "stage": signal["stage"],
                "p": number(signal["p"], 4),
                "cells": [_names(day, xs) for xs in slots],
                "verified": reasons.complete_days(records),
            }
        )
        if day.date != anchor:
            continue
        for x, kinds in _pool(roster, info).items():
            fixed.append(
                {
                    "id": x,
                    "name": day.frame.names.get(x) or x,
                    "venue": day.frame.venues.get(x, "待核"),
                    **kinds,
                    **follow(days[i:], x),
                }
            )
    fixed.sort(
        key=lambda r: (
            -(r["loss"] if r["loss"] is not None else -1e8),
            -(r["ret"] if r["ret"] is not None else -1e8),
            r["id"],
        )
    )
    return {"rows": rows, "fixed": fixed, "dates": known, "anchor": anchor, "end": days[-1].date}
