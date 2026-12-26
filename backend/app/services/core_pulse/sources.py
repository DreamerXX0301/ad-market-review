"""Only accepted local artifacts, selected by trade date and by actual publication time."""

from __future__ import annotations

import re
from collections import Counter, OrderedDict
from contextlib import nullcontext
from dataclasses import dataclass, field
from functools import lru_cache
from threading import RLock

import numpy as np

from app.analytics.market_storage import ReferencePartCache, load_reference, safe_object
from app.core import connect, published_dir, sqlite_path
from app.domain.universe import BOARDS, identity_flags
from app.services import intraday_mainline_sources as source
from app.services.intraday_board_changes import (
    _conflicts,
    _pool,
    _pool_receipt,
    _pools,
    frame_quotes,
)
from app.services.intraday_close import _closing_manifest
from app.services.market_supplement import load_supplement, load_supplement_with_fingerprint
from app.services.noon_collection import CHINA, STOCK_CODE
from app.services.noon_prior_events import MAX_REFERENCE, _day, _file, _json
from app.services.read_dependencies import Dependencies as FileDependencies, stamp as _stamp, unchanged as _valid
from app.services.sector_history import sector_prices_for_date

from .prices import AMOUNT, CLOSE, Window, pct, price_window

INDEX = {
    "000001.SH": "上证指数",
    "399001.SZ": "深证成指",
    "399006.SZ": "创业板指",
    "000688.SH": "科创50",
}
SLOTS = source.SLOTS
CLOSE_DAYS = 30
ERRORS = (
    ValueError,
    OSError,
    KeyError,
    TypeError,
    AttributeError,
    IndexError,
    OverflowError,
)
REF_KEYS = (
    "calendar",
    "topics",
    "abnormal",
    "abnormal_observed_date",
    "pool_trade_date",
    "pool_coverage",
    "limitup",
    "limitdown",
    "breakpool",
)
ID_KEYS = ("code", "name", "exchange", "kind", "asset_type", "list_date", "end_date")
# Compact immutable projections. Keys include the data root and the actual input identity.
_read_lock = RLock()
_closes = OrderedDict()
_sector_days = OrderedDict()
_tapes = OrderedDict()


def release_idle_sources():
    with _read_lock:
        _closes.clear()
        _sector_days.clear()
        _tapes.clear()


def st(name):
    return str(name).upper().startswith(("ST", "*ST", "SST", "S*ST", "退市")) or str(
        name
    ).endswith("退")


def venue(code, row, at):
    if (
        row.get("kind") != "stock"
        or row.get("asset_type") != "a-share"
        or code != f"{row.get('code')}.{row.get('exchange')}"
        or (row.get("list_date") and row["list_date"] > at)
        or (row.get("end_date") and row["end_date"] <= at)
    ):
        return "待核"
    return _board(code)


@lru_cache(12000)
def _board(code):
    b = identity_flags({"instrument_id": code})["board"]
    if b == "unknown" and re.fullmatch(r"30\d{4}\.SZ", code) and code[:6] <= "309799":
        b = "chinext"
    exchange = {
        "main": "SH" if code.startswith("6") else "SZ",
        "chinext": "SZ",
        "star": "SH",
        "beijing": "BJ",
    }
    return BOARDS[b] if b in exchange and code.endswith("." + exchange[b]) else "待核"


@dataclass(slots=True, eq=False)
class Frame:
    day: str
    slot: str
    identity: str
    available: str
    observed: str
    calendar: tuple[str, ...]
    topics: dict
    names: dict
    venues: dict
    changes: dict
    amounts: dict
    prices: dict
    previous: dict
    indices: dict
    up: dict
    down: set
    up_exact: bool
    down_exact: bool
    window: Window | None = None
    banned: frozenset | None = None
    sectors: dict = field(default_factory=dict)
    coverage: bool = True
    history: dict = field(default_factory=dict)
    start: str | None = None
    ranges: dict = field(default_factory=dict)
    opens: dict = field(default_factory=dict)
    released_topics: dict = field(default_factory=dict)
    pool_issues: dict[str, str] = field(default_factory=dict)

    @property
    def closed(self):
        return self.slot == "close"


class Dependencies(FileDependencies):
    catalog_sha = None


