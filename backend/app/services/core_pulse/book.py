"""Bounded replay. Build the date prefix before evaluating a signal, never from tomorrow's pool."""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime
from threading import RLock
from types import MappingProxyType

from . import rules
from .sources import (
    CHINA,
    CLOSE_DAYS,
    ERRORS,
    SLOTS,
    Frame,
    _day,
    available,
    close_rows,
    load_capture,
    load_close,
    prices_by_day,
    release_idle_sources,
    source,
)
from .taxonomy import scopes

_index = OrderedDict()
_lock = RLock()
# A close includes today. An intraday replay ends on yesterday's close and
# starts one session earlier. Each day depends on the previous result, so
# losing either prefix's first entry invalidates the rest of that prefix.
SESSION_LIMIT = 2 * CLOSE_DAYS + len(SLOTS) - 1
_NO_BARS = MappingProxyType({})


def release_idle_history():
    with _lock:
        _index.clear()
    release_idle_sources()


@dataclass(slots=True)
class Book:
    date: str
    slot: str
    known: datetime
    receipts: dict
    history: list[rules.Day]
    prior: Frame | None
    live: list[rules.Day | None]
    errors: dict
    evidence: tuple | None = None  # shared only within this one API request

    @property
    def selected(self):
        if self.slot == "close":
            return (
                self.history[-1]
                if self.history and self.history[-1].date == self.date
                else None
            )
        return self.live[-1] if self.live else None

    @property
    def previous(self):
        return (
            self.history[:-1]
            if self.slot == "close" and self.selected
            else self.history
        )

    @property
    def sequence(self):
        return [*self.previous, self.selected] if self.selected else self.previous


def _session(frame, bars, past, adjacent=None):
    from .members import roll

    prev = past[-1] if past else None
    key = (frame, id(bars), id(prev), id(adjacent))
    with _lock:
        if key in _index:
            entry = _index[key]
            if entry[0].bars is bars and entry[1] is prev and entry[2] is adjacent:
                _index.move_to_end(key)
                return entry[0]
        spec = (
            prev.scope
            if prev and frame.topics is prev.frame.topics
            else scopes(frame.topics)
        )
        day = rules.assess(frame, bars, spec, past, adjacent)
        roll(day, past)
        _index[key] = (day, prev, adjacent)
        while len(_index) > SESSION_LIMIT:
            _index.popitem(last=False)
        return day


def collect(date, slot="latest", *, replay=False, now=None):
    return next(collect_steps(date, slot, replay=replay, now=now))


def collect_steps(date, slot, *, replay=False, now=None, inputs=None):
    """One algorithm for requests and preparation. Only idle work yields
    pauses, never with a connection, file lock or replay lock held.
    """
    if not _day(date) or slot not in (*SLOTS, "latest"):
        raise ValueError("请选择有效的观察日和档位")
    now = now or datetime.now(CHINA)
    if date > now.date().isoformat():
        raise ValueError("观察日不能晚于今天")
    receipts = available(date, now)
    selected = next(reversed(receipts), "close") if slot == "latest" else slot
    # For every intraday slot the same-day close is outside the SQL query.
    before = now if selected == "close" else min(now, source.opening(date))
    rows = close_rows(date, before, include=selected == "close")
    trace = {}
    if inputs is not None:
        trace["inputs"] = inputs
        inputs.rows = [tuple(row) for row in rows]
    errors, shared, catalogs, frames = {}, {}, {}, []
    for i, row in enumerate(rows):
        day = row["trade_date"]
        try:
            f = load_close(row, shared, catalogs, **trace)
            if source.local_time(f.available) > before:
                raise ValueError("尚未发布")
            frames.append(f)
        except ERRORS:
            errors[day] = "指定日原始收盘文件、回执或价格校验失败"
        if inputs is not None and i % 4 == 3:
            yield None
    bars = prices_by_day([f.day for f in frames], **trace)
    if inputs is not None:
        yield None
    series, prior = [], None
    for i, f in enumerate(frames):
        if f.day < date:
            prior = f
        if not f.topics and f.available[:10] > f.day and f.day != date:
            # The stock close can align previous prices but a later catalogue
            # is not evidence that those themes existed on the price date.
            continue
        if series and (
            len(f.calendar) < 2
            or f.calendar[-2] != series[-1].date
            or source.local_time(series[-1].frame.available) > source.opening(f.day)
        ):
            errors[f.day] = "前一交易日证据不连续，阶段从该日重新累计"
            series = []
        series.append(_session(f, bars.get(f.day) or _NO_BARS, series))
        if inputs is not None and i % 6 == 5:
            yield None
    selected_close = selected == "close" and series and series[-1].date == date
    past = series[:-1] if selected_close else series
    if selected_close and (
        not prior
        or len(series[-1].frame.calendar) < 2
        or prior.day != series[-1].frame.calendar[-2]
    ):
        prior = None
        past = []
    live = []
    if replay or selected != "close":
        for index, at in enumerate(SLOTS[: min(9, SLOTS.index(selected) + 1)]):
            current = None
            if at in receipts:
                try:
                    capture = load_capture(date, at, prior, now, **trace)
                    if capture:
                        adjacent = live[-1] if live and index != 6 else None
                        current = _session(capture, capture.sectors, past, adjacent)
                except ERRORS:
                    errors[at] = "盘口原件、时点或任务回执未通过核验"
            live.append(current)
            if inputs is not None and index % 3 == 2:
                yield None
    yield Book(date, selected, now, receipts, series, prior, live, errors)
