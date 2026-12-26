"""Only the declared clock prefix and verified historical inputs are reusable."""
from dataclasses import replace
from contextlib import nullcontext
from datetime import datetime
import json
import os
from types import SimpleNamespace

import pytest

from app.services import pane_read_cache
from app.services.core_pulse import book, dashboard, desk, detail, rotation, sources
from app.services.read_dependencies import stamp, unchanged
from test_core_pulse import DAYS, X, Y, sample


DAY = DAYS[-1]
NOW = datetime.fromisoformat(DAY + "T18:30:00+08:00")


class Row(dict):
    def __iter__(self):
        return iter(self.values())


@pytest.fixture
def data(tmp_path, monkeypatch):
    root = tmp_path.resolve() / "published"
    root.mkdir()
    monkeypatch.setattr(dashboard, "published_dir", lambda: root)
    monkeypatch.setattr(pane_read_cache, "_root", lambda: root.parent / "cache")
    path = root / "source"
    path.write_bytes(b"verified")
    row = Row(trade_date=DAYS[-2], receipt="a", finished=23)
    records = {"0935": ("original", 13), "1000": ("current", 14), "1430": ("later", 15)}
    proof = {"base": ("source", "one")}
    seen = []

    db = SimpleNamespace(execute=lambda _: None)
    monkeypatch.setattr(dashboard, "connect", lambda: nullcontext(db))

    def closes(day, before, *, include, connection):
        assert connection is db
        assert not include and before <= sources.source.opening(day)
        return [row]

    def capture(day, slot, now, *, connection):
        assert connection is db
        seen.append(slot)
        return (None, records[slot]) if slot in records else None

    monkeypatch.setattr(sources, "close_rows", closes)
    monkeypatch.setattr(sources, "capture_row", capture)
    monkeypatch.setattr(sources, "available", lambda *_: {"1000": "current"})
    monkeypatch.setattr(dashboard, "_supplement", lambda _: proof["base"])
    partial = book._session(sample(), {}, [])
    first = book._session(sample(slot="0935", available=DAY + "T09:35:15+08:00"), {}, [])
    view = book.Book(DAY, "1000", NOW, {}, [], None, [first, None, partial], {})
    inputs = sources.ReplayInputs(rows=[tuple(row)], files={path: stamp(path)},
                                  captures=dict(records), supplement=proof["base"])
    dashboard._save(view, inputs, [DAY])
    return SimpleNamespace(view=view, row=row, seen=seen, path=path, inputs=inputs,
                           records=records, proof=proof, cache=pane_read_cache.pulse_path(DAY, "1000"))


def test_clock_prefix_has_no_lookahead_or_synthetic_gap(data):
    assert dashboard.read(DAY, "latest") == json.loads(json.dumps(desk.overview(data.view)))
    assert data.seen == ["0935", "0945", "1000"]
    assert dashboard.read(DAY, "1000", "concept") == rotation.matrix(data.view, "concept", "gain", 1)
    default = dashboard.read(DAY, "1000", with_rotation=True)
    assert default.pop("initial_rotation") == dashboard.read(DAY, "1000", "concept")
    assert default == dashboard.read(DAY, "1000")
    assert dashboard.read(DAY, "1000", "concept", "share") is None
    assert dashboard.read(DAY, "1000", "concept", "gain", 3) is None
    assert dashboard.read(DAY, "0945") is None
    assert dashboard.read("invalid", "1000") is None
    assert dashboard._lookup(DAY, "1000", NOW.replace(hour=9)) is None
    data.records["1430"] = ("replaced", 16)
    assert dashboard.read(DAY, "1000") is not None
    data.records["0945"] = ("filled", 17)
    assert dashboard.read(DAY, "1000") is None


