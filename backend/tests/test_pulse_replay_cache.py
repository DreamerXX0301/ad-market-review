"""Replay projections are disposable, independently verified and prefix-bound."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from dataclasses import replace
from datetime import datetime
import json
import os
from threading import Barrier
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.routers.core_pulse import router
from app.services import pane_read_cache as panes
from app.services.core_pulse import book, dashboard, desk, replay_cache as cache, rotation, sources
from app.services.read_dependencies import stamp
from test_core_pulse_replay import DAY, OTHER, THEME, X, Y, Z, frame_at, topic

NOW = datetime.fromisoformat(DAY + "T18:00:00+08:00")


@pytest.fixture
def data(tmp_path, monkeypatch):
    root = tmp_path.resolve() / "published"
    root.mkdir()
    monkeypatch.setenv("SHIXU_PUBLISHED_DIR", str(root))
    monkeypatch.setenv("SHIXU_SQLITE_PATH", str(root.parent / "business" / "test.sqlite3"))
    path = root / "quoted"
    path.write_bytes(b"valid")
    rows = [("source", "prior"), ("source", "close")]
    captures = {"0935": ("a", 1), "0945": ("b", 2), "1430": ("c", 3)}
    proof = {"supplement": ("prices", 1)}
    seen = []
    db = SimpleNamespace(execute=lambda _: None)
    monkeypatch.setattr(dashboard, "connect", lambda: nullcontext(db))

    def closes(day, before, *, include, connection):
        assert day == DAY and connection is db
        if not include:
            assert before <= sources.source.opening(day)
        seen.append("close" if include else "prior")
        return rows if include else rows[:1]

    def capture(day, slot, now, *, connection):
        assert connection is db and day == DAY
        seen.append(slot)
        return (None, captures[slot]) if slot in captures else None

    monkeypatch.setattr(sources, "close_rows", closes)
    monkeypatch.setattr(sources, "capture_row", capture)
    monkeypatch.setattr(sources, "available", lambda *_: {**captures, "close": "published"})
    monkeypatch.setattr(dashboard, "_supplement", lambda _: proof["supplement"])

    roster = {THEME: topic(), OTHER: topic("半导体", (Z,))}
    first = frame_at(roster=roster)
    second = frame_at("0945", roster=roster, pool={
        X: {"continue_day_cnt": 2}, Y: {"continue_day_cnt": 1, "limit_up_reason": "商业航天"},
        Z: {"continue_day_cnt": 4, "limit_up_reason": "半导体"},
    })
    partial = frame_at("1430", exact=False, roster=roster)
    close = frame_at("close", roster=roster, pool={Y: {"continue_day_cnt": 1}})
    view = book.Book(DAY, "close", NOW, {}, [close], None, [first, second] + [None] * 6 + [partial], {})
    trace = sources.ReplayInputs(rows=list(rows), files={path: stamp(path)}, captures=dict(captures),
                                 supplement=proof["supplement"])
    calls = []

    original = book.collect_steps

    def build(day, slot, *, now, replay, inputs=None):
        if inputs is None:
            yield from original(day, slot, now=now, replay=replay)
            return
        assert day == DAY and replay
        calls.append(slot)
        inputs.files = dict(trace.files)
        inputs.supplement = trace.supplement
        inputs.captures = dict(trace.captures)
        inputs.rows = list(trace.rows)
        yield None
        if slot == "close":
            yield view
        else:
            inputs.rows = inputs.rows[:1]
            yield replace(view, slot=slot, history=[], live=view.live[:sources.SLOTS.index(slot)+1])

    monkeypatch.setattr(book, "collect_steps", build)
    return SimpleNamespace(
        path=path, captures=captures, proof=proof, rows=rows, view=view, inputs=trace, calls=calls, seen=seen,
        file=panes.pulse_path(DAY, "close", replay=True),
    )


def warm():
    list(cache.warm_steps(DAY, [DAY]))


def plain(obj):
    return json.loads(json.dumps(obj))


def test_exact_warm_projections_include_finder_and_any_comparison(data):
    warm()
    assert data.calls == ["close", "1430"]
    warm()
    assert data.calls == ["close", "1430"]
    assert not panes.pulse_path(DAY, "close").exists()
    for slot in ("0935", "0945", "1000", "1430", "close"):
        view = (data.view if slot == "close" else replace(
            data.view, slot=slot, history=[], live=data.view.live[:sources.SLOTS.index(slot)+1],
        ))
        for code in (THEME, None, OTHER, "999999.TI", "000000.TI"):
            expected = plain(desk.replay(view, code))
            first = cache.read(DAY, slot, code, with_overview=True)
            assert first.pop("initial_replay") == expected
            assert first == plain(desk.overview(view))
            first["signals"].clear()
            second = cache.read(DAY, slot, code)
            assert second == expected
            second["ticks"].clear()
    assert data.calls == ["close", "1430"]


def test_reuse_one_day_ranking_without_mixing_the_close_and_live_prefixes(data, monkeypatch):
    warm()
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    monkeypatch.setattr(dashboard, "on_demand", lambda *_a, **_kw: pytest.fail("unexpected cold replay"))
    for slot in ("close", "0935", "0945", "1430"):
        view = data.view if slot == "close" else replace(
            data.view, slot=slot, history=[], live=data.view.live[:sources.SLOTS.index(slot) + 1],
        )
        expected = plain({**desk.overview(view), "initial_rotation": rotation.matrix(view, "concept", "gain", 1)})
        first = cache.read_rotation(DAY, slot)
        assert first == expected
        first["initial_rotation"]["days"].clear()
        result = client.get("/pulse/overview", params={"date": DAY, "slot": slot, "with_rotation": "true"})
        assert result.status_code == 200 and "no-store" in result.headers["cache-control"]
        assert result.json() == expected
        assert "initial_replay" not in result.json()
    data.seen.clear()
    data.captures["1430"] = ("revised", 99)
    assert cache.read_rotation(DAY, "0945")["known"]
    assert data.seen == ["prior", "0935", "0945"]
    assert cache.read_rotation(DAY, "1430") is None
    assert cache.read_rotation(DAY, "close") is None
    data.proof["supplement"] = ("prices", 2)
    assert cache.read_rotation(DAY, "0945") is None
    assert cache.read_rotation("invalid", "0945") is None
    assert cache.read_rotation(DAY, "invalid") is None


def test_rotation_gap_is_not_a_ranking_and_refuses_late_arrival(data):
    warm()
    view = replace(data.view, slot="1000", history=[], live=data.view.live[:3])
    missing = cache.read_rotation(DAY, "1000")
    assert missing == plain(desk.overview(view))
    assert not missing["known"] and "initial_rotation" not in missing
    data.captures["1000"] = ("late", 4)
    assert cache.read_rotation(DAY, "1000") is None


def test_old_tape_stays_readable_until_the_worker_extends_it(data):
    warm()
    old = cache.read(DAY, "close", THEME, with_overview=True)
    block = cache._stored(DAY, "close", NOW)
    del block[cache._ROTATION]
    key = json.loads(data.file.read_bytes())["key"]
    panes.save_pulse_block(DAY, "close", key, block, [DAY], replay=True)
    assert cache.read_rotation(DAY, "close") is None
    assert cache.read(DAY, "close", THEME, with_overview=True) == old
    data.calls.clear()
    warm()
    warm()
    assert data.calls == ["close"]
    assert cache.read_rotation(DAY, "close")["initial_rotation"]["slot"] == "close"
    assert cache.read(DAY, "close", THEME, with_overview=True) == old


@pytest.mark.parametrize("defect", ["zlib", "date", "slot", "scope", "metric", "span", "tail", "empty"])
def test_bad_secondary_rotation_never_replaces_valid_replay(data, defect):
    warm()
    old = cache.read(DAY, "close", THEME)
    block = cache._stored(DAY, "close", NOW)
    matrix = cache._unpack(block[cache._ROTATION])
    if defect == "tail":
        matrix["days"][-1]["slot"] = "0945"
    elif defect == "empty":
        matrix["days"].clear()
    else:
        matrix[defect] = "other"
    block[cache._ROTATION] = "bad" if defect == "zlib" else cache._pack(matrix)
    key = json.loads(data.file.read_bytes())["key"]
    panes.save_pulse_block(DAY, "close", key, block, [DAY], replay=True)
    assert cache.read_rotation(DAY, "close") is None
    assert cache.read(DAY, "close", THEME) == old


def test_rotation_is_optional_on_computation_error_or_size_limit(data, monkeypatch):
    def unavailable(*args):
        raise ValueError("invalid optional ranking")

    monkeypatch.setattr(rotation, "matrix", unavailable)
    warm()
    assert cache.read_rotation(DAY, "close") is None
    expected = plain(desk.replay(data.view, THEME))
    assert cache.read(DAY, "close", THEME) == expected
    body = cache._stored(DAY, "close", NOW)
    assert body[cache._ROTATION] is None
    limit = len(panes._encode(body))
    key = json.loads(data.file.read_bytes())["key"]
    body[cache._ROTATION] = "x" * 500
    panes.save_pulse_block(DAY, "close", key, body, [DAY], max_bytes=limit,
                           replay=True, optional_key=cache._ROTATION)
    assert cache._stored(DAY, "close", NOW)[cache._ROTATION] is None
    warm()
    assert data.calls == ["close", "1430"]
    panes.save_pulse_block(DAY, "close", key, body, [DAY], max_bytes=limit - 1,
                           replay=True, optional_key=cache._ROTATION)
    assert cache._ROTATION not in cache._stored(DAY, "close", NOW)
    assert cache.read(DAY, "close", THEME) == expected


def test_gap_preserves_prior_quotes_without_using_later_evidence(data):
    warm()
    data.seen.clear()
    result = cache.read(DAY, "1000", None, with_overview=True)
    assert data.seen == ["prior", "0935", "0945", "1000"]
    assert not result["known"] and not result["source"]
    ticks = result["initial_replay"]["ticks"]
    assert [t["slot"] for t in ticks] == ["0935", "0945", "1000"]
    assert ticks[-1]["missing"] and "market" not in ticks[-1]
    assert len(ticks[1]["events"]) == 3
    assert data.calls == ["close", "1430"]
    data.captures["1000"] = ("arrived", 4)
    assert cache._stored(DAY, "1000", NOW) is None
    assert cache._stored(DAY, "0945", NOW)


def test_no_preparation_past_last_actual_receipt(data):
    del data.captures["1430"]
    warm()
    assert data.calls == ["close", "0945"]
    assert not panes.pulse_path(DAY, "1000", replay=True).exists()


def test_worker_prioritizes_only_the_latest_close_before_rotation(data, monkeypatch):
    from app import core

    status = {"snapshot_id": "head", "files": [1], "data_end": DAY}
    market = SimpleNamespace(status=lambda: status, calendar=lambda: [DAY])
    monkeypatch.setattr(core, "get_market", lambda: market)
    monkeypatch.setattr(sources, "available", lambda d, *_: (
        {**data.captures, "close": "published"} if d == DAY else {}
    ))
    order = []

    def prior(*_):
        assert data.calls == ["close"]
        assert cache._stored(DAY, "close", NOW)
        order.append("rotation")
        yield

    monkeypatch.setattr(panes, "_prune_recent", lambda dates: None)
    monkeypatch.setattr(panes, "_pane_warm_steps", lambda *_: ())
    monkeypatch.setattr(panes, "_idle_rotation", prior)
    monkeypatch.setattr(panes, "_warm", lambda *_: None)
    list(panes.recent_pane_warm_steps())
    assert order == ["rotation"]
    assert data.calls == ["close", "1430"]
    assert cache._stored(DAY, "0945", NOW)


def test_closing_replay_binds_intraday_holes_and_replacements(data):
    warm()
    data.seen.clear()
    assert cache._stored(DAY, "close", NOW)
    assert data.seen == ["close", *sources.SLOTS[:-1]]
    data.captures["1000"] = ("late arrival", 4)
    assert cache._stored(DAY, "close", NOW) is None
    assert cache._stored(DAY, "1430", NOW) is None
    del data.captures["1000"]
    data.captures["0945"] = ("different bytes", 2)
    assert cache._stored(DAY, "close", NOW) is None
    data.seen.clear()
    assert cache._stored(DAY, "0935", NOW)
    assert data.seen == ["prior", "0935"]


def test_intraday_does_not_consume_later_proof_or_the_closing_sequence(data):
    warm()
    data.rows[-1] = ("changed", "close")
    del data.captures["1430"]
    data.seen.clear()
    assert cache.read(DAY, "0945", THEME)["ticks"][-1]["themes"][0]["change"]["added"] == ["乙股"]
    assert data.seen == ["prior", "0935", "0945"]
    assert data.calls == ["close", "1430"]
    assert cache._stored(DAY, "0945", NOW.replace(hour=9, minute=40)) is None


@pytest.mark.parametrize("mutation", ["prior", "file", "supplement", "cache", "corrupt", "missing", "symlink"])
def test_changed_sources_or_damaged_cache_cannot_be_reused(data, mutation):
    warm()
    assert cache._stored(DAY, "close", NOW)
    if mutation == "file":
        old = data.path.stat()
        data.path.write_bytes(b"other")
        os.utime(data.path, ns=(old.st_atime_ns, old.st_mtime_ns))
    elif mutation == "symlink":
        target = data.path.rename(data.path.with_suffix(".moved"))
        data.path.symlink_to(target)
    elif mutation == "prior":
        data.rows[0] = ("replaced", "prior")
    elif mutation == "supplement":
        data.proof["supplement"] = ("prices", 2)
    elif mutation == "cache":
        record = json.loads(data.file.read_bytes())
        record["body"] = "{}"
        data.file.write_text(json.dumps(record))
    elif mutation == "corrupt":
        data.file.write_text("incomplete")
    else:
        data.file.unlink()
    value = cache.read(DAY, "close", OTHER)
    assert data.calls == ["close", "1430", "close"]
    if value:
        assert value == plain(desk.replay(data.view, OTHER))


def test_concurrent_demand_build_is_coalesced_readonly_and_invalidates(data):
    gate = Barrier(4)

    def request(i):
        gate.wait(timeout=5)
        answer = cache.read(DAY, "close", THEME, with_overview=bool(i % 2))
        return answer["initial_replay"] if i % 2 else answer

    with ThreadPoolExecutor(max_workers=4) as pool:
        outputs = list(pool.map(request, range(4)))
    assert data.calls == ["close"] and not data.file.exists()
    assert all(plain(result) == plain(desk.replay(data.view, THEME)) for result in outputs)
    outputs[0]["ticks"].clear()
    assert cache.read(DAY, "close", THEME)["ticks"]
    data.captures["0945"] = ("changed", 777)
    assert cache.read(DAY, "close", THEME) is None
    assert len(data.calls) == 2 and not data.file.exists()


def test_no_persistence_when_incomplete_or_source_changed(data):
    for inputs in (replace(data.inputs, complete=False), replace(data.inputs, supplement=None)):
        list(cache._save_steps(data.view, inputs, [DAY], []))
    list(cache._save_steps(replace(data.view, errors={"1000": "invalid"}), data.inputs, [DAY], []))
    list(cache._save_steps(replace(data.view, prior=frame_at(roster={}).frame), data.inputs, [DAY], []))
    data.path.write_bytes(b"replaced")
    list(cache._save_steps(data.view, data.inputs, [DAY], []))
    assert not data.file.exists()


def test_untrusted_compression_size_and_truncated_body(monkeypatch):
    packed = cache._pack({"a": "1" * 100})
    with pytest.raises(ValueError):
        cache._unpack(packed[:-4])
    monkeypatch.setattr(cache, "_MAX_PART", 40)
    with pytest.raises(ValueError):
        cache._pack({"a": "1" * 100})
    with pytest.raises(ValueError):
        cache._unpack(packed)


def test_full_week_keeps_latest_close_when_older_views_are_built_last(data, monkeypatch):
    monkeypatch.setattr(panes, "MAX_FILES", 1)
    prior = "2025-01-01"
    for day, slot in ((DAY, "close"), (DAY, "0945"), (prior, "close")):
        panes.save_pulse_block(day, slot, "proof", {"date": day}, [prior, DAY], replay=True)
    assert panes.pulse_block(data.file, "proof") == {"date": DAY}
    assert not panes.pulse_path(DAY, "0945", replay=True).exists()
    assert not panes.pulse_path(prior, "close", replay=True).exists()
    panes.save_pulse_block(DAY, "close", "base", {"date": DAY}, [DAY])
    assert panes.pulse_path(DAY, "close").exists() and data.file.exists()


@pytest.mark.parametrize("field", ["tape", "boards", "overview", "files"])
def test_invalid_packed_part_falls_back_to_verified_inputs(data, field):
    warm()
    packed = cache._stored(DAY, "close", NOW)
    key = json.loads(data.file.read_bytes())["key"]
    packed[field] = [] if field == "boards" else "truncated"
    panes.save_pulse_block(DAY, "close", key, packed, [DAY], replay=True)
    result = cache.read(DAY, "close", THEME, with_overview=True)
    assert data.calls == ["close", "1430", "close"]
    assert plain(result["initial_replay"]) == plain(desk.replay(data.view, THEME))
    assert not result["gaps"]


def test_page_uses_one_response_and_keeps_old_endpoint(data):
    warm()
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    base = {"date": DAY, "slot": "latest"}
    for code in (THEME, None, OTHER):
        pin = {"replay_code": code} if code else {}
        res = client.get("/pulse/overview", params={**base, **pin, "with_replay": "true"})
        assert res.status_code == 200 and "private" in res.headers["cache-control"]
        overview = res.json()
        other = client.get("/pulse/replay", params={**base, **({"code": code} if code else {})})
        assert "no-store" in other.headers["cache-control"]
        assert overview.pop("initial_replay") == other.json() == plain(desk.replay(data.view, code))
        assert overview == plain(desk.overview(data.view))
    assert data.calls == ["close", "1430"]
    for bad in ({"replay_code": "../"}, {"date": "2999-12-31"}, {"slot": "wrong"}):
        res = client.get("/pulse/overview", params={**base, **bad, "with_replay": "true"})
        assert res.status_code == 422


def test_idle_stops_when_publication_changes(monkeypatch):
    calls = []
    current = {"snapshot_id": "old"}
    market = SimpleNamespace(status=lambda: current)

    def prepare(day, days, *, phase):
        calls.append(day)
        yield
        pytest.fail("publication changed while paused")

    monkeypatch.setattr(cache, "warm_steps", prepare)
    work = panes._idle_replay(market, "old", DAY, [DAY])
    next(work)
    current["snapshot_id"] = "new"
    assert list(work) == []
    assert calls == [DAY]
