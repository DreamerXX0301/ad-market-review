"""Constituents, reason-only associations and cross-theme comparisons stay distinct."""

import json
import math
import re
from collections import Counter, defaultdict
from datetime import datetime

import numpy as np

from app.core import connect

from . import cycle, desk, members, reasons
from .prices import CLOSE, number, pct
from .rotation import chart_before, prices_by_day
from .sources import CHINA, ERRORS, STOCK_CODE, source
from .taxonomy import FAMILY_RULES, FAMILY_WORDS, compile_words, family


def comparison(a, k, broad):
    name = a.signals[k]["name"]
    root = family(name) if broad and a.signals[k]["group"] != "branch" else None
    titles = {k: name}
    if root:
        pattern = next(pattern for label, pattern in FAMILY_RULES if label == root)
        titles.update(
            {
                c: v["name"]
                for c, v in a.signals.items()
                if v["group"] != "branch"
                and re.search(pattern, v["name"], re.IGNORECASE)
            }
        )
    elif broad and k in a.frame.topics and a.signals[k]["group"] != "branch":
        members = a.frame.topics[k]["symbols"]
        near = []
        for c, t in a.frame.topics.items():
            others = t["symbols"]
            n = len(others & members)
            if c == k or n < 8 or a.signals[c]["group"] == "branch":
                continue
            ratio = n / (len(others) + len(members) - n)
            if ratio >= 0.25 and n >= min(len(others), len(members)) * 0.5:
                near.append((-round(100 * ratio, 1), -n, c))
        codes = [
            c
            for _, _, c in sorted(near)[:5]
            if a.signals[c]["scope"] in ("concept", "industry")
        ]
        titles.update({c: a.signals[c]["name"] for c in codes[:3]})
    words = tuple(
        sorted(
            {term for title in titles.values() for term in reasons.tokens(title)}
            | set(FAMILY_WORDS.get(root, [])),
            key=lambda w: (-len(w), w),
        )
    )
    return root, titles, compile_words(words).search


def leaders(b, k, rows, records, main, *, broad=True, freeze=None, pioneer_only=False):
    a = b.selected
    f = a.frame
    w = f.window
    if not w:
        return []
    _, _, match = comparison(a, k, broad)
    linked = reasons.history_by_code(records, match)
    raw = {r["id"]: r for r in rows if not r.get("outside")}
    sealed = defaultdict(list)
    for d, events, _ in records:
        for x in events or {}:
            sealed[x].append({"date": d})

    def item(x):
        return raw.get(x) or members.basic(f, x)

    def gain(x):
        return number(w.change(x, 20), 5)

    def order(x):
        return -gain(x), x

    def eligible(x, n):
        if item(x)["check"] or (gain(x) or 0) <= 0:
            return False
        return f.prices[x] >= round(np.mean(w.column(x, n)[:, CLOSE]), 4)

    def first(codes, hits):
        return min(
            (x for x in codes if len(hits.get(x, [])) >= 2 and eligible(x, 10)),
            key=lambda x: (hits[x][1]["date"], hits[x][0]["date"], *order(x)),
            default=None,
        )

    early = first(linked, linked)
    pioneer = early or first(raw, sealed)
    if pioneer_only:
        source = (linked if early else sealed).get(pioneer, [])
        return (pioneer, bool(early), source[1]["date"] if source else None)
    top = min((x for x in linked if gain(x) is not None), key=order, default=None)
    active = min(
        (
            x
            for x in linked
            if len(linked[x]) >= 2 and eligible(x, 10) and eligible(x, 5)
        ),
        key=order,
        default=None,
    )
    benchmark = None
    if len(w.days) == 21:
        start = w.days[0]
        bar = next(
            (day.bars.get(k, {}) for day in b.history if day.date == start), None
        )
        if bar is not None:
            base = bar.get("close")
        else:
            anchor = (
                b.history[0].frame.calendar[-2]
                if len(b.history[0].frame.calendar) >= 2
                else ""
            )
            warm = prices_by_day([anchor]).get(anchor, {}).get(k, {}) if anchor else {}
            base = (
                warm.get("close")
                if anchor == start
                else chart_before(k, anchor, warm).get(start)
            )
        benchmark = pct(a.bars.get(k, {}).get("close"), base)
    trend = min(
        (
            x
            for x in raw
            if benchmark is not None
            and eligible(x, 5)
            and eligible(x, 10)
            and gain(x) > benchmark
        ),
        key=order,
        default=None,
    )
    if freeze is not None:
        freeze.update(
            member_top=sorted((x for x in raw if gain(x) is not None), key=order)[:5],
            trend=trend,
            member_early=first(raw, sealed),
            early=early,
            direct_top=sorted((x for x in linked if gain(x) is not None), key=order)[
                :5
            ],
            active=active,
            repeat=[x for x in linked if len(linked[x]) >= 2 and eligible(x, 10)],
            relay=[
                x
                for x in linked
                if linked[x][-1]["date"] == a.date
                and (linked[x][-1]["h"] or 0) >= 2
                and not item(x)["check"]
                and not w.action_since_gap(x)
            ],
        )
    chosen = [
        ("题材先行" if early else "成员先行", pioneer, linked if early else sealed),
        (
            "理由股领涨" if top else "成员领涨",
            top
            or min((x for x in raw if gain(x) is not None), key=order, default=None),
            linked,
        ),
        ("板块趋势", trend, sealed),
        ("主板中军", main[1], sealed),
        ("链内趋势", active, linked),
    ]
    out = []
    for label, x, events in chosen:
        r = item(x) if x else None
        proof = events.get(x, [])
        out.append(
            {
                "label": label,
                "item": {
                    "id": x,
                    "name": r["name"],
                    "venue": r["venue"],
                    "p": r["p"],
                    "ret20": gain(x),
                    "outside": x not in raw,
                    "check": r["check"],
                    "count": len(proof),
                    "second": proof[1]["date"] if len(proof) >= 2 else None,
                }
                if r
                else None,
            }
        )
    return out