@pytest.mark.parametrize("change", ["file", "receipt", "clock", "prior", "supplement", "json", "checksum"])
def test_miss_on_changed_or_damaged_input(data, change):
    assert dashboard.read(DAY, "1000")["known"]
    if change == "file":
        before = data.path.stat()
        data.path.write_bytes(b"modified")
        os.utime(data.path, ns=(before.st_atime_ns, before.st_mtime_ns))
    elif change == "receipt":
        data.row["receipt"] = "new"
    elif change == "clock":
        data.records["1000"] = ("current", 22)
    elif change == "prior":
        del data.records["0935"]
    elif change == "supplement":
        data.proof["base"] = ("source", "two")
    elif change == "json":
        data.cache.write_text("{")
    else:
        record = json.loads(data.cache.read_text())
        record["body"] = "{}"
        data.cache.write_text(json.dumps(record))
    assert dashboard.read(DAY, "1000") is None


def test_a_later_slot_cannot_rewrite_a_prior_view(data):
    bad = replace(data.view, errors={"0935": "missing"})
    data.cache.unlink()
    dashboard._save(bad, data.inputs, [DAY])
    assert not data.cache.exists()
    dashboard._save(data.view, data.inputs, [DAYS[-2]])
    assert not data.cache.exists()


def test_reusing_an_observation_does_not_share_mutable_output(data):
    first = dashboard.read(DAY, "1000")
    first["known"] = False
    assert dashboard.read(DAY, "1000")["known"]
    original = data.cache.stat()
    data.cache.write_bytes(b"x" * original.st_size)
    os.utime(data.cache, ns=(original.st_atime_ns, original.st_mtime_ns))
    assert dashboard.read(DAY, "1000") is None


def test_combined_close_requires_matching_focus_and_clock(monkeypatch):
    focus = {"scope": "concept", "code": "A", "p": 0}
    base = {"date": DAY, "slot": "close", "known": True}
    overview = {**base, "active": [], "watch": [], "signals": [focus]}
    detail = {**base, "code": "A", "signal": focus}
    block = {"overview": overview, "board": detail, "slot": "close"}
    monkeypatch.setattr(dashboard, "_lookup", lambda *args, **kwargs: block)
    assert dashboard.read(DAY, "close") == overview
    assert dashboard.read(DAY, "close", with_topic=True) == {**overview, "initial_topic": detail}
    for field, value in (("date", DAYS[-2]), ("slot", "1430"), ("code", "B"),
                         ("signal", None), ("known", False)):
        block["board"] = {**detail, field: value}
        assert dashboard.read(DAY, "close", with_topic=True) == overview
    block["board"] = detail
    overview["watch"] = [{"code": "B"}]
    assert dashboard.read(DAY, "close", with_topic=True) == overview
    overview["active"] = [focus]
    assert dashboard.read(DAY, "close", with_topic=True)["initial_topic"] == detail


def test_symlinked_parent_and_escaping_name_never_validate(tmp_path):
    root = tmp_path.resolve()
    directory = root / "prices"
    directory.mkdir()
    file = directory / "part"
    file.write_bytes(b"fixed")
    entries = {file: stamp(file)}
    assert unchanged(entries)
    directory.rename(root / "moved")
    directory.symlink_to(root / "moved", target_is_directory=True)
    assert not unchanged(entries)
    assert not dashboard._files_match({"../part": entries[file]})


def test_tracking_warms_older_shortcuts_and_stops_when_generation_changes(monkeypatch):
    from app.services import intraday_saved_reference, intraday_mainline_cache

    days = ["2026-12-23", "2026-12-24", "2026-12-25"]
    status = {"snapshot_id": "g1"}
    market = SimpleNamespace(status=lambda: status)
    visits = []

    def track(day, window):
        assert window == days
        visits.append(day)
        yield
        visits.append("continued")

    monkeypatch.setattr(intraday_saved_reference, "prepare_sectors",
                        lambda _, day, window: visits.append("sectors:" + day) or ())
    monkeypatch.setattr(dashboard, "warm_steps", lambda *_: ())
    monkeypatch.setattr(intraday_mainline_cache, "prepare_tracking", track)
    for day in reversed(days):
        list(pane_read_cache._idle_rotation(market, "g1", day, days))
    assert visits == ["sectors:" + days[-1], days[-1], "continued", days[1], "continued", days[0], "continued"]
    visits.clear()
    steps = pane_read_cache._idle_rotation(market, "g1", days[1], days)
    next(steps)
    status["snapshot_id"] = "g2"
    assert list(steps) == [] and visits == [days[1]]


