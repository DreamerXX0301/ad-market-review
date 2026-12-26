"""Synthetic inputs check stage transitions, clock precision and partial coverage only."""

from datetime import datetime
from types import SimpleNamespace as NS

import pytest

from app.services.core_pulse import brief, cycle, rules, strength, timing

K = "886012.TI"
THEME = "海南自贸区"
NAMES = [f"{600001 + i:06d}.SH" for i in range(6)]


def day(
    index,
    votes=3,
    *,
    named=None,
    price=10,
    prior=10,
    opened=False,
    fast=False,
    warning=False,
):
    now = f"2026-12-{index:02d}"
    names = set(NAMES)
    changes = {f"{600001 + i:06d}.SH": 1.0 for i in range(300)}
    up = {
        key: {
            "limit_up_reason": "海南自由贸易港+旅游"
            if named is None or i < named
            else "其他业务",
            "continue_day_cnt": 2 if i < 2 else 1,
            "limit_up_time": f"09:{30 + i:02d}",
        }
        for i, key in enumerate(NAMES[:votes])
    }
    f = NS(
        day=now,
        closed=not opened,
        topics={K: {"symbols": names}},
        up=up,
        previous=dict.fromkeys(names, prior),
        prices=dict.fromkeys(names, price),
        names=dict.fromkeys(names, "成员"),
        venues={NAMES[1]: "创业板", NAMES[2]: "北交所"},
        amounts={},
        changes=changes,
        up_exact=True,
        observed=now + "T15:00:00+08:00",
        available=now + "T17:00:00+08:00",
    )
    d = rules.Day(f, {}, {}, {}, frozenset(up))
    d.signals[K] = {
        "eligible": True,
        "name": THEME,
        "scope": "concept",
        "full": votes >= 2,
        "pending": votes >= 2,
        "h": votes,
        "n": 30,
        "p": 4.2 if votes >= 2 else -2.0,
        "relay": 2 if fast else 0,
        "breadth": 85 if votes else 23,
        "lead": fast,
        "fresh": max(votes - 2, 0),
        "wide": votes >= 2,
        "warning": warning,
        "expanding": True,
        "steady": False,
        "stage": "分歧调整",
        "overlap": [],
        "respond": votes >= 2,
        "qualified": False,
        "score": 30,
        "event": "",
    }
    return d


def apply(d, history, adjacent=None):
    cycle.follow(d, history, lambda *args: False, adjacent)
    if d.frame.closed:
        history.append(d)
    return d.signals[K]


def test_single_matching_reason_cannot_promote_a_wide_concept():
    d = day(1, 5, named=1)
    r = apply(d, [])
    assert r["reasonN"] == 5 and r["directN"] == 1
    assert not r["phase"] and r["stage"] == "个股异动"
    assert not d.added and not d.active and not d.cycles
    d = day(2, 0)
    assert apply(d, [])["stage"] == "未成形"
    d = day(3, 2, named=2)
    assert apply(d, [])["phase"] == "观察"
    d = day(4, 5, fast=True)
    for v in d.frame.up.values():
        v["limit_up_reason"] = ""
    r = apply(d, [])
    assert r["team"] and not r["fast"] and r["phase"] == "观察"


def test_no_forced_exit_on_one_divergence_recovery_then_decay_and_readmission():
    h = []
    a = apply(day(1, 5, fast=True), h)
    assert (a["stage"], a["phase"], a["anchors"]) == ("爆发确认", "核心", 5)
    assert apply(day(2, 0), h)["phase"] == "分歧"
    s = apply(day(3), h)
    assert s["stage"] == "回流修复" and s["event"] == "修复" and not h[-1].added
    warning = apply(day(4, 3, warning=True), h)
    assert warning["phase"] == "分歧" and warning["stage"] == "强中分歧"
    assert apply(day(5, 0), h)["phase"] == "分歧"
    assert apply(day(6, 0), h)["phase"] == "退潮"
    gap = day(7, 0, price=8)
    del gap.frame.prices[NAMES[2]]
    s = apply(gap, h)
    assert s["phase"] == "退潮" and s["checked"] == 4 and s["fallen"] == 4
    broken = day(8, 0, prior=8, price=7.5)
    s = apply(broken, h)
    assert s["phase"] == "退潮" and s["checked"] == 4
    end = apply(day(9, 0, prior=7.5, price=7.5), h)
    assert end["phase"] == "退出" and h[-1].removed == [K]
    back = apply(day(10), h)
    assert (
        back["phase"] == "观察"
        and back["event"] == "回归"
        and back["age"] == 1
        and h[-1].added == [K]
    )
    assert a["stage"] == "爆发确认" and a["fallen"] == 0