def evidence_window(b):
    if getattr(b, "evidence", None) is not None:
        return b.evidence
    day = b.selected
    early = reasons.warmup(b.history, positives=True) if 0 < len(b.history) < 20 else {}
    if not b.history and not day.frame.closed and b.prior:
        early = reasons.archive(b.prior.calendar[-19:], positives=True)
    records = list(reasons.reasons_for(day, b.previous, early))
    # Intraday pools may prove a seal but cannot be used as a closing narrative.
    if not day.frame.closed:
        records = records[:-1]
    counts = Counter(x for _, g, _ in records if g for x in g)
    tracked = reasons.trending(day, records)
    result = records, counts, tracked
    if hasattr(b, "evidence"):
        b.evidence = result
    return result


def _evidence(b, s):
    records, counts, tracked = evidence_window(b)
    hits = reasons.history_by_code(records, reasons.matches(s["name"]))
    return records, hits, counts, tracked


def _roster(b, k):
    """Shared by the full ladder and the links drawn on the original observation list."""
    a = b.selected
    s, w = a.signals[k], a.frame.window
    roster, main = members.roster(a, k, b.previous)
    records, hits, counts, tracked = _evidence(b, s)
    inside = {r["id"] for r in roster}
    for x in sorted(hits.keys() - inside, key=lambda x: (-len(hits[x]), x)):
        r = members.metrics(a, x, b.previous[-1] if b.previous else None)
        r.update(role="理由先行" if x in tracked else "原文提及", tags=["名册外"])
        roster.append(r)
    for row in roster:
        x = row["id"]
        stock = a.stocks.get(x)
        row.update(
            outside=x not in inside,
            # A raw seal is a stock fact. The rotation count excludes ST and
            # names outside this roster, and may be unknown for a partial pool.
            inLimitCount=(x in inside and x in a.good) if s["h"] is not None else None,
            hitDays=counts[x],
            direct=hits.get(x, []),
            trend=x in tracked,
            ret20=number(w.change(x, 20)) if w else None,
            days=[number(d.frame.changes.get(x), 3) for d in b.sequence[-7:]],
        )
        if stock and k in [stock["key"], *stock["also"]]:
            row.update(
                focus=True, change=stock["change"], also=[stock["key"], *stock["also"]]
            )
            if k == stock["key"]:
                row["role"] = stock["role"]
        elif x in a.held and a.held[x]["key"] == k:
            row.update(focus=True, change="分歧观察", role=a.held[x]["role"])
    return roster, main, records


