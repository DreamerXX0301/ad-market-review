"""时点内的识别。每次只接收截至当天的数据与当时公布的成员；收益核对另算。"""

from __future__ import annotations

import itertools
import re
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import lru_cache
from statistics import median

import numpy as np

from . import ranking, reasons, stages
from .prices import AMOUNT, CLOSE
from .sources import st
from .taxonomy import norm, terms


@dataclass(frozen=True)
class Rules:
    # 参数组用于事先定义的邻域检查，不按回报挑选。
    concentration: float = 2.0
    core_drop: float = 2 / 3
    solo_premium: float = 4.0
    solo_ret: float = 6.0
    max_loss: float = 6.0
    solo_up: float = 0.6
    double_only: bool = False


def rnd(v, digits=2):
    return round(float(v), digits) if v is not None and np.isfinite(v) else None


def pct(a, b):
    return (a / b - 1) * 100 if a and b and b > 0 else None


def ratio(a, b):
    return 100 * a / b if a is not None and b is not None and b > 0 else None


def finite(values):
    return [float(a) for a in values if a is not None and np.isfinite(a)]


def mid(items):
    seq = finite(items)
    return median(seq) if seq else None


def warm_markets(w, records):
    result = []
    before = None
    for d, group, market in records:
        if "soft" in market:
            result.append(market)
            before = market["breadth"]
            continue
        j = w.days.index(d)
        prev = w.rows[j - 1][:, CLOSE]
        close = w.rows[j][:, CLOSE]
        ok = ~w.blocked[j] & np.isfinite(prev) & np.isfinite(close) & (prev > 0)
        if not ok.any():
            result.append({"soft": None, "median": None})
            before = None
            continue
        p = (close[ok] / prev[ok] - 1) * 100
        up, down = market["limits"], market["falls"]
        pct = round(float((p > 0).mean()) * 100, 1)
        verified = up is not None and down is not None
        weak = (
            pct <= 35
            or before is not None
            and pct < 45
            and before - pct >= 20
            or verified
            and down > 0
            and down >= up
        )
        result.append(
            {
                "soft": True if weak else False if verified else None,
                "median": rnd(np.median(p), 5),
            }
        )
        before = pct
    return result