def test_gaps_freeze_observation_and_samples_cannot_be_a_second_close():
    h = []
    assert apply(day(1), h)["phase"] == "观察"
    old = h[-1].cycles[K]
    intraday = day(2, opened=True)
    assert apply(intraday, h)["phase"] == "观察" and not intraday.cycles
    silence = day(2, 0, opened=True)
    silence.issue = "缺档"
    assert apply(silence, h, intraday)["phase"] == "观察" and not silence.removed
    bad = day(2, 0)
    bad.issue = "封板资料不完整"
    paused = apply(bad, h)
    assert paused["phase"] == "观察" and paused["event"] == "待核"
    assert h[-1].cycles[K] is old
    assert apply(day(3, 0), h)["age"] == 2
    expiry = apply(day(4, 0), h)
    assert expiry["stage"] == "观察到期"
    assert apply(day(5), h)["event"] == "回归"
    assert apply(day(6), h)["phase"] == "核心"
    assert apply(day(7, 0), h)["phase"] == "分歧"
    assert apply(day(8, 0), h)["phase"] == "退潮"
    s = apply(day(9), h)
    assert s["phase"] == "退潮" and s["stage"] == "回流观察"
    assert s["anchorDate"] == h[5].date and s["strongDays"] == 1
    assert apply(day(10), h)["phase"] == "核心"
    for i in (11, 12):
        apply(day(i, 0), h)
    apply(day(13), h)
    for i in (14, 15, 16):
        s = apply(day(i, 0), h)
        assert s["phase"] == "退潮" and s["anchorDate"] == h[9].date
    assert apply(day(17, 0, price=8), h)["stage"] == "补跌退出"


def test_only_evidence_after_cooling_can_fast_track_a_recovery():
    h = []
    apply(day(1, 5, fast=True), h)
    for i in (2, 3):
        apply(day(i, 0), h)
    rebound = day(4, 5)
    rebound.signals[K]["full"] = False
    s = apply(rebound, h)
    assert (s["phase"], s["stage"]) == ("退潮", "回流迹象")
    second = day(5, 5)
    second.signals[K].update(relay=3, fresh=2)
    s = apply(second, h)
    assert (s["phase"], s["stage"], s["age"]) == ("核心", "回流确认", 1)
    assert s["anchorDate"] == s["since"] == second.date and second.added == []


def test_retained_core_cannot_skip_divergence_on_its_first_down_day():
    h = []
    apply(day(1, 5, fast=True), h)
    steady = day(2, 3)
    steady.signals[K].update(full=False, relay=1)
    assert apply(steady, h)["phase"] == "核心"
    assert apply(day(3, 0), h)["phase"] == "分歧"
    assert apply(day(4, 0), h)["phase"] == "退潮"


def test_seats_are_not_exit_events():
    d = day(1)
    for i in range(7):
        k = f"K{i}"
        d.frame.topics[k] = d.frame.topics[K]
        d.signals[k] = {**d.signals[K], "score": i, "overlap": []}
    apply(d, [])
    assert len(d.added) == cycle.MAX_NEW and len(d.active) <= 3 and not d.removed
    assert not d.signals["K0"]["phase"] and "名额" in d.signals["K0"]["judgment"]
    x = day(2)
    x.frame.topics["copy"] = x.frame.topics[K]
    x.signals["copy"] = {**x.signals[K], "score": 1}
    cycle.follow(x, [], lambda *args: True)
    assert x.added == [K] and x.signals[K]["overlap"] == ["copy"]


