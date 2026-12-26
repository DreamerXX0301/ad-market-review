"""Strict stock windows from a named close. No DuckDB connection or current-universe fallback."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from hashlib import sha256

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from app.analytics.market_storage import safe_object, verify_immutable_file
from app.services.noon_collection import CHINA, STOCK_CODE
from app.services.noon_prior_events import MAX_MANIFEST, MAX_PRICE_FILE, _file, _json

OPEN, HIGH, LOW, CLOSE, AMOUNT, VOLUME = range(6)
FIELDS = ("open", "high", "low", "close", "amount", "volume")
MAX_SYMBOLS = 10000


def number(x, digits=2):
    if x is not None and not isinstance(x, bool) and math.isfinite(x):
        return round(float(x), digits)
    return None


def pct(value, base):
    return (
        (value / base - 1) * 100 if value and base and value > 0 and base > 0 else None
    )


@dataclass(frozen=True, slots=True)
class Window:
    # Each array is one *market* session. Sharing identical immutable days is
    # safe even if another generation has a different correction for that day.
    days: tuple[str, ...]
    symbols: tuple[str, ...]
    pos: dict[str, int]
    rows: tuple[np.ndarray, ...]
    blocked: np.ndarray

    def column(self, code: str, length: int):
        column = self.pos.get(code)
        if column is None or len(self.rows) < length:
            return None
        return np.array([row[column] for row in self.rows[-length:]])

    def continuous(self, code, sessions):
        j = self.pos.get(code)
        if (
            j is None
            or len(self.rows) < sessions
            or self.blocked[1 - sessions :, j].any()
        ):
            return False
        return all(np.isfinite(row[j, CLOSE]) for row in self.rows[-sessions:])

    def action_since_gap(self, code, count=20):
        """An action breaks the current unadjusted run. A missing session ends the lookback."""
        j = self.pos.get(code)
        if j is None:
            return True
        for i in range(1, min(count, len(self.rows)) + 1):
            if not np.isfinite(self.rows[-i][j, CLOSE]):
                break
            if self.blocked[-i, j]:
                return True
        return False

    def change(self, code, count):
        if not self.continuous(code, count + 1):
            return None
        j = self.pos[code]
        return pct(self.rows[-1][j, CLOSE], self.rows[-1 - count][j, CLOSE])


def _part(root, part, wanted, remember):
    digest, size = part.get("sha256"), part.get("bytes")
    if (
        not re.fullmatch("[a-f0-9]{64}", str(digest))
        or type(size) is not int
        or not 0 < size <= MAX_PRICE_FILE
        or part.get("object_key")
        != f"market-objects/daily/{digest[:2]}/{digest}.parquet"
    ):
        raise ValueError("股票日线分片身份无效")
    path = safe_object(root, part["object_key"])
    remember(path)
    verify_immutable_file(path, digest, size)
    reader = pq.ParquetFile(path)
    if reader.metadata.num_rows > 500000 or reader.metadata.num_row_groups > 128:
        raise ValueError("股票日线分片超出读取预算")
    data = pq.read_table(
        path,
        columns=["date", "instrument_id", "price_basis", "source", *FIELDS],
        filters=[("date", "in", list(wanted))],
    )
    verify_immutable_file(path, digest, size)
    if len(data) > MAX_SYMBOLS * len(wanted):
        raise ValueError("股票日线样本超过上限")
    return data.filter(
        pc.and_(
            pc.equal(data["source"], "fuyao"), pc.equal(data["price_basis"], "none")
        )
    )


def price_window(root, generation, summary, days, remember, shared):
    """Resolve at most 21 dated rows per symbol, including the original action boundaries."""
    manifest, _ = _file(
        root,
        generation,
        summary,
        "daily.parquet",
        ("daily.manifest.json",),
        MAX_MANIFEST,
    )
    remember(manifest)
    index = _json(manifest, MAX_MANIFEST)
    parts = index.get("partitions")
    if (
        index.get("version") != "market-partitions-v1"
        or index.get("role") != "daily.parquet"
        or not isinstance(parts, list)
        or len(parts) > 240
    ):
        raise ValueError("原代际日线索引无效")
    chunks = []
    for month in sorted({d[:7] for d in days}):
        match = [p for p in parts if p.get("month") == month]
        if len(match) != 1:
            if month == days[-1][:7]:
                raise ValueError("缺所选收盘日的唯一价格分片")
            continue
        wanted = [d for d in days if d[:7] == month]
        chunks.append(_part(root, match[0], wanted, remember))
    table = pa.concat_tables(chunks)
    universe = sorted(
        x
        for x in pc.unique(table["instrument_id"]).to_pylist()
        if x and STOCK_CODE.fullmatch(x)
    )
    if not 0 < len(universe) <= MAX_SYMBOLS:
        raise ValueError("股票价格样本为空或超出上限")
    symbols = tuple(universe)
    pos = {x: j for j, x in enumerate(symbols)}
    data = np.full((len(days), len(symbols), len(FIELDS)), np.nan)
    cols = pc.fill_null(
        pc.index_in(table["instrument_id"], value_set=pa.array(universe)), -1
    ).to_numpy()
    rows = pc.index_in(table["date"], value_set=pa.array(days)).to_numpy()
    ok = cols >= 0
    flat = rows[ok] * len(symbols) + cols[ok]
    if np.bincount(flat).max(initial=0) > 1:
        raise ValueError("同一交易日出现重复股票价格")
    indices = (rows[ok], cols[ok])
    # One scatter for the six columns instead of six separate masks/strides.
    data[indices] = np.column_stack([table[name].to_numpy()[ok] for name in FIELDS])
    data[~np.isfinite(data) | (data <= 0)] = np.nan
    data[~np.isfinite(data[:, :, CLOSE]) | ~np.isfinite(data[:, :, VOLUME])] = np.nan
    blocked = np.zeros(data.shape[:2], dtype=bool)
    try:
        path, digest = _file(
            root,
            generation,
            summary,
            "corporate-actions.parquet",
            ("corporate-actions.parquet",),
            8 * 1024 * 1024,
        )
        remember(path)
        if pq.ParquetFile(path).metadata.num_rows > 100000:
            raise ValueError("公司行动记录超出上限")
        events = pq.read_table(path, columns=["thscode", "ex_date_ms"])
        verify_immutable_file(path, digest, path.stat().st_size)
        # Ordinary timestamps outside this 21-day window cannot affect
        # continuity. Keep null/zero and anomalous values for the strict checks.
        stamps = events["ex_date_ms"]
        if pa.types.is_int64(stamps.type):
            lo = datetime.fromisoformat(days[0]).replace(tzinfo=CHINA)
            hi = datetime.fromisoformat(days[-1]).replace(tzinfo=CHINA) + timedelta(
                days=1
            )
            lower, upper = int(lo.timestamp() * 1000), int(hi.timestamp() * 1000)
            outside = pc.or_(pc.less(stamps, lower), pc.greater_equal(stamps, upper))
            ordinary = pc.and_(pc.greater(stamps, 0), pc.less(stamps, 4102444800000))
            events = events.filter(
                pc.invert(pc.fill_null(pc.and_(ordinary, outside), False))
            )
        day_ix = {d: i for i, d in enumerate(days)}
        for x, stamp in zip(
            events["thscode"].to_pylist(), events["ex_date_ms"].to_pylist()
        ):
            if x not in pos:
                continue
            if not stamp:
                blocked[:, pos[x]] = True
                continue
            at = datetime.fromtimestamp(stamp / 1000, CHINA).date().isoformat()
            if at in day_ix:
                blocked[day_ix[at], pos[x]] = True
    except (ValueError, OSError, OverflowError, TypeError, KeyError):
        blocked[:] = True
    result = []
    for row in data:
        # Copy only unique rows, never hold the much larger parent array.
        key = sha256(row).digest()
        if key not in shared:
            clone = row.copy()
            clone.flags.writeable = False
            shared[key] = clone
        result.append(shared[key])
    return Window(tuple(days), symbols, pos, tuple(result), blocked)
