"""核心观察的收盘和盘中边界。所有构造的行情仅用于本文件。"""

from datetime import date, datetime, timedelta
from types import SimpleNamespace as NS

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import core
from app.routers.core_observation import router
from app.services.core_pulse import (
    book,
    cohort,
    desk,
    detail,
    members,
    observations,
    prices,
    ranking,
    reasons,
    roles,
    rotation,
    rules,
    sources,
    stages,
    taxonomy,
    tracking,
    trial,
)

BASE = "/api/v1/core-observation/pulse/"
DAYS = tuple((date(2025, 1, 1) + timedelta(days=i)).isoformat() for i in range(25))
X = "600001.SH"
Y = "300001.SZ"
K = "886012.TI"


def sample(**values):
    day = DAYS[-1]
    now = day + "T10:00:10+08:00"
    params = {
        "day": day,
        "slot": "1000",
        "identity": "unit-test",
        "available": now,
        "observed": now,
        "calendar": DAYS,
        "topics": {},
        "names": {X: "甲标的", Y: "乙标的"},
        "venues": {X: "主板", Y: "创业板"},
        "changes": {X: 1, Y: -2},
        "amounts": {X: 200000000, Y: 900000000},
        "prices": {X: 10.1, Y: 9.8},
        "previous": {X: 10.0, Y: 10.0},
        "indices": {},
        "up": {},
        "down": set(),
        "up_exact": True,
        "down_exact": True,
    }
    return sources.Frame(**{**params, **values})


def test_empty_store_read_endpoints_and_parameter_guards(monkeypatch, tmp_path):
    monkeypatch.setenv("SHIXU_DATA_DIR", str(tmp_path))
    for key in ("SHIXU_SQLITE_PATH", "SHIXU_PUBLISHED_DIR", "SHIXU_RAW_DIR", "SHIXU_WORK_DIR"):
        monkeypatch.delenv(key, raising=False)
    core.ensure_ready()
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    params = {"date": DAYS[-1]}
    pairs = {
        "clock": {},
        "overview": {},
        "recap": {},
        "strength": {"codes": X},
        "links": {},
        "hand": {},
        "rotation": {},
        "chain": {"code": K},
        "cases": {"code": K},
        "topic": {"code": K},
        "stock": {"code": X},
        "replay": {},
        "crowd": {},
        "verification": {},
        "performance": {},
        "tracking": {},
        "symbols": {"q": "SH"},
        "conditions": {"code": K},
        "roles": {"code": K},
    }
    with core.connect() as c:
        baseline = c.execute("select count(*) from job").fetchone()[0]
    data = {}
    for action, extra in pairs.items():
        reply = client.get(BASE + action, params={**params, **extra})
        assert reply.status_code == 200, (action, reply.text[:250])
        assert "no-store" in reply.headers["cache-control"]
        data[action] = reply.json()
        assert client.post(BASE + action, params={**params, **extra}).status_code == 405
    assert data["hand"]["quotes"] == {} and data["hand"]["poolRevision"] == 0
    assert not data["links"]["topics"]
    assert not data["strength"]["rows"] and data["strength"]["issue"]
    assert not data["recap"]["sections"] and data["recap"]["issue"]
    assert data["clock"]["latest"] is None
    assert data["overview"]["market"] is None and not data["overview"]["active"]
    assert data["stock"]["row"] is None and data["crowd"]["view"] is None
    assert not data["performance"]["rows"] and not data["symbols"]["rows"]
    assert len(data["replay"]["ticks"]) == 10 and all(r["missing"] for r in data["replay"]["ticks"])
    for action, extra in [
        ("clock", {"date": "2999-10-11"}),
        ("overview", {"date": "2025-02-30"}),
        ("stock", {"code": "600001"}),
        ("recap", {"slot": "0935"}),
        ("strength", {"codes": X, "slot": "0935", "follow": True}),
        ("strength", {"codes": X, "slot": "close", "follow": True}),
        ("strength", {"codes": f"{X},{X}"}),
        ("strength", {"codes": "600001.SH,600002.SH,600003.SH,600004.SH,600005.SH"}),
        ("rotation", {"metric": "net"}),
        ("rotation", {"span": 4}),
        ("verification", {"window": 4}),
        ("roles", {"code": K, "anchor": DAYS[-1]}),
        ("topic", {"code": "../"}),
        ("links", {"code": "../"}),
        ("links", {"slot": "before-open"}),
        ("cases", {"slot": "1201", "code": K}),
        ("symbols", {"q": "x" * 33}),
    ]:
        assert client.get(BASE + action, params={**params, **extra}).status_code == 422
    assert client.get(BASE + "study/pre").status_code == 404
    with core.connect() as c:
        assert c.execute("select count(*) from job").fetchone()[0] == baseline


