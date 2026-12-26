"""Sealed reasons are independent evidence. A match never changes historical membership."""

from __future__ import annotations

from collections import Counter, defaultdict
from functools import lru_cache

import numpy as np

from .prices import CLOSE
from .sources import ERRORS, STOCK_CODE, load_supplement, source, st
from .taxonomy import compile_words, tokens

ARCHIVE_FIELDS = ("annual_pools", "annual_down_pools")


def seal(x, row):
    return {
        "n": row.get("name") or x,
        "h": row.get("continue_day_cnt"),
        "why": (row.get("limit_up_reason") or "").strip(),
        "tm": row.get("limit_up_time"),
        "breaks": row.get("open_times"),
    }


@lru_cache(48)
def daily(day):
    return {x: seal(x, day.frame.up[x]) for x in sorted(day.good)}


def _positive_subset(row, items):
    """Trust only identified rows from a fully paged pool with an explicit quarantine.

    No missing-code inference and no market totals may be derived from this subset.
    """
    if (
        row.get("pool_kind") != "limitup"
        or not items
        or row.get("pagination_complete") is not True
        or row.get("ambiguous_code_rows") != 0
        or not row.get("validation_context_id")
        or not row.get("rejected_codes")
    ):
        return False
    rejected = set(row["rejected_codes"])
    codes = {z["ticker"] for z in items}
    return (
        len(codes) == len(items)
        and codes.isdisjoint(rejected)
        and len(codes | rejected) == row.get("declared_total")
        and codes | rejected == set(row.get("raw_codes", ()))
        and rejected == {z["code"] for z in row.get("quarantine", ()) if z.get("reason")}
        and all(
            z["ticker"] == z["instrument_id"][:6]
            and z.get("pool_kind") == "limitup"
            and z.get("name")
            and (z.get("last_price") or 0) > 0
            for z in items
        )
    )


def complete_days(records):
    return sum(group is not None and market.get("limits") is not None for _, group, market in records)


def archive(days, *, positives=False):
    if not days:
        return {}
    try:
        doc = load_supplement(dates=tuple(days), fields=ARCHIVE_FIELDS)
    except ERRORS:
        return {}
    return archive_rows(days, doc, positives=positives)


def archive_rows(days, doc, *, positives=False):
    """Apply identical publication and coverage rules to a verified slice."""
    out = {}
    for d in days:
        for field, kind in [("annual_pools", "limitup"), ("annual_down_pools", "limitdown")]:
            row = doc.get(field, {}).get(d) or {}
            try:
                items = row.get("items", [])
                complete = row.get("complete") is True and len(items) == row.get("declared_total")
                if (
                    row.get("date") != d
                    or row.get("pool_kind") != kind
                    or len(items) != row.get("verified_rows")
                    or not (
                        complete or positives and not row.get("complete") and _positive_subset(row, items)
                    )
                    or len({z["instrument_id"] for z in items}) != len(items)
                    or any(z["date"] != d or not STOCK_CODE.fullmatch(z["instrument_id"]) for z in items)
                ):
                    continue
                stamp = source.local_time(row["fetched_at"])
                data = {
                    z["instrument_id"]: seal(z["instrument_id"], z)
                    for z in items
                    if kind == "limitup" and not z.get("is_st") and not st(z.get("name") or "")
                }
                out[d, kind] = (stamp, len(items) if complete else None, data)
            except ERRORS:
                continue
    return out


def reasons_for(day, past, early, count=20):
    """A dated close takes precedence. Only the warm-up before the first close uses the archive."""
    by_day = {a.date: a for a in (*past, day)}
    cut = source.local_time(day.frame.available)
    for d in day.frame.calendar[-count:]:
        if d in by_day:
            a = by_day[d]
            yield d, daily(a) if a.frame.up_exact else None, a.market
            continue
        up = early.get((d, "limitup"))
        down = early.get((d, "limitdown"))
        known = up and up[0] <= cut
        yield (
            d,
            up[2] if known else None,
            {"limits": up[1] if known else None, "falls": down[1] if down and down[0] <= cut else None},
        )


def warmup_dates(history):
    return history[0].frame.calendar[-20:-1] if history else ()


def warmup(history, *, positives=False):
    return archive(warmup_dates(history), positives=positives)


def matches(name):
    return compile_words(tuple(tokens(name))).search


def trending(day, records):
    f = day.frame
    w = f.window
    if not w or len(w.rows) < 21 or f.banned is None:
        return set()
    hits = Counter(x for _, g, _ in records if g for x in g)
    result = set()
    for x, count in hits.items():
        if (
            count < 2
            or x in f.banned
            or not f.names.get(x)
            or st(f.names[x])
            or x not in f.changes
            or (w.change(x, 20) or 0) <= 0
        ):
            continue
        if f.prices[x] >= round(np.mean([r[w.pos[x], CLOSE] for r in w.rows[-5:]]), 4):
            result.add(x)
    return result


def history_by_code(records, search):
    direct = defaultdict(list)
    for date, group, _ in records:
        for x, event in (group or {}).items():
            if search(event["why"]):
                direct[x].append(dict(date=date, **event))
    return direct
