"""Track an admitted theme independently of the short front-page ranking.

The immutable previous close is the only base for a transition. A provisional
observation cannot age a cycle, count a second day or close a position.
"""

from __future__ import annotations

from dataclasses import dataclass
from math import ceil

from . import reasons
from .prices import number, pct

PHASES = ("观察", "核心", "分歧", "退潮", "退出")
MAX_NEW = 2
MAX_FRONT = 3


@dataclass(frozen=True, slots=True)
class Anchor:
    symbol: str
    peak: float
    last: float
    draw: float | None
    threshold: int


@dataclass(frozen=True, slots=True)
class Cycle:
    phase: str
    since: str
    age: int
    confirmed: bool
    strong: tuple[bool, ...]
    weak: int
    anchors: tuple[Anchor, ...]
    anchored: str
    event: str
    detail: str
    explanation: str


def evidence(day, key, s, rate):
    """Separate common membership from repeated, independent evidence."""
    f = day.frame
    hits = sorted(day.good & f.topics[key]["symbols"] & f.changes.keys())
    match = reasons.matches(s["name"])
    texts = {x: str(f.up[x].get("limit_up_reason") or "").strip() for x in hits}
    named = [x for x, r in texts.items() if r and match(r)]
    n = len(hits)
    known = sum(bool(t) for t in texts.values())
    ratio = n / s["n"]
    industry = s["scope"] == "industry"
    if industry:
        # A constituent of a specific industry can take part in several
        # concepts. A repeated concept tag is not required for industries.
        team = n >= 3 or (n == 2 and s["n"] <= 40 and ratio >= 2 * rate)
        basis = "行业成分"
    elif known * 2 < n:
        # Only if explanations are largely unavailable may a dense cluster
        # stand in for them. Unrelated published reasons are not missing.
        team = n >= 5 and ratio >= max(0.025, 2 * rate)
        basis = "原因不全，按集中封板暂看"
    else:
        team = len(named) >= 2
        basis = "同题材原文"
    s.update(directN=len(named), reasonN=known, team=team, basis=basis)
    distinct = n if industry or known * 2 < n else len(named)
    fast = bool(
        team
        and s["full"]
        and distinct >= 3
        and n >= 5
        and (s["relay"] or 0) >= 2
        and (s["fresh"] or 0) >= 3
        and ratio >= 2 * rate
        and s["breadth"] >= 75
        and s["lead"]
    )
    s["fast"] = fast and len(named) >= 3
    # A small, capped evidence bonus cannot turn an unqualified stock into a
    # team or a team into a core trend. Its only use is breaking close ranks.
    s["priority"] = round(
        s["score"] + (min(4, len(named)) / 2 if len(named) >= 2 else 0), 5
    )
    return named if not industry and team and len(named) >= 2 else hits


def _anchors(day, ids):
    f = day.frame

    def order(x):
        row = f.up[x]
        return (
            -(row.get("continue_day_cnt") or 0),
            row.get("first_limit_time") or row.get("limit_up_time") or "99:99",
            -(f.amounts.get(x) or 0),
            x,
        )

    def make(x):
        limit = {"创业板": 9, "科创板": 9, "北交所": 12}.get(f.venues.get(x), 6)
        return Anchor(x, f.prices[x], f.prices[x], 0.0, limit)

    return tuple(
        make(x) for x in sorted(ids, key=order)[:6] if (f.prices.get(x) or 0) > 0
    )


def _update(day, previous):
    # Matching the previous raw close avoids treating a split as a collapse.
    # A broken chain must not accrue evidence by dropping the missing leader.
    f = day.frame
    for q in previous:
        x = q.symbol
        current = f.prices.get(x)
        if (
            not current
            or x not in f.changes
            or abs((f.previous.get(x) or 0) - q.last) > 0.0001
        ):
            # No price, no deduction. A changed price basis must start a new
            # peak at the first verifiable close before counting a fresh fall.
            if current and x in f.changes:
                yield Anchor(x, current, current, None, q.threshold)
            else:
                yield Anchor(x, q.peak, q.last, None, q.threshold)
            continue
        high = max(q.peak, current)
        yield Anchor(x, high, current, pct(current, high), q.threshold)


def _decay(anchors):
    checked = [r for r in anchors if r.draw is not None]
    fallen = sum(r.draw <= -r.threshold for r in checked)
    return len(checked), fallen