def test_intraday_stops_before_close_and_does_not_fill_holes(monkeypatch):
    seen = []

    def closes(day, cut, *, include):
        assert not include and cut == sources.source.opening(day)
        return []

    def load(day, slot, prior, now):
        seen.append(slot)
        return sample(slot=slot)

    monkeypatch.setattr(book, "available", lambda *_: {"0935": "a", "1000": "b", "1030": "c", "close": "d"})
    monkeypatch.setattr(book, "close_rows", closes)
    monkeypatch.setattr(book, "load_capture", load)
    tape = book.collect(DAYS[-1], "1000", replay=True)
    assert seen == ["0935", "1000"]
    assert not tape.live[1] and not tape.history
    result = desk.replay(tape, None)
    assert [r["slot"] for r in result["ticks"]] == ["0935", "0945", "1000"]
    assert result["ticks"][1]["missing"]
    b = book.collect(DAYS[-1], "0945")
    assert b.selected is None
    assert not desk.overview(b)["known"]


def test_only_real_intraday_has_comparable_close(monkeypatch):
    b = NS(history=[object()], slot="close", selected=None, date=DAYS[-1])
    monkeypatch.setattr(cohort, "series", lambda _: [{"date": DAYS[-2], "rank": {}, "soft": False}])
    response = trial.crowd(b)
    assert response["view"] is None and response["asOf"] is None


def test_clock_cutoff_rejects_future_date_before_receipts(monkeypatch):
    monkeypatch.setattr(book, "available", lambda *_: pytest.fail("未来日期不得触及行情库"))
    with pytest.raises(ValueError):
        book.collect(DAYS[-1], now=datetime.fromisoformat(DAYS[-2] + "T10:00:00+08:00"))


@pytest.mark.parametrize(
    ("symbol", "venue"),
    [
        ("600001.SH", "主板"),
        ("000001.SZ", "主板"),
        ("300001.SZ", "创业板"),
        ("688001.SH", "科创板"),
        ("920001.BJ", "北交所"),
        ("300001.SH", "待核"),
    ],
)
def test_venue_is_dated_instrument_identity(symbol, venue):
    code, exchange = symbol.split(".")
    datum = {
        "kind": "stock",
        "asset_type": "a-share",
        "code": code,
        "exchange": exchange,
        "list_date": DAYS[-2],
    }
    assert sources.venue(symbol, datum, DAYS[-1]) == venue
    assert sources.venue(symbol, datum, DAYS[-3]) == "待核"


def test_watch_scope_distinguishes_names_from_trade_attributes():
    universe = frozenset(str(i) for i in range(1000))
    labels = ["融资融券", "沪股通", "深股通", "主业方向", "新能源汽车概念"]
    sample = {
        f"88500{i}.TI": {"kind": "concept", "name": label, "symbols": frozenset({"2"}), "complete": True}
        for i, label in enumerate(labels)
    }
    sample["885004.TI"]["symbols"] = universe
    result = taxonomy.scopes(sample)
    assert [s[0] for s in result.values()] == ["attribute", "attribute", "attribute", "concept", "parent"]
    assert taxonomy.terms("冰雪经济+羊年概念+东方字辈+国资+年报", set()) == {"冰雪", "羊字辈", "东方系"}
    assert not reasons.matches("华为海思概念股")("海思科药品")


def test_future_constituents_never_clear_a_real_index():
    raw = [
        {
            "kind": "concept",
            "source": "fuyao",
            "topic_code": K,
            "name": "观察题材",
            "observed_date": DAYS[-1],
            "instrument_ids": [X, Y],
            "members_complete": True,
        }
    ]
    assert sources._catalog(raw, DAYS[-2]) == {}
    f = sample(topics={})
    bars = {K: {"kind": "concept", "name": "观察题材", "change_pct": 3.1, "close": 105.0}}
    day = rules.assess(f, bars, {}, [])
    result = desk.point(day, K)
    assert result["p"] == 3.1 and result["bar"]["close"] == 105.0
    assert all(result[k] is None for k in ("h", "u", "n", "total", "relay"))
    assert not day.active
    assert rotation.observation(day.signals[K], day, [], {}, 1, "gain")[0] == 3.1