def test_live_pass_requires_a_real_receipt_and_yields_to_new_generation(monkeypatch):
    from app import core
    from app.services import intraday_saved_reference, intraday_mainline_cache

    receipts, calls = {}, []
    status = {"snapshot_id": "first", "files": [1], "data_end": "2024-01-05"}
    dates = ["2024-01-03", "2024-01-04", "2024-01-05"]
    market = SimpleNamespace(status=lambda: status, calendar=lambda: dates)
    monkeypatch.setattr(core, "get_market", lambda: market)
    monkeypatch.setattr(sources, "available", lambda *_: receipts)
    monkeypatch.setattr(intraday_saved_reference, "prepare_sectors", lambda *_: ())
    monkeypatch.setattr(intraday_mainline_cache, "prepare_tracking", lambda *_: ())

    def warm(day, days):
        assert days == [*dates[-2:], day]
        calls.append(day)
        yield
        pytest.fail("代际切换后应中止当前预热")

    monkeypatch.setattr(dashboard, "warm_steps", warm)
    assert list(pane_read_cache.recent_pane_warm_steps(live_only=True)) == []
    assert not calls
    receipts["1030"] = "verified"
    steps = pane_read_cache.recent_pane_warm_steps(live_only=True)
    next(steps)
    assert len(calls) == 1
    status["snapshot_id"] = "second"
    assert list(steps) == []


def test_long_matrix_binds_extra_calendar_and_chart(data, monkeypatch):
    monkeypatch.setattr(sources, "close_rows", lambda *_a, **_k: [data.row])
    closing = book._session(sample(slot="close"), {}, [])
    view = replace(data.view, slot="close", history=[closing], live=[])
    inputs = replace(data.inputs, captures={})
    proof = {"extra": ("supplement", "two")}
    extra_day = DAYS[-5]
    extra = data.path.parent / "chart"
    extra.write_bytes(b"fixed")

    def verified(dates):
        return proof["extra"] if tuple(dates) == (extra_day,) else data.proof["base"]

    def bars(seq, span, scope, *, inputs):
        inputs.extra_dates = (extra_day,)
        inputs.supplement = proof["extra"]
        inputs.record({extra: stamp(extra)})
        yield None
        yield {}

    monkeypatch.setattr(dashboard, "_supplement", verified)
    monkeypatch.setattr(rotation, "bar_steps", bars)
    assert len(list(dashboard._long_steps(view, inputs, [DAY], 3))) == len(rotation.SCOPES) + 1
    assert dashboard.read(DAY, "close", "concept", "gain", 3) == rotation.matrix(
        view, "concept", "gain", 3, bars={})
    assert dashboard.read(DAY, "close", "concept", "flow", 3)["span"] == 3
    assert dashboard.read(DAY, "close", "concept", "gain", 5) is None
    original = proof["extra"]
    proof["extra"] = ("supplement", "other")
    assert dashboard.read(DAY, "close", "concept", "gain", 3) is None
    proof["extra"] = original
    extra.unlink()
    assert dashboard.read(DAY, "close", "concept", "gain", 3) is None


def test_disposable_blocks_obey_size_and_date_limits(data, monkeypatch):
    monkeypatch.setattr(pane_read_cache, "MAX_BLOCK_BYTES", 512)
    path = pane_read_cache.pulse_path(DAY, "1430")
    pane_read_cache.save_pulse_block(DAY, "1430", "proof", {"x": "x" * 513}, [DAY])
    assert not path.exists()
    for day in DAYS[-3:]:
        pane_read_cache.save_pulse_block(day, "1430", "proof", {}, DAYS[DAYS.index(day)-1:DAYS.index(day)+1])
    assert not pane_read_cache.pulse_path(DAYS[-3], "1430").exists()
    assert pane_read_cache.pulse_block(path, "proof") == {}
    assert pane_read_cache.pulse_block(path, "wrong") is None