class Today:
    """前五日强弱、名册与前排。价格使用与观察日一致的收盘版本。"""

    def __init__(self, day, past, early):
        f = day.frame
        w = f.window
        self.recent = True
        self.date = day.date
        self.q = day.market
        self.soft = self.q["soft"]
        self.ids, self.idx = w.symbols, w.pos
        history = list(reasons.reasons_for(day, past, early, 6))
        self.lists = [
            {x: r for x, r in (g or {}).items() if x in self.idx}
            for _, g, _ in history[-5:]
        ]
        self.today = self.lists[-1]
        self.coverage = [g is not None for _, g, _ in history[-5:]]
        self.list_known = self.coverage[-1]
        self.full = all(self.coverage)
        self.groups = []
        broad = {
            text
            for s in day.signals.values()
            if s["scope"] not in ("industry", "concept", "branch")
            for text in (s["name"], norm(re.sub(r"\(.*?\)", "", s["name"])))
        }
        for group in self.lists:
            table = defaultdict(set)
            for x, item in group.items():
                for tag in terms(item["why"], broad):
                    table[tag].add(x)
            self.groups.append(table)
        self.now = self.groups[-1]
        self.together = {
            x for names in self.now.values() if len(names) >= 2 for x in names
        }
        self.prior_shared = [
            {x for names in tab.values() if len(names) >= 2 for x in names}
            for tab in self.groups[:-1]
        ]
        self.history = Counter(x for s in self.lists for x in s)
        self.market = warm_markets(w, history)[-5:]
        self.names = (f.names, {})
        self.comparison = {}
        self.live_universe = {
            x for x in f.changes if f.names.get(x) and not st(f.names[x])
        }
        self._boards(day, past, early)
        self.v = np.stack([row[:, CLOSE] for row in w.rows])
        with np.errstate(invalid="ignore", divide="ignore"):
            self.p = (self.v[-1] / self.v[-2] - 1) * 100
        self.p[w.blocked[-1]] = np.nan
        self.flow = np.stack([r[:, AMOUNT] / 1e8 for r in w.rows[-2:]])
        self.close = self.v[-1]
        self.sh = np.asarray(f.history.get("000001.SH", [None] * 6)[-6:], dtype=float)

        self.fall = self.sh[1:] < self.sh[:-1]
        self.relative = self.p - self.q["median"]
        with np.errstate(invalid="ignore", divide="ignore"):
            self.change = self.v[-5:] / self.v[-6:-1] * 100 - 100
            self.change[w.blocked[-5:]] = np.nan
            self.r5 = (self.v[-1] / self.v[-6] - 1) * 100
            self.r10 = (self.v[-1] / self.v[-11] - 1) * 100
            self.dd = (
                np.min(
                    self.v[-6:] / np.maximum.accumulate(self.v[-6:], axis=0) - 1, axis=0
                )
                * 100
            )
            self.gap = (self.close / np.max(self.v[-6:], axis=0) - 1) * 100
            self.ma5 = np.mean(self.v[-5:], axis=0)
        invalid = ~np.isfinite(self.change).all(axis=0)
        self.r5[invalid] = np.nan
        self.dd[invalid] = np.nan
        self.gap[invalid] = np.nan
        self.r10[
            ~np.isfinite(self.v[-11:]).all(axis=0) | w.blocked[-10:].any(axis=0)
        ] = np.nan
        self.ma5[~np.isfinite(self.change[-4:]).all(axis=0)] = np.nan
        # 逆势次数使用严格的沪指下跌日；抗压频率使用有证据的市场弱势日。
        weak_mask = np.asarray([q["soft"] is True for q in self.market])
        self.stress = int(weak_mask.sum())
        self.red = (self.change[-len(weak_mask) :][weak_mask] > 0).sum(axis=0)
        self.reverse = (self.change[self.fall] > 0).sum(axis=0)
        self.place = {}
        for w, vector in ((5, self.r5), (10, self.r10)):
            pool = np.sort(vector[np.isfinite(vector)])
            self.place[w] = (
                len(pool),
                len(pool) + 1 - np.searchsorted(pool, vector, side="right"),
            )
        self._sector = {}

    def _boards(self, day, past, early):
        self.rosters = {k: t["symbols"] for k, t in day.frame.topics.items()}
        self.board, self.backed = {}, set()
        self.live_links = defaultdict(list)
        self.reasons, self.attribution = defaultdict(set), defaultdict(set)
        self.snaps = {"press": [], "repairs": {}}
        y = past[-1] if past else None
        track = None
        for k, s in day.signals.items():
            if (
                s["scope"] not in ("concept", "industry")
                or not s["n"]
                or s["n"] < 8
                or s["p"] is None
            ):
                continue
            self.board[k] = (rnd(s["p"], 5), s["u"], s["n"], s["h"])
            for x in self.rosters[k]:
                self.live_links[x].append(k)
            pulse_stage = day.raw_stages.get(k, s["stage"])
            if s["full"] or s["qualified"] and not s["warning"]:
                self.backed.update(self.rosters[k])
            old = y.signals.get(k, {}) if y else {}
            if (
                s["qualified"]
                and old.get("h") is not None
                and s["h"] > old["h"]
                and old.get("breadth") is not None
                and s["breadth"] > old["breadth"]
                and s["fresh"]
            ):
                self.snaps["repairs"][k] = (
                    pulse_stage if pulse_stage == "回流修复" else "重新扩散",
                    old["h"],
                    s["h"],
                    s["fresh"],
                )
            if not y or not (s["warning"] or pulse_stage in ("分歧调整", "退潮")):
                continue
            prior = (
                y.good
                & y.frame.topics.get(k, {}).get("symbols", set())
                & self.idx.keys()
            )
            if len(prior) < 2:
                continue
            if track is None:
                track = reasons.trending(
                    y, list(reasons.reasons_for(y, past[:-1], early))
                )
            search = reasons.matches(s["name"])
            for g in self.lists:
                for x, item in g.items():
                    if search(item["why"]):
                        self.reasons[item["why"]].add(k)
                        self.attribution[x].add(k)
            self.snaps["press"].append(
                {
                    "k": k,
                    "prior": prior,
                    "stage": pulse_stage,
                    "trend": track & self.idx.keys(),
                    "h": s["h"],
                    "y": y.signals.get(k, {}).get("h"),
                    "p": s["p"],
                    "u": s["u"],
                    "n": s["n"],
                }
            )

    def label(self, x):
        if self.names:
            return self.names[1].get(x) or self.names[0].get(x) or x
        return next((row[x]["n"] for row in reversed(self.lists) if x in row), x)

    def best_sector(self, x):
        if x not in self._sector:
            groups = [k for k in self.live_links.get(x, []) if k in self.board]
            self._sector[x] = max(
                groups, key=lambda k: (self.board[k][0], k), default=None
            )
        return self._sector[x]

    def story(self, x):
        r = self.idx[x]
        seal = self.today.get(x, {})
        rec = {
            "x": x,
            "n": self.label(x),
            "p": rnd(self.p[r]),
            "plus": rnd(self.relative[r]),
            "v": rnd(self.flow[1, r]),
            "ret": rnd(self.r5[r]),
            "ten": rnd(self.r10[r]),
            "dd": rnd(self.dd[r]),
            "gap": rnd(self.gap[r]),
            "red": int(self.red[r]) if np.isfinite(self.r5[r]) else None,
            "rev": int(self.reverse[r]) if np.isfinite(self.r5[r]) else None,
            "height": seal.get("h"),
            "opened": seal.get("breaks"),
            "tm": seal.get("tm"),
            "n5": self.history[x] if self.full else None,
            "hit": x in self.today if self.list_known else None,
            "price": rnd(self.close[r]),
            "ma": rnd(self.ma5[r]),
            "reason": seal.get("why") or "",
        }
        for w, vector in ((5, self.r5), (10, self.r10)):
            _total, places = self.place[w]
            rec["rank" + str(w)] = int(places[r]) if np.isfinite(vector[r]) else None
        if self.recent:
            k = self.best_sector(x)
            if k:
                rec["top"] = [k, *self.board[k]]
        return rec

    def shares(self, x, basket):
        # 锁定同一批股票，前后两日均有成交额才给变化。只计算成交占比，不推断买卖方向。
        if len(basket) < 2 or x not in basket:
            return [None, None]
        subtotal = self.flow[:, [self.idx[t] for t in sorted(basket)]].sum(axis=1)
        return [rnd(ratio(self.flow[h, self.idx[x]], subtotal[h])) for h in (0, 1)]

    def theme(self, par):
        found = {}
        if not self.full or self.soft is not True:
            return found
        for group, today in self.now.items():
            if len(today) < 2:
                continue
            prev = [g.get(group, set()) for g in self.groups[:-1]]
            repeat = set.union(*prev) & today
            if len(repeat) >= 2 or not par.double_only and prev[-1] & today:
                found[group] = today
        return found

    def core_opportunities(self, par):
        # 统一历史组只使用此前四份完整原文与当日封板。不引用现行成员表。
        if self.full:
            for tag, prev in self.groups[-2].items():
                if len(prev) < 3:
                    continue
                history = [t.get(tag, set()) for t in self.groups[:-2]]
                if not any(len(t) >= 2 for t in history):
                    continue
                today = self.now.get(tag, set())
                if len(today) > len(prev) * par.core_drop:
                    continue
                early = {
                    x
                    for x in prev
                    if (self.lists[-2][x]["h"] or 0) >= 2
                    or any(x in g for g in history)
                }
                yield {
                    "kind": "reason",
                    "tag": tag,
                    "old": len(prev),
                    "now": len(today),
                    "roster": prev,
                    "first": early,
                    "outside": set(),
                    "rel": None,
                    "phase": "原文组收缩",
                }
        if not self.recent:
            return
        # 主线还要核对昨日已封板和原有趋势股，不把名册外归因股补进板块统计。
        for b in self.snaps["press"]:
            prev = set(b["prior"])
            if len(prev) < 2 or b["p"] is None or b["h"] is None or not b["y"]:
                continue
            if b["h"] > b["y"] * par.core_drop and not (
                b["u"] <= b["n"] * 0.5 and b["h"] < b["y"]
            ):
                continue
            k = b["k"]
            # 只有名册交集时不从所有趋势股中补人；需在当时的原文里见过这一方向。
            trend = {x for x in b["trend"] if k in self.attribution[x]}
            early = {
                x
                for x in prev
                if (self.lists[-2][x]["h"] or 0) >= 2
                or sum(x in day for day in self.lists[:-1]) >= 2
            }
            yield {
                "kind": "board",
                "tag": k,
                "old": b["y"],
                "now": b["h"],
                "roster": prev,
                "first": early | trend,
                "outside": trend - set(self.rosters[k]),
                "rel": b["p"],
                "phase": b["stage"],
            }

    def strong_core(self, par):
        held, all_peers = defaultdict(list), set()
        for f in self.core_opportunities(par):
            prior = f["roster"]
            usable = [x for x in sorted(prior) if np.isfinite(self.p[self.idx[x]])]
            if len(usable) < max(2, len(prior) * 0.8):
                continue
            all_peers.update(usable)
            for x in sorted(f["first"]):
                j = self.idx[x]
                if self.recent and x not in self.live_universe:
                    continue
                if not (
                    self.p[j] > 0
                    and self.relative[j] >= par.concentration
                    and self.close[j] >= self.ma5[j]
                    and self.gap[j] >= -3
                    and self.r5[j] > 0
                ):
                    continue
                if f["rel"] is not None and self.p[j] - f["rel"] < par.concentration:
                    continue
                peers = [self.p[self.idx[t]] for t in usable if t != x]
                peer = median(peers)
                if self.p[j] - peer < par.concentration:
                    continue
                # 旧名册外不计算板块成交占比。这里的分母是固定的比较组。
                denom = prior | {x}
                direct = f["kind"] == "reason" or f["tag"] in self.attribution[x]
                proof = {
                    "kind": f["kind"],
                    "tag": f["tag"],
                    "old": f["old"],
                    "now": f["now"],
                    "direct": direct,
                    "peer": rnd(peer),
                    "others": len(peers),
                    "ex": rnd(self.p[j] - peer),
                    "rel": rnd(f["rel"]),
                    "outside": x in f["outside"],
                    "origin": "昨日封板" if x in prior else "趋势观察",
                    "phase": f["phase"],
                    "share": self.shares(x, denom),
                }
                if self.recent:
                    name = f["kind"] + "|" + f["tag"]
                    # 对照股优先选择昨日连板较高的同伴，顺序冻结在昨日。停牌 / 公司行动保留原组资格。
                    if name not in self.comparison:
                        self.comparison[name] = [
                            [
                                z,
                                self.lists[-2][z]["h"],
                                rnd(self.p[self.idx[z]]),
                                z in self.today if self.list_known else None,
                            ]
                            for z in sorted(
                                prior,
                                key=lambda z: (
                                    -(self.lists[-2][z]["h"] or 0),
                                    self.lists[-2][z]["tm"] or "99",
                                    z,
                                ),
                            )
                        ]
                    if direct:
                        for u, g in enumerate(reversed(self.lists)):
                            why = g.get(x, {}).get("why")
                            if not why:
                                continue
                            if (
                                x in self.groups[-1 - u].get(f["tag"], set())
                                if f["kind"] == "reason"
                                else f["tag"] in self.reasons.get(why, [])
                            ):
                                proof["cite"] = [-u, why]
                                break
                        if not proof.get("cite"):
                            continue
                held[x].append(proof)
        for rows in held.values():
            rows.sort(
                key=lambda r: (
                    not r["direct"],
                    r["kind"] != "board",
                    r["phase"] == "退潮",
                    -r["old"],
                    -r["ex"],
                    r["tag"],
                )
            )
        return dict(held), all_peers

    def first_defense(self, x, par):
        # 必须另有一个弱市日，同股独自逆势。缺整份清单或同一理由下还有同伴，不作独立证据。
        j = self.idx[x]
        prior = []
        for n, q in enumerate(self.market[:-1]):
            if not q["soft"] or not self.coverage[n] or x in self.prior_shared[n]:
                continue
            p = self.change[n - len(self.market), j]
            if p >= 3 and p - q["median"] >= par.solo_premium:
                prior.append([n - len(self.market) + 1, rnd(p), q["median"]])
        return prior

    def solo_strength(self, par):
        # 训练和复算均不使用票名、事后板块或次日行情。
        if not self.list_known or self.soft is not True or self.stress < 2:
            return set()
        n, ranks = self.place[5]
        eligible = (
            (self.p >= 3)
            & (self.relative >= par.solo_premium)
            & (self.r5 >= par.solo_ret)
            & (ranks <= np.ceil(n * 0.10))
            & (self.close >= self.ma5)
            & (self.dd >= -par.max_loss)
            & (self.red >= 2)
            & (self.red >= par.solo_up * self.stress)
            & (self.flow[1] > 0)
        )
        return {self.ids[z] for z in np.flatnonzero(eligible)}

    def evaluate(self, par):
        hot = self.theme(par)
        theme_ids = {x for g in hot.values() for x in g}
        held, prior = self.strong_core(par)
        reason = {x for x, ev in held.items() if any(v["kind"] == "reason" for v in ev)}
        solo_eligible = self.solo_strength(par)
        # 年内原文只能验证当日封板的独立线索，不能倒推往日板块归属。
        alone = (solo_eligible & self.today.keys()) - self.together - reason
        market = set()
        if self.recent:
            for x in sorted(
                (solo_eligible & self.live_universe)
                - held.keys()
                - self.together
                - self.backed
            ):
                k = self.best_sector(x)
                if k and self.p[self.idx[x]] - self.board[k][0] >= 2:
                    market.add(x)
        earlier = {x: self.first_defense(x, par) for x in sorted(alone | market)}
        phase = {x for x in earlier if earlier[x]}
        return {
            "hot": hot,
            "theme": theme_ids,
            "held": held,
            "core": set(held),
            "reason": reason,
            "solo": market & phase,
            "isolated": alone & phase,
            "prior": prior,
            "strength": solo_eligible,
            "earlier": earlier,
            "new": market - phase,
            "initial": alone - phase,
        }

    def order(self, x):
        a = self.idx[x]

        def nz(n):
            return float(n) if np.isfinite(n) else -1000

        return (
            -(self.today.get(x, {}).get("h") or 0),
            -self.red[a].item(),
            -nz(self.relative[a]),
            -nz(self.r5[a]),
            x,
        )