@pytest.mark.parametrize("known", [True, False])
def test_rotation_member_filter_matches_rank_without_losing_st_price_fact(monkeypatch, known):
    topic = {"name": "示例", "kind": "concept", "symbols": frozenset([X, Y]), "complete": True}
    f = sample(topics={K: topic}, names={X: "甲", Y: "*ST乙"}, up={X: {}, Y: {}}, up_exact=known)
    frame = rules.assess(f, {K: {"kind": "concept", "name": "示例", "change_pct": 1.2, "close": 102}}, {}, [])
    monkeypatch.setattr(detail, "_evidence", lambda *_: ([], {}, {X: 0, Y: 0}, {}))
    rows, _, _ = detail._roster(NS(selected=frame, previous=[], sequence=[frame]), K)
    facts = {r["id"]: (r["hit"], r["inLimitCount"]) for r in rows}
    assert facts == {X: (True, True if known else None), Y: (True, False if known else None)}
    assert frame.signals[K]["h"] == (1 if known else None)


def test_volume_and_membership_do_not_assume_future_quotes():
    symbols = detail.symbols(NS(selected=NS(frame=sample())), "Sz300001")
    assert [r["id"] for r in symbols["rows"]] == [Y]
    assert detail.symbols(NS(selected=NS(frame=sample())), "标的")["total"] == 2
    assert detail.symbols(NS(selected=None), "600")["rows"] == []
    f = sample(
        slot="close",
        window=prices.Window((DAYS[-1],), (X,), {X: 0}, (np.ones((1, 6)),), np.zeros((1, 1), bool)),
        banned=frozenset(),
    )
    q = members.metrics(NS(frame=f), X)
    assert q["multiple"] is None and q["volume"] is None and not q["double"]


def test_rotations_use_ratios_and_percentage_points_and_pause_for_missing_slot():
    s = {"share": 1.05, "amountN": 18, "code": K}
    history = [NS(signals={K: {"share": p, "amountN": 20}}) for p in (0.5, 0.6, 0.63, 0.7, 0.8)]
    assert rotation.observation(s, None, history, {}, 1, "warm")[0] == pytest.approx(1.05 / 0.63)
    assert rotation.observation(s, None, history, {}, 1, "flow")[0] == 0.25
    assert rotation.observation(s, None, history, {}, 1, "warm", {})[0] is None
    assert rotation.observation(s, None, history, {}, 1, "flow", {})[0] is None
    assert rotation.observation(s, None, history, {}, 1, "flow", {1: {K: {"share": 0.93}}})[0] == 0.12


def test_a_close_with_surviving_leaders_is_not_an_exit():
    def row(**fields):
        return {
            "eligible": True,
            "p": 6.0,
            "h": 7,
            "n": 100,
            "fresh": 4,
            "relay": 3,
            "full": True,
            "qualified": True,
            "support": False,
            "pending": False,
            "comparableLimits": 7,
            "breadth": 75,
            **fields,
        }

    confirmed = row()
    assert rules._stage(confirmed, {}, [], 0.02) == "主线确认"
    assert rules._stage(row(), confirmed, [confirmed], 0.02) == "主升扩散"
    split = row(qualified=False, support=False, full=False, h=2, fresh=0, p=-2, breadth=20, relay=2)
    split["stage"] = rules._stage(split, confirmed, [confirmed], 0.02)
    assert split["stage"] == "分歧调整"
    assert rules._stage(row(), split, [confirmed, split], 0.02) == "回流修复"
    assert rules._stage(row(qualified=False, full=False, relay=0), split, [confirmed, split], 0.02) == "退潮"
    assert rules._stage(row(qualified=False), {}, [{"full": True}], 0.02) == "爆发确认"
    assert rules._stage(row(qualified=False), {}, [], 0.02) == "初期走强"


