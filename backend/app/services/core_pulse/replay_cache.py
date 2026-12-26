"""Local replay projections. Only the idle worker writes the rolling window.

A close replay includes every intraday capture, unlike a closing overview.
A pinned intraday slot is built from the previous close, never by trimming
the completed day's tape. Both reads must verify their own original prefix.
"""
from __future__ import annotations

import base64
from dataclasses import replace
from datetime import datetime
import json
from threading import Lock
import zlib

from app.core import digest, published_dir
from app.services import pane_read_cache
from app.services.chart_read_cache import ChartReadCache

from . import book, dashboard, desk, replay_themes, rotation, sources

FORMAT = "pulse-replay-v3"
# Old tapes remain usable while the idle worker adds this optional projection.
_ROTATION = "concept-gain-1d-v1"
_MAX_PART = 4 * 1024 * 1024
CACHE_ERRORS = (*dashboard._CACHE_ERRORS, zlib.error)
_recent = ChartReadCache(entries=16, bytes_limit=8 * 1024 * 1024)
# Same-view requests share a cold build. Fixed stripes avoid retaining a
# per-symbol lock table. Prepared reads never queue behind a cold build.
_builds = tuple(Lock() for _ in range(32))


def _pack(value):
    raw = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    if len(raw) > _MAX_PART:
        raise ValueError("回顾单档超出缓存容量")
    return base64.b64encode(zlib.compress(raw, level=5)).decode("ascii")


def _unpack(value):
    decoder = zlib.decompressobj()
    raw = decoder.decompress(base64.b64decode(value, validate=True), _MAX_PART + 1)
    if len(raw) > _MAX_PART or not decoder.eof or decoder.unused_data:
        raise ValueError("回顾缓存不完整或超出容量")
    return json.loads(raw)


def _proof(day, slot, now):
    token = dashboard._current_token(day, slot, now, replay=True)
    return digest((FORMAT, token)) if token else None


def _stored(day, slot, now):
    path = pane_read_cache.pulse_path(day, slot, replay=True)
    if not path.is_file():
        return None
    token = _proof(day, slot, now)
    block = pane_read_cache.pulse_block(path, token) if token else None
    if (not block or block["date"] != day or block["slot"] != slot
            or sources.source.local_time(block["known_from"]) > now
            or not dashboard._files_match(_unpack(block["files"]))):
        return None
    return block


def _compare_frame(current, previous, tick):
    """Reuse the exact single-board projection and the day's event order.

    Store only references to the full non-ST list. Using raw membership here
    would bypass roster validity, the incomplete-list rules and reason checks.
    """
    if not current:
        return None
    indexes = {row["id"]: i for i, row in enumerate(tick["events"])}
    # A comparison reads one small group, not hundreds of unrelated boards.
    groups, boards = [], {}
    codes = sorted(current.signals)
    for code in codes:
        data = replay_themes.at_point(current, previous, code)
        data["events"] = [indexes[row["id"]] for row in data["events"]]
        for theme in data["themes"]:
            theme["stocks"] = [(indexes[row["id"]], row["direct"]) for row in theme["stocks"]]
        data["topic"] = desk.point(current, code)
        boards[code] = data
        if len(boards) == 64 or code == codes[-1]:
            groups.append((code, _pack(boards)))
            boards = {}
    return groups


def _select(block, code, with_overview):
    tape = _unpack(block["tape"])
    day, slot = block["date"], block["slot"]
    ticks = tape["ticks"]
    slots = sources.SLOTS[:sources.SLOTS.index(slot) + 1]
    if ((tape["date"], tape["slot"], tape["code"]) != (day, slot, None)
            or tuple(t["slot"] for t in ticks) != slots or len(block["boards"]) != len(ticks)):
        raise ValueError("回顾时点不一致")
    if code:
        # Each cache read returns a fresh copy, including the tape.
        tape["code"] = code
        for tick, packed in zip(ticks, block["boards"]):
            if tick["missing"]:
                continue
            group = next((part for last, part in packed if code <= last), None)
            row = _unpack(group).get(code) if group else None
            if row is None:
                tick.update(topic=None, themes=[], events=[], eventsComplete=False)
                continue
            if row["topic"]["code"] != code:
                raise ValueError("回顾对照板块不一致")
            for theme in row["themes"]:
                theme["stocks"] = [
                    {**tick["events"][i], "direct": direct} for i, direct in theme["stocks"]
                ]
            row["events"] = [tick["events"][i] for i in row["events"]]
            tick.update(row)
    if not with_overview:
        return tape
    overview = _unpack(block["overview"])
    if (overview["date"], overview["slot"], overview["source"], overview["known"]) != (
        day, slot, ticks[-1].get("source"), not ticks[-1]["missing"]
    ):
        raise ValueError("回顾来源不一致")
    return {**overview, "initial_replay": tape}


def read_rotation(day, slot):
    """Use the exact verified prefix when the ordinary dashboard is not prepared."""
    now = datetime.now(sources.CHINA)
    if not sources._day(day) or day > now.date().isoformat() or slot not in sources.SLOTS:
        return None
    try:
        block = _stored(day, slot, now)
        if not block:
            return None
        result = _select(block, None, True)
        result.pop("initial_replay")
        if not result["known"]:
            # Only a recorded gap between two real receipts is prepared.
            # Its prefix includes the absence of this capture. Never attach
            # a ranking from a neighbouring slot to an empty overview.
            return result if slot != "close" else None
        if not block.get(_ROTATION):
            return None
        sheet = _unpack(block[_ROTATION])
        if (sheet["date"], sheet["slot"], sheet["scope"], sheet["metric"], sheet["span"]) != (
            day, slot, "concept", "gain", 1
        ):
            return None
        last = sheet["days"][-1]
        if (last["date"], last["slot"]) != (day, slot):
            return None
        return {**result, "initial_rotation": sheet}
    except CACHE_ERRORS:
        return None


