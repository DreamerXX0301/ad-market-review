"""Cross-section and lifecycle. A seat limit never determines whether a trend is intact."""

from collections import defaultdict
from dataclasses import dataclass, field
from math import ceil, log2
from statistics import median

from . import cycle
from .prices import number
from .sources import INDEX, Frame, st
from .taxonomy import category, norm


@dataclass(eq=False, slots=True)
class Day:
    frame: Frame
    bars: dict
    scope: dict
    market: dict
    good: frozenset
    cycles: dict = field(default_factory=dict)
    raw_stages: dict = field(default_factory=dict)
    signals: dict = field(default_factory=dict)
    active: list = field(default_factory=list)
    watch: list = field(default_factory=list)
    removed: list = field(default_factory=list)
    added: list = field(default_factory=list)
    stocks: dict = field(default_factory=dict)
    held: dict = field(default_factory=dict)
    out: list = field(default_factory=list)
    issue: str = ""
    _previous: frozenset = frozenset()

    @property
    def date(self):
        return self.frame.day


def _distribution(f):
    separate = (
        f.up_exact
        and f.down_exact
        and not f.down.intersection(f.up)
        and f.up.keys() <= f.changes.keys()
        and f.down <= f.changes.keys()
    )
    bins = [0] * (23 if separate else 21)
    for x, v in f.changes.items():
        if separate and x in f.up:
            bins[-1] += 1
        elif separate and x in f.down:
            bins[0] += 1
        else:
            step = min(9, int(abs(round(v, 6)))) + 1 if v else 0
            bins[len(bins) // 2 + (step if v > 0 else -step)] += 1
    return bins


def market(f, prior):
    n = len(f.changes)
    up = sum(v > 0 for v in f.changes.values())
    down = sum(v < 0 for v in f.changes.values())
    rate = up / n if n and f.coverage else None
    breadth = number(rate * 100, 1) if rate is not None else None
    limits, falls = (
        len(f.up) if f.up_exact else None,
        len(f.down) if f.down_exact else None,
    )
    height = max((r.get("continue_day_cnt") or 0 for r in f.up.values()), default=0)
    relay = (
        sum((r.get("continue_day_cnt") or 0) >= 2 for r in f.up.values())
        if f.up_exact
        else None
    )
    y = prior.market if prior else {}
    before = y.get("breadth")
    stressed = None
    if breadth is not None:
        if (
            breadth <= 35
            or (before is not None and breadth < 45 and before - breadth >= 20)
            or (
                falls is not None
                and limits is not None
                and falls > 0
                and falls >= limits
            )
        ):
            stressed = True
        elif limits is not None and falls is not None:
            stressed = False
    if rate is None:
        label = "覆盖不足"
    elif limits is None or falls is None:
        label = "涨跌停待核"
    elif before is None or y["limits"] is None or y["falls"] is None:
        label = "初始观察"
    elif rate < 0.4 and falls >= limits and relay < y["relay"]:
        label = "退潮压力"
    elif rate > 0.75 and limits > falls:
        label = "普涨扩散"
    elif rate < 0.4 and limits > y["limits"]:
        label = "分歧 · 局部走强"
    elif rate - y["rate"] > 0.12 and falls < y["falls"]:
        label = "修复"
    elif rate > 0.6:
        label = "扩散 · 高低分化" if falls > y["falls"] else "扩散"
    else:
        label = "分歧"
    return {
        "label": label,
        "soft": stressed,
        "up": up,
        "down": down,
        "flat": n - up - down,
        "n": n,
        "rate": rate,
        "breadth": breadth,
        "before": before,
        "limits": limits,
        "falls": falls,
        "seenUp": len(f.up),
        "seenDown": len(f.down),
        "median": number(median(f.changes.values()), 5) if n else None,
        "amount": number(sum(f.amounts.values()) / 1e8) if f.amounts else None,
        "shsz": number(
            sum(a for x, a in f.amounts.items() if not x.endswith(".BJ")) / 1e8
        )
        if f.amounts
        else None,
        "relay": relay,
        "height": height if f.up_exact and height else None,
        "indices": [
            {
                "code": k,
                "name": name,
                "close": number(f.indices.get(k, (None, None))[0]),
                "p": number(f.indices.get(k, (None, None))[1], 4),
            }
            for k, name in INDEX.items()
        ],
        "bins": _distribution(f),
        "coverage": f.coverage,
    }


def _stage(s, prior, trail, market_rate):
    """The first failed close with surviving leaders is a one-close review, not an exit."""
    y = prior or {}
    if not s["eligible"]:
        return (
            "资料不足"
            if s["scope"] in ("industry", "concept")
            else {
                "branch": "细分行业",
                "parent": "上位主题",
                "residual": "综合归类",
                "attribute": "属性参照",
            }.get(s["scope"], "资料不足")
        )
    fresh = s["fresh"]
    continuing = y.get("qualified")
    narrow = (
        y.get("full")
        and s["qualified"]
        and (s["h"] < y["h"] or s["breadth"] < y["breadth"] - 15)
    )
    s["warning"] = bool(
        narrow
        and (not fresh or s["h"] <= y["h"] * 0.65 or s["breadth"] < y["breadth"] - 15)
    )
    if s["qualified"]:
        if not continuing:
            if (
                any(v.get("qualified") for v in trail[-5:])
                and s["p"] > 0
                and y.get("h") is not None
                and s["h"] > y["h"]
                and y.get("breadth") is not None
                and s["breadth"] > y["breadth"]
                and fresh
            ):
                return "回流修复"
            return "再次确认" if any(v.get("qualified") for v in trail) else "主线确认"
        if (
            s["full"]
            and not narrow
            and s["relay"]
            and fresh
            and s["h"] >= y["h"]
            and s["breadth"] >= 60
        ):
            return "主升扩散"
        return "强中分歧" if s["warning"] else "主线延续"
    if continuing and (s["support"] or s["relay"]):
        return "分歧调整"
    if continuing or y.get("stage") == "分歧调整":
        return "退潮"
    if (
        s["full"]
        and (s["relay"] or 0) >= 2
        and fresh >= max(3, s["relay"])
        and s["comparableLimits"] / s["n"] >= 2 * market_rate
        and any(v.get("full") for v in trail[-10:])
    ):
        return "爆发确认"
    if s["full"] or s["pending"]:
        return "初期走强" if s["full"] else "初期试探"
    if y.get("full") or y.get("pending"):
        return "试探未续"
    if s["h"] >= 2 and s["p"] <= 0:
        return "个股先动"
    return "局部活跃" if s["respond"] or s["h"] >= 2 else "未成形"


def _signals(day, past):
    f = day.frame
    y = past[-1] if past else None
    universe = {**f.topics, **day.bars}
    groups = defaultdict(list)
    for k, t in universe.items():
        groups[category(k, t["kind"])].append(k)
    ranks = {}
    complete = True
    for kind, keys in groups.items():
        present = [k for k in keys if day.bars.get(k, {}).get("change_pct") is not None]
        if len(present) != len(keys) and kind != "branch":
            complete = False
            continue
        ordered = sorted(present, key=lambda k: (-day.bars[k]["change_pct"], k))
        ranks.update({k: i + 1 for i, k in enumerate(ordered)})
    rising = {x for x, p in f.changes.items() if p > 0}
    rate = day.market["rate"]
    total = sum(f.amounts.values())
    limit_rate = len(day.good & f.changes.keys()) / len(f.changes) if f.changes else 0
    before = y.good if y and y.frame.up_exact else None
    today = day.good
    if not f.closed and before is not None:
        before = {
            x
            for x in before
            if x in f.changes
            and x in y.frame.prices
            and abs(f.previous[x] - y.frame.prices[x]) < 1e-6
        }
    if not complete or not day.bars:
        day.issue = "板块指数有缺档"
    elif rate is None or not f.coverage:
        day.issue = "股票截面不完整"
    elif not f.up_exact:
        day.issue = "涨停名单不完整"
    elif not f.topics:
        day.issue = "未核验可用成员名册"
    for k, t in universe.items():
        bar, topic = day.bars.get(k, {}), f.topics.get(k, {})
        p, rank = bar.get("change_pct"), ranks.get(k)
        group = category(k, t["kind"])
        kind, reason = day.scope.get(k, (group, "无当时名册"))
        members = topic.get("symbols", frozenset())
        matched = (
            topic.get("complete")
            and topic.get("kind") == t["kind"]
            and topic["name"] == t["name"]
        )
        comparable = members & f.changes.keys()
        seals = members & today
        n = len(comparable) if matched and rate is not None else None
        u = len(members & rising) if n is not None else None
        ratio = u / n if n else None
        h = len(seals) if matched and f.up_exact else None
        relay = len(before & seals) if h is not None and before is not None else None
        covered = members & f.amounts.keys()
        share = (
            round(sum(f.amounts[x] for x in sorted(covered)) * 100 / total, 4)
            if matched and total and covered and f.coverage
            else None
        )
        high = rank is not None and rank <= ceil(len(groups[group]) / 10) and p > 0
        wide = bool(ratio and ratio > max(0.5, rate))
        reach = h is not None and h >= 2
        eligible = bool(
            kind in ("industry", "concept") and rank and n and n >= 8 and h is not None
        )
        can = eligible and p > 0
        full = can and high and wide and reach
        respond = can and (
            (reach and (high or wide) and (ratio >= 0.5 or ratio > rate))
            or (high and wide and h >= 1)
        )
        trail = [a.signals.get(k, {}) for a in past]
        old = trail[-1] if trail else {}
        cnt = sum(bool(v.get("full")) for v in trail[-3:]) + int(full)
        live = sum(bool(v.get("respond")) for v in trail[-3:]) + int(respond)
        prev = old.get("qualified")
        qualified = bool(
            f.closed
            and eligible
            and (
                (full and (cnt >= 2 or (live >= 3 and relay)))
                or (prev and respond and (relay or live >= 3 and reach) and cnt >= 1)
            )
        )
        support = bool(
            eligible
            and prev
            and not qualified
            and h
            and ((ratio >= 0.5 and p > 0) or (ratio > rate and (relay or ratio >= 0.4)))
        )
        pending = bool(not (support or qualified) and (full or respond and live >= 2))
        lead = bool(
            full
            and (relay or 0) >= 2
            and (old.get("n") or 0) >= 8
            and old.get("p") is not None
            and old["p"] < 0
            and old["breadth"] < 50
            and old["h"] is not None
            and h > old["h"]
        )
        parts = []
        hc = len(seals & comparable)
        if eligible:
            rc = len(seals & comparable & before) if before is not None else 0
            parts = [
                p,
                40 * (hc - n * limit_rate) / (n + 30),
                10 * (u - n * rate) / (n + 30),
                20 * rc / (n + 30),
                0.5 * log2(1 + h),
            ]
            parts = [round(v, 6) for v in parts]
        s = {
            "code": k,
            "name": t["name"],
            "scope": kind,
            "group": group,
            "filter": reason,
            "rank": rank,
            "p": p,
            "u": u,
            "n": n,
            "h": h,
            "breadth": ratio * 100 if ratio is not None else None,
            "share": share,
            "amountN": len(covered) if matched else None,
            "relay": relay,
            "fresh": h - relay if relay is not None else None,
            "total": len(members) if matched else None,
            "full": full,
            "respond": respond,
            "qualified": qualified,
            "support": support,
            "pending": pending,
            "cnt": cnt,
            "live": live,
            "lead": lead,
            "comparableLimits": hc,
            "score": round(sum(parts), 5) if parts else None,
            "parts": parts,
            "warning": False,
            "eligible": eligible,
            "high": high,
            "wide": wide,
            "reach": reach,
            "event": "",
            "seat": "",
            "overlap": [],
            "since": None,
        }
        # Preserve the independent short-term breadth signal for the cohort
        # research model. Its sample has no watch-list admission or capacity gate.
        raw = {**old, "stage": y.raw_stages.get(k)} if y else old
        s["stage"] = _stage(s, raw, trail, limit_rate) if f.closed else "待核验"
        day.raw_stages[k] = s["stage"]
        s["steady"] = bool(
            full
            and s["warning"]
            and relay
            and relay >= 3
            and old.get("h")
            and relay * 2 >= old["h"]
            and ratio >= 0.75
            and old.get("breadth") is not None
            and s["breadth"] >= old["breadth"] - 10
        )
        s["expanding"] = s["stage"] == "主升扩散"
        day.signals[k] = s


def _overlap(day, key, other):
    t, u = day.frame.topics[key], day.frame.topics[other]
    a, b = t["symbols"], u["symbols"]
    if not day.frame.closed:
        small, large = sorted((len(a), len(b)))
        both = len(a & b)
        return (
            small >= 0.35 * large
            and (
                (both >= 0.8 * small and both >= 0.35 * large) or 2 * both >= len(a | b)
            )
        ) or (
            day.signals[key]["lead"]
            and day.signals[other]["lead"]
            and a & day.good & day._previous == b & day.good & day._previous
        )
    if (
        t["kind"] != u["kind"]
        and norm(t["name"]) == norm(u["name"])
        and len(a & b) >= 0.8 * min(len(a), len(b))
    ):
        return True
    hits, others = day.good & a, day.good & b
    common = len(hits & others)
    return common >= 2 and 2 * common >= min(len(hits), len(others))


def _live(day, past, adjacent):
    by = day.signals
    prior = past[-1].signals if past else {}
    if day.issue:
        for s in by.values():
            s["stage"] = "暂停判断"
        return
    if adjacent and adjacent.issue:
        adjacent = None
    for k, s in by.items():
        if not s["eligible"]:
            s["stage"] = (
                "资料不足" if s["scope"] in ("industry", "concept") else "仅作参照"
            )
            continue
        old = prior.get(k, {})
        split = old.get("phase") == "分歧"
        core = old.get("phase") == "核心"
        repeated = bool(adjacent and adjacent.signals.get(k, {}).get("full"))
        if s["full"]:
            s["stage"] = (
                "分歧预警"
                if s["relay"] and not s["fresh"]
                else "修复迹象"
                if split
                else "主线延续"
                if core
                else "持续走强"
                if repeated
                else "盘中初现"
            )
        elif split or core or repeated:
            s["stage"] = (
                "分歧看核心" if s["relay"] else "修复待验" if split else "承接转弱"
            )
        else:
            s["stage"] = "局部活跃" if s["h"] >= 2 else "尚未扩散"
        s["parts"] = [
            number(s["p"]),
            *s["parts"][2:],
            int(core or split),
            int(repeated),
            int(s["lead"]),
        ]
        s["score"] = round(sum(s["parts"]), 5)


def assess(frame, bars, scope, past, adjacent=None):
    y = past[-1] if past else None
    valid = frozenset(
        x
        for x, row in frame.up.items()
        if not row.get("is_st") and not st(frame.names.get(x) or row.get("name", ""))
    )
    day = Day(frame, bars, scope, market(frame, y), valid)
    _signals(day, past)
    if not frame.closed:
        if y:
            day._previous = y.good
        _live(day, past, adjacent)
    cycle.follow(day, past, _overlap, adjacent)
    return day