def test_archived_partial_rows_only_count_as_positive_evidence(monkeypatch):
    d = DAYS[-3]
    row = {
        "date": d,
        "pagination_complete": True,
        "complete": False,
        "pool_kind": "limitup",
        "rejected_codes": ["300001"],
        "quarantine": [{"code": "300001", "reason": "身份未核验"}],
        "raw_codes": ["600001", "300001"],
        "items": [
            {
                "ticker": "600001",
                "name": "甲",
                "date": d,
                "limit_up_reason": "冰雪经济",
                "instrument_id": X,
                "last_price": 5.0,
                "pool_kind": "limitup",
            }
        ],
        "verified_rows": 1,
        "declared_total": 2,
        "ambiguous_code_rows": 0,
        "validation_context_id": "ok",
        "fetched_at": DAYS[-2] + "T09:42:00+08:00",
    }
    monkeypatch.setattr(reasons, "load_supplement", lambda **_: {"annual_pools": {d: row}})
    assert reasons.archive([d]) == {}
    verified = reasons.archive([d], positives=True)
    assert verified[d, "limitup"][1] is None
    assert set(verified[d, "limitup"][2]) == {X}
    a = NS(date=DAYS[-1], frame=sample(calendar=(d,), up_exact=False))
    history = list(reasons.reasons_for(a, [], verified))
    assert set(reasons.history_by_code(history, reasons.matches("冰雪经济"))) == {X}
    assert reasons.complete_days(history) == 0
    a.frame.available = d + "T09:42:00+08:00"
    assert next(iter(reasons.reasons_for(a, [], verified)))[1] is None
    row["rejected_codes"] = ["600001"]
    assert reasons.archive([d], positives=True) == {}


def test_low_ledger_freezes_origin_until_exit_and_no_reentry(monkeypatch):
    def tick(i, active=True):
        return NS(
            date=DAYS[i],
            frame=sample(slot="close"),
            signals={K: {"name": "甲方向"}},
            stocks={},
            issue="",
            active=[K] if active else [],
        )

    days = [tick(-4), tick(-3, False), tick(-2), tick(-1)]

    def evidence(day, *_):
        return {
            X: {
                "id": X,
                "name": "样本甲",
                "venue": "主板",
                "check": "",
                "p": 3.0,
                "hit": False,
                "close": 12.0,
                "low": 10.0,
                "high": 11.0 if day is days[0] else 13.0,
                "lowVolume": True,
                "position": 25.0,
                "multiple": 2.5,
                "volume": 1.6,
                "tags": [],
            }
        }

    monkeypatch.setattr(tracking, "_evidence", evidence)
    log = tracking.track(days)
    assert log["starts"] == 2 and log["ongoing"] == 1
    assert [r["status"] for r in reversed(log["rows"])] == ["新观察", "越过原高", "满两日退出", "新观察"]
    assert [r["high"] for r in log["rows"]] == [13.0, 11.0, 11.0, 11.0]
    assert tracking.track(days[:2])["ongoing"] == 1
    assert not tracking.track(days[:2])["rows"][0]["active"]


@pytest.mark.parametrize(
    ("price", "tags", "hit", "status"),
    [
        (8.0, ["补涨候选"], False, "跌破原低"),
        (9.0, [], False, "仍在区间"),
        (11.0, ["补涨候选"], True, "封板升级"),
        (11.0, ["补涨候选"], False, "补涨候选"),
        (11.0, ["中军候选"], False, "中军候选"),
        (11.0, [], None, "待核退出"),
    ],
)
def test_low_upgrade_sequence(price, tags, hit, status):
    assert (
        tracking.transition(
            {"low": 9.0, "high": 11.0}, {"check": "", "close": price, "hit": hit, "tags": tags}, 1
        )
        == status
    )


def test_verify_two_ticks_never_carries_over_missing_lunch_or_a_seal(monkeypatch):
    basis = {"id": X, "close": 10.0, "high": 10.05}
    frame = sample(ranges={X: (10.0, 10.1)})
    signal = {"p": 0.8, "h": 2, "full": True, "eligible": True}
    first = observations.assess(frame, signal, basis, None)
    assert first["breakout"] == first["bounce"] == "本档满足"
    assert observations.assess(frame, signal, basis, first)["bounce"] == "连续两档"
    frame.up = {X: {}}
    assert observations.assess(frame, signal, basis, first)["breakout"] == "已封板"
    frame.up = {}
    frame.up_exact = False
    assert observations.assess(frame, signal, basis, first)["breakout"] == "证据待核"
    frame.up_exact = True

    def tick(slot, hr):
        return NS(
            frame=sample(slot=slot, available=DAYS[-1] + "T" + hr + ":00+08:00"),
            issue="",
            market={"breadth": 71.0},
            signals={K: signal},
        )

    prev = NS(date=DAYS[-2], frame=NS(available=DAYS[-2] + "T17:01:00+08:00"))
    live = [
        tick("0935", "09:35"),
        None,
        tick("1000", "10:00"),
        tick("1030", "10:30"),
        tick("1100", "11:00"),
        tick("noon", "11:45"),
        tick("1330", "13:30"),
    ]
    monkeypatch.setattr(observations, "watchlist", lambda *_: ({X: basis}, 20))
    monkeypatch.setattr(desk, "summary", lambda s: s)
    b = NS(date=DAYS[-1], slot="1330", previous=[prev], prior=NS(day=DAYS[-2]), selected=live[-1], live=live)
    result = observations.observe(b, K)
    assert [t["quotes"].get(X, {}).get("breakout") for t in result["ticks"]] == [
        "本档满足",
        None,
        "本档满足",
        "连续两档",
        "连续两档",
        "连续两档",
        "本档满足",
    ]


