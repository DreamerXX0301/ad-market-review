"""One rotation matrix for the selected scope, period and observation clock."""

import json
import math
from functools import lru_cache
from hashlib import sha256
from statistics import median

from app.analytics.market_storage import safe_object
from app.core import published_dir

from .prices import number, pct
from .sources import ERRORS, _day, _stamp, load_capture, prices_by_day, source

SCOPES = ("industry", "concept", "branch", "parent")
METRICS = ("gain", "limits", "warm", "share", "flow")
PERIODS = (1, 3, 5, 10, 20)


@lru_cache(768)
def _chart(path, stamp, digest, code, date, prior_date, closing, previous):
    if path.stat().st_size > 4 * 1024 * 1024:
        return {}
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != digest or _stamp(path) != stamp:
        return {}
    doc = json.loads(raw)
    if (
        doc.get("topic_code") != code
        or doc.get("as_of") != date
        or doc.get("source") != "fuyao"
    ):
        return {}
    prices = {}
    for r in doc["bars"]:
        d, v = r.get("date"), r.get("close")
        if not _day(d) or d in prices or d > date or r.get("price_basis") != "none":
            return {}
        if v and math.isfinite(v) and v > 0:
            prices[d] = v
    if prices.get(date) != closing or prices.get(prior_date) != previous:
        return {}
    return {d: prices[d] for d in sorted(prices)[-300:]}


def chart_before(code, date, bar, *, inputs=None):
    if not bar.get("full_chart_artifact"):
        return {}
    try:
        path = safe_object(
            published_dir() / "market-supplement", bar["full_chart_artifact"]
        )
        stamp = _stamp(path)
        if inputs is not None:
            inputs.record({path: stamp})
        return _chart(
            path,
            stamp,
            bar["full_chart_sha256"],
            code,
            date,
            bar["previous_date"],
            bar["close"],
            bar["previous_close"],
        )
    except ERRORS:
        if inputs is not None:
            inputs.complete = False
        return {}


def market_bars(sequence, span, scope):
    return next(bar_steps(sequence, span, scope))


def bar_steps(sequence, span, scope, *, inputs=None):
    """The idle worker can pause between groups of pinned chart files."""
    if not sequence:
        yield {}
        return
    bars = {a.date: a.bars for a in sequence}
    if span > 1:
        # Resolve the actual trading day, including a warm-up before the first
        # membership snapshot. No membership is inferred from an index file.
        need = {
            a.frame.calendar[-span - 1]
            for a in sequence
            if len(a.frame.calendar) > span
        }
        earlier = sequence[0].frame.calendar[-2:-1]
        extra = sorted((need | set(earlier)) - bars.keys())
        if inputs is not None:
            inputs.extra_dates = tuple(extra)
            bars.update(prices_by_day(extra, inputs=inputs))
        else:
            bars.update(prices_by_day(extra))
        # Day records start at the first release. Older reference closes are
        # allowed only on the same instrument's signed chart pinned there.
        missing = sorted(d for d in need if d < min(bars))
        if missing:
            anchor = min(bars)
            count = 0
            for k, s in sequence[0].signals.items():
                if s["scope"] != scope:
                    continue
                count += 1
                if inputs is not None and count % 32 == 0:
                    yield None
                bar = bars[anchor].get(k, {})
                prices = (chart_before(k, anchor, bar) if inputs is None
                          else chart_before(k, anchor, bar, inputs=inputs))
                for d in missing:
                    if d in prices:
                        bars.setdefault(d, {})[k] = {"close": prices[d]}
    yield bars