def groups_for(frame, picked):
    return [
        [name, sorted(names, key=frame.order)]
        for name, names in sorted(
            picked["hot"].items(), key=lambda pair: (-len(pair[1]), pair[0])
        )
    ]


def focus_lists(t, p):
    # 只排序当日能看见的数据。重复归属保留依据，展示不重复占位。
    def key(x):
        ev = p["held"][x][0]
        return (
            not ev["direct"],
            -(t.today.get(x, {}).get("h") or 0),
            ev["origin"] != "昨日封板",
            -ev["ex"],
            t.order(x),
        )

    def solo_key(x):
        return (
            -(t.today.get(x, {}).get("h") or 0),
            -len(p["earlier"][x]),
            -t.red[t.idx[x]].item(),
            -t.r5[t.idx[x]].item(),
            -t.relative[t.idx[x]].item(),
            x,
        )

    return {
        "theme": sorted(p["theme"], key=t.order),
        "core": sorted(p["core"], key=key),
        "solo": sorted(p["solo"], key=solo_key),
        "new": sorted(p["new"], key=t.order),
    }


def leaving(t, p, x, mode):
    a = t.idx[x]
    if not np.isfinite(t.p[a]):
        return "当日无可比涨跌幅"
    if mode == "theme":
        if not t.soft:
            return "市场不再满足弱势条件"
        if x not in t.today:
            return "未再封板"
        return "同理由联动不足"
    if x not in t.live_universe:
        return "交易状态或报价不可比"
    if mode == "core":
        if x in p["solo"]:
            return "转为独立走强"
        if t.p[a] <= 0:
            return "当日未收涨"
        if t.relative[a] < 2:
            return "领先全场中位不足 2 个百分点"
        if not (t.close[a] >= t.ma5[a] and t.gap[a] >= -3 and t.r5[a] > 0):
            return "五日趋势或距高点条件未满足"
        if x in p["prior"]:
            return "相对同伴优势或此前前排证据不足"
        return "原组不再符合收缩或前排条件"
    if not t.soft:
        return "不再是弱市，停止独立计数"
    if x in p["held"]:
        return "转入核心观察"
    if x in t.together:
        return "当日出现同理由联动"
    if x in t.backed:
        return "已有强板块共同走强"
    if not np.isfinite(t.r5[a]):
        return "近五日行情缺口"
    if t.p[a] < 3 or t.relative[a] < 4:
        return "当日涨幅或相对优势不足"
    if x in p["new"]:
        return "前次逆势已滚出窗口"
    if t.stress < 2 or t.red[a] < 2 or t.red[a] < 0.6 * t.stress:
        return "弱市上涨次数未达标"
    if x in p["strength"]:
        return "缺少板块对照或领先板块不足"
    return "五日涨幅、排名、回撤或均线条件未满足"


