"""独立记录放量日及其后两次收盘。热点席位变化不会改变已经冻结的观察区间。"""

from collections import Counter, defaultdict
from functools import lru_cache

from . import members

ONGOING = ("新观察", "仍在区间", "越过原高")
PROMOTED = ("封板升级", "补涨候选", "中军候选")
PRIORITY = (*PROMOTED, "越过原高", "新观察", "仍在区间", "跌破原低", "满两日退出", "待核退出")


def transition(origin, current, age):
    if not current or current["check"] or current["close"] is None or current["hit"] is None:
        return "待核退出"
    if current["close"] < origin["low"]:
        return "跌破原低"
    if current["hit"]:
        return "封板升级"
    for role in ("补涨候选", "中军候选"):
        if role in current["tags"]:
            return role
    if age >= 2:
        return "满两日退出"
    return "越过原高" if current["close"] > origin["high"] else "仍在区间"


def qualifies(row):
    return (
        not row["check"]
        and row["p"] > 0
        and row["hit"] is False
        and row["lowVolume"]
        and row["low"] is not None
        and row["high"] is not None
    )


@lru_cache(128)
def _evidence(day, key, past):
    info = day.signals.get(key)
    if not info or info["scope"] not in ("concept", "industry") or info["total"] is None:
        return {}
    rows, _ = members.roster(day, key, past)
    return {row["id"]: row for row in rows}


def _observation(day, key, row, first):
    x = row["id"]
    focus = day.stocks.get(x)
    return {
        "id": x,
        "key": key,
        "topic": day.signals[key]["name"],
        "name": row["name"],
        "venue": row["venue"],
        "start": day.date,
        "first": first,
        "low": row["low"],
        "high": row["high"],
        "position": row["position"],
        "multiple": row["multiple"],
        "volume": row["volume"],
        "core": bool(focus and focus["origin"] == "低位观察" and focus["key"] == key),
    }


def track(days, key=None):
    """Without a topic, de-duplicate homepage directions by the stock's assigned seat."""
    current, events, missing = {}, [], []
    for i, day in enumerate(days):
        if not day.frame.closed:
            continue
        scan = [key] if key else day.active
        pools = {
            k: _evidence(day, k, tuple(days[max(0, i - 5) : i]))
            for k in set(scan) | {r["key"] for r in current.values()}
        }
        if not day.frame.up_exact or day.issue and not key or key and not pools.get(key):
            missing.append(day.date)
        before = set(current)
        updates = []
        for x, origin in list(current.items()):
            k = origin["key"]
            row = pools[k].get(x)
            age = i - origin["first"]
            status = transition(origin, row, age)
            if status not in ONGOING:
                del current[x]
            updates.append((origin, row, age, status))
        candidates = defaultdict(list)
        for k in scan:
            for x, row in pools[k].items():
                if x not in before and qualifies(row):
                    candidates[x].append(k)
        for x, options in candidates.items():
            primary = day.stocks.get(x, {}).get("key")
            chosen = primary if primary in options else options[0]
            row = pools[chosen][x]
            origin = _observation(day, chosen, row, i)
            current[x] = origin
            updates.append((origin, row, 0, "新观察"))
        for origin, row, age, status in updates:
            x = origin["id"]
            events.append(
                dict(
                    **origin,
                    date=day.date,
                    age=age,
                    status=status,
                    active=origin["key"] in day.active,
                    role=day.stocks.get(x, {}).get("role"),
                    close=row.get("close") if row else None,
                    p=row.get("p") if row else None,
                )
            )
    events.sort(
        key=lambda r: (
            -int(r["date"].replace("-", "")),
            PRIORITY.index(r["status"]),
            not r["core"],
            -(r["volume"] or 0),
            r["id"],
        )
    )
    return {
        "rows": events,
        "missing": missing,
        "starts": sum(not r["age"] for r in events),
        "ongoing": len(current),
        "completed": Counter(r["status"] for r in events if r["status"] not in ONGOING),
    }


def ledger(b, code=None):
    days = b.history
    return dict(
        date=b.date,
        slot=b.slot,
        code=code,
        start=days[0].date if days else None,
        end=days[-1].date if days else None,
        **track(days, code),
    )