@dataclass
class ReplayInputs:
    """Inputs observed during a verified interactive or idle replay."""

    rows: list = field(default_factory=list)
    files: dict = field(default_factory=dict)
    captures: dict = field(default_factory=dict)
    supplement: tuple | None = None
    complete: bool = True
    extra_dates: tuple = ()

    def record(self, files):
        for path, stamp in files.items():
            if self.files.setdefault(path, stamp) != stamp:
                raise ValueError("准备期间来源发生变化")


def _reference(root, generation, summary, deps):
    path, _ = _file(
        root, generation, summary, "reference.json", ("reference.json",), MAX_REFERENCE
    )
    deps.remember(path)
    doc = _json(path, MAX_REFERENCE)
    if doc.get("storage_version") not in (
        "market-reference-parts-v1",
        "market-reference-parts-v2",
    ):
        return doc
    columns = doc.get("master_columns", {})
    names = columns.get("columns", {})
    fields = {k: v for k, v in doc["fields"].items() if k in REF_KEYS or k == "master"}
    sub = {
        "storage_version": doc["storage_version"],
        "fields": fields,
        "indices": {k: v[-2:] for k, v in doc["indices"].items() if k in INDEX},
    }
    refs = list(fields.values()) + [
        m for months in sub["indices"].values() for m in months
    ]
    if names:
        take = {k: names[k] for k in ID_KEYS if k in names}
        sub["master_columns"] = {"keys": columns["keys"], "columns": take}
        refs.extend([columns["keys"], *(v["reference"] for v in take.values())])
    if (
        any(type(item.get("bytes")) is not int or item["bytes"] < 0 for item in refs)
        or sum(item["bytes"] for item in refs) > MAX_REFERENCE
    ):
        raise ValueError("参考资料超过读取边界")
    result = load_reference(path, document=sub, parts=deps)
    deps.catalog_sha = fields.get("topics", {}).get("sha256")
    return result


def _close_pool(ref, day, field, prices):
    proof = (ref.get("pool_coverage") or {}).get(field) or {}
    rows = ref.get(field)
    if ref.get("pool_trade_date") != day or not isinstance(rows, list):
        return {}, False
    counts = Counter(r.get("thscode") for r in rows)
    pool = {
        r["thscode"]: r
        for r in rows
        if counts[r.get("thscode")] == 1 and r.get("thscode") in prices
    }
    exact = (
        proof.get("complete") is True
        and type(proof.get("declared_total")) is int
        and proof["declared_total"] == len(rows) == len(pool)
        and proof.get("state") in (None, "complete", "observed", "ready")
        and not proof.get("quarantined_rows")
        and all(
            proof.get(k, len(rows)) == len(rows)
            for k in ("identified_rows", "observed_rows")
        )
    )
    return pool, exact


def _benchmarks(ref, days):
    result = {}
    for key in INDEX:
        items = ref.get("indices", {}).get(key, [])
        indexed = {
            row["date"]: row.get("close")
            for row in items
            if row.get("price_basis") == "none"
            and row.get("source") == "fuyao"
            and row.get("date") in days
        }
        result[key] = [indexed.get(day) for day in days]
    return result


def _catalog(raw_topics, day):
    # A clearly identified non-A listing in an otherwise valid source roster
    # is out of scope. It must not make the A-share projection or index vanish.
    cleaned, outside = [], {}
    for row in raw_topics:
        names = row.get("instrument_ids")
        if isinstance(names, list) and all(isinstance(x, str) for x in names):
            extra = [
                x for x in names if x.endswith(".NQ") and re.fullmatch(r"\d{6}\.NQ", x)
            ]
            if extra:
                outside[row.get("topic_code")] = tuple(extra)
                row = {**row, "instrument_ids": [x for x in names if x not in extra]}
        cleaned.append(row)
    result = source.topic_index(cleaned, day)
    for value in result.values():
        value["outside"] = outside.get(value["code"], ())
    return result


def _dated_catalog(rows, day, digest, catalogs):
    # The same verified roster can span many closes. Reuse only when the
    # exact set of rows visible by this date is unchanged.
    key = None
    if digest and isinstance(rows, list):
        visible = tuple(
            isinstance(r.get("observed_date"), str) and r["observed_date"] <= day
            for r in rows
        )
        key = ("catalog", digest, visible)
        if key in catalogs:
            return catalogs[key]
    result = {t["code"]: t for t in _catalog(rows, day).values()}
    if key:
        catalogs[key] = result
    return result