def links(b, code=None):
    """No private list access. Match instrument ids to the user's chosen list in the client."""
    a = b.selected
    meta = desk.stamp(b)
    view = {
        k: meta[k] for k in ("date", "slot", "known", "issue", "available", "source")
    }
    view["topics"] = []
    if not a or a.issue:
        return view
    # Include the explicitly inspected topic even if it has left the rolling list.
    for k in dict.fromkeys([*a.active, *a.watch, code]):
        if not k or k not in a.signals:
            continue
        s = a.signals[k]
        roster, _, _ = _roster(b, k)
        view["topics"].append(
            {
                "code": k,
                "name": s["name"],
                "stage": s["stage"],
                "seat": s.get("phase")
                or (
                    "核心" if k in a.active else "观察" if k in a.watch else "指定对照"
                ),
                "p": s["p"],
                "complete": s["total"] is not None
                and bool(a.frame.topics.get(k, {}).get("complete")),
                "members": {
                    r["id"]: {
                        "role": r["role"],
                        "outside": r["outside"],
                        "focus": bool(r.get("focus")),
                        "check": r.get("check", ""),
                    }
                    for r in roster
                },
            }
        )
    return view


def _sampled_ids(connection, day, slot):
    """Read identities only. The manual session remains the authority for membership and provenance."""
    from app.services import core_observation_manual as manual

    versions = getattr(manual, "SAMPLE_VERSIONS", (manual.SAMPLE_VERSION,))
    stop = {"noon": "11:30", "close": "15:00"}.get(slot, f"{slot[:2]}:{slot[2:]}")
    minute = datetime.fromisoformat(f"{day}T{stop}:00").replace(tzinfo=CHINA)
    until_ms = int(minute.timestamp() * 1000) + 60_000
    # Only include completed manual samples available by the end of the chosen minute.
    # Do not open the full session, enumerate other dates or read raw quotes.
    placeholders = ",".join("?" for _ in versions)
    rows = connection.execute(
        f"""SELECT DISTINCT s.instrument_id
            FROM core_observation_sample_batch b JOIN core_observation_sample s USING(batch_id)
            WHERE b.trade_date=? AND b.slot_key<=? AND b.completed_at_ms<?
              AND b.status IN ('succeeded','partial') AND b.sampling_version IN ({placeholders})
              AND s.observed_at_ms<? AND coalesce(s.received_at_ms,s.observed_at_ms)<?""",
        (day, stop, until_ms, *versions, until_ms, until_ms),
    )
    return [row[0] for row in rows]


HAND_FIELDS = (
    "id", "p", "close", "amount", "check", "venue", "hit", "height", "time",
    "volume", "multiple", "relay", "lowVolume", "double", "heavy",
)


def hand_symbols(day, slot, include_archive):
    """Read private membership on every request, never in a worker projection."""
    from app.services.core_observation_manual import pool

    with connect() as connection:
        current = pool(connection)
        symbols = dict.fromkeys(item["instrument_id"] for item in current["items"])
        if include_archive:
            symbols.update(dict.fromkeys(_sampled_ids(connection, day, slot)))
    return current["revision"], symbols


def hand_quote(day, symbol, prior):
    # An incomplete board/limit-up list suspends machine labels, not a verified stock quote.
    row = members.metrics(day, symbol, prior)
    if row["close"] is None:
        row.update(hit=None, time=None, height=None)
    return {k: row[k] for k in HAND_FIELDS}


