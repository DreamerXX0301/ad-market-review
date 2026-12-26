"""独立强势的逐日跟踪。输入只含截至当天的收盘证据，盘中读取单独走已发布快照。"""

from __future__ import annotations

from dataclasses import dataclass
from math import isfinite
from statistics import median

import numpy as np


@dataclass(frozen=True)
class StageRules:
    watch_days: int = 5
    amount_rank: int = 20
    activity_ratio: float = 1.5
    close_fraction: float = 0.60
    large_gain: float = 20
    usual_range: float = 5
    relative: float = 1.0


BASE = StageRules()


def num(v, d=2):
    return round(float(v), d) if v is not None and isfinite(v) else None


def market_rank(values):
    """当日有成交额的证券按金额降序，计前面占几成。同额同位。"""
    result = np.full_like(values, np.nan, dtype=float)
    for i, turn in enumerate(values):
        ok = np.isfinite(turn) & (turn > 0)
        series = turn[ok]
        if not series.size:
            continue
        result[i, ok] = (
            (len(series) - np.searchsorted(np.sort(series), series, side="right")) * 100 / len(series)
        )
    return result


@dataclass(frozen=True)
class Evidence:
    p: float
    edge: float
    px: float
    low: float
    ma: float
    pos: float | None
    growth: float
    depth: float | None
    amount: float | None
    swing: float
    reclaimed: bool
    prior_lost: bool
    locked: bool
    was_down: bool


def read_evidence(k, z, ticks, bad, ranks, middle, adjusted=None):
    """只用 7 个交易日区间。历史行情有修订时，按当时收盘可见版本处理。"""
    c, h, l, t = (
        ticks[k - 6 : k + 1, z, 3],
        ticks[k - 6 : k + 1, z, 1],
        ticks[k - 6 : k + 1, z, 2],
        ticks[k - 5 : k + 1, z, 4],
    )
    if adjusted is not None:
        c = adjusted[-7:, z]
    if len(c) != 7 or bad[k - 4 : k + 1, z].any() or not min(c[-6:]) > 0 or not np.isfinite(c[-6:]).all():
        return None
    if not (
        np.isfinite(h[-5:]).all()
        and np.isfinite(l[-5:]).all()
        and (h[-5:] >= l[-5:]).all()
        and min(l[-5:]) > 0
    ):
        return None
    if not (middle is not None and isfinite(middle) and l[-1] <= c[-1] <= h[-1]):
        return None
    p = 100 * (c[-1] / c[-2] - 1)
    width = h[-1] - l[-1]
    close_pos = (c[-1] - l[-1]) / width if width > 0 else None
    # 盘中一度跌到昨收以下随后收回，或在前日收跌后收复前天收盘。
    was_down = c[-2] < c[-3]
    recovered = (l[-1] < c[-2] and c[-1] >= c[-2]) or (was_down and c[-1] >= c[-3])
    depth = ranks[k - 4 : k + 1, z]
    ratio = t[-1] / np.median(t[:-1]) if np.isfinite(t).all() and min(t) > 0 else None
    amplitude = 100 * (h[-5:] - l[-5:]) / c[-6:-1]
    return Evidence(
        float(p),
        float(p - middle),
        float(c[-1]),
        float(l[-1]),
        float(np.mean(c[-5:])),
        float(close_pos) if close_pos is not None else None,
        float((c[-1] / c[-6] - 1) * 100),
        float(median(depth)) if np.isfinite(depth).all() else None,
        float(ratio) if ratio is not None else None,
        float(median(amplitude)),
        bool(recovered),
        bool(c[-2] < np.mean(c[-6:-1])),
        bool(width == 0),
        bool(was_down),
    )


def flags(e, rule=BASE):
    active = (e.depth is not None and e.depth < rule.amount_rank) or (
        e.amount is not None and e.amount >= rule.activity_ratio
    )
    if not active and (e.depth is None or e.amount is None):
        active = None
    strong = e.pos is not None and e.pos >= rule.close_fraction
    regain = e.reclaimed and e.p > 0 and e.edge >= rule.relative and e.px >= e.ma and strong
    # 使用当时可计算的振幅和涨幅标注波动风险，不把它们当成卖出或删除依据。
    risk = e.growth >= rule.large_gain or e.swing >= rule.usual_range
    return {"active": active, "strong": strong, "regain": regain, "risk": risk}


def classify(prev, seed, e, signal, proof, rule=BASE):
    """一个代码同一天只有一个层级。关联板块、同伴或原组的证据与价格条件分开。"""
    if e is None:
        return "unknown", "gap"
    f = flags(e, rule)
    if proof and e.p > 0 and e.px >= e.ma:
        return "boost", proof["type"]
    if signal is not None:
        if signal == "new":
            return "watch", "first"
        if e.locked:
            return "watch", "locked"
        if not f["strong"]:
            return "watch", "weakclose"
        if f["active"] is None:
            return "watch", "amountgap"
        if not f["active"]:
            return "watch", "quiet"
        return "candidate", "repeat"
    if prev and prev["off"]:
        return "broken", "waiting"
    if e.px < e.ma and ((seed["low"] is not None and e.px < seed["low"]) or e.prior_lost or e.p <= -5):
        return "broken", "break"
    if f["regain"] and f["active"]:
        return "candidate", "recover"
    if e.px < e.ma or e.p <= -3 or e.edge < -2:
        return "adjust", "weaker"
    if (
        prev
        and prev["stage"] in ("candidate", "boost")
        and seed["close"]
        and e.px >= seed["close"]
        and e.edge >= 0
    ):
        return "candidate", "hold"
    return "watch", "rest"