def same_time_samples(book, metric, span):
    """Only the last column can be live. Require the same clock on each actual prior session."""
    day = book.selected
    if not day or day.frame.closed or metric not in ("warm", "flow", "share"):
        return None
    calendar = day.frame.calendar
    past = {q.date: q.frame for q in book.previous}
    before = min(book.known, source.local_time(day.frame.available))
    days = {}
    for offset in sorted({1, 2, 3, 4, 5, span}):
        if len(calendar) < offset + 2:
            continue
        stamp = calendar[-1 - offset]
        prior = past.get(calendar[-2 - offset])
        if prior is None:
            continue
        try:
            f = load_capture(stamp, book.slot, prior, before)
        except ERRORS:
            continue
        if not f or not f.coverage:
            continue
        total = sum(f.amounts.values())
        if not total:
            continue
        samples = {}
        for code, topic in f.topics.items():
            if not topic.get("complete"):
                continue
            bar = f.sectors.get(code, {})
            if bar.get("name") != topic["name"] or bar.get("kind") != topic["kind"]:
                continue
            covered = topic["symbols"] & f.amounts.keys()
            if covered:
                samples[code] = {
                    "amountN": len(covered),
                    "share": round(
                        sum(f.amounts[x] for x in sorted(covered)) * 100 / total, 4
                    ),
                }
        days[offset] = samples
    return days


def observation(signal, day, previous, bars, span, metric, live=None):
    code = signal["code"]
    share = signal["share"]
    base, prior = None, None
    if metric in ("share", "warm", "flow"):
        samples = (
            [live.get(i, {}).get(code, {}) for i in range(1, 6)]
            if live is not None
            else [a.signals.get(code, {}) for a in previous[-5:]]
        )
        if len(samples) == 5 and all(
            r.get("share") and (r.get("amountN") or 0) >= 8 for r in samples
        ):
            base = median([r["share"] for r in samples])
        if live is not None:
            prior = live.get(span, {}).get(code, {}).get("share")
        elif len(previous) >= span:
            prior = previous[-span].signals.get(code, {}).get("share")
    if metric == "gain":
        if span == 1:
            v = signal["p"]
        elif len(day.frame.calendar) > span:
            start = bars.get(day.frame.calendar[-span - 1], {}).get(code, {})
            v = pct(day.bars.get(code, {}).get("close"), start.get("close"))
        else:
            v = None
    elif metric == "limits":
        v = signal["h"]
    elif metric == "share":
        v = share
    elif metric == "flow":
        v = (
            number(share - prior, 4)
            if share is not None and prior is not None
            else None
        )
    else:
        v = (
            share / base
            if share and base and (signal.get("amountN") or 0) >= 8
            else None
        )
    return v, base, prior


def rank_day(day, previous, bars, scope, metric, span, live=None):
    rows = []
    known = total = 0
    for s in day.signals.values():
        if s["scope"] != scope:
            continue
        total += 1
        v, base, prior = observation(s, day, previous, bars, span, metric, live)
        if v is None:
            continue
        known += 1
        if v > (1 if metric == "warm" else 0):
            rows.append((v, s, base, prior))
    rows.sort(
        key=lambda a: (
            -a[0],
            -(a[1]["breadth"] or 0) if metric == "limits" else 0,
            a[1]["code"],
        )
    )
    return {
        "date": day.date,
        "slot": day.frame.slot,
        "known": known,
        "total": total,
        "rows": [
            {
                "code": s["code"],
                "name": s["name"],
                "stage": s["stage"],
                "phase": s.get("phase", ""),
                "team": s.get("team", False),
                "judgment": s.get("judgment", ""),
                "value": number(v, 8),
                "p": number(s["p"], 5),
                "u": s["u"],
                "n": s["n"],
                "h": s["h"],
                "share": s["share"],
                "base": base,
                "prior": prior,
                "full": s["full"],
                "wide": s["wide"],
            }
            for v, s, base, prior in rows[:10]
        ],
    }


def matrix(b, scope, metric, span, *, bars=None):
    if scope not in SCOPES or metric not in METRICS or span not in PERIODS:
        raise ValueError("轮动参数无效")
    sequence = b.sequence if b.selected else []
    if bars is None:
        bars = market_bars(sequence, span, scope) if metric == "gain" else {}
    samples = same_time_samples(b, metric, span)
    rows = [
        rank_day(
            day,
            sequence[:i],
            bars,
            scope,
            metric,
            span,
            samples if not day.frame.closed else None,
        )
        for i, day in enumerate(sequence)
    ]
    return {
        "date": b.date,
        "slot": b.slot,
        "scope": scope,
        "metric": metric,
        "span": span,
        "days": rows,
    }
