"""Native read models shared by the desk, the intraday player and historical cases."""

from __future__ import annotations

import json
from collections import Counter
from datetime import datetime
from hashlib import sha256

from app.core import connect

from . import replay_themes
from .prices import number
from .sources import CHINA, SLOTS, _day, available, close_rows, source

LABELS = (
    "09:35",
    "09:45",
    "10:00",
    "10:30",
    "11:00",
    "午间",
    "13:30",
    "14:00",
    "14:30",
    "收盘",
)
SUMMARY = (
    "code",
    "name",
    "scope",
    "p",
    "rank",
    "u",
    "n",
    "total",
    "h",
    "relay",
    "fresh",
    "breadth",
    "stage",
    "event",
    "seat",
    "full",
    "qualified",
    "respond",
    "warning",
    "filter",
    "score",
    "priority",
    "priorPhase",
    "share",
    "since",
    "phase",
    "team",
    "directN",
    "reasonN",
    "basis",
    "judgment",
    "age",
    "strongDays",
    "fallen",
    "anchors",
    "checked",
    "anchorDate",
)


def clock(date=None):
    now = datetime.now(CHINA)
    today = now.date().isoformat()
    if date and (not _day(date) or date > today):
        raise ValueError("观察日无效")
    with connect() as db:
        db.execute("BEGIN")
        rows = close_rows(today, now, connection=db)
        dates = {
            r["trade_date"]
            for r in rows
            if source.local_stamp(r["published_at_ms"]).date().isoformat()
            == r["trade_date"]
        }
        for table in ("market_intraday_capture", "market_noon_snapshot"):
            recent = db.execute(
                f"""SELECT DISTINCT c.trade_date FROM {table} c
                    WHERE c.snapshot_id IS NOT NULL AND c.trade_date<=?
                      AND EXISTS (SELECT 1 FROM job j WHERE j.job_id=c.job_id
                                  AND j.target_date=c.trade_date AND j.finished_at_ms<=?
                                  AND j.status IN ({source.TERMINAL}))
                    ORDER BY c.trade_date DESC LIMIT 30""",
                (today, int(now.timestamp() * 1000)),
            )
            dates.update(d[0] for d in recent if _day(d[0]))
        days = sorted(dates)[-30:]
        current = date or (days[-1] if days else today)
        receipts = available(current, now, connection=db)
    digest = sha256(
        json.dumps(
            [
                current,
                receipts,
                [
                    (a["trade_date"], a["manifest_sha256"])
                    for a in rows
                    if a["trade_date"] < current
                ],
            ]
        ).encode()
    ).hexdigest()
    return {
        "today": today,
        "date": current,
        "dates": days,
        "revision": digest,
        "latest": next(reversed(receipts), None),
        "slots": [
            {"slot": k, "label": v, "received": k in receipts}
            for k, v in zip(SLOTS, LABELS)
        ],
    }


def stamp(b):
    a = b.selected
    receipt = a.frame if a else None
    missing = (
        "所选档位没有已发布的快照"
        if b.slot != "close"
        else "所选日期没有可核验的收盘发布"
    )
    issue = a.issue if a else b.errors.get(b.slot) or b.errors.get(b.date) or missing
    return {
        "date": b.date,
        "slot": b.slot,
        "issue": issue or "",
        "available": receipt.available if receipt else None,
        "observed": receipt.observed if receipt else None,
        "source": receipt.identity if receipt else None,
        "gaps": b.errors,
        "known": bool(a),
        "market": a.market if a else None,
    }


def summary(s):
    return {k: s.get(k) for k in SUMMARY}


def focus(a):
    return {
        k: [summary(a.signals[c]) for c in getattr(a, k) if c in a.signals]
        for k in ("active", "watch", "added", "removed")
    }


def overview(b):
    a = b.selected
    view = stamp(b)
    if not a:
        return {
            **view,
            "active": [],
            "watch": [],
            "added": [],
            "removed": [],
            "signals": [],
            "stocks": [],
            "held": [],
            "out": [],
            "totals": {},
            "history": [],
        }
    all_signals = [summary(s) for s in a.signals.values()]
    all_signals.sort(
        key=lambda s: (
            s["scope"] not in ("industry", "concept"),
            s["p"] is None,
            -(s["p"] or 0),
            s["code"],
        )
    )
    return dict(
        **view,
        **focus(a),
        signals=all_signals,
        totals=Counter(s["scope"] for s in all_signals),
        stocks=list(a.stocks.values()),
        held=list(a.held.values()),
        out=a.out,
        history=[
            {
                "date": q.date,
                "active": q.active,
                "label": q.market["label"],
                "sh": q.market["indices"][0]["p"],
                "breadth": q.market["breadth"],
                "limits": q.market["limits"],
                "falls": q.market["falls"],
                "sample": {
                    k: number(q.signals.get(k, {}).get("p"), 5)
                    for k in [*a.active, *a.added, *a.watch, *a.removed]
                },
            }
            for q in b.sequence
        ],
    )


def point(a, k):
    s = a.signals.get(k)
    if not s:
        return None
    bar = a.bars.get(k, {})
    return {
        **summary(s),
        "bar": {
            key: bar.get(key)
            for key in ("open", "low", "high", "close", "previous_close")
        },
    }


def replay(b, k):
    sequence = [*b.live]
    if b.slot == "close":
        sequence.append(b.selected)
    ticks = []
    for i, a in enumerate(sequence):
        slot = SLOTS[i]
        tick = {"slot": slot, "label": LABELS[i], "missing": a is None}
        if not a:
            tick["issue"] = b.errors.get(slot) or "缺少该档快照"
        else:
            if a.frame.pool_issues:
                tick["poolIssues"] = a.frame.pool_issues
            tick.update(
                available=a.frame.available,
                observed=a.frame.observed,
                source=a.frame.identity,
                market=a.market,
                topic=point(a, k),
                issue=a.issue,
                active=[summary(a.signals[j]) for j in a.active],
                **replay_themes.at_point(a, sequence[i - 1] if i else None, k),
            )
        ticks.append(tick)
    return {"date": b.date, "slot": b.slot, "code": k, "ticks": ticks}


def cases(b, k):
    history = []
    for day in b.sequence:
        topic = point(day, k)
        old = day.signals.get(k, {})
        history.append(
            {
                "date": day.date,
                "slot": day.frame.slot,
                "topic": topic,
                "market": day.market["label"],
                "breadth": day.market["breadth"],
                "available": day.frame.available,
                "issue": day.issue,
                "active": k in day.active,
                "cnt": old.get("cnt"),
                "live": old.get("live"),
                "names": [
                    s
                    for s in [*day.stocks.values(), *day.held.values()]
                    if k in [s["key"], *s["also"]]
                ],
            }
        )
    return {"date": b.date, "slot": b.slot, "code": k, "days": history}
