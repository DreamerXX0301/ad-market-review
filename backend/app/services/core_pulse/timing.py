"""Keep published first seals, provider timestamps and first observations distinct."""

from __future__ import annotations

import math
import re
from collections import Counter

from .sources import ERRORS, load_supplement, source


def _valid(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"\d\d:[0-5]\d(?::[0-5]\d)?", value
    ):
        return None
    full = value if len(value) == 8 else value + ":00"
    if ("09:25:00" <= full <= "11:30:00") or ("13:00:00" <= full <= "15:00:00"):
        return value
    return None


def _same(a, b):
    return a == b or (min(len(a), len(b)) == 5 and a[:5] == b[:5])


def _published(book):
    """Optional cross-check after publication. Never used by selection or ranking."""
    d = book.date
    try:
        r = (
            load_supplement(dates=(d,), fields=("public_pools",))
            .get("public_pools", {})
            .get(d)
        )
        if not r or r.get("date") != d or r.get("source") != "eastmoney-public":
            return {}
        seen = source.local_time(r["fetched_at"])
        rows = r["items"]
        if (
            r.get("complete") is not True
            or not isinstance(rows, list)
            or not (len(rows) == r["declared_total"] == r["verified_rows"])
            or r.get("quarantine")
            or not source.closing(d) <= seen <= book.known
            or seen.date().isoformat() != d
        ):
            return {}
        counts = Counter(item["instrument_id"] for item in rows)
        result = {}
        f = book.selected.frame
        for row in rows:
            x = row["instrument_id"]
            if x not in f.up or counts[x] != 1:
                continue
            price = row.get("close")
            if (
                row.get("date") != d
                or row.get("source") != r["source"]
                or row.get("thscode", x) != x
                or type(price) not in (int, float)
                or price <= 0
                or not math.isclose(price, f.prices.get(x) or 0, abs_tol=0.0001)
            ):
                continue
            first, last = (
                _valid(row.get("first_limit_time")),
                _valid(row.get("last_limit_time")),
            )
            if (
                not first
                or len(first) != 8
                or not last
                or len(last) != 8
                or first > last
            ):
                continue
            result[x] = first, last, seen.isoformat()
        return result
    except ERRORS:
        return {}


def seals(book):
    """Reported clocks are never promoted to a first seal, even with zero breaks."""
    f = book.selected.frame
    observations = {}
    # An earlier positive observation can survive a later reopening. Missing
    # observations and a lunch break are not negative evidence.
    limit = source.local_time(f.available)
    for day in book.live:
        if not day or day.date != f.day or not day.frame.up_exact:
            continue
        current = day.frame
        if source.local_time(current.available) > limit:
            continue
        for x in current.up:
            if x in current.changes:
                observations.setdefault(x, current.observed[11:19])
    extra = _published(book) if f.closed and book.slot == "close" and f.up_exact else {}
    result = {}
    ceiling = source.local_time(f.observed).strftime("%H:%M:%S")
    for x in f.up.keys() | observations.keys():
        row = f.up.get(x, {})

        def clock(key, row=row):
            when = _valid(row.get(key))
            return when if when and when <= ceiling else None

        first, last, reported = (
            clock(k) for k in ("first_limit_time", "last_limit_time", "limit_up_time")
        )
        origin, seen = ("收盘原件" if f.closed else "档位原件"), f.available
        clash = False
        if first and last and first > last and not _same(first, last):
            clash = True
        if x in extra:
            a, b, stamp = extra[x]
            if (first and not _same(a, first)) or (last and not _same(b, last)):
                clash = True
            else:
                first, last, origin, seen = a, b, "东方财富盘后补充", stamp
        if clash:
            first = last = None
        result[x] = {
            "first": first,
            "last": last,
            "reported": reported,
            "observed": observations.get(x),
            "origin": origin if first else None,
            "available": seen if first else None,
            "conflict": clash,
        }
    return result


def order(ids, times):
    """Use the same evidence for everyone. Unresolved ties remain ties."""
    group = list(dict.fromkeys(ids))

    def valid(field):
        return [
            (x, times[x][field]) for x in group if x in times and times[x].get(field)
        ]

    fields = ("first", "reported", "observed")
    key = next((k for k in fields if group and len(valid(k)) == len(group)), None)
    if not key:
        key = next((k for k in fields if valid(k)), "first")
    rows = valid(key)
    if not rows:
        return {
            "by": None,
            "time": None,
            "ids": [],
            "verified": 0,
            "total": len(group),
            "source": None,
            "available": None,
        }
    precision = min(len(t) for _, t in rows)
    first = min(t[:precision] for _, t in rows)
    tied = [x for x, t in rows if t[:precision] == first]
    return {
        "by": key,
        "time": first,
        "ids": tied,
        "verified": len(rows),
        "total": len(group),
        "source": "、".join(
            sorted({times[x]["origin"] for x, _ in rows if times[x].get("origin")})
        )
        if key == "first"
        else None,
        "available": max(
            (times[x]["available"] for x, _ in rows if times[x].get("available")),
            default=None,
        )
        if key == "first"
        else None,
    }