@pytest.mark.parametrize("change", ["file", "row", "prior", "supplement", "root", "later"])
def test_interactive_replay_checks_inputs_even_without_disk(data, monkeypatch, change):
    from app.routers import core_pulse

    data.cache.unlink()
    calls = []
    current = data.view

    def replay(day, slot, *, now, inputs):
        assert (day, slot) == (DAY, "1000")
        calls.append(day)
        inputs.files = {data.path: stamp(data.path)}
        inputs.supplement = data.proof["base"]
        inputs.rows = [tuple(data.row)]
        inputs.captures = dict(data.records)
        yield None
        yield current

    monkeypatch.setattr(book, "collect_steps", replay)

    def read():
        return json.loads(core_pulse.overview(DAY, "1000", with_rotation=True).body)

    result = read()
    assert result.pop("initial_rotation") == json.loads(json.dumps(rotation.matrix(data.view, "concept", "gain", 1)))
    assert result == json.loads(json.dumps(desk.overview(data.view)))
    assert read()["known"] and len(calls) == 1
    if change == "file":
        before = data.path.stat()
        data.path.write_bytes(b"modified")
        os.utime(data.path, ns=(before.st_atime_ns, before.st_mtime_ns))
    elif change == "row":
        data.row["receipt"] = "different"
    elif change == "prior":
        data.records["0945"] = ("filled", 17)
    elif change == "supplement":
        data.proof["base"] = ("source", "two")
    elif change == "root":
        monkeypatch.setattr(sources, "sqlite_path", lambda: data.path.parent / "new.db")
    elif change == "later":
        data.records["1430"] = ("later", 16)
    assert read()["known"]
    assert len(calls) == (1 if change == "later" else 2)
    assert not data.cache.exists()


@pytest.mark.parametrize("change", ["receipt", "file", "future"])
def test_interactive_replay_does_not_publish_inconsistent_read(data, monkeypatch, change):
    def replay(day, slot, *, now, inputs):
        inputs.files = dict(data.inputs.files)
        inputs.supplement = data.inputs.supplement
        inputs.rows = [tuple(data.row)]
        inputs.captures = dict(data.records)
        if change == "future":
            monkeypatch.setattr(data.view.selected.frame, "available", "2999-01-01T10:00:10+08:00")
        elif change == "file":
            data.path.write_bytes(b"modified")
        else:
            data.records["1000"] = ("updated", 18)
        yield data.view

    monkeypatch.setattr(book, "collect_steps", replay)
    assert dashboard.on_demand(DAY, "1000", with_rotation=True) is None


def test_interactive_close_caches_only_bound_detail(data, monkeypatch):
    monkeypatch.setattr(sources, "close_rows", lambda *_a, **_k: [data.row])
    closing = book._session(sample(slot="close"), {}, [])
    view = replace(data.view, slot="close", history=[closing], live=[])
    base = {"date": DAY, "slot": "close", "known": True}
    focus = {"code": "A"}
    calls = []

    def replay(day, slot, *, now, inputs):
        calls.append((day, slot))
        inputs.files = data.inputs.files
        inputs.supplement = data.inputs.supplement
        inputs.rows = data.inputs.rows
        yield view

    monkeypatch.setattr(book, "collect_steps", replay)
    monkeypatch.setattr(desk, "overview", lambda _: {**base, "active": [focus]})
    monkeypatch.setattr(dashboard.detail, "detail", lambda _, code: {**base, "code": code, "signal": focus})
    assert dashboard.on_demand(DAY, "latest", with_topic=True) is None
    assert dashboard.on_demand(DAY, "1430", with_topic=True) is None
    assert dashboard.on_demand("2999-01-01", "close", with_topic=True) is None
    assert dashboard.on_demand(DAY, "close") is None
    assert not calls
    assert "initial_topic" not in dashboard.on_demand(DAY, "close", with_topic=True)
    view.history = [closing] * 20
    short = dashboard.on_demand(DAY, "close", with_topic=True, with_rotation=True)
    assert "initial_rotation" not in short and short["initial_topic"]["code"] == "A"
    short["initial_topic"]["code"] = "B"
    assert dashboard.on_demand(DAY, "close", with_topic=True)["initial_topic"]["code"] == "A"
    assert len(calls) == 2
    data.row["receipt"] = "amendment"
    view.errors["prior"] = "missing"
    for _ in range(2):
        assert "initial_topic" not in dashboard.on_demand(DAY, "close", with_topic=True)
    assert len(calls) == 4
    assert not pane_read_cache.pulse_path(DAY, "close-main").exists()