def _make_close(row, deps, shared, catalogs):
    root = published_dir()
    day, gen = row["trade_date"], row["snapshot_id"]
    if not source.GENERATION.fullmatch(str(gen)):
        raise ValueError("无有效日线发布代际")
    source.verify_sql_close(row)
    deps.remember(safe_object(root, row["manifest_path"]))
    path, summary, published, end = _closing_manifest(root, gen, day)
    deps.remember(path)
    sql_time = source.local_stamp(row["published_at_ms"])
    if (
        abs((published - sql_time).total_seconds()) > 300
        or summary.get("amount_unit") != "CNY"
        or summary.get("volume_unit") not in ("股", "share")
    ):
        raise ValueError("收盘时间或金额、成交量单位不符")
    ref = _reference(root, gen, summary, deps)
    cal = ref["calendar"]
    if (
        len(cal) > 15000
        or not all(_day(d) for d in cal)
        or cal != sorted(set(cal))
        or day not in cal
    ):
        raise ValueError("交易日历无法核验")
    at = cal.index(day)
    days = cal[max(0, at - 20) : at + 1]
    window = price_window(root, gen, summary, days, deps.remember, shared)
    codes, pos = window.symbols, window.pos
    last = window.rows[-1]
    prior = window.rows[-2] if at else np.full_like(last, np.nan)

    def values(column):
        return {codes[j]: float(column[j]) for j in np.flatnonzero(np.isfinite(column))}

    prices = values(last[:, CLOSE])
    previous = values(np.where(window.blocked[-1], np.nan, prior[:, CLOSE]))
    changes = {x: pct(px, previous[x]) for x, px in prices.items() if x in previous}
    amounts = values(last[:, AMOUNT])
    up, ue = _close_pool(ref, day, "limitup", prices)
    down, de = _close_pool(ref, day, "limitdown", prices)
    broken, _ = _close_pool(ref, day, "breakpool", prices)
    # A broken intraday up-limit can close at the down-limit. Those are
    # distinct observations. Check the terminal price before accepting both.
    for code in down.keys() & broken.keys():
        if (
            down[code].get("last_price") != prices[code]
            or broken[code].get("last_price") != prices[code]
            or changes.get(code, 1) >= 0
        ):
            de = False
    conflict = (up.keys() & down.keys()) | (up.keys() & broken.keys())
    if conflict:
        ue = de = False
        for x in conflict:
            up.pop(x, None)
            down.pop(x, None)
    master = ref.get("master", {})
    names = {
        x: m["name"]
        for x, m in master.items()
        if m.get("name") and STOCK_CODE.fullmatch(x)
    }
    boards = {x: venue(x, m, day) for x, m in master.items() if x in pos}
    raw_topics = ref.get("topics", [])
    # The observation date is part of each catalogue. Reject a future roster even
    # if it is packaged with older prices. Reuse only byte-identical catalogues.
    catalog = _dated_catalog(raw_topics, day, deps.catalog_sha, catalogs)
    release_day = max(published, sql_time).astimezone(CHINA).date().isoformat()
    released = (
        catalog
        if release_day == day
        else _dated_catalog(raw_topics, release_day, deps.catalog_sha, catalogs)
    )
    history = _benchmarks(ref, days)
    indices = {
        key: (seq[-1], pct(seq[-1], seq[-2]) if at else None)
        for key, seq in history.items()
    }
    banned = None
    if ref.get("abnormal_observed_date") == day and isinstance(
        ref.get("abnormal"), list
    ):
        banned = frozenset(r["thscode"] for r in ref["abnormal"] if r.get("thscode"))
    return Frame(
        day,
        "close",
        gen,
        max(published, sql_time).astimezone(CHINA).isoformat(),
        end.isoformat(),
        tuple(cal[: at + 1]),
        catalog,
        names,
        boards,
        changes,
        amounts,
        prices,
        previous,
        indices,
        up,
        set(down),
        ue,
        de,
        window=window,
        banned=banned,
        history=history,
        released_topics=released,
    )