def fresh_reason(t, x):
    """只认可当日封板原文中出现的新同伴。缺昨日清单，无法声称新增。"""
    if len(t.lists) < 2 or not all(t.coverage[-2:]) or x not in t.today:
        return None
    options = []
    for tag, g in t.now.items():
        if x not in g or len(g) < 2:
            continue
        before = t.groups[-2].get(tag, set())
        others = sorted(g - before - {x})
        if not others:
            continue
        options.append((tag, len(before), len(g), others))
    if not options:
        return None
    tag, old, now, peers = min(options, key=lambda a: (-len(a[3]), -a[2], a[0]))
    return {"type": "peer", "tag": tag, "old": old, "now": now, "peers": peers}


def original_proofs(t, p, tracked):
    proof = {}
    for x in sorted(tracked):
        if x in p["core"]:
            a = p["held"][x][0]
            proof[x] = {
                "type": "core",
                "tag": a["tag"],
                "code": a["kind"] == "board",
                "old": a["old"],
                "now": a["now"],
                "edge": a["ex"],
                "direct": a["direct"],
            }
        elif x in p["theme"]:
            tag = min((k for k, g in p["hot"].items() if x in g), key=lambda k: (-len(p["hot"][k]), k))
            proof[x] = {
                "type": "theme",
                "tag": tag,
                "now": len(t.now[tag]),
                "old": len(t.groups[-2].get(tag, set())),
            }
        elif pair := fresh_reason(t, x):
            proof[x] = pair
    return proof


def today_record(e, signal, prev, proof, i, rule=BASE):
    """复用上一收盘的冻结状态，今日独立再现刷新五日时钟。"""
    if signal is not None:
        seed = {
            "since": i,
            "close": num(e.px) if e else None,
            "low": num(e.low) if e else None,
            "origin": signal,
        }
    else:
        seed = prev["seed"]
        assert 0 < i - seed["since"] <= rule.watch_days
    phase, why = classify(prev, seed, e, signal, proof, rule)
    lost = phase == "broken" or (phase == "unknown" and bool(prev and prev["off"]))
    state = {
        "stage": phase,
        "seed": seed,
        "off": lost,
        "why": why,
        "signal": signal,
        "prior": prev["stage"] if prev else None,
    }
    if proof:
        state["group"] = proof
    if e:
        f = flags(e, rule)
        state.update(
            **f,
            p=num(e.p),
            edge=num(e.edge),
            close=num(e.px),
            ma=num(e.ma),
            low=num(e.low),
            ready=bool(phase in ("candidate", "boost") and not f["risk"] and not e.locked),
            firm=bool(
                phase in ("candidate", "boost")
                and f["strong"]
                and f["active"]
                and not e.locked
                and e.p > 0
                and e.edge >= rule.relative
                and e.px >= e.ma
            ),
            pos=num(100 * e.pos, 1) if e.pos is not None else None,
            depth=num(e.depth, 2),
            amount=num(e.amount),
            swing=num(e.swing),
            growth=num(e.growth),
            lock=e.locked,
            below=e.px < e.ma,
            priorLost=e.prior_lost,
            reclaimed=e.reclaimed,
        )
    return state


def advance(i, prior, signals, fetch, proofs, rule=BASE):
    ongoing = {x: q for x, q in prior.items() if i - q["seed"]["since"] <= rule.watch_days}
    return {
        x: today_record(fetch(x), signals.get(x), ongoing.get(x), proofs.get(x), i, rule)
        for x in sorted(signals.keys() | ongoing.keys())
    }


def pullback(record, previous, amount, old_amount):
    """收盘可核验的次日回踩。窗口的起点固定，出现缺档时不代入次日数据。"""
    if not previous or record is None or record.get("p") is None:
        return None
    if record.get("lock") or record.get("off"):
        return "locked" if record.get("lock") else "broken"
    if not (amount > 0 and old_amount > 0 and previous.get("low") and previous.get("close")):
        return None
    if record["below"] or record["close"] < previous["low"]:
        return "below"
    if record["close"] > previous["close"]:
        return "push"
    if amount >= old_amount:
        return "heavy"
    return "shrink"


def live_status(prevrow, snap, prior):
    """支持先判断已发布的这一档，不读取当日收盘。prior 仅为同一时段连续可见的上一档。"""
    if not snap:
        return "missing"
    price, change, cap, mid = snap
    if None in (price, change, cap, mid):
        return "missing"
    if prevrow["off"]:
        return "broken"
    if cap:
        return "cap"
    if change <= 0:
        return "under"
    if change - mid < BASE.relative:
        return "lag"
    if prior is None or None in prior:
        return "first"
    if prior[2]:
        return "open"
    if prior[1] > 0 and prior[1] - prior[3] >= BASE.relative:
        return "held"
    return "first"


def add_focus(day, prev, turn, prior, ix):
    """分开显示进入跟踪的强弱和回撤风险。每天至多三个复核位置，不用后验收益补位。"""
    for x, r in day.items():
        yesterday = prev.get(x)
        if yesterday and yesterday["signal"] and x in ix:
            r["pull"] = pullback(r, yesterday, turn[ix[x]], prior[ix[x]])
    # 两个池子先各取一只，兼具时只算一次。稳定排序用同一精度的可见数据。
    chosen = [(x, r) for x, r in day.items() if r["signal"] == "solo" and r["stage"] != "unknown"]
    calm = [(x, r) for x, r in chosen if r.get("ready")]
    repeated = [(x, r) for x, r in chosen if r["times"] >= 3 and not r.get("ready")]

    def order(pair):
        code, r = pair
        return -r["times"], r["lock"], r["swing"], -r["edge"], code

    calm.sort(key=order)
    repeated.sort(key=order)
    places = calm[:1] + repeated[:1] + calm[1:] + repeated[1:]
    for rank, (_, r) in enumerate(places[:3], 1):
        r["priority"] = rank
