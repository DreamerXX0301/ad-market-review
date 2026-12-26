"""Read the selected day's published 15:00 normalized Fuyao quotes, independent of rule state."""
from datetime import datetime, timedelta
from hashlib import sha256
import json
import re

from app.core import digest, dumps, published_dir
from app.analytics.market_storage import safe_object
from app.services import intraday_monitor_storage as storage
from app.services.chart_read_cache import ChartReadCache
from app.services.intraday_monitor_capture import MAX_INSTRUMENTS, MAX_WINDOW_SECONDS
from app.services.intraday_monitor_levels import comparable_quote
from app.services.intraday_close import _action_days, _prices
from app.services.noon_prior_events import _json, MAX_MANIFEST
from app.services.noon_collection import CHINA, finite

_cache = ChartReadCache(entries=4, bytes_limit=3 * 1024 * 1024)
_MAX_BYTES = 8 * 1024 * 1024
_SHA = re.compile(r'[0-9a-f]{64}\Z')
_COLUMNS = ['instrument_id', 'trade_date', 'latest_price', 'previous_close', 'change_pct', 'received_at_ms',
            'source_time_ms', 'source_sha256', 'quality', 'price_basis', 'valid']


def final_receipt(connection, day, now_ms, symbols):
    row = connection.execute("""SELECT b.batch_id,b.config_revision,b.requested_count,b.started_at_ms,
        b.completed_at_ms,b.manifest_json,j.parameters_json,j.parameters_hash
        FROM intraday_monitor_batch b JOIN job j USING(job_id)
        WHERE b.trade_date=? AND b.slot_key='15:00' AND b.status IN ('partial','succeeded')
        AND b.purged_at_ms IS NULL AND b.completed_at_ms<=? AND j.kind='source_check' AND j.target_date=b.trade_date""",
        (day, now_ms)).fetchone()
    if not row:
        return None
    receipt = published_receipt(row, day, '15:00')
    if not receipt:
        return None
    head = receipt['head']
    try:
        wanted = sorted(set(symbols).intersection(receipt['symbols']))
        anchors = {r['instrument_id']: r['price'] for r in connection.execute("""
            SELECT instrument_id,json_extract(baseline_json,'$.previous_close') price FROM intraday_monitor_baseline
            WHERE trade_date=? AND market_snapshot_id=? AND instrument_id IN (SELECT value FROM json_each(?))
            AND json_extract(baseline_json,'$.instrument_id')=instrument_id
            AND json_extract(baseline_json,'$.baseline_date')=? AND json_extract(baseline_json,'$.snapshot_id')=market_snapshot_id
            AND json_extract(baseline_json,'$.rules_version')=?""",
            (day, head['market_snapshot_id'], dumps(wanted), head['business_date'], receipt['rules_version']))}
        return {**receipt, 'anchors': anchors}
    except (KeyError, TypeError, ValueError):
        return None


def published_receipt(row, day, slot):
    """Verify the frozen universe, time window and published file before reading a sampling slot."""
    try:
        params = json.loads(row['parameters_json'])
        manifest = json.loads(row['manifest_json'])
        stock_ids = [member['instrument_id'] for member in params['universe']]
        dates, head = manifest['calendar'], params['head']
        scheduled = datetime.fromisoformat(day + 'T' + slot + ':00').replace(tzinfo=CHINA)
        deadline = scheduled + timedelta(seconds=MAX_WINDOW_SECONDS)
        start, end = int(scheduled.timestamp() * 1000), int(deadline.timestamp() * 1000)
        file = manifest['quote_file']
        if ((sha256(row['parameters_json'].encode()).hexdigest() != row['parameters_hash'] and digest(params) != row['parameters_hash'])
                or params['operation'] != 'intraday_monitor'
                or params['version'] != manifest['version'] or manifest['version'] != storage.VERSION
                or manifest['publication_state'] != 'published' or dates != sorted(set(dates))
                or day not in dates or dates.index(day) == 0 or dates[dates.index(day) - 1] != head['business_date']
                or (params['batch_id'], params['date'], params['slot_key']) != (row['batch_id'], day, slot)
                or datetime.fromisoformat(params['scheduled_at']) != scheduled or datetime.fromisoformat(params['deadline_at']) != deadline
                or params['config']['revision'] != row['config_revision']
                or any(not params['head'][key] or params['head'][key] != manifest[key] for key in ('market_snapshot_id', 'primary_snapshot_id'))
                or not 0 < len(stock_ids) == len(set(stock_ids)) == row['requested_count'] <= MAX_INSTRUMENTS
                or not start <= row['started_at_ms'] < end or row['completed_at_ms'] < row['started_at_ms']
                or file['root'] != 'published' or file['path'] != f"intraday-monitor/{day}/{row['batch_id']}.parquet"
                or not _SHA.fullmatch(file['sha256']) or not 0 < file['bytes'] <= _MAX_BYTES):
            return None
        return {'file': file, 'day': day, 'start': start, 'end': end, 'first': row['started_at_ms'], 'head': head,
                'last': row['completed_at_ms'], 'symbols': frozenset(stock_ids), 'rules_version': params['rules_version']}
    except (KeyError, TypeError, ValueError):
        return None


