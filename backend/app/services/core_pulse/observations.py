"""分歧后的条件核验。昨天冻结股票，逐档追加观察，不把收盘判断传回盘中。"""

from collections import Counter

import numpy as np

from . import desk, reasons
from .prices import CLOSE, HIGH, number
from .sources import SLOTS, source


def watchlist(history, code):
    """Only yesterday's verified catalogue and messages can provide a link."""
    if not history:
        return {}, 0
    day = history[-1]
    sector = day.signals.get(code)
    if not sector or sector["scope"] not in ("concept", "industry"):
        return {}, 0
    f = day.frame
    w = f.window
    member = f.topics.get(code, {})
    symbols = member.get("symbols", ()) if member.get("complete") and sector.get("total") is not None else ()
    proof = list(reasons.reasons_for(day, history[:-1], reasons.warmup(history, positives=True)))
    usable = reasons.complete_days(proof)
    if not w or f.banned is None or len(proof) < 20:
        return {}, usable
    direct = reasons.history_by_code(proof, reasons.matches(sector["name"]))
    counts = Counter(x for _, g, _ in proof if g for x in g)
    ready = reasons.trending(day, proof)
    frozen = {}
    for x in sorted(ready & (set(symbols) | direct.keys())):
        a = w.column(x, 5)
        high = number(np.max(a[:, HIGH]), 2)
        if high is None or not high > 0:
            continue
        frozen[x] = {
            "id": x,
            "name": f.names[x],
            "venue": f.venues.get(x, "待核"),
            "outside": x not in symbols,
            "mentions": len(direct.get(x, ())),
            "seals": counts[x],
            "ret20": number(w.change(x, 20)),
            "ma": number(np.mean(a[:, CLOSE]), 4),
            "high": high,
            "close": f.prices[x],
        }
    return frozen, usable


def assess(frame, signal, base, previous):
    """Separate the two conditions. A sealed quote never counts as a possible continuation."""
    x = base["id"]
    price = frame.prices.get(x)
    gain = number(frame.changes.get(x), 4)
    low = frame.ranges.get(x, (None, None))[0]
    issue = ""
    if (
        gain is None
        or price is None
        or x not in frame.previous
        or abs(frame.previous[x] - base["close"]) > 1e-6
    ):
        issue = "报价基准不可比"
    elif not frame.up_exact or not frame.coverage or not signal or signal.get("h") is None:
        issue = "证据待核"
    elif x in frame.up:
        issue = "已封板"
    elif not signal["full"]:
        issue = "等板块转强"
    breaking = issue or ("未过前高" if price <= base["high"] else "未跑赢板块" if gain <= signal["p"] else "")
    bounce = issue or (
        "最低价待核"
        if not low
        else "未触昨收"
        if low > base["close"]
        else "未翻红"
        if gain <= 0
        else "超过 3%"
        if gain > 3
        else ""
    )

    def state(name, reason):
        if reason:
            return reason
        return "连续两档" if previous and previous[name] in ("本档满足", "连续两档") else "本档满足"

    return {
        "price": price,
        "p": gain,
        "low": low,
        "sealed": x in frame.up if frame.up_exact else None,
        "breakout": state("breakout", breaking),
        "bounce": state("bounce", bounce),
    }


def observe(book, code):
    prev = book.previous
    prior = prev[-1] if prev else None
    if prior and (
        not book.prior
        or book.prior.day != prior.date
        or source.local_time(prior.frame.available) > source.opening(book.date)
    ):
        prior = None
    if (
        prior
        and book.selected
        and (len(book.selected.frame.calendar) < 2 or book.selected.frame.calendar[-2] != prior.date)
    ):
        prior = None
    rows, usable = watchlist(prev, code) if prior else ({}, 0)
    result, last, last_at = [], {}, None
    for i, day in enumerate(book.live):
        slot = SLOTS[i]
        s = day.signals.get(code) if day else None
        issue = (
            "本档未留存" if not day else day.issue or ("缺少题材证据" if not s or not s["eligible"] else "")
        )
        samples = {}
        when = source.local_time(day.frame.available) if day else None
        if i == 6 or not last_at or not when or last_at >= when:
            last = {}
        if day:
            samples = {
                x: assess(day.frame, None if issue else s, base, last.get(x)) for x, base in rows.items()
            }
        result.append(
            {
                "slot": slot,
                "label": desk.LABELS[i],
                "issue": issue,
                "quotes": samples,
                "available": day.frame.available if day else None,
                "signal": desk.summary(s) if s else None,
                "market": day.market["breadth"] if day else None,
            }
        )
        last, last_at = samples, when
    return {
        "date": book.date,
        "slot": book.slot,
        "code": code,
        "prior": prior.date if prior else None,
        "published": prior.frame.available if prior else None,
        "verified": usable,
        "rows": list(rows.values()),
        "ticks": result,
    }