def load_close(row, shared, catalogs, *, inputs=None):
    key = (
        published_dir(),
        sqlite_path(),
        row["trade_date"],
        row["snapshot_id"],
        row["sql_id"],
        row["manifest_path"],
        row["manifest_sha256"],
        row["published_at_ms"],
    )
    with _read_lock:
        cached = _closes.get(key)
        if cached and _valid(cached[0]):
            _closes.move_to_end(key)
            if inputs is not None:
                inputs.record(cached[0])
            return cached[1]
        if "parts" not in shared:
            shared["parts"] = ReferencePartCache()
        deps = Dependencies(shared["parts"])
        frame = _make_close(row, deps, shared, catalogs)
        if not _valid(deps.files):
            raise ValueError("读取时收盘来源发生变化")
        if inputs is not None:
            inputs.record(deps.files)
        _closes[key] = (deps.files, frame)
        while len(_closes) > CLOSE_DAYS + 2:
            _closes.popitem(last=False)
        return frame


def prices_by_day(days, *, inputs=None):
    """Resolve exactly the requested dates. Never use the current unverified sector snapshot."""
    if not days:
        return {}
    try:
        if inputs is None:
            doc = load_supplement(dates=tuple(days), fields=("sector_index_history",))
        else:
            doc, inputs.supplement = load_supplement_with_fingerprint(
                dates=tuple(days), fields=("sector_index_history",)
            )
    except ERRORS:
        doc = {}
    if doc.get("failure_reason") and len(days) > 1:
        return {k: v for day in days for k, v in prices_by_day([day]).items()}
    result = {}
    for day in days:
        descriptor = doc.get("sector_index_history", {}).get(day, {})
        if not descriptor:
            continue
        try:
            artifact = descriptor.get("artifact")
            path = (
                safe_object(published_dir() / "market-supplement", artifact)
                if artifact
                else None
            )
            key = (
                (
                    path,
                    _stamp(path),
                    day,
                    descriptor.get("sha256"),
                    doc.get("target_date"),
                )
                if path
                else None
            )
            with _read_lock:
                if inputs is not None and key:
                    inputs.record({path: key[1]})
                if key and key in _sector_days:
                    result[day] = _sector_days[key]
                    _sector_days.move_to_end(key)
                    continue
                data = sector_prices_for_date(doc, day)
                bars = {
                    r["topic_code"]: {
                        k: r.get(k)
                        for k in (
                            "name",
                            "kind",
                            "open",
                            "high",
                            "low",
                            "close",
                            "change_pct",
                            "previous_close",
                            "previous_date",
                            "full_chart_artifact",
                            "full_chart_sha256",
                        )
                    }
                    for r in data["items"]
                }
                if key and bars and _stamp(path) == key[1]:
                    _sector_days[key] = bars
                    while len(_sector_days) > 56:
                        _sector_days.popitem(last=False)
                result[day] = bars
        except ERRORS:
            if inputs is not None:
                inputs.supplement = None
            continue
    return result


def close_rows(day, before, *, include=True, connection=None):
    operator = "<=" if include else "<"
    with (nullcontext(connection) if connection is not None else connect()) as db:
        rows = db.execute(
            source.CLOSE_SQL
            + f""" AND s.data_end{operator}? AND s.published_at_ms<=?
                        ORDER BY s.data_end DESC, s.published_at_ms, s.snapshot_id LIMIT 96""",
            (day, int(before.timestamp() * 1000)),
        ).fetchall()
    chosen = {}
    for row in rows:
        d = row["trade_date"]
        if _day(d) and source.local_stamp(row["published_at_ms"]) >= source.closing(d):
            chosen.setdefault(d, row)
    return list(reversed(list(chosen.values())[:CLOSE_DAYS]))


def available(day, before, *, connection=None):
    """Cheap terminal receipts, not a promise that the underlying payload is valid."""
    stamp = int(before.timestamp() * 1000)
    with (nullcontext(connection) if connection is not None else connect()) as db:
        rows = db.execute(
            f"""SELECT c.slot,c.content_sha256,j.finished_at_ms FROM market_intraday_capture c
                JOIN job j ON j.job_id=c.job_id AND j.target_date=c.trade_date
                WHERE c.trade_date=? AND c.snapshot_id IS NOT NULL AND j.status IN ({source.TERMINAL})
                UNION ALL SELECT 'noon',c.content_sha256,j.finished_at_ms FROM market_noon_snapshot c
                JOIN job j ON j.job_id=c.job_id AND j.target_date=c.trade_date
                WHERE c.trade_date=? AND c.snapshot_id IS NOT NULL AND j.status IN ({source.TERMINAL})""",
            (day, day),
        ).fetchall()
        close = source.close_record(db, day, before=before)
    index = {
        slot: digest
        for slot, digest, at in rows
        if at and at <= stamp and slot in SLOTS[:-1]
    }
    if close:
        index["close"] = close["manifest_sha256"]
    return {slot: index[slot] for slot in SLOTS if slot in index}