def test_phase_and_eligibility_have_separate_boundaries():
    left = {"open": 10.2, "p": 2.0, "mid": 1.0, "available": DAYS[-1] + "T09:45:11+08:00", "slot": "0945"}
    right = {**left, "p": 3, "available": DAYS[-1] + "T10:00:13+08:00", "slot": "1000"}
    assert trial.phase(left, right, 10.0) == ("两档领先", "")
    assert trial.phase(left, {**right, "p": 0.0}, 10.0)[0] == "高开失守"
    assert trial.connection({**left, "available": DAYS[-1] + "T10:00:01+08:00"}, right) == "发布过晚"
    assert trial.connection(left, {**right, "open": 11.0}) == "开盘价不一致"
    assert trial.connection(None, right) == "等待相邻两档"
    f = sample(up_exact=False, opens={X: 10.2})
    assert trial.quote(f, 1.0, X, 10.0)["error"] == "涨跌停榜不全"


def test_rerank_and_comparison_never_mutate_frozen_list():
    examples = [
        ranking.Signal("A", 2, True, False, 2.0, 3.0, 80.0, 1, "other"),
        ranking.Signal("B", 2, True, False, 2.5, 5.0, 85.0, 2, "other"),
        ranking.Signal("C", 2, True, False, 3.0, 7.0, 90.0, 3, "other"),
        ranking.Signal("D", 2, True, False, 4.0, 8.0, 95.0, 4, "seal"),
    ]
    results = ranking.choices(examples)
    assert results["focus"] == results["original"] == ["A", "B", "C"]
    assert results["third"] == ["A", "B", "D"]
    assert results["strength"] == ["D", "C", "B"]
    assert len(results) == 9 and all(len(x) <= 3 for x in results.values())
    assert (
        trial.contrast(
            {
                "orders": results,
                "rank": {"solo": [s.code for s in examples]},
                "stages": {s.code: {"seal": s.board == "seal"} for s in examples},
            }
        )["id"]
        == "D"
    )
    assert results["focus"] == ["A", "B", "C"]
    partial = [ranking.Signal("X", 3, False, None, None, 5.0, 50.0)]
    assert ranking.choices(partial) == {"focus": [], "strength": [], "close": []}


def test_daily_prices_require_two_real_adjacent_sessions():
    def mark(day, prior, op, close):
        w = prices.Window(
            (day,),
            (X,),
            {X: 0},
            (np.array([[op, close + 0.5, close - 0.5, close, 10000.0, 2000.0]]),),
            np.zeros((1, 1), bool),
        )
        return NS(
            date=day,
            frame=sample(
                day=day,
                calendar=DAYS[: DAYS.index(day) + 1],
                slot="close",
                prices={X: close},
                previous={X: prior},
                window=w,
            ),
        )

    seq = [
        mark(DAYS[-3], 10.0, 10.2, 10.0),
        mark(DAYS[-2], 10.0, 11.0, 11.3),
        mark(DAYS[-1], 11.3, 11.0, 10.5),
    ]
    out = trial.results(seq, 0, X)
    assert out["next"] == 13.0 and out["entry"] == pytest.approx(-4.54545)
    assert trial.results(seq[:2], 0, X)["entry"] is None
    assert trial.results(seq[::2], 0, X)["next"] is None
    seq[-1].frame.window.blocked[-1, 0] = True
    cut = trial.results(seq, 0, X)
    assert cut["next"] == 13.0 and cut["entry"] is None


