"""Disposable daily display inputs for pages that need the full technical panel."""
import base64
import json
import zlib

from app.analytics.market import INDICATOR_VERSION, MarketData
from app.services.pane_read_cache import read_block, retained_days, snapshot_evidence

BLOCK = 'daily-panel-quotes-v1'
MAX_RAW_BYTES = 8 * 1024 * 1024
MAX_SYMBOLS = 10000


def _pack(rows):
    # Column names are repeated thousands of times in a normal panel. Keep
    # their order, nulls and full float precision within the ordinary 2 MiB cap.
    if not rows or len(rows) > MAX_SYMBOLS:
        return None
    columns = tuple(rows[0])
    if any(tuple(row) != columns for row in rows):
        return None
    raw = json.dumps([columns, [list(row.values()) for row in rows]],
                     ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()
    if len(raw) > MAX_RAW_BYTES:
        return None
    return base64.b64encode(zlib.compress(raw, 1)).decode('ascii')


def _unpack(encoded, day):
    if not isinstance(encoded, str):
        raise ValueError('盘面摘要格式错误')
    stream = zlib.decompressobj()
    raw = stream.decompress(base64.b64decode(encoded, validate=True), MAX_RAW_BYTES + 1)
    if len(raw) > MAX_RAW_BYTES or not stream.eof or stream.unused_data:
        raise ValueError('盘面摘要损坏或超过预算')
    columns, values = json.loads(raw)
    if (not isinstance(columns, list) or not 1 <= len(columns) <= 128
            or not all(isinstance(key, str) for key in columns) or len(set(columns)) != len(columns)
            or not {'date', 'instrument_id', 'close', 'volume', 'change_pct', 'ma20', 'price_continuity'} <= set(columns)
            or not isinstance(values, list) or not 1 <= len(values) <= MAX_SYMBOLS):
        raise ValueError('盘面摘要字段或行数错误')
    rows = [dict(zip(columns, record, strict=True)) for record in values if isinstance(record, list)]
    if (len(rows) != len(values) or len({row['instrument_id'] for row in rows}) != len(rows)
            or any(row['date'] != day or not isinstance(row['instrument_id'], str) for row in rows)):
        raise ValueError('盘面摘要标的或日期错误')
    return rows


class _DisplayCache:
    def __init__(self, market, day, evidence):
        self.market = market
        self.day = day
        self.key = (BLOCK, INDICATOR_VERSION, evidence)

    def read(self, build):
        fresh = None

        def compute():
            nonlocal fresh
            fresh = build()
            try:
                return _pack(fresh)
            except (TypeError, ValueError, zlib.error):
                return None

        encoded = read_block(BLOCK, self.day, self.key, compute, market=self.market)
        if fresh is not None:
            return fresh
        try:
            return _unpack(encoded, self.day)
        except (TypeError, ValueError, zlib.error, RecursionError):
            return build()


def _evidence(market, status, day):
    # Only recent, pinned, reverified generations. Editable topics, source
    # pools, annual coverage and presentation continue through normal readers.
    if (type(market) is MarketData and market._fixed_snapshot
            and market._fixed_snapshot == status.get('snapshot_id')
            and day in retained_days(market, status=status)):
        return snapshot_evidence(market, status)
    return None


def display_panel(market, status, day):
    evidence = _evidence(market, status, day)
    if evidence is not None:
        return market.panel(day, display_cache=_DisplayCache(market, day, evidence))
    return market.panel(day)


def emotion_histories(market, status, day):
    """Reuse only the two dated aggregates. Keep SH/SZ breadth and SH/SZ/BJ turnover separate."""
    evidence = _evidence(market, status, day)
    if evidence is None:
        return market.breadth_history(day), None

    def build():
        return {'breadth': market.breadth_history(day), 'turnover': market.turnover_history(day)}

    result = read_block('emotion-histories-v1', day, evidence, build, market=market)
    return result['breadth'], result['turnover']
