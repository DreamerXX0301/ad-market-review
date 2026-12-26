"""收盘排序对照。只准传入信号日已经可见的字段。不能访问行情目录、下一天或评价结果。"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal


@dataclass(frozen=True, slots=True)
class Signal:
    code: str
    times: int
    calm: bool
    locked: bool | None
    swing: float | None
    edge: float | None
    position: float | None
    rank: int | None = None
    board: Literal["seal", "risk", "other", "unknown"] = "unknown"

    @property
    def pool(self):
        if self.swing is None or self.edge is None or self.locked is None:
            return None
        return "calm" if self.calm else "repeat" if self.times >= 3 else None


def rerank(signals, order="focus", screen=False):
    """只改组内顺序。两组分别占首位，剩余先补低波，再补其余反复逆势。"""

    def key(s):
        tail = (s.swing, -s.edge)
        if order == "strength":
            tail = (-s.edge, s.swing)
        if order == "close":
            tail = (-(s.position or 0), *tail)
        return (-s.times, s.locked, *tail, s.code)

    def take(pool):
        return sorted((s for s in signals if s.pool == pool and (not screen or s.board != "risk")), key=key)

    calm, repeat = take("calm"), take("repeat")
    return (calm[:1] + repeat[:1] + calm[1:] + repeat[1:])[:3]


def contrast(picked, original, *, all_calm=True, skip_locked=False):
    """有三个复核位且缺封板时，用原排序中第一只可核验的非 ST 封板做对照。"""
    if len(picked) != 3 or any(s.board == "seal" for s in picked):
        return picked
    if all_calm and not all(s.calm for s in picked):
        return picked
    trial = next((s for s in original if s.board == "seal" and (not skip_locked or s.locked is False)), None)
    return picked[:2] + [trial] if trial else picked


def choices(signals):
    """先冻结名单，再取报价。往年纯价量无法复原封板及风险标记。"""
    assert len({s.code for s in signals}) == len(signals)
    focus = rerank(signals)
    result = {"focus": focus, "strength": rerank(signals, "strength"), "close": rerank(signals, "close")}
    if all(s.rank is not None and s.board != "unknown" for s in signals):
        old = sorted(signals, key=lambda s: s.rank)
        assert [s.rank for s in old] == list(range(1, len(old) + 1))
        screened = rerank(signals, screen=True)
        result.update(
            original=old[: len(focus)],
            screen=screened,
            third=contrast(focus, old),
            openThird=contrast(focus, old, skip_locked=True),
            broad=contrast(focus, old, all_calm=False),
            dual=contrast(screened, old),
        )
    for rows in result.values():
        assert len(rows) <= len(focus) <= 3 and len({r.code for r in rows}) == len(rows)
    return {name: [s.code for s in rows] for name, rows in result.items()}