def test_replay_gaps_only_describe_the_actual_unverified_pool(monkeypatch):
    start = DAYS[-1] + "T09:35:00+08:00"
    end = DAYS[-1] + "T09:35:36+08:00"
    down = {"state": "partial", "count": 1, "items": [{"instrument_id": Y}]}
    value = {
        "slot": "0935",
        "date": DAYS[-1],
        "collected_start_at": start,
        "collected_end_at": end,
        "comparison_input": {"stocks": []},
        "market_pulse": {"breadth": {"up": 0, "down": 0}},
        "source_checks": [
            {
                "domain": "limit_" + side + "_page_1",
                "source_time": start,
                "state": "accepted",
                "response_sha256": "a" * 64,
            }
            for side in ("up", "down")
        ],
        "summary": {
            "gaps": [
                {"domain": "limit_down", "reason": "来源存在无效或重复证券身份"},
                {"domain": "stocks", "reason": "分页总数缺失或变化"},
                {"domain": "limit_up", "reason": "未经处理的上游原文"},
            ],
        },
        "board_pool_evidence": {
            "version": "intraday-board-pools-v1",
            "limit_up": {"state": "observed", "count": 0, "items": []},
            "limit_down": down,
        },
    }
    point = {
        "date": DAYS[-1], "slot": "0935", "snapshot_id": "test",
        "available_at": end, "observed_at": end,
    }
    monkeypatch.setattr(
        sources.source, "capture_input",
        lambda _: (value, point, {"collection_started_at": start}),
    )

    def replay_tick():
        frame = sources._intraday({}, None)
        day = rules.assess(frame, {}, {}, [])
        return desk.replay(NS(live=[day], slot="0935", date=frame.day), None)["ticks"][0]

    tick = replay_tick()
    assert tick["market"]["limits"] == 0 and tick["market"]["falls"] is None
    assert tick["market"]["seenDown"] == 1
    assert tick["poolIssues"] == {
        "falls": "名单有无效或重复的证券代码",
        "context": "全市场报价分页总数缺失或变化",
    }
    down["state"] = "observed"
    exact = replay_tick()
    assert exact["market"]["falls"] == 1 and "poolIssues" not in exact
    value["source_checks"].pop()
    no_receipt = replay_tick()
    assert no_receipt["market"]["falls"] is None
    assert no_receipt["poolIssues"]["falls"] == "缺少可核验的同档回执"
    value["board_pool_evidence"]["conflicts"] = [X]
    value["summary"]["gaps"] = [{"domain": "limit_up", "reason": "未经处理的上游原文"}]
    conflict = replay_tick()
    assert conflict["market"]["limits"] is None
    assert "冲突" in conflict["poolIssues"]["context"]
    assert "未经处理" not in str(conflict)


def test_broken_quote_skips_metrics_and_marker_when_unknown():
    f = sample(changes={X: 1.0}, up={X: {}}, up_exact=False, prices={X: 10.1}, coverage=False)
    result = rules.market(f, None)
    assert result["limits"] is None and result["breadth"] is None
    assert result["seenUp"] == 1 and len(result["bins"]) == 21
    assert sum(result["bins"]) == 1
    ranks = stages.market_rank(np.array([[4.0, 4.0, 2.0, 1.0, 0.0]]))
    assert list(ranks[0, :4]) == [0.0, 0.0, 50.0, 75.0] and np.isnan(ranks[0, 4])


def test_readonly_part_verification_detects_changed_bytes(tmp_path):
    import hashlib

    from app.analytics.market_storage import verify_immutable_file

    file = tmp_path / "date.parquet"
    file.write_bytes(b"abc")
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    verify_immutable_file(file, digest, 3)
    file.write_bytes(b"bad")
    with pytest.raises((ValueError, OSError)):
        verify_immutable_file(file, digest, 3)


def _frozen_sessions(quotes):
    days = []
    prices_so_far = [10.0] * 9
    for i, value in enumerate(quotes):
        previous = prices_so_far[-1]
        prices_so_far.append(value)
        w = prices.Window(
            DAYS[: i + 10],
            (X,),
            {X: 0},
            tuple(np.full((1, 6), np.nan if q is None else q, dtype=float) for q in prices_so_far),
            np.zeros((i + 10, 1), bool),
        )
        frame = sample(
            slot="close",
            day=DAYS[i + 9],
            window=w,
            prices={X: value} if value else {},
            previous={X: previous} if previous else {},
        )
        days.append(NS(date=DAYS[i + 9], frame=frame))
    return days