def _transition(day, key, s, previous, ids, seen):
    """A first divergence is not an exit. Follow the same leaders through cooling."""
    active = bool(s["full"] and s["team"])
    first = not previous or previous.phase == "退出"
    if first:
        previous = None
    prev = previous.phase if previous else ""
    age = previous.age + 1 if previous else 1
    since = previous.since if previous else day.date
    strength = (*(previous.strong[-3:] if previous else ()), active)
    weak = 0 if active else (previous.weak if previous else 0) + 1
    was_core = bool(previous and previous.confirmed)
    anchors = tuple(_update(day, previous.anchors)) if previous else ()
    anchored = previous.anchored if previous else day.date
    checked, fallen = _decay(anchors)
    loss = checked == len(anchors) and checked >= 2 and fallen >= ceil(2 * checked / 3)
    fresh_wave = prev == "退潮" and active
    keep = was_core and s["team"] and s["respond"] and s["wide"] and bool(s["relay"])
    # A rebound must stand on evidence after cooling. The pre-decline
    # peak still appears in a four-close window and cannot vote again.
    ready = bool(
        active
        and (
            s["fast"]
            or sum(strength) >= 2
            or (s.get("rebuild") if fresh_wave else was_core)
        )
    )
    if ready or (keep and prev == "核心" and not s["warning"]):
        if s["warning"] and not s["steady"] and prev == "核心":
            phase, step, why = (
                "分歧",
                "强中分歧",
                "涨幅仍强，但涨停梯队或上涨面明显收窄，保留前排跟踪",
            )
        else:
            phase = "核心"
            if prev == "退潮":
                since, age, strength = day.date, 1, (True,)
                step = "回流确认"
                why = (
                    "连续两个收盘多股响应且上涨面均达 75%，今日回到前一成，昨日封板至少一半接力，还有新封扩散"
                    if s.get("rebuild")
                    else "弱势日已有前排先动，本次回流满足爆发确认条件"
                    if s["fast"]
                    else "退潮后近四个有效收盘内两次重新出现多股扩散和板块领先"
                )
            elif prev == "分歧":
                step, why = "回流修复", "板块重新领先，上涨面和多股封板再次达标"
            elif prev == "核心" and s["steady"]:
                step, why = (
                    "一致延续",
                    "昨日封板过半接力，上涨面仍宽。涨停梯队收窄，留意下一档分歧",
                )
            elif prev == "核心":
                step = "主升扩散" if s["expanding"] else "主线延续"
                why = (
                    "前排仍有接力，多股响应继续"
                    if s["relay"]
                    else "板块与上涨面领先，多股继续响应"
                )
            elif s["fast"]:
                step, why = (
                    "爆发确认",
                    "弱势日已有前排先动，今日至少两只接力、三只新封，封板密度达到全场两倍",
                )
            else:
                step, why = (
                    "主线确认",
                    "近四个有效收盘至少两次涨幅、上涨面与多股响应同时达标",
                )
            if not was_core or fresh_wave:
                anchors, anchored = _anchors(day, ids), day.date
    elif first:
        phase, step = "观察", "回流观察" if seen else "初期走强"
        why = "首次出现多股共同走强，等待后两个有效收盘验证持续性"
        if seen:
            why = "重新出现多股扩散，先验证回流能否延续"
        anchors, anchored = _anchors(day, ids), day.date
    elif fresh_wave:
        # Keep the original anchors until a new wave is confirmed or the old
        # leaders have actually fallen. An isolated bounce cannot expire them.
        phase, step, why = (
            "退潮",
            "回流观察",
            "首次恢复全面扩散，保留原前排验证。退潮前的强势不计入本次回流",
        )
    elif not was_core:
        if age >= 3 and not active:
            phase, step, why = (
                "退出",
                "观察到期",
                "三个有效收盘内未再次形成多股扩散，结束本次试探",
            )
        else:
            phase, step, why = (
                "观察",
                "观察未续",
                "前一档已有多股响应，今天尚未再确认，保留至第三个有效收盘",
            )
    elif prev == "退潮":
        if s["team"] and s["respond"] and s["wide"]:
            phase, step, why = (
                "退潮",
                "回流迹象",
                "多股响应和上涨面恢复，但涨幅尚未回到同类前一成，继续核对接力",
            )
        elif loss and not keep and not s["team"]:
            phase, step = "退出", "补跌退出"
            why = f"前排 {fallen}/{checked} 只已明显回撤，题材缺少新的共同响应"
        else:
            phase, step = "退潮", "退潮跟踪"
            why = (
                "前排资料不齐，暂不判定补跌"
                if checked < len(anchors)
                else (f"前排 {fallen}/{checked} 只明显回撤，等待补跌或再次扩散")
            )
    elif (
        prev == "分歧"
        and weak >= 2
        and not keep
        and (s["p"] <= 0 or not s["team"] or s["breadth"] < 50)
    ):
        phase, step, why = (
            "退潮",
            "退潮跟踪",
            "连续两个有效收盘缺少全面扩散，先跟踪原前排是否补跌",
        )
    else:
        phase, step, why = (
            "分歧",
            "分歧调整",
            "本轮已有确认，扩散减弱，保留原前排核对接力和修复",
        )
    if phase == "核心":
        # A retained core with broad participation and a live relay is not a weak day.
        weak = 0
    if phase == "退潮" and prev != "退潮":
        strength = (False,)
    event = (
        "回流观察"
        if step == "回流观察" and fresh_wave
        else "回归"
        if (first and seen) or fresh_wave
        else "新增"
        if first
        else "修复"
        if phase == "核心" and prev == "分歧"
        else "晋级"
        if phase == "核心" and prev == "观察"
        else phase
        if phase != prev
        else "延续"
    )
    return Cycle(
        phase,
        since,
        age,
        was_core or phase == "核心",
        strength,
        weak,
        anchors,
        anchored,
        event,
        step,
        why,
    )