def hand(b, code=None, *, include_archive=False):
    """Price the current pool and optionally the dated samples. Neither changes the other's membership."""
    a = b.selected
    revision, symbols = hand_symbols(b.date, b.slot, include_archive and a is not None)
    # The list and its revision are captured together, with no SQLite lock during market reads.
    result = {**links(b, code), "poolRevision": revision, "quotes": {}}
    if a:
        prior = b.previous[-1] if b.previous else None
        result["quotes"] = {x: hand_quote(a, x, prior) for x in symbols}
    return result


def detail(b, k):
    a = b.selected
    if not a or k not in a.signals:
        return dict(**desk.stamp(b), code=k, signal=None)
    s = a.signals[k]
    t = a.frame.topics.get(k, {}) if s["total"] is not None else {}
    roster, main, records = _roster(b, k)
    order = {x: i for i, x in enumerate([*a.stocks, *a.held])}
    roster.sort(key=lambda r: (r["outside"], order.get(r["id"], 1000)))
    hist = [
        {
            "day": d.date,
            "point": desk.point(d, k),
            "market": d.market["breadth"],
            "index": d.market["indices"][0],
            "warning": d.issue,
        }
        for d in b.sequence
    ]
    return dict(
        **desk.stamp(b),
        code=k,
        signal=s,
        anchors=cycle.anchors(a, k) if a.frame.closed else [],
        decision=cycle.decision(s) if a.frame.closed else None,
        history=hist,
        rows=roster,
        leaders=leaders(b, k, roster, records, main),
        name=t.get("name"),
        memberDate=t.get("membership_date"),
        historical=t.get("historical_membership"),
        projected=bool(t.get("projected")),
        outsideListings=len(t.get("outside", [])),
        complete=t.get("complete") and s["total"] is not None,
        verified=reasons.complete_days(records),
        reasonStart=records[0][0] if records else None,
        family=family(s["name"]),
    )


def chain(b, k, broad):
    a = b.selected
    if not a or k not in a.signals:
        return {"date": b.date, "slot": b.slot, "code": k, "rows": [], "topics": []}
    f = a.frame
    name = a.signals[k]["name"]
    root, titles, test = comparison(a, k, broad)
    direct = reasons.matches(name)
    records = list(
        reasons.reasons_for(a, b.previous, reasons.warmup(b.history, positives=True))
    )
    if not f.closed:
        records = records[:-1]
    observed = reasons.trending(a, records)
    hits = reasons.history_by_code(records, test)
    counts = Counter(x for _, g, _ in records if g for x in g)
    member = defaultdict(list)
    for c in titles:
        t = f.topics.get(c, {})
        if t.get("complete") and a.signals.get(c, {}).get("total") is not None:
            for x in t["symbols"]:
                member[x].append(c)
    raw = (
        f.topics.get(k, {}).get("symbols", ())
        if a.signals[k]["total"] is not None
        else ()
    )
    rows = []
    for x in sorted(member.keys() | hits.keys()):
        w = f.window
        values = [number(w.change(x, n), 4) if w else None for n in (5, 10, 20)]
        ma, draw = None, None
        if w and w.continuous(x, 5):
            ma = number(np.mean(w.column(x, 5)[:, CLOSE]), 4)
        if w and w.continuous(x, 10):
            draw = number(
                (f.prices[x] / float(np.max(w.column(x, 10)[:, CLOSE])) - 1) * 100
            )
        r = members.basic(f, x)
        evidence = hits.get(x, [])
        rows.append(
            {
                "id": x,
                "name": r["name"],
                "venue": r["venue"],
                "p": r["p"],
                "close": r["close"],
                "height": r["height"],
                "hit": r["hit"],
                "amount": r["amount"],
                "time": r["time"],
                "check": r["check"],
                "ma": ma,
                "draw": draw,
                "themes": member.get(x, []),
                "reasons": evidence,
                "hitDays": counts[x],
                "trend": x in observed,
                "outside": x not in raw,
                "mentions": sum(bool(direct(z["why"])) for z in evidence),
                "ret5": values[0],
                "ret10": values[1],
                "ret20": values[2],
            }
        )
    return {
        "date": b.date,
        "slot": b.slot,
        "code": k,
        "topics": titles,
        "rows": rows,
        "name": root or name,
        "verified": reasons.complete_days(records),
    }