@pytest.mark.parametrize("expected,ready,replays", [(False, False, 0), (True, True, 0), (True, False, 1)])
def test_resume_only_interrupted_default_detail(monkeypatch, expected, ready, replays):
    calls = []

    def replay(day, slot, *, now, inputs):
        calls.append((day, slot))
        yield None

    monkeypatch.setattr(sources, "available", lambda *_: {"close": "published"})
    monkeypatch.setattr(dashboard, "_lookup", lambda *_: {"expects_main": expected})
    monkeypatch.setattr(dashboard, "_main_block", lambda *_: {dashboard._HAND: None} if ready else None)
    monkeypatch.setattr(book, "collect_steps", replay)
    list(dashboard.warm_steps(DAY, [DAY]))
    assert calls == [(DAY, "close")] * replays


@pytest.fixture
def prepared_hand(data, monkeypatch):
    """One real projection round-trip. No pool or historical sample read during preparation."""
    monkeypatch.setattr(sources, "close_rows", lambda *_a, **_k: [data.row])
    monkeypatch.setattr(dashboard, "_self_contained", lambda _: True)
    monkeypatch.setattr(detail, "connect", lambda: pytest.fail("worker touched a private list"))
    closing = book._session(sample(slot="close", prices={X: 10.1}, changes={X: 1}), {}, [])
    view = replace(data.view, slot="close", history=[closing], live=[])
    inputs = replace(data.inputs, captures={})
    token, common = dashboard._receipt(view, inputs, 1)
    common["files"] = {"source": stamp(data.path)}
    focus = {"code": "A"}
    overview = {**desk.overview(view), "active": [focus]}
    item = {"date": DAY, "slot": "close", "known": True, "code": "A", "signal": focus}
    matrices = {scope + "/gain": {"days": [{"rows": []}]} for scope in rotation.SCOPES}
    monkeypatch.setattr(detail, "detail", lambda *_: item)
    payload = {**common, "overview": overview, "matrices": matrices}
    list(dashboard._board_steps(view, (token, payload), [DAY]))
    path = pane_read_cache.pulse_path(DAY, "close-main")
    block = dashboard._main_block(DAY, "close", NOW)
    assert block[dashboard._HAND] and "poolRevision" not in path.read_text()
    return SimpleNamespace(path=path, view=view, inputs=inputs, token=token, block=block, source=data.path)


def test_default_hand_matches_original_and_never_freezes_pool_or_samples(prepared_hand, monkeypatch):
    from app.routers import core_pulse
    from app.services import core_observation_manual as manual

    target = prepared_hand
    pool = {"revision": 7, "items": [{"instrument_id": X}]}
    sampled = [Y, X]
    calls = []
    monkeypatch.setattr(detail, "connect", lambda: nullcontext(None))
    monkeypatch.setattr(manual, "pool", lambda _: pool)

    def ids(_, day, slot):
        calls.append((day, slot))
        return sampled

    monkeypatch.setattr(detail, "_sampled_ids", ids)
    monkeypatch.setattr(core_pulse, "selected", lambda *_: pytest.fail("unnecessary full book"))
    for archive in (False, True):
        expected = detail.hand(target.view, include_archive=archive)
        response = core_pulse.hand(DAY, "close", None, archive)
        assert response.headers["cache-control"] == "private, no-store"
        assert response.body == core_pulse.JSONResponse(expected).body
        assert list(expected["quotes"]) == ([X, Y] if archive else [X])
        assert expected["poolRevision"] == 7
    assert calls == [(DAY, "close")] * 2
    sampled.clear()
    pool.update(revision=8, items=[{"instrument_id": Y}])
    latest = dashboard.hand(DAY, "close", None, True)
    assert latest["poolRevision"] == 8 and list(latest["quotes"]) == [Y]
    assert latest["quotes"][Y]["close"] is None and latest["quotes"][Y]["hit"] is None
    latest["quotes"][Y]["close"] = 99
    assert dashboard.hand(DAY, "close", None, False)["quotes"][Y]["close"] is None
    pool.update(revision=9, items=[])
    assert dashboard.hand(DAY, "close", None, True)["quotes"] == {}
    assert dashboard._HAND not in dashboard.read(DAY, "close", with_topic=True)