def test_frozen_comparison_retains_first_break_after_recovery():
    days = _frozen_sessions([10, 15, 9, 12])
    assert roles.follow(days[:1], X)["ma5"] == "未到次日"
    proof = roles.follow(days, X)
    assert proof == {
        "ma5": DAYS[11],
        "ma10": DAYS[11],
        "ret": 20.0,
        "worst": -40.0,
        "loss": -20.0,
        "state": "守住 MA5",
    }
    assert roles.follow(days[:2], X)["ma5"] == "未见"


def test_frozen_comparison_rejects_price_gaps_and_rebased_returns():
    days = _frozen_sessions([10, None, 12])
    value = roles.follow(days, X)
    assert value["ma5"] == value["ma10"] == "待核"
    assert all(value[k] is None for k in ("ret", "loss", "worst"))
    days = _frozen_sessions([10, 15, 12])
    days[1].frame.previous[X] = 9.9
    value = roles.follow(days, X)
    assert all(value[k] is None for k in ("ret", "loss", "worst"))


def test_mismatched_catalog_is_not_a_roster_even_for_a_quoted_index():
    incomplete = {"name": "前名", "kind": "concept", "symbols": frozenset([X, Y]), "complete": True}
    f = sample(topics={K: incomplete})
    day = rules.assess(f, {K: {"kind": "concept", "name": "新名", "change_pct": 1.25, "close": 102}}, {}, [])
    assert day.signals[K]["p"] == 1.25 and day.signals[K]["total"] is None
    assert members.roster(day, K, [])[0] == []
    f.up[X] = {"continue_day_cnt": 1}
    day.good = {X}
    b = NS(live=[day], slot="0935", date=day.date)
    assert not desk.replay(b, K)["ticks"][0]["events"]
    assert desk.replay(b, None)["ticks"][0]["events"][0]["id"] == X
    assert roles.history(NS(history=[day]), K)["dates"] == []


def test_role_relay_uses_only_the_current_unadjusted_run():
    days = _frozen_sessions([10, 10, 10])
    w = days[-1].frame.window
    assert not w.action_since_gap(X)
    w.blocked[-2, 0] = True
    assert w.action_since_gap(X) and not w.action_since_gap(X, 1)
    w.rows[-2][0, prices.CLOSE] = np.nan
    assert not w.action_since_gap(X)


def test_list_links_keep_outside_reasons_and_dont_read_future_or_private_pool(monkeypatch):
    signal = {"name": "甲题材", "stage": "分歧调整", "p": -0.2, "total": 1}
    day = NS(
        signals={K: signal, "B.TI": dict(signal, name="暂留"), "C.TI": dict(signal, name="榜外")},
        frame=NS(topics={K: {"complete": True}}),
        issue="",
        active=[K],
        watch=["B.TI"],
    )
    b = NS(selected=day)
    monkeypatch.setattr(
        desk,
        "stamp",
        lambda book: {
            "date": DAYS[-1],
            "slot": "1030",
            "known": True,
            "issue": book.selected.issue,
            "available": "10:30",
            "source": "fixture",
        },
    )
    roster = [
        {"id": X, "role": "龙头候选", "focus": True, "outside": False},
        {"id": Y, "role": "原文提及", "outside": True},
    ]
    monkeypatch.setattr(detail, "_roster", lambda book, key: (roster, None, None))
    assert [s["seat"] for s in detail.links(b, K)["topics"]] == ["核心", "观察"]
    view = detail.links(b, "C.TI")
    assert [s["code"] for s in view["topics"]] == [K, "B.TI", "C.TI"]
    assert view["topics"][-1]["seat"] == "指定对照"
    assert view["topics"][0]["members"][X]["focus"]
    assert view["topics"][0]["members"][Y]["outside"] and view["topics"][0]["complete"]
    assert not view["topics"][-1]["complete"]
    day.issue = "缺少报价"
    assert detail.links(b)["topics"] == []