def departure(t, p, prior, x, mode):
    """离开上日条件、股价走弱、原组修复是三件事。去向只解释移出，不改信号。"""
    if x not in t.idx:
        return {
            "x": x,
            "n": prior["n"],
            "p": None,
            "why": "当日无可比报价",
            "state": "待核对",
        }
    a = t.idx[x]
    note = leaving(t, p, x, mode)
    item = {"x": x, "n": t.label(x), "p": rnd(t.p[a]), "why": note}
    if item["p"] is None or x not in t.live_universe:
        return dict(item, state="待核对")
    for group, name in [("core", "转核心"), ("theme", "转题材"), ("solo", "转独立")]:
        if group != mode and x in p[group]:
            return dict(item, state=name, move=group)
    if mode == "core":
        evidence = prior["proof"]
        for e in evidence:
            k = e["tag"]
            if e["kind"] == "board" and k in t.snaps["repairs"]:
                phase, old, h, fresh = t.snaps["repairs"][k]
                return dict(
                    item,
                    state=phase,
                    board=k,
                    detail=f"封板 {old} → {h} 只，新增 {fresh} 只",
                )
        for e in evidence:
            if e["kind"] != "reason":
                continue
            k = e["tag"]
            now = t.now.get(k, set())
            if len(now) >= 2 and len(now) > e["now"] and x in now:
                return dict(
                    item,
                    state="同组回暖",
                    reason=k,
                    detail=f"同理由封板 {e['now']} → {len(now)} 只",
                )
        if (
            note == "原组不再符合收缩或前排条件"
            and evidence[0]["kind"] == "reason"
            and evidence[0]["now"] < 3
        ):
            note = f"昨日{evidence[0]['tag']}只余 {evidence[0]['now']} 只，不足 3 只"
            item["why"] = note
    if x in p["new"]:
        return dict(item, state="转初筛")
    if (
        t.p[a] > 0
        and t.relative[a] >= 2
        and t.close[a] >= t.ma5[a]
        and t.gap[a] >= -3
        and t.r5[a] > 0
    ):
        return dict(
            item,
            state="仍强留观",
            detail=f"仍领先全场 {t.relative[a]:.2f} 个百分点，守住 MA5",
        )
    return dict(item, state="当日收跌" if t.p[a] < 0 else "条件解除")


