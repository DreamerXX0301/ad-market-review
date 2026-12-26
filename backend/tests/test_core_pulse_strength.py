"""Read-only stock comparison uses exactly one independently verified tape."""

from types import SimpleNamespace

import pytest

from app.adapters.stock_recovery import SINA, TENCENT
from app.analytics.stock_tape import DETAIL_FORMAT
from app.services import stock_tape
from app.services.core_pulse import strength

DAY = "2026-12-25"
CODE = "600001.SH"
FRAME = SimpleNamespace(day=DAY, prices={CODE: 10.2})
MARKET = SimpleNamespace(status=lambda: {"snapshot_id": "current"})


def feed(key, *, source=None, gaps=()):
    line = key == "intraday"
    step = 5 if key == "m5" else 1
    times = strength.MINUTES if line else strength.MINUTES[step::step]
    prices = {
        "close": 10.2,
        "open": None if line else 10.1,
        "low": None if line and source == TENCENT else 10.0,
        "high": None if line and source == TENCENT else 10.3,
        "volume": 1800,
        "amount": 18_420.55,
    }
    session = {
        "bars": [dict(prices, time=t) for t in times if t not in gaps],
        "previous_close": 10.0,
        "date": DAY,
        "line_only": line,
        "ohlc_match": source != TENCENT,
        "source": {TENCENT: "腾讯证券", SINA: "新浪财经"}.get(source, "东方财富"),
        "sha256": "e" * 64,
        "amount_delta": 3.12,
        "volume_delta": -5,
    }
    if source:
        session["format"] = source
    if source == SINA:
        session.update(missing_times=list(gaps), seed={"date": "2026-12-24"})
    return {
        "sha256": session["sha256"],
        "step": step,
        "available": True,
        "price_basis": "none",
        "sessions": [session],
    }


@pytest.fixture
def archive(monkeypatch):
    data = {
        "instrument_id": CODE,
        "as_of": DAY,
        "snapshot_id": "current",
        "intraday": feed("intraday", source=TENCENT),
        "m1": feed("m1", source=SINA, gaps=("14:58", "14:59")),
        "m5": feed("m5"),
    }
    monkeypatch.setattr(stock_tape, "read_minutes", lambda *args: data)
    return data


def read():
    return strength._archive(MARKET, CODE, FRAME, 10.0)


def test_price_trend_precedes_sparse_one_minute_and_native_five_remains_selectable(archive):
    tape = read()
    assert tape["receipt"]["format"] == TENCENT
    assert tape["receipt"]["line_only"] and not tape["receipt"]["ohlc_match"]
    assert tape["receipt"]["volume_delta"] == -5
    assert tape["receipt"]["amount_delta"] == 3.12
    assert [p["time"] for p in tape["points"]] == list(strength.MINUTES)
    assert not any({"open", "high", "low"} & p.keys() for p in tape["points"])
    assert tape["points"][0]["volume"] == 1800 and tape["points"][0]["amount"] == 18_420.55
    assert tape["points"][-1]["p"] == 2.0
    assert tape["step"] == 1 and tape["five"]["step"] == 5
    assert len(tape["five"]["points"]) == 48 and tape["five"]["points"][0]["time"] == "09:35"
    assert tape["five"]["points"][0]["low"] == 10.0

    archive["intraday"]["available"] = False
    one = read()
    assert one["receipt"]["format"] == SINA and len(one["points"]) == 238
    assert one["receipt"]["missing_times"] == ["14:58", "14:59"]
    assert "seed" not in one["receipt"]
    assert [p["time"] for p in one["points"][-2:]] == ["14:57", "15:00"]
    assert len(one["five"]["points"]) == 48

    archive["m1"]["available"] = False
    five = read()
    assert len(five["points"]) == 48 and five["step"] == 5 and "five" not in five
    archive["m5"]["available"] = False
    assert not read()["points"]


@pytest.mark.parametrize("key, size", (("intraday", 241), ("m1", 240), ("m5", 48)))
def test_previous_sources_still_load_when_their_daily_checks_pass(key, size):
    item = feed(key)
    assert len(strength._closing_series(item, key, DAY, 10, 10.2)["points"]) == size
    item["sessions"][0]["ohlc_match"] = False
    assert strength._closing_series(item, key, DAY, 10, 10.2) is None


@pytest.mark.parametrize(
    "changes",
    [
        {"source": "东方财富"},
        {"format": "unknown"},
        {"ohlc_match": True},
        {"line_only": False},
        {"date": "2026-12-24"},
        {"previous_close": 9.9},
        {"sha256": ""},
        {"missing_times": ["09:35"]},
    ],
)
def test_mismatched_price_receipt_falls_back_to_separate_verified_session(archive, changes):
    archive["intraday"]["sessions"][0].update(changes)
    assert read()["receipt"]["format"] == SINA


def test_unverified_price_and_clock_changes_do_not_fill_a_missing_minute(archive):
    trend = archive["intraday"]["sessions"][0]
    trend["bars"][0]["high"] = 11
    assert read()["receipt"]["format"] == SINA
    trend["bars"][0]["high"] = None
    trend["bars"][-1]["close"] = 10.4
    assert read()["receipt"]["format"] == SINA
    for missing in ([], ["14:59", "14:58"], ["14:58"], ["09:31", "14:59"]):
        archive["m1"]["sessions"][0]["missing_times"] = missing
        assert read()["step"] == 5
    archive["m5"]["price_basis"] = "qfq"
    assert not read()["points"]


@pytest.mark.parametrize("fmt", [SINA, DETAIL_FORMAT])
def test_one_minute_receipt_requires_matching_proof_and_declared_clock(fmt):
    item = feed("m1", source=fmt)
    if fmt == DETAIL_FORMAT:
        item["format"] = fmt

    def series():
        return strength._closing_series(item, "m1", DAY, 10, 10.2)

    assert len(series()["points"]) == 240
    item["sha256"] = "0" * 64
    assert series() is None
    item["sha256"] = item["sessions"][0]["sha256"]
    if fmt == SINA:
        del item["sessions"][0]["missing_times"]
    else:
        del item["format"]
    assert series() is None


@pytest.mark.parametrize("field", ["amount", "volume"])
def test_closing_receipt_with_unknown_trades_uses_an_independent_feed(archive, field):
    archive["intraday"]["sessions"][0]["bars"][3][field] = None
    assert read()["receipt"]["format"] == SINA


@pytest.mark.parametrize(
    "field,value",
    (("snapshot_id", "next"), ("instrument_id", "600002.SH"), ("as_of", "2026-12-24")),
)
def test_wrong_stock_day_or_market_generation_rejected(archive, field, value):
    archive[field] = value
    with pytest.raises(ValueError):
        read()


def test_fixed_intraday_slot_never_reads_the_close(monkeypatch):
    monkeypatch.setattr(strength, "get_market", lambda: pytest.fail("读取了收盘分时"))
    tape = strength._tape(SimpleNamespace(slot="1430"), CODE, 10, False)
    assert tape["points"] == [] and "当时" in tape["issue"]
