"""Re-use a bound tracking projection only after replaying its actual SQL reads.

All reads run inside the caller's existing SQLite read transaction. Evidence
records query parameters and digests, never result rows. Only the worker can
persist it, only for a fixed catalogue of reads, never as executable SQL.
It includes empty reads, row order, original payloads and compressed directions.
No result that needs files (including a previous close) is eligible.
"""
from hashlib import sha256
from marshal import dumps
from sqlite3 import Error

from app.core import connect, digest
from app.services import pane_read_cache, intraday_mainline_queries as queries
from app.services.chart_read_cache import ChartReadCache

_projections = ChartReadCache(entries=20, bytes_limit=8 * 1024 * 1024)
_close_keys = ChartReadCache(entries=8, bytes_limit=512 * 1024)
# A busy day can bind several hundred directions and their original rounds.
# Bound the number of checks as well as the bytes of their identifiers and
# parameters. SQL strings are fixed application constants, not per-row data.
MAX_READS = 768
MAX_QUERY_BYTES = 96 * 1024
_NAMES = {statement: name for name, statement in queries.READS.items()}
_FORMAT = digest(('intraday-tracking-v1', queries.READS))


def _query_size(statement, params):
    return len(dumps((_NAMES.get(statement, statement), params), 2))


def _digest(rows):
    result = sha256()
    for row in rows:
        # SQLite scalar types only. Version 2 has no reference sharing, so
        # object identity cannot change equality. We never load these bytes.
        result.update(dumps(tuple(row), 2))
    return result.digest()


class _Result:
    def __init__(self, rows):
        self.rows = iter(rows)

    def fetchone(self):
        return next(self.rows, None)

    def fetchall(self):
        return list(self.rows)

    def __iter__(self):
        return self.rows


class TrackingReads:
    """Only for the bounded SELECTs in a single intraday tracking read."""

    def __init__(self, conn):
        self.conn = conn
        self.reads = {}
        self.size = 0
        self.cacheable = True

    def execute(self, statement, params=()):
        if not self.cacheable:
            return self.conn.execute(statement, params)
        # Keep the ordinary cursor and skip caching for paths outside the
        # SQL archive. A publication receipt introduces external file inputs.
        if (not statement.lstrip().upper().startswith('SELECT ') or
                'dataset_snapshot' in statement.lower()):
            self.cacheable = False
            return self.conn.execute(statement, params)
        try:
            rows = self.conn.execute(statement, params).fetchall()
        except Error:
            self.cacheable = False
            raise
        key = statement, tuple(params)
        if key not in self.reads:
            self.size += _query_size(*key)
            if len(self.reads) >= MAX_READS or self.size > MAX_QUERY_BYTES:
                self.cacheable = False
            else:
                self.reads[key] = _digest(rows)
        return _Result(rows)


def _bound(reads, day, slot):
    # A direction alone cannot certify the attached height or stock feedback.
    # Require the actual selected capture, including its job and original bytes.
    key = (queries.NOON, (day,)) if slot == 'noon' else (queries.CAPTURE, (day, slot))
    return reads.get(key) not in (None, _digest([])) and all(sql in _NAMES for sql, _ in reads)


def _valid(query, value, day, slot):
    return (query.cacheable and query.reads and (not day or _bound(query.reads, day, slot)) and
            value.get('focus', {}).get('state') in ('available', 'empty'))


def _verify(conn, reads):
    for (statement, params), expected in reads.items():
        try:
            if _digest(conn.execute(statement, params)) != expected:
                raise ValueError('盘中主线留档发生变化')
        except Error as exc:
            raise ValueError('盘中主线留档待核') from exc


def activity_close_keys(conn, frame, body):
    """Remember only the direction/round pairs used for activity ordering.

    The caller already checked the close against the selected point. Even on
    a hit, run every saved SELECT through the outer recorder so a later slot
    projection cannot omit a dependency of this ranking.
    """
    from app.services import intraday_mainline_tracking as tracking

    def build(reader):
        rows = tracking.summarize(reader, frame, body)['items']
        return frozenset((row['topic']['key'], row['round_id']) for row in rows)

    if not (isinstance(conn, TrackingReads) and conn.cacheable and conn.conn.in_transaction):
        return build(conn)
    key = _digest([frame])
    value = _close_keys.read(key, lambda reads: _verify(conn, reads))
    if value is not None:
        return value
    inner = TrackingReads(conn)
    value = build(inner)
    if (inner.cacheable and conn.cacheable and inner.reads
            and all(statement in _NAMES for statement, _ in inner.reads)):
        _close_keys.remember(key, value, inner.reads)
    return value


def _token(frame_digest):
    return digest((_FORMAT, frame_digest.hex()))


def _read(conn, day, slot, token):
    try:
        path = pane_read_cache.pulse_path(day, slot + '-tracking')
        saved = pane_read_cache.pulse_block(path, token)
        if not saved or not 0 < len(saved['checks']) <= MAX_READS:
            return None
        value = saved['view']
        point = value['point']
        if (point['date'], point['slot']) != (day, slot):
            return None
        reads = {}
        size = 0
        for name, params, proof in saved['checks']:
            # The file cannot add a statement or change the SELECT text.
            statement = queries.READS[name]
            key = statement, tuple(params)
            size += _query_size(*key)
            if size > MAX_QUERY_BYTES or key in reads:
                return None
            reads[key] = bytes.fromhex(proof)
        if not _bound(reads, day, slot):
            return None
        _verify(conn, reads)
        return value, reads
    except (OSError, RuntimeError, ValueError, TypeError, KeyError, OverflowError, AttributeError):
        return None


def projection(conn, frame, full_risks, build, *, day=None, slot=None):
    """The caller rechecks frame, cutoff and read mode before each lookup."""
    if not getattr(conn, 'in_transaction', False):
        return build(conn)
    key = _digest([frame]), full_risks, day, slot

    value = _projections.read(key, lambda reads: _verify(conn, reads))
    if value is not None:
        return value
    if day and slot and not full_risks:
        prepared = _read(conn, day, slot, _token(key[0]))
        if prepared:
            value, reads = prepared
            _projections.remember(key, value, reads)
            return value
    query = TrackingReads(conn)
    value = build(query)
    if _valid(query, value, day, slot):
        _projections.remember(key, value, query.reads)
    return value


def _prepare(conn, day, slot):
    from app.services import intraday_mainline as main

    row = conn.execute(queries.FRAME, (main.VERSION, day, slot)).fetchone()
    if not row or not row['source_id']:
        return None
    body, point = main._frame_point(row)
    if not main._visible(row, point):
        return None
    token = _token(_digest([row]))
    if _read(conn, day, slot, token):
        return None
    query = TrackingReads(conn)
    value = main._tracked_view(query, row, body, bound=True)
    if not _valid(query, value, day, slot):
        return None
    checks = [(_NAMES[sql], params, proof.hex()) for (sql, params), proof in query.reads.items()]
    return token, {'view': value, 'checks': checks}


def prepare_tracking(day, days):
    """One bound receipt per idle step. Publish only after releasing the transaction."""
    from datetime import datetime
    from app.services.core_pulse import sources

    for slot in reversed(sources.available(day, datetime.now(sources.CHINA))):
        if slot in ('close', '0935'):  # Opening comparisons can need external close files.
            continue
        yield
        try:
            with connect() as conn:
                conn.execute('BEGIN')
                prepared = _prepare(conn, day, slot)
            if prepared:
                token, body = prepared
                pane_read_cache.save_pulse_block(day, slot + '-tracking', token, body, days)
        except (Error, OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
            continue