def build_view(t, p, previous, prior_seen):
    ranked = focus_lists(t, p)
    data = {}
    for x in sorted(set(itertools.chain.from_iterable(ranked.values()))):
        row = t.story(x)
        if x in p["held"]:
            row["proof"] = p["held"][x]
        if x in p["theme"]:
            row["theme"] = [
                [g, t.shares(x, set.union(*(day.get(g, set()) for day in t.groups)))]
                for g, v in sorted(p["hot"].items())
                if x in v
            ]
        if x in p["earlier"]:
            row["prior"] = p["earlier"][x]
        data[x] = row
    changes = {}
    for mode in ("theme", "core", "solo"):
        old = previous["rank"][mode] if previous else []
        gone = [
            departure(t, p, previous["rows"][x], x, mode)
            for x in old
            if x not in ranked[mode]
        ]
        entered = {
            x: "起始记录"
            if not previous
            else "回归"
            if x in prior_seen[mode]
            else "新增"
            for x in ranked[mode]
            if x not in old
        }
        changes[mode] = {"gone": gone, "added": entered}
        prior_seen[mode].update(ranked[mode])
    ranks = [t.place[w][0] for w in (5, 10)]
    return {
        "rows": data,
        "rank": ranked,
        "moves": changes,
        "peers": t.comparison,
        "stress": t.stress,
        "sh": int(t.fall.sum()),
        "median": rnd(t.q["median"]),
        "n": ranks,
        "screened": len(t.live_universe),
        "seals": len(t.today),
        "soft": t.soft,
    }