@pytest.mark.parametrize("change", [
    "old", "disabled", "fields", "source", "date", "quote", "truncated", "missing", "unexpected",
])
def test_bad_optional_quotes_preserve_main_and_recompute_the_entire_private_response(
    prepared_hand, monkeypatch, change,
):
    from app.routers import core_pulse

    target = prepared_hand
    block = target.block
    market = block[dashboard._HAND]
    if change == "old":
        del block[dashboard._HAND]
    elif change == "disabled":
        block[dashboard._HAND] = None
    elif change == "fields":
        market["fields"].reverse()
    elif change == "source":
        market["links"]["source"] = "another publication"
    elif change == "date":
        market["links"]["date"] = DAYS[-2]
    elif change == "quote":
        market["quotes"][Y][0] = X
    elif change == "truncated":
        market["quotes"][Y].pop()
    elif change == "missing":
        del market["quotes"][Y]
    elif change == "unexpected":
        market["links"]["other"] = market["quotes"]
    pane_read_cache.save_pulse_block(DAY, "close-main", target.token, block, [DAY])
    assert dashboard.read(DAY, "close", with_topic=True)["initial_topic"]["code"] == "A"
    monkeypatch.setattr(detail, "hand_symbols", lambda *_: (31, [X, Y]))
    reads = []

    def select(day, slot):
        reads.append((day, slot))
        return target.view

    monkeypatch.setattr(core_pulse, "selected", select)
    value = json.loads(core_pulse.hand(DAY, "close", None, True).body)
    assert reads == [(DAY, "close")]
    assert list(value["quotes"]) == [X, Y] and value["poolRevision"] == 31


def test_hand_miss_before_reading_private_pool(prepared_hand, data):
    for slot, code in [("1000", None), ("latest", None), ("close", "A")]:
        assert dashboard.hand(DAY, slot, code, False) is None
    data.row["receipt"] = "changed"
    assert dashboard.hand(DAY, "close", None, True) is None
    data.row["receipt"] = "a"
    data.proof["base"] = ("new", "supplement")
    assert dashboard.hand(DAY, "close", None, True) is None
    data.proof["base"] = ("source", "one")
    prepared_hand.source.write_bytes(b"replaced")
    assert dashboard.hand(DAY, "close", None, True) is None


@pytest.mark.parametrize("change", ["same", "file", "receipt", "interrupted", "changed_after_yield"])
def test_existing_main_extension_does_not_rewrite_unrelated_files(prepared_hand, monkeypatch, change):
    q = prepared_hand
    plain = q.block
    del plain[dashboard._HAND]
    pane_read_cache.save_pulse_block(DAY, "close-main", q.token, plain, [DAY])
    earlier = {p: p.stat().st_mtime_ns for p in q.path.parent.glob("*.json")}
    if change == "file":
        q.source.unlink()
    if change == "receipt":
        q.inputs.rows = [("changed publication",)]
    steps = dashboard._extend_main_steps(q.view, q.inputs, [DAY], plain)
    if change == "interrupted":
        next(steps)
        steps.close()
    else:
        if change == "changed_after_yield":
            next(steps)
            q.source.unlink()
        list(steps)
    for path, modified in earlier.items():
        if path != q.path or change != "same":
            assert path.stat().st_mtime_ns == modified
    actual = pane_read_cache.pulse_block(q.path, q.token)
    assert bool(actual.pop(dashboard._HAND, None)) == (change == "same")
    assert actual == plain