def test_hand_prices_are_private_versioned_and_independent_of_topic_evidence(monkeypatch):
    from contextlib import contextmanager

    from app.services import core_observation_manual as manual

    locked = False

    @contextmanager
    def connection():
        nonlocal locked
        locked = True
        yield object()
        locked = False

    now = {"revision": 5, "items": [{"instrument_id": X}, {"instrument_id": Y}]}
    day = NS(
        frame=sample(prices={X: 10.1}, changes={X: 1}, up_exact=False),
        issue="涨停名单不完整",
        good=set(),
        active=[],
        watch=[],
        market={},
    )
    b = NS(selected=day, date=DAYS[-1], slot="1000", previous=[], errors={})
    metrics = members.metrics

    def unlocked(*args):
        assert not locked
        return metrics(*args)

    monkeypatch.setattr(detail, "connect", connection)
    monkeypatch.setattr(manual, "pool", lambda db: now)
    monkeypatch.setattr(members, "metrics", unlocked)
    value = detail.hand(b)
    assert value["poolRevision"] == 5 and value["topics"] == []
    assert value["quotes"][X]["p"] == 1 and value["quotes"][X]["close"] == 10.1
    assert value["quotes"][X]["amount"] == 2.0 and value["quotes"][X]["hit"] is None
    assert value["quotes"][Y]["close"] is None and value["quotes"][Y]["hit"] is None
    assert "quotes" not in detail.links(b)
    now.update(revision=6, items=[{"instrument_id": X}])
    assert set(detail.hand(b)["quotes"]) == {X}
    b.selected = None
    assert detail.hand(b)["quotes"] == {}


def test_prices_for_archived_members_are_opt_in_and_obey_the_selected_minute(monkeypatch, tmp_path):
    from contextlib import contextmanager

    from app.services import core_observation_manual as manual

    monkeypatch.setenv("SHIXU_DATA_DIR", str(tmp_path))
    for key in ("SHIXU_SQLITE_PATH", "SHIXU_PUBLISHED_DIR", "SHIXU_RAW_DIR", "SHIXU_WORK_DIR"):
        monkeypatch.delenv(key, raising=False)
    core.ensure_ready()
    date_key = DAYS[-1]
    at = int(datetime.fromisoformat(date_key + "T10:00:00+08:00").timestamp() * 1000)
    # The two TEMP tables are scoped to this test connection and shadow the production tables.
    with core.connect() as db:
        db.execute("CREATE TEMP TABLE core_observation_sample_batch AS SELECT * FROM main.core_observation_sample_batch WHERE 0")
        db.execute("CREATE TEMP TABLE core_observation_sample AS SELECT * FROM main.core_observation_sample WHERE 0")
        for i, (day, stamp, symbol, status, complete, received) in enumerate([
            (date_key, "09:55", X, "succeeded", 0, 0),
            (date_key, "10:00", Y, "partial", 59_999, 59_998),
            (date_key, "10:01", "600011.SH", "succeeded", 60_000, 60_000),
            (DAYS[-2], "09:30", "600012.SH", "succeeded", 0, 0),
            (date_key, "09:31", "600013.SH", "failed", 0, 0),
            (date_key, "09:32", "600014.SH", "succeeded", 60_000, 0),
            (date_key, "09:33", "600015.SH", "succeeded", 0, 60_000),
            (date_key, "13:00", "600016.SH", "succeeded", 0, 0),
        ]):
            db.execute(
                """INSERT INTO core_observation_sample_batch
                   (batch_id,trade_date,slot_key,status,sampling_version,completed_at_ms)
                   VALUES (?,?,?,?,?,?)""",
                (str(i), day, stamp, status, manual.SAMPLE_VERSION, at + complete),
            )
            db.execute(
                """INSERT INTO core_observation_sample
                   (batch_id,instrument_id,observed_at_ms,received_at_ms) VALUES (?,?,?,?)""",
                (str(i), symbol, at, at + received),
            )

        @contextmanager
        def connection():
            yield db

        monkeypatch.setattr(detail, "connect", connection)
        monkeypatch.setattr(manual, "pool", lambda conn: {"revision": 6, "items": [{"instrument_id": X}]})
        data = NS(frame=sample(), issue="", good=set(), active=[], watch=[], market={})
        b = NS(selected=data, date=date_key, slot="1000", previous=[], errors={})
        writes = db.total_changes
        assert set(detail.hand(b)["quotes"]) == {X}
        view = detail.hand(b, include_archive=True)
        assert set(view["quotes"]) == {X, Y}
        assert view["quotes"][Y]["close"] == 9.8 and view["poolRevision"] == 6
        assert "600016.SH" not in detail._sampled_ids(db, date_key, "noon")
        assert "600016.SH" in detail._sampled_ids(db, date_key, "close")
        b.selected = None
        assert not detail.hand(b, include_archive=True)["quotes"]
        assert db.total_changes == writes
