"""Replay only the positive evidence available at each selected tick."""

from types import SimpleNamespace

import pytest

from app.services.core_pulse import desk, replay_themes, rules, sources

DAY = "2026-01-05"
THEME = "885001.TI"
OTHER = "885002.TI"
X, Y, Z = "000001.SZ", "000002.SZ", "600001.SH"


def frame_at(slot="0935", *, pool=None, roster=None, bars=None, names=None, exact=True,
             coverage=True, stamp=None, date=DAY):
    clock = {"noon": "11:35", "close": "15:00"}.get(slot, slot[:2] + ":" + slot[2:])
    stamp = stamp or f"{date}T{clock}:30+08:00"
    up = pool if pool is not None else {X: {"continue_day_cnt": 2}}
    topics = roster if roster is not None else {THEME: topic()}
    if bars is None:
        bars = {
            k: {"name": t["name"], "kind": "concept", "change_pct": 2.08}
            for k, t in topics.items()
        }
    prices = {x: 11 for x in up.keys() | {X, Y, Z}}
    f = sources.Frame(
        day=date, slot=slot, identity="origin-" + slot, available=stamp,
        observed=stamp, calendar=(date,), topics=topics, names=names or
        {X: "甲股", Y: "乙股", Z: "丙股"}, changes={k: 10.0 for k in prices},
        venues={}, amounts=dict.fromkeys(prices, 1000), prices=prices,
        previous=dict.fromkeys(prices, 10), indices={}, up=up, down=set(),
        up_exact=exact, down_exact=True, coverage=coverage,
    )
    return rules.assess(f, bars, {}, [])


def topic(name="商业航天", members=(X, Y), **kw):
    return {
        "name": name, "kind": "concept", "complete": True, "membership_date": DAY,
        "membership_sha256": "b" * 64, "historical_membership": True,
        "symbols": frozenset(members), **kw,
    }


def projection(day, previous=None, code=None):
    return replay_themes.at_point(day, previous, code)


def test_ladder_never_uses_a_top_twenty_cut_or_counts_st_as_regular_stocks():
    pool = {f"60{i:04d}.SH": {"continue_day_cnt": 2} for i in range(100, 124)}
    pool.update({
        X: {"continue_day_cnt": 1}, Y: {"continue_day_cnt": 9, "is_st": True},
        Z: {"continue_day_cnt": 11}, "000003.SZ": {"continue_day_cnt": 0},
    })
    d = frame_at(pool=pool, names={X: "甲", Y: "乙", Z: "*ST丙"})
    result = projection(d)
    assert d.market["limits"] == 28 and result["eventsComplete"] is True
    rows = result["events"]
    assert len(rows) == 26 and rows[-2]["id"] == X and rows[-1]["height"] is None
    assert {e["id"] for e in rows}.isdisjoint({Y, Z})
    group = result["themes"][0]
    assert group["h"] == 1 and group["stocks"][0]["id"] == X
    pinned = projection(d, code=THEME)
    assert pinned["events"] == [rows[-2]] and pinned["eventsComplete"]
    assert projection(d, code=OTHER) == {"themes": [], "events": [], "eventsComplete": False}


def test_point_evidence_is_independent_of_close_and_partial_lists():
    early = frame_at(exact=False)
    late = frame_at("close", pool={
        X: {"continue_day_cnt": 3, "limit_up_reason": "商业航天+重组", "limit_up_time": "10:05"},
        Y: {"continue_day_cnt": 1},
    })
    b = SimpleNamespace(date=DAY, live=[early] + [None] * 8, errors={}, selected=late, slot="close")
    ticks = desk.replay(b, None)["ticks"]
    assert len(ticks) == 10 and ticks[0]["source"] == early.frame.identity
    assert ticks[1]["missing"] and "themes" not in ticks[1] and "events" not in ticks[1]
    g = ticks[0]["themes"][0]
    assert g["seen"] == 1 and g["h"] is None and not ticks[0]["eventsComplete"]
    assert not g["stocks"][0]["direct"] and not g["stocks"][0]["reason"]
    assert g["stocks"][0]["height"] == 2 and g["stocks"][0]["time"] is None
    high = ticks[-1]["themes"][0]
    assert high["stocks"][0]["direct"] and high["stocks"][0]["height"] == 3
    assert high["stocks"][0]["first"] is None and high["stocks"][0]["time"] == "10:05"
    assert high["delta"] is None
    b.live = [early]
    b.slot = "0935"
    assert desk.replay(b, None)["ticks"] == ticks[:1]


@pytest.mark.parametrize("overrides", [
    {"complete": False}, {"membership_date": None}, {"membership_date": "2026-01-06"},
    {"name": "新板块"},
])
def test_unusable_roster_does_not_clear_quote_or_link_stocks(overrides):
    bars = {THEME: {"name": "商业航天", "kind": "concept", "change_pct": 1.5}}
    d = frame_at(roster={THEME: topic(**overrides)}, bars=bars)
    display = projection(d)["themes"][0]
    assert display["p"] == 1.5 and display["stocks"] == [] and display["h"] is None
    out = projection(d, code=THEME)
    assert out["events"] == [] and out["eventsComplete"] is False
    g = out["themes"][0]
    assert g["p"] == 1.5 and g["h"] is None and g["seen"] is None and g["stocks"] == []


