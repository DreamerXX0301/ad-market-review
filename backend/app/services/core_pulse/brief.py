"""Readable closing decisions, anchored to the selected day's immutable cohort."""

from __future__ import annotations

from . import cycle, desk, detail, members, reasons, timing
from .prices import number


def _evidence(s):
    hits = (
        f"其中 {s['directN']} 只涨停原文直接印证"
        if s["scope"] == "concept"
        else f"行业封板 {s['h']} 只"
    )
    relay = "昨日接力待核" if s["relay"] is None else f"{s['relay']} 只接力"
    return (
        f"同类第 {s['rank']}，上涨 {s['u']}/{s['n']}，非 ST 涨停 {s['h']} 只，"
        + (hits + "，" if s["scope"] == "concept" else "")
        + relay
        + "。"
    )


def _roles(b, k, roster, main, times):
    a = b.selected
    f = a.frame
    s = a.signals[k]
    hit_ids = sorted(a.good & f.topics[k]["symbols"] & f.changes.keys())
    direct = reasons.matches(s["name"])
    order = timing.order(hit_ids, times)
    # The first member to seal may have moved on an unrelated headline.
    # Use directly attributed names for timing within a concept.
    related = (
        [x for x in hit_ids if direct(str(f.up[x].get("limit_up_reason") or ""))]
        if s["scope"] == "concept"
        else hit_ids
    )
    peers = timing.order(related, times)
    pool = {r["id"]: r for r in roster if not r["check"]}
    rows = []

    def add(role, ids, why, limit=3):
        ids = list(ids)
        people = [
            {
                "id": x,
                "name": f.names.get(x, x),
                "p": number(f.changes.get(x)),
                "direct": bool(
                    direct(str(f.up.get(x, {}).get("limit_up_reason") or ""))
                ),
                "venue": f.venues.get(x, "待核"),
            }
            for x in ids[:limit]
        ]
        rows.append({"role": role, "people": people, "count": len(ids), "why": why})

    heads, mid, _ = main
    if order["by"]:
        label = {"first": "首封最早", "reported": "最早报时", "observed": "最早观测"}[
            order["by"]
        ]
        if order["verified"] < order["total"]:
            label = "已知" + label
        tied = "、同刻并列" if len(order["ids"]) > 1 else ""
        why = (
            order["time"] + tied + f" · 覆盖 {order['verified']}/{order['total']} 只。"
        )
        if order["by"] != "first":
            why += (
                "仅有来源报时，不能判首封先后。"
                if order["by"] == "reported"
                else "只表示首次在快照看到封板。"
            )
        else:
            why += order["source"] + "，" + order["available"][11:19] + " 可见。"
        if s["scope"] == "concept" and any(
            not direct(str(f.up[x].get("limit_up_reason") or "")) for x in order["ids"]
        ):
            why += "按成员计，最早一组有原文未直接提及该题材的个股。"
        add(label, order["ids"], why, 4)
        if (
            len(related) >= 2
            and peers["by"] == "first"
            and peers["verified"] == peers["total"]
            and peers["ids"] != order["ids"]
        ):
            add(
                "题材首封",
                peers["ids"],
                peers["time"]
                + ("，同刻并列" if len(peers["ids"]) > 1 else "")
                + f"。仅比较涨停原文提及本题材的 {len(related)} 只成员，{peers['source']}，{peers['available'][11:19]} 可见。",
                4,
            )
    else:
        add(
            "首封",
            [],
            "缺少可核验的封板时间。" if hit_ids else "未见非 ST 成员收盘封板。",
        )
    if f.window is not None and a.signals[k]["phase"] not in ("退潮", "退出"):
        records, _, _ = detail.evidence_window(b)
        early, linked, second_day = detail.leaders(
            b, k, roster, records, main, pioneer_only=True
        )
        if early:
            tag = "题材先行" if linked else "成员先行"
            where = "关联原文，名册外，仅作对照。" if early not in pool else "名册内。"
            add(
                tag,
                [early],
                f"近 20 日最先累积两次{'相关原文' if linked else '成员涨停'}，第二次 {second_day[5:]}。20 日收涨且守住 MA10。"
                + where,
            )
    tier = max((pool[x]["height"] for x in heads), default=None)
    add(
        "龙头候选",
        sorted(heads),
        f"主板最高 {tier} 连板。并列时不以代码分先后。"
        if tier
        else "主板没有可核验的二连板及以上成员。",
    )
    if mid:
        q = pool[mid]
        why = f"主板今日成交 {q['amount']:.2f} 亿、前 5 日均额 {q['avg']:.2f} 亿，均在前 20%。涨幅不低于主板中位数，守住 MA5。"
    else:
        why = "未同时满足主板当日与前 5 日成交前 20%、收涨且不弱于中位数、守住 MA5。"
    add("中军候选", [mid] if mid else [], why)
    used = set(heads) | {mid}
    eligible = sorted(
        (r for r in pool.values() if r["id"] not in used),
        key=lambda r: (not r["hit"], -r["p"], r["id"]),
    )
    lag = [
        r["id"] for r in eligible if "补涨候选" in r["tags"] and r["venue"] == "主板"
    ]
    add(
        "补涨候选",
        lag,
        "此前 5 日落后，今日跑赢走强板块，首板或放量至前 5 日均量的 1.5 倍，未连板。"
        if lag
        else "主板尚无先滞后、再放量跑赢的可比成员。",
    )
    elastic = [
        r["id"]
        for r in eligible
        if r["venue"] in ("创业板", "科创板", "北交所") and r["hit"]
    ]
    if elastic:
        add("弹性封板", elastic, "创业板、科创板和北交所单列，按各自的封板记录核验。")
    lows = [
        r["id"]
        for r in eligible
        if r["lowVolume"] and not r["hit"] and r["p"] > 0 and r["id"] not in lag
    ]
    if lows:
        add(
            "低位观察",
            lows,
            "昨收在前 20 日区间下方 35% 内，今日收涨且较昨日倍量或达到前 5 日均量的 3 倍。",
        )
    # A relative return is not proof of order. Require explicit first seals
    # and at least half an hour between two members of the same theme.
    after = []
    if peers["by"] == "first" and peers["verified"] == peers["total"]:

        def second(t):
            h, m, s = map(int, t.split(":"))
            return 3600 * h + 60 * m + s - (5400 if h >= 13 else 0)

        start = peers["time"]
        if len(start) == 8:
            for x in related:
                if x not in pool or x in used or x in lag or x in elastic:
                    continue
                when = times[x]["first"]
                if (
                    len(when) == 8
                    and second(when) - second(start) >= 1800
                    and pool[x]["height"] == 1
                    and not pool[x]["relay"]
                ):
                    after.append(x)
    after.sort(key=lambda x: times[x]["first"])
    why = (
        "最早一只 "
        + times[after[0]]["first"]
        + " 首封，比同向最早首封 "
        + start
        + " 晚至少 30 个交易分钟，非接力。只描述时序。"
        if after
        else "没有足够证据判断。须同向、首板、首封比前排晚至少 30 个交易分钟，且排除其他角色。"
    )
    add("跟随观察", after, why)
    return rows, order