def test_oversize_hand_keeps_a_valid_main_and_null_marker(prepared_hand, monkeypatch):
    q = prepared_hand
    base = {**q.block, dashboard._HAND: None}
    budget = len(pane_read_cache._encode(base))
    monkeypatch.setattr(pane_read_cache, "MAX_BLOCK_BYTES", budget)
    list(dashboard._save_main_steps(q.view, [DAY], q.token, base))
    assert dashboard._main_block(DAY, "close", NOW) == base
    assert dashboard.hand(DAY, "close", None, False) is None
    original = {k: v for k, v in base.items() if k != dashboard._HAND}
    monkeypatch.setattr(pane_read_cache, "MAX_BLOCK_BYTES", len(pane_read_cache._encode(original)))
    pane_read_cache.save_pulse_block(DAY, "close-main", q.token, base, [DAY], optional_key=dashboard._HAND)
    assert dashboard._main_block(DAY, "close", NOW) == original
    assert not pane_read_cache.pulse_marker_fits(original, dashboard._HAND)
    monkeypatch.setattr(sources, "available", lambda *_: {"close": "published"})
    monkeypatch.setattr(dashboard, "_lookup", lambda *_a, **_kw: {"expects_main": True})
    monkeypatch.setattr(dashboard, "_main_block", lambda *_: original)
    monkeypatch.setattr(book, "collect_steps", lambda *_a, **_kw: pytest.fail("repeated oversize upgrade"))
    list(dashboard.warm_steps(DAY, [DAY]))


def test_large_universe_or_failed_optional_read_preserves_main(prepared_hand, monkeypatch):
    q = prepared_hand
    original = {k: v for k, v in q.block.items() if k != dashboard._HAND}
    with monkeypatch.context() as patch:
        patch.setattr(q.view.selected.frame, "names", dict.fromkeys(range(10_001)))
        list(dashboard._save_main_steps(q.view, [DAY], q.token, original))
    assert dashboard._main_block(DAY, "close", NOW) == {**original, dashboard._HAND: None}

    def failed(*args):
        raise ValueError("quote not available")

    monkeypatch.setattr(detail, "hand_quote", failed)
    list(dashboard._save_main_steps(q.view, [DAY], q.token, original))
    assert dashboard._main_block(DAY, "close", NOW) == {**original, dashboard._HAND: None}


@pytest.fixture
def crowd_input(prepared_hand, monkeypatch):
    from app.services.core_pulse import cohort, reasons

    q = prepared_hand
    q.archive = ("published", "one")
    q.record = {
        "date": DAY, "source": q.view.selected.frame.available, "rows": {}, "soft": None,
        "rank": {"solo": []}, "stages": {}, "orders": {"focus": [], "strength": []},
    }
    q.location = pane_read_cache.pulse_path(DAY, dashboard._CROWD)
    q.reads = []

    def fingerprint(snapshot=None, *, dates, fields):
        assert snapshot is None and tuple(dates) == DAYS[-20:-1]
        assert fields == ("annual_pools", "annual_down_pools")
        return q.archive

    def steps(history, early):
        assert history == q.view.history and not early
        q.reads.append("compute")
        reasons.daily(history[-1])
        yield
        yield [q.record]

    monkeypatch.setattr(dashboard, "load_supplement_with_fingerprint", lambda **kw: ({}, fingerprint(**kw)))
    monkeypatch.setattr(dashboard, "verified_supplement_fingerprint", fingerprint)
    monkeypatch.setattr(cohort, "series_steps", steps)
    return q