# Frozen collection formats. The original pilot also sampled once a minute.
_SAMPLE_INTERVALS = {
    "core-observation-sampling-pilot-v1": 1,
    "core-observation-manual-5m-v1": 5,
    "core-observation-manual-1m-v1": 1,
}


def quantity(value, *, shares=False):
    """Return native shares or yuan. Never derive a missing figure from price."""
    if type(value) not in (int, float) or not 0 <= value <= 2**53 - 1:
        return None
    if shares:
        return int(value) if int(value) == value else None
    return value


def minute(a, x, *, through=None, with_basis=False):
    ceiling = int((through or source.local_time(a.frame.available)).timestamp() * 1000)
    with connect() as db:
        entries = db.execute(
            """SELECT b.slot_key,b.completed_at_ms,s.quote_json,s.state_json,b.sampling_version,
                s.source_time_ms,s.received_at_ms,s.quote_time_ms FROM core_observation_sample_batch b
            JOIN core_observation_sample s ON b.batch_id=s.batch_id
            WHERE b.trade_date=? AND s.instrument_id=? AND b.status IN ('succeeded','partial')
            AND s.quote_json IS NOT NULL AND b.completed_at_ms<=? ORDER BY b.slot_key LIMIT 241""",
            (a.date, x, ceiling),
        ).fetchall()

    def stamp(ms):
        if type(ms) is not int or ms <= 0 or ms > ceiling:
            return None
        t = datetime.fromtimestamp(ms / 1000, CHINA)
        return t.strftime("%H:%M:%S") if t.date().isoformat() == a.date else None

    # A fixed intraday capture can finish after the next minute begins.
    # Its completion time alone must not reveal a later sampling slot.
    label = getattr(a.frame, "slot", None)
    limit = (
        None
        if through is not None or label in (None, "close")
        else ("11:30" if label == "noon" else label[:2] + ":" + label[2:])
    )
    points = {}
    for slot, at, raw, validation, version, src_ms, received_ms, quote_ms in entries:
        try:
            if limit and slot > limit:
                continue
            t = json.loads(raw)
            state = json.loads(validation)
            received = stamp(received_ms)
            step = _SAMPLE_INTERVALS[version]
            # Preserve the worker's rejection of stale, reordered and duplicate
            # quotes even when the upstream provider called the payload valid.
            if (
                state.get("valid") is not True
                or t.get("valid") is not True
                or state["version"] != version
                or state["trade_date"] != a.date
                or state["slot_key"] != slot
                or state["instrument_id"] != x
                or not state["source_id"]
                or state["source_id"] != t["source_id"]
                or any(
                    t.get(k) != v or state.get(k) != v
                    for k, v in (
                        ("source_time_ms", src_ms),
                        ("received_at_ms", received_ms),
                        ("quote_time_ms", quote_ms),
                    )
                )
                or not stamp(src_ms)
                or src_ms > at
                or (quote_ms is not None and (not stamp(quote_ms) or quote_ms > at))
                or t["instrument_id"] != x
                or t["trade_date"] != a.date
                or t["price_basis"] != "none"
                or type(t["latest_price"]) not in (float, int)
                or not math.isfinite(t["latest_price"])
                or not t["latest_price"] > 0
                or type(t["change_pct"]) not in (float, int)
                or not math.isfinite(t["change_pct"])
                or not received
                or stamp(at) is None
                or received_ms > at
            ):
                continue
            h, m = map(int, slot.split(":"))
            at_minute = 60 * h + m
            if not (
                m in range(60)
                and m % step == 0
                and slot == f"{h:02d}:{m:02d}"
                and (570 <= at_minute < 690 or 780 <= at_minute < 900)
            ):
                continue
            points[slot] = (
                None
                if slot in points
                else {
                    "slot": slot,
                    "price": t["latest_price"],
                    **({"base": t.get("previous_close")} if with_basis else {}),
                    "step": step,
                    "continuous": state.get("continuity") == "continuous_batch_samples",
                    # Batch quotes are cumulative, unlike the chart's OHLCV bars.
                    "totalVolume": quantity(t.get("volume"), shares=True),
                    "totalAmount": quantity(t.get("turnover")),
                    "_series": (
                        t["source_id"],
                        version,
                        state.get("config_revision"),
                        state.get("plan_signature"),
                        t.get("previous_close"),
                    ),
                    "_stamp": src_ms,
                    "p": number(t["change_pct"], 4),
                    "quote": stamp(t.get("quote_time_ms")),
                    "received": received,
                    "source": stamp(t.get("source_time_ms")),
                }
            )
        except ERRORS:
            continue
    result = []
    last_series = last_stamp = None
    for q in points.values():
        if not q:
            last_series = None
            continue
        series, at = q.pop("_series"), q.pop("_stamp")
        q["continuous"] = q["continuous"] and last_series == series and last_stamp < at
        result.append(q)
        last_series, last_stamp = series, at
    return result