def _trail(history, key):
    """Only show the signal that existed on each of the last five closes."""
    trace = []
    for day in history[-5:]:
        s = day.signals.get(key)
        known = s and not day.issue and s.get("event") != "待核" and s.get("eligible")
        trace.append(
            {
                "date": day.date,
                "p": number(s.get("p")) if s else None,
                "h": s.get("h") if known else None,
                "relay": s.get("relay") if known else None,
                "phase": (s.get("phase") or "未入池") if known else "待核",
                "stage": s.get("stage") if known else "资料不足",
            }
        )
    return trace


def section(b, k, times):
    a = b.selected
    s = a.signals[k]
    t = a.frame.topics.get(k, {})
    title, verify = cycle.decision(s)
    judgment = s["judgment"] or "暂不纳入跟踪。"
    result = {
        "signal": desk.summary(s),
        "decision": title,
        "trail": _trail(b.history, k),
        "next": verify,
        "anchors": cycle.anchors(a, k),
        "memberDate": t.get("membership_date"),
        "historical": bool(t.get("historical_membership")),
        "comment": judgment + "。",
        "order": None,
        "roles": [],
    }
    if not s["eligible"] or s["event"] == "待核":
        return result
    roster, main = members.roster(a, k, b.previous)
    roles, order = _roles(b, k, roster, main, times)
    comment = _evidence(s) + judgment + "。"
    if a.market["soft"] and s["team"] and s["full"]:
        comment += "大盘偏弱，但该方向仍有多股扩散，单独跟踪。"
    result.update(comment=comment, roles=roles, order=order)
    return result


def recap(b):
    result = dict(**desk.stamp(b), sections=[], changes=[], conclusion="")
    a = b.selected
    if b.slot != "close" or not a or not a.frame.closed or a.issue:
        result["issue"] = result["issue"] or "等待当日完整收盘，盘中档不生成收盘结论"
        return result
    times = timing.seals(b)
    keys = list(dict.fromkeys([*a.active, *a.watch, *a.removed]))
    result["changes"] = [
        desk.summary(a.signals[k]) for k in keys if a.signals[k]["event"] != "延续"
    ]
    # Include a cooling or recovering theme even when today's 3 seats are full.
    result["sections"] = [section(b, k, times) for k in keys]
    m = a.market
    front = [a.signals[k] for k in a.active]
    leads = [s["name"] for s in front if s["phase"] == "核心"]
    waiting = [s["name"] for s in front if s["phase"] == "观察"]
    split = [s["name"] for s in front if s["phase"] == "分歧"]
    views = [("核心看" + "、".join(leads)) if leads else "精选中暂无确认主线"]
    if waiting:
        views.append("观察" + "、".join(waiting) + "能否延续")
    if split:
        views.append("复核" + "、".join(split) + "能否修复")
    result["conclusion"] = (
        f"{m['label']}，全场上涨 {m['breadth']:.1f}%。" + "，".join(views) + "。"
    )
    return result
