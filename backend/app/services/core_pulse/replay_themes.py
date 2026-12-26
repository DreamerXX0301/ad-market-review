"""Pair the board quotes and the non-ST seal list available in one replay frame.

Membership alone is not evidence of why a stock moved. Only same-frame
reasons may explicitly associate it with a theme. A previous frame is used
only for confirmed changes in the list, never to supply missing prices.
"""

from . import reasons, timing
from .prices import number
from .sources import SLOTS, _day, source


def _roster(day, code):
    topic = day.frame.topics.get(code)
    # rules._signals checks name, kind and completeness before setting total.
    if not topic or day.signals.get(code, {}).get("total") is None:
        return None
    date = topic.get("membership_date")
    return topic if _day(date) and date <= day.date else None


def _name(frame, symbol):
    return frame.names.get(symbol) or frame.up[symbol].get("name") or symbol


def _event(frame, symbol, ceiling):
    row = frame.up[symbol]
    height = row.get("continue_day_cnt")
    reason = row.get("limit_up_reason")

    def clock(field):
        value = timing._valid(row.get(field))
        return value if value and value <= ceiling else None

    first, last = clock("first_limit_time"), clock("last_limit_time")
    if first and last and first > last and not timing._same(first, last):
        first = None
    return {
        "id": symbol,
        "name": _name(frame, symbol),
        "height": height if type(height) is int and height > 0 else None,
        "p": number(frame.changes.get(symbol)),
        "time": clock("limit_up_time"),
        "first": first,
        "reason": reason.strip() if isinstance(reason, str) else "",
    }


def _comparable(previous, day):
    if not previous or previous.date != day.date or day.frame.slot == "1330":
        return False
    left, right = previous.frame, day.frame
    return (
        SLOTS.index(right.slot) == SLOTS.index(left.slot) + 1
        and left.up_exact and right.up_exact
        and left.coverage and right.coverage
        and source.local_time(left.observed) < source.local_time(right.observed)
        and source.local_time(left.available) <= source.local_time(right.available)
    )


def _previous_hits(previous, code, roster):
    if not previous or not roster or not roster.get("membership_sha256"):
        return None
    old = _roster(previous, code)
    if (
        not old
        or old.get("membership_sha256") != roster["membership_sha256"]
        or old["symbols"] != roster["symbols"]
        or old.get("kind") != roster.get("kind")
        or old.get("name") != roster.get("name")
        or previous.signals[code].get("h") is None
    ):
        return None
    return previous.good & old["symbols"]


def _directions(day, code, events):
    """Use unpaired quotes only when there are no matched directions at all."""
    if code:
        signal = day.signals.get(code)
        if signal:
            topic = _roster(day, code)
            hits = topic["symbols"] & events.keys() if topic else set()
            yield code, signal, topic, hits, number(signal["p"], 5)
        return
    quotes, matched = [], False
    for key, signal in day.signals.items():
        if signal["scope"] not in ("concept", "industry"):
            continue
        p = number(signal["p"], 5)
        if p is None:
            continue
        topic = _roster(day, key)
        hits = topic["symbols"] & events.keys() if topic else set()
        if hits:
            matched = True
            yield key, signal, topic, hits, p
        elif not matched:
            quotes.append((p, key, topic))

    if not matched:
        quotes.sort(key=lambda row: (-row[0], row[1]))
        for p, key, topic in quotes[:3]:
            yield key, day.signals[key], topic, set(), p


def _themes(day, previous, code, events):
    candidates = []
    prior = previous if _comparable(previous, day) else None
    for key, signal, topic, hits, p in _directions(day, code, events):
        match = reasons.matches(signal["name"])
        named = {x for x in hits if match(events[x]["reason"])}
        h = signal["h"] if topic else None
        before = _previous_hits(prior, key, topic) if h is not None else None
        group = {
            "code": key,
            "name": signal["name"],
            "p": p,
            "u": signal["u"] if topic else None,
            "n": signal["n"] if topic else None,
            "h": h,
            "seen": len(hits) if topic else None,
            "memberDate": topic["membership_date"] if topic else None,
            "historical": bool(topic and topic.get("historical_membership")),
            "delta": h - len(before) if before is not None else None,
            "fromSlot": prior.frame.slot if before is not None else None,
        }
        # Use the existing signal for a strong cluster. An incomplete pool
        # can furnish individual examples but never a ranking by count.
        quality = (
            bool(signal.get("full")),
            p is not None and p > 0 and (h or 0) >= 2,
            p is not None and p > 0,
            bool(named),
            p or 0,
        )
        candidates.append((group, hits, named, quality, before))

    # Deterministic ties even with different source or dict iteration orders.
    candidates.sort(key=lambda item: item[0]["code"])
    candidates.sort(key=lambda item: item[3], reverse=True)
    result, used = [], set()

    def evidence(item):
        group, _, named, _, _ = item
        height = max((events[x]["height"] or 0 for x in named - used), default=0)
        return height if height > 1 else 0, len(named - used), (group["delta"] or 0) > 0

    while candidates and len(result) < 3:
        group, hits, named, _, before = candidates.pop(0)
        if result and hits and (
            not hits - used or (not named - used and 2 * len(used & hits) >= len(hits))
        ):
            continue
        # Keep the height / reported time / ID order within each class.
        ids = [x for x in events if x in hits]
        ids.sort(key=lambda x: (x not in named, x in used))
        group["stocks"] = [{**events[x], "direct": x in named} for x in ids[:3]]
        if before is not None and hits != before:
            group["change"] = {
                "retained": [events[x]["name"] for x in ids if x in before],
                "added": [events[x]["name"] for x in ids if x not in before],
                "removed": [_name(prior.frame, x) for x in sorted(before - hits)],
            }
        result.append(group)
        used.update(hits)
        if len(result) == 1 and hits:
            # Include a directly explained high board even on a weak sector day.
            candidates.sort(key=evidence, reverse=True)
    return result


def at_point(day, previous, code):
    """Keep every confirmed name for the ladder, even in a partial pool."""
    frame = day.frame
    ids = day.good
    exact = frame.up_exact
    if code:
        topic = _roster(day, code)
        ids = ids & topic["symbols"] if topic else ()
        exact = exact and topic is not None
    ceiling = source.local_time(frame.observed).strftime("%H:%M:%S")
    events = [_event(frame, symbol, ceiling) for symbol in ids]
    events.sort(key=lambda e: (-(e["height"] or 0), e["time"] or "99", e["id"]))
    groups = _themes(day, previous, code, {e["id"]: e for e in events})
    return {"themes": groups, "events": events, "eventsComplete": exact}