def test_net_change_and_replacement_are_based_on_member_sets():
    a = frame_at()
    both = frame_at("0945", pool={X: {}, Y: {}})
    g = projection(both, a)["themes"][0]
    assert (g["delta"], g["fromSlot"]) == (1, "0935")
    assert g["change"] == {"retained": ["甲股"], "added": ["乙股"], "removed": []}
    swapped = projection(frame_at("0945", pool={Y: {}}), a)["themes"][0]
    assert swapped["delta"] == 0
    assert swapped["change"] == {"retained": [], "added": ["乙股"], "removed": ["甲股"]}
    empty = projection(frame_at("0945", pool={}), a, THEME)
    assert empty["eventsComplete"] and empty["events"] == []
    assert empty["themes"][0]["h"] == 0 and empty["themes"][0]["delta"] == -1
    empty_market = projection(frame_at(pool={}))["themes"][0]
    assert empty_market["h"] == 0 and empty_market["stocks"] == [] and empty_market["p"] == 2.08


@pytest.mark.parametrize("prior,slot,opts", [
    ("noon", "1330", {}), ("0935", "1000", {}), ("0935", "0945", {"coverage": False}),
    ("0935", "0945", {"exact": False}), ("0935", "0945", {"date": "2026-01-06"}),
    ("0935", "0945", {"stamp": DAY+"T09:30:00+08:00"}),
    ("0935", "0945", {"roster": {THEME: topic(membership_sha256="c" * 64)}}),
    ("0935", "0945", {"roster": {THEME: topic(members=(X, Y, Z))}}),
])
def test_no_comparison_across_lunch_gap_partial_identity_or_clock_change(prior, slot, opts):
    g = projection(frame_at(slot, pool={X: {}, Y: {}}, **opts), frame_at(prior))["themes"][0]
    assert g["fromSlot"] is None and g["delta"] is None and "change" not in g


def test_reported_clock_is_never_promoted_to_first_or_borrowed_from_future():
    d = frame_at("0945", stamp=DAY + "T01:45:30+00:00", pool={
        X: {"first_limit_time": "09:30", "last_limit_time": "09:25", "limit_up_time": "09:38"},
        Y: {"first_limit_time": "10:00", "limit_up_time": "09:45:31", "continue_day_cnt": True},
        Z: {"first_limit_time": "09:32:06", "limit_up_time": "12:31"},
    })
    by = {s["id"]: s for s in projection(d)["events"]}
    assert by[X]["first"] is None and by[X]["time"] == "09:38"
    assert by[Y]["first"] is by[Y]["time"] is by[Y]["height"] is None
    assert by[Z]["first"] == "09:32:06" and by[Z]["time"] is None


def test_point_prefers_directly_linked_member_and_suppresses_duplicate_groups():
    clone = "885003.TI"
    topics = {THEME: topic(), OTHER: topic("低空经济", (Z,)), clone: topic("卫星导航")}
    bars = {k: {"name": t["name"], "kind": t["kind"],
                "change_pct": -2 if k == OTHER else 4} for k, t in topics.items()}
    d = frame_at(pool={X: {"continue_day_cnt": 3},
                       Y: {"continue_day_cnt": 1, "limit_up_reason": "商业航天"},
                       Z: {"continue_day_cnt": 4, "limit_up_reason": "低空经济"}},
                 bars=bars, roster=topics)
    out = projection(d)
    assert [g["code"] for g in out["themes"]] == [THEME, OTHER]
    first, second = out["themes"]
    assert first["stocks"][0]["id"] == Y and first["stocks"][0]["direct"]
    assert not first["stocks"][1]["direct"] and second["p"] == -2
    assert [s["id"] for s in out["events"]] == [Z, X, Y]
    assert projection(d, code=clone)["themes"][0]["stocks"][0]["id"] == X


def test_quotes_without_seals_keep_verified_zeroes_and_never_manufacture_picks():
    names = ("商业航天", "稀土永磁", "低空经济", "数字货币")
    topics = {f"88500{i}.TI": topic(name) for i, name in enumerate(names, 1)}
    bars = {
        k: {"name": t["name"], "kind": t["kind"], "change_pct": change}
        for (k, t), change in zip(topics.items(), (-2, 2, 2, 0))
    }
    for exact, count in ((True, 0), (False, None)):
        day = frame_at(pool={}, roster=topics, bars=bars, exact=exact)
        groups = projection(day)["themes"]
        assert [g["name"] for g in groups] == ["稀土永磁", "低空经济", "数字货币"]
        assert all(g["stocks"] == [] and g["h"] == count for g in groups)
        assert [g["name"] for g in projection(day, code=THEME)["themes"]] == ["商业航天"]