def stock(b, x):
    a = b.selected
    if not a:
        return dict(**desk.stamp(b), id=x, row=None)
    f, w = a.frame, a.frame.window
    trace = []
    if w and x in w.pos:
        j = w.pos[x]
        trace = [
            {"day": d, "close": number(g[j, CLOSE], 4), "gap": bool(w.blocked[i, j])}
            for i, (d, g) in enumerate(zip(w.days, w.rows))
        ]
    elif not f.closed:
        prior = b.prior.window if b.prior else None
        if prior and x in prior.pos and f.calendar[-2:-1] == (b.prior.day,):
            j = prior.pos[x]
            trace = [
                {
                    "day": d,
                    "close": number(g[j, CLOSE], 4),
                    "gap": bool(prior.blocked[i, j]),
                }
                for i, (d, g) in enumerate(zip(prior.days, prior.rows))
            ][-20:]
        aligned = (
            x in f.previous
            and trace
            and trace[-1]["close"]
            and abs(f.previous[x] - trace[-1]["close"]) < 1e-6
        )
        trace.append(
            {
                "day": a.date,
                "close": f.prices.get(x),
                "gap": not aligned or x not in f.changes,
            }
        )
    events = []
    for day in b.sequence:
        row = (
            day.stocks.get(x)
            or day.held.get(x)
            or next((s for s in day.out if s["id"] == x), None)
        )
        if row:
            events.append(
                dict(
                    day=day.date,
                    topic=day.signals.get(row["key"], {}).get("name", row["key"]),
                    **row,
                )
            )
    return dict(
        **desk.stamp(b),
        id=x,
        row=members.metrics(a, x, b.previous[-1] if b.previous else None),
        positions=events,
        trace=trace,
        minute=minute(a, x),
        sealed=[
            dict(day=d.date, **reasons.daily(d)[x]) for d in b.sequence if x in d.good
        ],
    )


def symbols(b, q):
    """Search the trade-date universe. Overlay selection never changes topic scope."""
    needle = q.strip().casefold()
    day = b.selected
    if not day or not needle:
        return {"query": q, "rows": [], "total": 0}
    f = day.frame

    def order(x):
        name = (f.names.get(x) or "").casefold()
        code, exchange = x.lower().split(".")
        parts = (name, code, x.lower(), exchange + code)
        if needle in parts:
            return 0
        if any(p.startswith(needle) for p in parts):
            return 1
        if any(needle in p for p in parts):
            return 2
        return None

    found = sorted(
        (priority, x)
        for x in f.venues
        if STOCK_CODE.fullmatch(x) and (priority := order(x)) is not None
    )
    return {
        "query": q,
        "total": len(found),
        "rows": [
            {
                "id": x,
                "name": f.names.get(x) or x,
                "venue": f.venues[x],
                "p": number(f.changes.get(x), 3),
            }
            for _, x in found[:24]
        ],
    }