def test_close_crowd_does_not_shift_first_load_to_the_next_page(crowd_input, monkeypatch):
    from app.routers import core_pulse
    from app.services.core_pulse import cohort, reasons, trial

    q = crowd_input
    expected = trial.crowd_view(q.view, [q.record])
    original = q.path.read_bytes()
    initial = cohort._series.cache_info()
    assert len(list(dashboard._crowd_steps(q.view, q.inputs, [DAY]))) == 2
    assert cohort._series.cache_info() == initial and reasons.daily.cache_info().currsize == 0
    assert q.path.read_bytes() == original and q.reads == ["compute"]
    assert dashboard._crowd_block(DAY, NOW.replace(hour=9)) is None
    read = dashboard.crowd(DAY, "close")
    assert read == expected
    read["view"]["date"] = "mutated"
    called = []
    monkeypatch.setattr(core_pulse, "selected", lambda d, slot: called.append((d, slot)))
    monkeypatch.setattr(trial, "crowd", lambda _: {"fresh": True})
    answer = core_pulse.crowd(DAY, "close")
    assert json.loads(answer.body) == expected and not called
    assert answer.headers["cache-control"] == "private, no-store"
    for slot in ("latest", "1000"):
        assert json.loads(core_pulse.crowd(DAY, slot).body) == {"fresh": True}
        assert called[-1] == (DAY, slot)
    q.archive = ("published", "two")
    assert json.loads(core_pulse.crowd(DAY, "close").body) == {"fresh": True}
    assert called[-1] == (DAY, "close")
    assert dashboard._main_block(DAY, "close", NOW) == q.block


@pytest.mark.parametrize("change", ["missing", "pool", "header", "price", "file", "interrupted"])
def test_crowd_rechecks_sources_after_worker_yields(crowd_input, data, change):
    from app.services.core_pulse import reasons

    q = crowd_input
    started = dashboard._crowd_steps(q.view, q.inputs, [DAY])
    next(started)
    if change == "missing":
        q.archive = None
    elif change == "pool":
        q.archive = ("published", "two")
    elif change == "header":
        data.row["finished"] += 1
    elif change == "price":
        data.proof["base"] = ("source", "new")
    elif change == "file":
        data.path.write_bytes(b"superseded")
    else:
        started.close()
    list(started)
    assert reasons.daily.cache_info().currsize == 0
    assert not q.location.exists()


@pytest.mark.parametrize("change", ["date", "asOf", "slot", "source", "live", "history", "warmup", "proof", "bytes"])
def test_unusable_crowd_block_rejected_independently(crowd_input, change):
    q = crowd_input
    list(dashboard._crowd_steps(q.view, q.inputs, [DAY]))
    block = dashboard._crowd_block(DAY, NOW)
    if change == "source":
        block["crowd"]["view"]["source"] = DAYS[-2] + "T10:01:00+08:00"
    elif change == "live":
        block["crowd"]["live"] = [{}]
    elif change == "history":
        block["crowd"]["history"] = []
    elif change == "warmup":
        block["warmup"] = [DAY] * 20
    elif change == "proof":
        q.archive = None
    elif change == "bytes":
        q.location.write_bytes(b"partial")
    else:
        block["crowd"][change] = DAYS[-2]
    if change != "bytes":
        pane_read_cache.save_pulse_block(DAY, dashboard._CROWD, q.token, block, [DAY])
    assert dashboard.crowd(DAY, "close") is None
    assert dashboard._main_block(DAY, "close", NOW) == q.block


@pytest.mark.parametrize("oversized", [False, True])
def test_resume_only_missing_crowd_once_even_when_too_large(crowd_input, monkeypatch, oversized):
    q = crowd_input
    if oversized:
        q.record["rows"]["large"] = "x" * pane_read_cache.MAX_BLOCK_BYTES
    monkeypatch.setattr(sources, "available", lambda *_: {"close": "published"})
    monkeypatch.setattr(rotation, "PERIODS", (1,))
    pane_read_cache.save_pulse_block(DAY, "close", q.token, {**q.block, "expects_main": True}, [DAY])
    existing = {path: path.read_bytes() for path in q.path.parent.glob("*.json")}

    def replay(day, slot, *, now, inputs):
        assert day == DAY and slot == "close"
        assert not q.reads
        inputs.files = q.inputs.files
        inputs.rows = q.inputs.rows
        inputs.supplement = q.inputs.supplement
        yield q.view

    monkeypatch.setattr(book, "collect_steps", replay)
    for _ in range(2):
        list(dashboard.warm_steps(DAY, [DAY]))
        assert q.reads == ["compute"]
        assert q.location.exists() and (dashboard.crowd(DAY, "close") is None) == oversized
        assert all(path.read_bytes() == data for path, data in existing.items())