def _verified_anchors(receipt):
    head, anchors = receipt['head'], receipt['anchors']
    generation, basis = head['market_snapshot_id'], head['business_date']
    if not anchors or not re.fullmatch(r'market-[A-Za-z0-9_-]{1,160}', generation):
        return {}
    root = published_dir().resolve()
    doc = _json(safe_object(root, generation + '/manifest.json'), MAX_MANIFEST)
    summary = doc.get('summary')
    if not isinstance(summary, dict):
        return {}
    published = datetime.fromisoformat(doc['published_at'])
    if (published.tzinfo is None or published.timestamp() * 1000 > receipt['first']
            or (summary.get('snapshot_id'), summary.get('data_end'), summary.get('source'), summary.get('price_basis'))
                != (generation, basis, 'fuyao', 'none')):
        return {}
    symbols = sorted(anchors)
    prices, _, _ = _prices(root, generation, summary, [basis], symbols=symbols)
    blocked, _ = _action_days(root, generation, summary, symbols)
    if blocked is None:
        return {}
    return {symbol: price for symbol, price in anchors.items() if finite(price) and price > 0
            and (prices.get((basis, symbol)) or {}).get('close') == price
            and not ({None, basis, receipt['day']} & blocked.get(symbol, set()))}


def verified_bytes(file):
    """The file can expire or change while a decoded projection is still in memory."""
    path = storage.checked_path(file)
    if path.stat().st_size != file['bytes']:
        return None
    with path.open('rb') as stream:
        body = stream.read(file['bytes'] + 1)
    if len(body) != file['bytes'] or sha256(body).hexdigest() != file['sha256']:
        return None
    return path, body


def quotes(receipt):
    """Check the actual bytes even on cache hits. Decode and validate the day's terminal batch only once."""
    import pyarrow as pa
    import pyarrow.parquet as pq

    if not receipt:
        return {}
    try:
        file = receipt['file']
        verified = verified_bytes(file)
        if not verified:
            return {}
        path, body = verified
        anchors = _verified_anchors(receipt)
        if not anchors:
            return {}
        key = (str(path), file['sha256'], receipt['day'], receipt['first'], receipt['last'],
               receipt['symbols'], tuple(sorted(anchors.items())))
        cached = _cache.read(key)
        if cached is not None:
            return cached
        parquet = pq.ParquetFile(pa.BufferReader(body))
        if parquet.metadata.num_rows != len(receipt['symbols']) or parquet.metadata.num_row_groups > 32:
            return {}
        entries = parquet.read(columns=_COLUMNS).to_pylist()
        if {entry['instrument_id'] for entry in entries} != receipt['symbols']:
            return {}
        result = {}
        for row in entries:
            if row['instrument_id'] not in anchors:
                continue
            stamp, clock = row['received_at_ms'], row['source_time_ms']
            price, previous, change = row['latest_price'], row['previous_close'], row['change_pct']
            if (row['trade_date'] != receipt['day'] or row['valid'] is not True
                    or row['price_basis'] != 'none' or row['quality'] != 'batch_time_only'
                    or not _SHA.fullmatch(row['source_sha256'] or '') or type(stamp) is not int or type(clock) is not int
                    or not receipt['first'] <= stamp <= receipt['last'] or stamp >= receipt['end']
                    or not receipt['start'] - 120_000 <= clock <= stamp + 5_000
                    or not finite(price) or price <= 0 or not finite(previous) or previous <= 0
                    or not finite(change) or abs((price / previous - 1) * 100 - change) > .001):
                continue
            if not comparable_quote(row, {'previous_close': anchors.get(row['instrument_id'])})['valid']:
                continue
            result[row['instrument_id']] = {'today_price': row['latest_price'], 'today_change_pct': row['change_pct'],
                'today_observed_at_ms': stamp, 'today_quote_reason': None, 'today_quote_source': 'archived_final_sample'}
        _cache.remember(key, result)
        return result
    except (OSError, KeyError, TypeError, ValueError, pa.ArrowException):
        return {}