def _eligible(view, inputs):
    # An empty slot inside a real timeline has a useful replay prefix too.
    # A late arrival changes the proof even if no other receipt changes.
    gap = (view.slot != "close" and not view.selected and any(view.live)
           and view.slot not in view.receipts and view.slot not in inputs.captures)
    # First-session reference-only rebindings can read an additional close
    # outside the ordinary manifest list. Do not persist an untracked dependency.
    return (dashboard._eligible(view, inputs, verified_gap=gap) and len(inputs.files) <= dashboard.MAX_FILES
            and not (view.prior and not view.prior.topics and inputs.captures))


def _build(day, slot, code, now):
    inputs = sources.ReplayInputs()
    view = next(b for b in book.collect_steps(day, slot, now=now, replay=True, inputs=inputs) if b)
    # A closing overview does not ordinarily read captures. Keep failures
    # of earlier captures in the tape, not in the independent close receipt.
    base = view
    if slot == "close" and view.errors:
        base = replace(view, live=[], errors={k: v for k, v in view.errors.items() if k not in sources.SLOTS})
    return view, inputs, desk.overview(base), desk.replay(view, code)


def read(day, slot, code, *, with_overview=False):
    """Return None to let the router use its ordinary validation and reader."""
    now = datetime.now(sources.CHINA)
    if not sources._day(day) or day > now.date().isoformat():
        return None
    if slot == "latest":
        slot = next(reversed(sources.available(day, now)), "close")
    if slot not in sources.SLOTS:
        return None
    try:
        block = _stored(day, slot, now)
        if block:
            return _select(block, code, with_overview)
    except CACHE_ERRORS:
        pass
    key = sources.sqlite_path(), published_dir(), day, slot, code
    with _builds[hash(key) % len(_builds)]:
        try:
            cached = _recent.read(key)
            if cached:
                proof, known, files, overview, tape = cached
                if (sources.source.local_time(known) <= now and _proof(day, slot, now) == proof
                        and sources._valid(files)):
                    return {**overview, "initial_replay": tape} if with_overview else tape
            view, inputs, overview, tape = _build(day, slot, code, now)
            if _eligible(view, inputs):
                token, meta = dashboard._receipt(view, inputs, 1, replay=True)
                proof = digest((FORMAT, token))
                if proof != _proof(day, slot, now) or not sources._valid(inputs.files):
                    return None
                _recent.remember(key, (proof, meta["known_from"], inputs.files, overview, tape))
            return {**overview, "initial_replay": tape} if with_overview else tape
        except CACHE_ERRORS:
            return None


def _save_steps(view, inputs, days, boards):
    if not _eligible(view, inputs) or not sources._valid(inputs.files):
        return
    token, payload = dashboard._receipt(view, inputs, 1, replay=True)
    tape = desk.replay(view, None)
    sequence = view.live + ([view.selected] if view.slot == "close" else [])
    # Earlier intraday selections share precisely the same historical
    # prefix. Never share this table between the close and intraday passes.
    for i in range(len(boards), len(sequence)):
        boards.append(_compare_frame(sequence[i], sequence[i-1] if i else None, tape["ticks"][i]))
        if i % 3 == 2:
            yield
    root = published_dir()
    payload.update(
        tape=_pack(tape),
        overview=_pack(desk.overview(view)),
        boards=boards[:len(sequence)],
        files=_pack({str(path.relative_to(root)): stamp for path, stamp in inputs.files.items()}),
    )
    # A one-day gain uses only the prepared sessions. Share/flow and longer
    # periods require other inputs and must stay on their own read paths.
    if view.selected:
        try:
            payload[_ROTATION] = _pack(rotation.matrix(view, "concept", "gain", 1))
        except CACHE_ERRORS:
            payload[_ROTATION] = None
    pane_read_cache.save_pulse_block(
        view.date, view.slot, digest((FORMAT, token)), payload, days, replay=True, optional_key=_ROTATION
    )


def warm_steps(day, days, *, phase="all"):
    """Idle worker only. Skip verified views and yield to the job queue."""
    now = datetime.now(sources.CHINA)
    receipts = sources.available(day, now)
    intraday = [i for i, slot in enumerate(sources.SLOTS[:-1]) if slot in receipts]
    # Never schedule an artificial future slot. A missing point between
    # two actual receipts is a gap, not a stock quote or a zero.
    timeline = sources.SLOTS[intraday[0]:intraday[-1] + 1] if intraday else ()
    closing = ("close",) if "close" in receipts and phase != "intraday" else ()
    if phase == "close":
        timeline = ()
    building = False
    try:
        for targets in (closing, timeline):
            pending = []
            for slot in reversed(targets):
                try:
                    stored = _stored(day, slot, now)
                    if not stored or (slot in receipts and _ROTATION not in stored):
                        pending.append(slot)
                except CACHE_ERRORS:
                    pending.append(slot)
                yield
            if not pending:
                continue
            building = True
            inputs = sources.ReplayInputs()
            for view in book.collect_steps(day, pending[0], replay=True, now=now, inputs=inputs):
                if view is None:
                    yield
                    continue
                boards = []
                for slot in pending:
                    prefix = dashboard._prefix(slot, replay=True)
                    current = replace(view, slot=slot, live=view.live[:len(prefix)])
                    yield from _save_steps(current, inputs, days, boards)
                    yield
    finally:
        if building:
            book.release_idle_history()