def _intraday_topics(value, prior, start):
    if not prior or source.local_time(prior.available) >= start:
        return {}
    if value["slot"] != "noon":
        item = value.get("member_reference") or {}
        if (item.get("date"), item.get("generation")) != (prior.day, prior.identity):
            return {}
        return prior.released_topics
    saved = value.get("sector_memberships") or {}
    if saved.get("source_snapshot_id") != prior.identity:
        return {}
    matched = {}
    for k, topic in prior.released_topics.items():
        r = saved.get("items", {}).get(k, {})
        # The noon serializer omits mixed-market lists. Its generation is
        # pinned above. Use only the verified A-share projection of that same
        # generation, never override a different retained noon roster.
        if not r and topic["outside"] and topic["complete"]:
            matched[k] = {**topic, "projected": True}
            continue
        symbols = r.get("instrument_ids", [])
        if (
            (r.get("source"), r.get("kind"), r.get("members_observed_date"))
            == (topic["source"], topic["kind"], topic["membership_date"])
            and r.get("members_complete") is True
            and len(symbols) == len(set(symbols))
            and set(symbols) == topic["symbols"].union(topic["outside"])
        ):
            matched[k] = topic
    return matched


def _pool_issues(value, up_exact, down_exact):
    """Explain each missing total from this receipt, never expose provider text."""
    if up_exact and down_exact:
        return {}
    gaps = value["summary"].get("gaps")
    reasons = {
        (g["domain"], g["reason"])
        for g in (gaps if isinstance(gaps, list) else ())
        if isinstance(g, dict)
        and isinstance(g.get("domain"), str)
        and isinstance(g.get("reason"), str)
    }
    issues = {}
    for name, key, exact in (
        ("limits", "limit_up", up_exact),
        ("falls", "limit_down", down_exact),
    ):
        if exact:
            continue
        if not _pool_receipt(value, key):
            reason = "缺少可核验的同档回执"
        elif (key, "来源存在无效或重复证券身份") in reasons:
            reason = "名单有无效或重复的证券代码"
        elif (key, "来源为空，不能确认真实零事件") in reasons:
            reason = "空名单未核实为零"
        elif any(
            (key, cause) in reasons
            for cause in (
                "来源页面缺失",
                "分页总数缺失或变化",
                "实际行数与来源总数不一致",
                "来源分页元数据不一致",
            )
        ):
            reason = "名单分页未核全"
        else:
            reason = "名单与当档报价未核全"
        issues[name] = reason
    # The stored conflict list does not say which pair of pools overlapped.
    # Describe frame-level evidence once instead of blaming either series.
    context = []
    if ("stocks", "分页总数缺失或变化") in reasons:
        context.append("全市场报价分页总数缺失或变化")
    if value.get("board_pool_evidence", {}).get("conflicts"):
        context.append("同档名单存在冲突，已剔除相关股票")
    if context:
        issues["context"] = " · ".join(context)
    return issues