def advance(day, t, p, previous, i, rank):
    seeds = {x: mode for mode in ("solo", "new") for x in p[mode]}
    known = {
        x
        for x, r in previous.items()
        if i - r["seed"]["since"] <= stages.BASE.watch_days
    }
    w = day.frame.window
    ticks = np.stack(w.rows[-7:])
    depth = stages.market_rank(ticks[:, :, AMOUNT])

    def evidence(x):
        if x not in t.live_universe:
            return None
        return stages.read_evidence(
            6, t.idx[x], ticks, w.blocked[-7:], depth, t.q["median"]
        )

    proof = stages.original_proofs(t, p, known | set(seeds))
    rows = stages.advance(i, previous, seeds, evidence, proof)
    for x, rec in rows.items():
        rec.update(
            n=t.label(x),
            seal=x in t.today if t.list_known else None,
            source=t.list_known,
            venue=day.frame.venues.get(x, "待核"),
        )
        if x in seeds:
            rec["times"] = len(p["earlier"][x]) + 1
    stages.add_focus(rows, previous, t.flow[1], t.flow[0], t.idx)
    signals = []
    for n, x in enumerate(rank["solo"], 1):
        r = rows[x]
        flag = "seal" if r["seal"] else "risk" if x in day.frame.up else "other"
        signals.append(
            ranking.Signal(
                x,
                r["times"],
                bool(r.get("ready")),
                r.get("lock"),
                r.get("swing"),
                r.get("edge"),
                r.get("pos"),
                n,
                flag if t.list_known else "unknown",
            )
        )
    return rows, ranking.choices(signals)