def test_order_keeps_a_tie_and_does_not_mix_clock_types():
    x, y, z = NAMES[:3]
    events = {
        x: {"first": "09:30", "reported": "10:00"},
        y: {"first": "09:30:43", "reported": "09:50"},
    }
    group = timing.order([x, x, y], events)
    assert group["ids"] == [x, y] and group["by"] == "first" and group["verified"] == 2
    events[z] = {"reported": "09:55"}
    order = timing.order([x, y, z], events)
    assert (
        order["by"] == "reported" and order["ids"] == [y] and order["time"] == "09:50"
    )
    events[z] = {}
    partial = timing.order([x, y, z], events)
    assert partial["verified"] == 2 and partial["total"] == 3
    assert timing.order([], events)["time"] is None


def test_after_hours_first_seal_requires_published_identity_and_conflict_free_clock(
    monkeypatch,
):
    d = day(1)
    x, y, z = NAMES[:3]
    src = "eastmoney-public"
    rows = [
        {
            "date": d.date,
            "instrument_id": key,
            "source": src,
            "close": 10,
            "first_limit_time": "09:30:21",
            "last_limit_time": "09:31:08",
        }
        for key in [x, y, z]
    ]
    data = {
        "date": d.date,
        "fetched_at": d.date + "T17:10:00+08:00",
        "source": src,
        "items": rows,
        "complete": True,
        "declared_total": 3,
        "verified_rows": 3,
    }
    monkeypatch.setattr(
        timing, "load_supplement", lambda **kw: {"public_pools": {d.date: data}}
    )
    b = NS(
        date=d.date,
        selected=d,
        slot="close",
        live=[],
        known=datetime.fromisoformat(d.frame.available),
    )
    assert not timing.seals(b)[x]["first"]
    b.known = datetime.fromisoformat(data["fetched_at"])
    rows[1]["close"] = 11
    d.frame.up[z]["first_limit_time"] = "09:41"
    first = timing.seals(b)
    assert (
        first[x]["first"] == "09:30:21"
        and not first[y]["first"]
        and not first[z]["first"]
    )
    data["complete"] = False
    assert not timing.seals(b)[x]["first"]
    d.frame.closed = False
    b.slot = "1000"
    monkeypatch.setattr(
        timing,
        "load_supplement",
        lambda **kw: pytest.fail("live read leaked closing data"),
    )
    assert not timing.seals(b)[x]["first"]


def test_intraday_bars_have_exact_clocks_and_never_join_over_a_missing_sample():
    assert len(strength.MINUTES) == 241 and strength.MINUTES[120:122] == (
        "11:30",
        "13:01",
    )
    assert len(strength.MINUTES[5::5]) == 48
    bars = [{"time": t, "close": 11} for t in strength.MINUTES]
    assert strength._bars(bars, 10, strength.MINUTES)[0]["p"] == 10
    assert not strength._bars(bars[1:], 10, strength.MINUTES)
    bars[99]["time"] = bars[98]["time"]
    assert not strength._bars(bars, 10, strength.MINUTES)
    for ids in ("", NAMES[0] + "," + NAMES[0], ",".join(NAMES), "600000", "000001.SH"):
        with pytest.raises(ValueError):
            strength.symbols(ids)
    assert strength.symbols(",".join(NAMES[:4])) == NAMES[:4]