def _intraday(row, prior):
    value, point, evidence = source.capture_input(row)
    day, slot = point["date"], point["slot"]
    start = source.local_time(evidence["collection_started_at"])
    data = value if slot == "noon" else value["comparison_input"]
    raw = [*data["stocks"], *value["summary"].get("recent_listings", [])]
    quotes = frame_quotes({"comparison_input": {"stocks": raw}})
    prices = {x: q["latest_price"] for x, q in quotes.items()}
    previous = {x: q["prev_close"] for x, q in quotes.items()}
    changes = {x: q["change_pct"] for x, q in quotes.items()}
    amounts = {
        q["instrument_id"]: q["amount"]
        for q in raw
        if q.get("latest_price")
        and q.get("currency") == "CNY"
        and q.get("amount")
        and q["amount"] > 0
    }
    pulse = value.get("market_pulse", value["summary"])["breadth"]
    coverage = (
        (slot == "noon" or value["summary"].get("stock_enumeration_complete") is True)
        and pulse.get("up") == sum(v > 0 for v in changes.values())
        and pulse.get("down") == sum(v < 0 for v in changes.values())
    )
    pools = _pools(value)
    up, ue = pools["limit_up"]
    dn, de = pools["limit_down"]
    if not ue:
        # Broken and down pools may conflict after a reversal. Keep only a
        # separately verified, disjoint up pool when every conflict is
        # independently quoted negative. Down coverage stays unknown.
        known, complete = _pool(value, "limit_up")
        conflicts = _conflicts(value) if complete else set()
        if (
            conflicts
            and not conflicts.intersection(known)
            and all(changes.get(x, 0) < 0 for x in conflicts)
        ):
            up, ue = known, True
    if prior and not prior.topics:
        # On the first post-initialisation session, the sealed roster can
        # come from a later reference-only publication of the same prior date.
        expected = (value.get("member_reference") or {}).get("generation") or (
            value.get("sector_memberships") or {}
        ).get("source_snapshot_id")
        if expected and expected != prior.identity:
            with connect() as db:
                bound = source.close_record(
                    db, prior.day, generation=expected, before=start
                )
            if bound:
                prior = load_close(bound, {}, {})
    topics = _intraday_topics(value, prior, start)
    names = dict(prior.names) if prior else {}
    names.update(
        {
            r["instrument_id"]: r["name"]
            for r in [*raw, *value.get("sealed_stocks", [])]
            if r.get("name")
        }
    )
    venues = prior.venues if prior else {}
    indices, sector_prices = {}, {}
    for group in ("indices", "sectors"):
        rows = data.get(group, [])
        counts = Counter(r.get("instrument_id") for r in rows)
        for r in rows:
            k = r.get("instrument_id")
            p = pct(r.get("latest_price"), r.get("prev_close"))
            if (
                not k
                or p is None
                or counts[k] != 1
                or r.get("price_basis") != "none"
                or r.get("currency") != "CNY"
            ):
                continue
            change = r.get("change_pct")
            if isinstance(change, (int, float)) and abs(change - p) <= 0.001:
                p = change
            if group == "indices" and k in INDEX:
                indices[k] = (r["latest_price"], p)
            elif group == "sectors":
                title = r.get("name")
                if not title or title == k:
                    title = topics.get(k, {}).get("name")
                sector_prices[k] = {
                    "name": title or k,
                    "kind": r.get("kind"),
                    "change_pct": p,
                    "close": r["latest_price"],
                    "previous_close": r["prev_close"],
                    "open": r.get("open"),
                    "low": r.get("low"),
                    "high": r.get("high"),
                }
    return Frame(
        day,
        slot,
        point["snapshot_id"],
        point["available_at"],
        point["observed_at"],
        (*prior.calendar, day) if prior else (day,),
        topics,
        names,
        venues,
        changes,
        amounts,
        prices,
        previous,
        indices,
        up,
        set(dn),
        ue,
        de,
        sectors=sector_prices,
        coverage=coverage,
        pool_issues=_pool_issues(value, ue, de),
        start=start.isoformat(),
        opens={x: q.get("open") for x, q in quotes.items()},
        ranges={x: (r.get("low"), r.get("high")) for x, r in quotes.items()},
    )


def capture_row(day, slot, before, *, connection=None):
    from hashlib import sha256

    if slot not in SLOTS[:-1]:
        raise ValueError("无效盘口")
    with (nullcontext(connection) if connection is not None else connect()) as db:
        row = source.capture_record(db, day, slot)
    if (
        not row
        or not row["finished_at_ms"]
        or source.local_stamp(row["finished_at_ms"]) > before
    ):
        return None
    if (
        not source.SHA.fullmatch(str(row["content_sha256"]))
        or sha256(row["payload_json"].encode()).hexdigest() != row["content_sha256"]
    ):
        raise ValueError("盘口摘要不符")
    columns = row.keys()  # sqlite3.Row iteration gives values, not column names.
    return row, tuple(row[k] for k in columns if k != "payload_json")


def load_capture(day, slot, prior, before, *, inputs=None):
    result = capture_row(day, slot, before)
    if not result:
        return None
    row, identity = result
    key = (sqlite_path(), prior, *identity)
    with _read_lock:
        if key not in _tapes:
            _tapes[key] = _intraday(row, prior)
        _tapes.move_to_end(key)
        frame = _tapes[key]
        while len(_tapes) > 12:
            _tapes.popitem(last=False)
    if source.local_time(frame.available) > before:
        return None
    if inputs is not None:
        inputs.captures[slot] = identity
    return frame