def series(history):
    if not history:
        return []
    early = reasons.warmup(history)
    # Revalidate the bounded source slice before a cache hit.
    key = tuple(
        sorted(
            (k, v[0], v[1], tuple((x, *r.values()) for x, r in v[2].items()))
            for k, v in early.items()
        )
    )
    return _series(tuple(history), key)


@lru_cache(4)
def _series(history, key):
    early = {
        k: (
            stamp,
            n,
            {
                x: {"n": name, "h": h, "why": why, "tm": tm, "breaks": b}
                for x, name, h, why, tm, b in data
            },
        )
        for k, stamp, n, data in key
    }
    return next(result for result in series_steps(history, early) if result is not None)


def series_steps(history, early):
    """One calculation for both paths. Idle preparation must not pin books in _series."""
    previous, states, seen, result = None, {}, defaultdict(set), []
    for i, day in enumerate(history):
        yield
        if (
            not day.frame.window
            or len(day.frame.window.rows) < 11
            or not day.frame.closed
            or day.market["median"] is None
        ):
            previous, states = None, {}
            result.append(None)
            continue
        t = Today(day, history[:i], early)
        p = t.evaluate(Rules())
        v = build_view(t, p, previous, seen)
        states, orders = advance(day, t, p, states, i, v["rank"])
        for x, row in v["rows"].items():
            row["venue"] = day.frame.venues.get(x, "待核")
        v.update(
            stages=states,
            orders=orders,
            date=day.date,
            coverage=t.coverage,
            groups=groups_for(t, p),
            issue=day.issue,
            source=day.frame.available,
        )
        result.append(v)
        previous = v
    yield result