def test_minute_comparison_uses_accepted_receipts_at_their_original_interval(
    monkeypatch,
):
    import json
    from contextlib import nullcontext

    from app.services.core_pulse import detail

    day = "2026-12-18"
    symbol = NAMES[0]

    def ms(slot):
        return int(
            datetime.fromisoformat(day + "T" + slot + ":00+08:00").timestamp() * 1000
        )

    def receipt(slot, interval=5, continuous=True, *, counts=(None, None), **override):
        at = ms(slot)
        version = f"core-observation-manual-{interval}m-v1"
        meta = {
            "valid": True,
            "source_id": "fixture",
            "instrument_id": symbol,
            "trade_date": day,
            "source_time_ms": at,
            "received_at_ms": at + 500,
            "quote_time_ms": None,
        }
        state = dict(
            meta,
            version=version,
            slot_key=slot,
            continuity="continuous_batch_samples" if continuous else "reseeded",
        )
        state.update(override)
        quote = dict(
            meta,
            price_basis="none",
            latest_price=11,
            previous_close=10,
            change_pct=10,
            volume=counts[0],
            turnover=counts[1],
        )
        return (
            slot,
            at + 800,
            json.dumps(quote),
            json.dumps(state),
            version,
            at,
            at + 500,
            None,
        )

    rows = [
        receipt("09:30", continuous=False, counts=(12_000, 132_000)),
        receipt("09:35", counts=(12_550, 138_050)),
        receipt("09:40", valid=False),
        receipt("09:45", source_id="other"),
        receipt("09:50", source_time_ms=ms("09:49")),
        receipt("09:55", instrument_id=NAMES[1]),
        receipt("10:00", trade_date="2026-12-17"),
        receipt("10:05", slot_key="10:04"),
        receipt("10:06"),
        receipt("10:10", interval=1, continuous=False),
        receipt("10:11", interval=1),
        receipt("10:12", interval=1),
        receipt("10:12", interval=1),
        receipt("13:00", continuous=False),
    ]
    db = NS(execute=lambda *args: NS(fetchall=lambda: rows))
    monkeypatch.setattr(detail, "connect", lambda: nullcontext(db))
    b = NS(
        selected=NS(date=day, frame=NS(available=day + "T11:31:00+08:00")), slot="noon"
    )
    points = strength._samples(b, symbol, 10, False)
    assert [(p["time"], p["step"], p["continuous"]) for p in points] == [
        ("09:30", 5, False),
        ("09:35", 5, True),
        ("10:10", 1, False),
        ("10:11", 1, True),
    ]
    assert [(p["totalVolume"], p["totalAmount"]) for p in points] == [
        (12_000, 132_000),
        (12_550, 138_050),
        (None, None),
        (None, None),
    ]
    # The stock detail table and comparison are views of the same receipts.
    raw = detail.minute(b.selected, symbol)
    assert raw[1]["totalVolume"] == 12_550 and raw[1]["totalAmount"] == 138_050
    assert "base" not in raw[1] and not any(k.startswith("_") for k in raw[1])
    assert not strength._samples(b, symbol, 10.05, False)
    b.known = datetime.fromisoformat(day + "T09:35:00+08:00")
    early = strength._samples(b, symbol, 10, True)
    assert [p["time"] for p in early] == ["09:30"]
    assert early[0]["totalVolume"] == 12_000
    rows[:] = [receipt("09:30", config_revision=1), receipt("09:35", config_revision=2)]
    assert not detail.minute(b.selected, symbol)[1]["continuous"]
    rows[:] = [receipt("09:35", interval=1), receipt("09:36", interval=1)]
    b.selected.frame.slot = "0935"
    b.selected.frame.available = day + "T09:36:12+08:00"
    assert [q["slot"] for q in detail.minute(b.selected, symbol)] == ["09:35"]
    assert [
        q["slot"]
        for q in detail.minute(
            b.selected,
            symbol,
            through=datetime.fromisoformat(b.selected.frame.available),
        )
    ] == ["09:35", "09:36"]