def _rank(item):
    k, s = item
    return (not s["fast"], -s["priority"], -s["directN"], k)


def _attach(s, cycle, *, frozen=False):
    checked, fallen = _decay(cycle.anchors)
    s.update(
        phase=cycle.phase,
        since=cycle.since,
        age=cycle.age,
        stage="暂停判断" if frozen else cycle.detail,
        event="待核" if frozen else cycle.event,
        anchorDate=cycle.anchored,
        checked=checked,
        fallen=fallen,
        anchors=len(cycle.anchors),
        strongDays=sum(cycle.strong),
        judgment="当档资料不齐，沿用最近阶段，不计入观察天数"
        if frozen
        else cycle.explanation,
    )


def follow(day, past, overlap, adjacent=None):
    by = day.signals
    previous = past[-1].cycles if past else {}
    closed = day.frame.closed
    rate = len(day.good & day.frame.changes.keys()) / max(1, len(day.frame.changes))
    verified = {}
    for k, s in by.items():
        s.update(
            phase="",
            team=False,
            directN=None,
            reasonN=None,
            fast=False,
            priority=None,
            basis="",
            judgment="",
        )
        if day.issue:
            s.update(stage="暂停判断", judgment=day.issue)
            continue
        if not s["eligible"]:
            continue
        verified[k] = evidence(day, k, s, rate)
        if closed:
            # A single-session loss of breadth is not divergence for a theme
            # that never entered the rolling book.
            s["stage"] = (
                "个股先动"
                if s["h"] >= 2 and s["p"] <= 0
                else "局部活跃"
                if s["respond"] or s["h"] >= 2
                else "未成形"
            )
        if not s["team"] and (s["qualified"] or s["pending"] or s["full"]):
            s.update(
                stage="个股异动" if s["h"] else "未成形",
                judgment="成员涨停未形成足够的同向证据，保留个股线索",
            )
        elif closed and s["full"]:
            s["stage"] = "板块走强"
        elif s["team"] and closed and s["respond"]:
            s["stage"] = "局部活跃"
    # A provisional indication never consumes a trading day of observation.
    if not closed:
        for k, c in previous.items():
            if k in by and c.phase != "退出":
                by[k].update(
                    phase=c.phase,
                    since=c.since,
                    age=c.age,
                    priorPhase=c.phase,
                    judgment="沿用上一收盘阶段，等待收盘核验"
                    if not day.issue
                    else day.issue,
                )
        if day.issue:
            day.watch = [k for k in previous if k in by and by[k]["phase"]]
            return
        for k, s in sorted(
            ((k, by[k]) for k in verified if by[k]["full"] and by[k]["team"]), key=_rank
        ):
            if not any(overlap(day, k, j) for j in day.active):
                day.active.append(k)
                s.update(
                    seat="盘中",
                    event="新进" if adjacent and k not in adjacent.active else "跟踪",
                    judgment="本档多股响应，阶段在收盘时复核",
                )
                if not s["phase"] or s["phase"] == "退潮":
                    s.update(
                        phase=s["phase"] or "观察",
                        stage="回流迹象" if s["phase"] else "盘中初现",
                        judgment="本档多股响应，等待收盘确认",
                    )
            if len(day.active) == MAX_FRONT:
                break
        day.added = [k for k in day.active if adjacent and k not in adjacent.active]
        day.watch = [
            k
            for k in dict.fromkeys([*previous, *(adjacent.active if adjacent else [])])
            if k in by and k not in day.active and by[k]["phase"]
        ]
        return

    for k, old in previous.items():
        if old.phase == "退出":
            continue
        if k not in verified:
            day.cycles[k] = old
            if k in by:
                _attach(by[k], old, frozen=True)
            continue
        s = by[k]
        if old.phase == "退潮":
            last = past[-1].signals.get(k, {})
            relay = s["relay"] or 0
            s["rebuild"] = bool(
                last.get("event") != "待核"
                and last.get("team")
                and last.get("respond")
                and (last.get("breadth") or 0) >= 75
                and (s["breadth"] or 0) >= 75
                and relay >= 3
                and relay * 2 >= (last.get("h") or 0) > 0
                and (s["fresh"] or 0) >= 2
            )
        day.cycles[k] = _transition(day, k, s, old, verified[k], True)
    if day.issue:
        day.watch = [k for k in day.cycles if k in by]
        return
    seen = {k for d in past for k in d.cycles}
    fresh = sorted(
        (
            (k, by[k])
            for k in verified
            if k not in day.cycles and by[k]["full"] and by[k]["team"]
        ),
        key=_rank,
    )
    kept = [
        k
        for k in day.cycles
        if k in verified
        and day.cycles[k].phase in ("核心", "观察")
        and by[k]["full"]
        and by[k]["team"]
    ]
    # A recovering theme already under observation stays in the book. Only
    # newly admitted themes consume the two new slots.
    for k, s in fresh:
        peer = next((j for j in kept if overlap(day, k, j)), None)
        if peer:
            by[peer]["overlap"].append(k)
            s["judgment"] = "与" + by[peer]["name"] + "共用前排，合并展示"
            continue
        if len(day.added) >= MAX_NEW:
            s["judgment"] = "达到扩散门槛，当日新增名额优先保留更强方向"
            continue
        day.cycles[k] = _transition(day, k, s, None, verified[k], k in seen)
        day.added.append(k)
        kept.append(k)
    for k, c in day.cycles.items():
        if k in verified:
            _attach(by[k], c)
            if c.phase == "退出":
                day.removed.append(k)
    # The display cap never removes a surviving cycle. Cooling themes are
    # reachable by phase and never displace an active group in the shortlist.
    for phase, limit, label in (
        ("核心", 2, "主线"),
        ("观察", MAX_FRONT, "待定"),
        ("分歧", MAX_FRONT, "复核"),
    ):
        for k, s in sorted(
            (
                (k, by[k])
                for k in verified
                if by[k]["phase"] == phase
                and (phase != "观察" or by[k]["team"] and by[k]["respond"])
            ),
            key=_rank,
        ):
            if len(day.active) >= limit:
                break
            if any(overlap(day, k, j) for j in day.active):
                continue
            day.active.append(k)
            s["seat"] = label
    day.watch = [
        k
        for k, c in day.cycles.items()
        if c.phase != "退出" and k not in day.active and k in by
    ]