def test_brief_distinguishes_member_and_direct_seals_and_excludes_lunch():
    d = day(3, votes=5)
    apply(d, [])
    d.frame.window = None
    d.frame.up[NAMES[0]]["limit_up_reason"] = "其他行业"
    roster = [
        {
            "id": x,
            "check": False,
            "height": 1,
            "lowVolume": False,
            "hit": True,
            "p": 10,
            "tags": [],
            "venue": "主板",
            "relay": False,
        }
        for x in NAMES[:5]
    ]
    times = {
        x: {"first": t, "origin": "原件", "available": d.frame.available}
        for x, t in zip(
            NAMES, ("09:31:12", "11:20:05", "11:20:05", "13:20:04", "13:20:05")
        )
    }

    def rows():
        evidence, _ = brief._roles(NS(selected=d), K, roster, ([], None, []), times)
        return {r["role"]: [p["id"] for p in r["people"]] for r in evidence}

    out = rows()
    assert out["首封最早"] == NAMES[:1]
    assert out["题材首封"] == NAMES[1:3]
    assert out["跟随观察"] == NAMES[4:5]
    times.pop(NAMES[2])
    out = rows()
    assert "题材首封" not in out and not out["跟随观察"]
    for row in times.values():
        row["reported"] = row.pop("first")
    out = rows()
    assert "已知最早报时" in out and not out["跟随观察"]


def test_brief_trail_keeps_unavailable_distinct_from_zero_and_does_not_look_ahead():
    history = [day(i) for i in range(1, 8)]
    history[3].signals[K].update(eligible=False, h=0)
    history[4].signals[K].update(event="待核")
    history[5].signals.clear()
    history[6].signals[K].update(phase="观察", stage="首次观察")
    out = brief._trail(history, K)
    assert [t["date"] for t in out] == [d.date for d in history[-5:]]
    assert out[0]["phase"] == "未入池" and out[0]["relay"] == 0
    assert all(
        t["phase"] == "待核" and t["h"] is None and t["relay"] is None for t in out[1:4]
    )
    assert out[1]["p"] == 4.2 and out[3]["p"] is None
    assert out[4]["phase"] == "观察" and out[4]["h"] == 3


@pytest.mark.parametrize(
    "shares, yuan, expected",
    [
        (0, 0, (0, 0)),
        (1_200.0, 6_600.75, (1200, 6600.75)),
        (True, "500", (None, None)),
        (0.1, 240, (None, 240)),
        (-1, -2, (None, None)),
        (2**53, float("inf"), (None, None)),
        (None, float("nan"), (None, None)),
    ],
)
def test_quantity_fields_do_not_turn_bad_data_into_volume_or_remove_price(
    shares, yuan, expected
):
    bars = [
        {"time": "09:35", "close": 11, "open": 10.5, "volume": shares, "amount": yuan}
    ]
    (point,) = strength._bars(bars, 10, ["09:35"])
    assert (point["volume"], point["amount"]) == expected
    assert point["price"] == 11 and point["open"] == 10.5
    assert "totalAmount" not in point and "totalVolume" not in point


def test_snapshot_amounts_stay_cumulative_and_closing_volume_stays_at_close():
    import numpy as np

    code = NAMES[0]

    def session(slot, t, amount, window=None):
        at = "2026-12-18T" + t + ":00+08:00"
        frame = NS(
            available=at,
            observed=at,
            slot=slot,
            previous={code: 10},
            prices={code: 11},
            changes={code: 10},
            amounts={code: amount},
            window=window,
        )
        return NS(date="2026-12-18", frame=frame)

    start = session("0935", "09:35", 45678)
    close = session(
        "close",
        "15:00",
        78910,
        NS(rows=[np.array([[10, 11, 10, 11, 78910, 7200]])], pos={code: 0}),
    )
    b = NS(date=start.date, selected=start, slot="0935", live=[start])
    (first,) = strength._timeline(b, code, 10)
    assert first["totalAmount"] == 45678 and "totalVolume" not in first
    assert "volume" not in first and "amount" not in first
    b.slot, b.selected = "close", close
    _, last = strength._timeline(b, code, 10)
    assert last["totalVolume"] == 7200 and last["totalAmount"] == 78910