def anchors(a, k):
    c = a.cycles.get(k)
    if not c:
        return []
    return [
        {
            "id": q.symbol,
            "name": a.frame.names.get(q.symbol, q.symbol),
            "peak": number(q.peak, 4),
            "draw": number(q.draw) if a.signals[k]["event"] != "待核" else None,
            "threshold": q.threshold,
            "fallen": q.draw is not None and q.draw <= -q.threshold
            if a.signals[k]["event"] != "待核"
            else None,
        }
        for q in c.anchors
    ]


def decision(s):
    if s["event"] == "待核":
        return ("暂停调整", "等待名册、市场截面和原始封板名单都可核验。")
    phase = s["phase"]
    if phase == "退出":
        return ("结束本轮跟踪", "保留历史。再次形成同向扩散才重开一轮。")
    if phase == "退潮":
        if s["stage"] == "回流观察":
            return (
                "保留原前排，核对第二次扩散",
                "退潮后近四个有效收盘两次同时达标，或满足强回流条件，重新确认。单日反弹不重设观察基准。",
            )
        if s["stage"] == "回流迹象":
            return (
                "复核回流能否延续",
                "观察下一收盘能否回到前一成、保住前排接力并出现新封。尚未确认回流。",
            )
        return (
            "只跟踪前排回撤",
            "下一收盘先查有无新共振。未修复且原前排至少三分之二明显回撤才退出。",
        )
    if phase == "分歧":
        return (
            "跟踪原前排能否带回板块",
            "上涨面重新过半且跑赢全场、涨幅回到同类前 10% 并有多股共振才算修复。持续收窄则核验退潮。",
        )
    if phase == "核心":
        if s["warning"]:
            return (
                "保留核心，防扩散收窄",
                "核对接力是否再次缩减和新封板是否出现。接力不足且上涨面收窄，转查分歧。",
            )
        return (
            "维持核心跟踪",
            "看前排接力和新增封板是否延续。只剩个股强、板块不再扩散时转查分歧。",
        )
    if phase == "观察":
        return (
            "先观察，待延续" if s["age"] == 1 else "保留到第三个有效收盘",
            "再有一个收盘同时满足涨幅、上涨面和多股响应才确认。第三个有效收盘仍未延续则到期。",
        )
    return ("暂不入池", "等待板块扩散与多股同向证据。")
