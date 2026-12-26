"""Read only verified, already collected intraday samples. Never synthesize minute bars."""
from __future__ import annotations

from datetime import datetime
from hashlib import sha256
import json
import re

from fastapi import HTTPException

from app.core import connect, digest, dumps
from app.hosted import hosted_site
from app.services import core_observation_manual as manual, core_observation_sampling as sampling
from app.services import intraday_monitor_archive_quote as archive, intraday_monitor_rules as rules
from app.services.chart_read_cache import ChartReadCache
from app.services.intraday_monitor_capture import MAX_WINDOW_SECONDS, STOCK_CODE
from app.services.noon_collection import finite
from app.services.sync_clock import CHINA, now_china

VERSION = 'stock-samples-v1'
MAX_STOCKS = 20
# No files or new business rows. Cache a bounded set of *verified* normalized
# batches. The source file is always read and hashed before using its projection.
_monitor_cache = ChartReadCache(entries=32, bytes_limit=8 * 1024 * 1024)
_plan_cache = ChartReadCache(entries=32, bytes_limit=2 * 1024 * 1024)
_ERRORS = (ValueError, TypeError, KeyError, IndexError, OSError, OverflowError, AttributeError)
_SHA = re.compile(r'[0-9a-f]{64}\Z')


def _at(day, slot):
    return int(datetime.fromisoformat(f'{day}T{slot}:00').replace(tzinfo=CHINA).timestamp() * 1000)


def _select(day, ids, through, until, now):
    if hosted_site():
        raise HTTPException(403, '盘中留样仅限本机')
    symbols = ids.split(',')
    if not 1 <= len(symbols) <= MAX_STOCKS or len(set(symbols)) != len(symbols) or not all(
            STOCK_CODE.fullmatch(s) for s in symbols):
        raise ValueError('请选择 1 至 20 只不重复的沪深京股票')
    today = now.date().isoformat()
    if day is not None:
        if (not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day) or day > today
                or datetime.fromisoformat(day).date().isoformat() != day):
            raise ValueError('请选择已到达的上海日期')
    if through is not None:
        if (not day or len(symbols) != 1 or not re.fullmatch(r'(?:0\d|1\d|2[0-3]):[0-5]\d', through)
                or not '09:30' <= through <= '15:00'):
            raise ValueError('请指定一只股票、交易日和有效的盘中时刻')
        start = _at(day, through)
        # The closing batch may finish in the next minute. 15:00 remains
        # the final minute on a chart even for a 15:01:xx receipt.
        span = MAX_WINDOW_SECONDS if through == '15:00' else 60
        if until is not None and not start <= until < start + span * 1000:
            raise ValueError('提醒接收时刻与所选交易日或分钟不一致')
    elif until is not None:
        raise ValueError('提醒接收时刻必须与截止分钟一起使用')
    return symbols


def _load(db, day, symbols, last_slot, now_ms, detail):
    # One short SQLite read. Do not parse the Parquet files or run analytical
    # queries while a connection holds the snapshot.
    core = db.execute("""SELECT b.batch_id,b.slot_key,b.completed_at_ms,b.sampling_version,b.config_revision,
        b.scheduled_at_ms,b.deadline_at_ms,b.requested_count,j.parameters_json,j.parameters_hash,j.created_at_ms,
        CASE WHEN ? THEN (SELECT occurred_at_ms FROM job_event WHERE job_id=j.job_id AND stage='starting'
            ORDER BY seq DESC LIMIT 1) END AS claimed_at_ms
        FROM core_observation_sample_batch b JOIN job j USING(job_id)
        WHERE b.trade_date=? AND b.slot_key<=? AND b.completed_at_ms<=? AND b.sampling_version IN (?,?)
        AND b.status IN ('succeeded','partial') AND j.target_date=b.trade_date AND j.kind='source_check'
        ORDER BY b.slot_key DESC LIMIT ?""",
        (detail, day, last_slot, now_ms, *manual.SAMPLE_VERSIONS, 240 if detail else 6)).fetchall()
    samples = db.execute("""SELECT batch_id,instrument_id,source_time_ms,received_at_ms,quote_time_ms,
        quote_json,state_json,observed_at_ms FROM core_observation_sample
        WHERE batch_id IN (SELECT value FROM json_each(?)) AND instrument_id IN (SELECT value FROM json_each(?))""",
        (dumps([row['batch_id'] for row in core]), dumps(symbols))).fetchall() if core else []
    monitor = db.execute("""SELECT b.batch_id,b.slot_key,b.config_revision,b.requested_count,b.started_at_ms,
        b.completed_at_ms,b.manifest_json,j.parameters_json,j.parameters_hash,j.created_at_ms
        FROM intraday_monitor_batch b JOIN job j USING(job_id)
        WHERE b.trade_date=? AND b.slot_key<=? AND b.completed_at_ms<=? AND b.purged_at_ms IS NULL
        AND b.status IN ('succeeded','partial') AND j.target_date=b.trade_date AND j.kind='source_check'
        ORDER BY b.slot_key DESC LIMIT ?""", (day, last_slot, now_ms, 25 if detail else 2)).fetchall()
    return core, samples, monitor


def _valid_quote(q, day):
    if (q.get('valid') is not True or q.get('trade_date') != day or q.get('price_basis') != 'none'
            or q.get('quality') != 'batch_time_only' or q.get('quote_time_ms') is not None
            or not _SHA.fullmatch(q.get('source_sha256') or '')
            or any(type(q.get(k)) is not int for k in ('source_time_ms', 'received_at_ms'))
            or any(not finite(q.get(k)) or q[k] <= 0 for k in
                   ('latest_price', 'previous_close', 'high', 'low', 'open', 'turnover', 'volume'))):
        return False
    return (q['low'] <= q['latest_price'] <= q['high'] and q['low'] <= q['open'] <= q['high']
            and finite(q.get('change_pct'))
            and abs((q['latest_price'] / q['previous_close'] - 1) * 100 - q['change_pct']) <= .001)


def _point(q, slot, interval):
    return {'slot': slot, 'interval': interval, 'received_at_ms': q['received_at_ms'],
            'source_time_ms': q['source_time_ms'], 'price': q['latest_price'], 'change_pct': q['change_pct'],
            'previous_close': q['previous_close'], 'turnover': q['turnover'], 'volume': q['volume']}


def _core_point(sample, params, day):
    quote = json.loads(sample['quote_json'])
    state = json.loads(sample['state_json'])
    if (not _valid_quote(quote, day) or quote['source_id'] != 'fuyao'
            or quote['instrument_id'] != sample['instrument_id']
            or any(quote[k] != sample[k] for k in ('source_time_ms', 'quote_time_ms', 'received_at_ms'))
            or sample['observed_at_ms'] < sample['received_at_ms']):
        return None
    # Use the original reducer for the freshness window and fingerprint. Do not
    # derive continuity from a truncated display window or revive an invalid row.
    expected = sampling.evaluate_sample(quote, trade_date=day, slot_key=params['slot_key'],
        scheduled_at_ms=params['scheduled_at_ms'], deadline_at_ms=params['deadline_at_ms'],
        config_revision=params['config']['revision'], plan_signature=params['plan_signature'], version=params['version'])
    if (not expected['valid'] or state.get('valid') is not True or any(state[k] != expected[k] for k in (
            'trade_date', 'version', 'slot_key', 'config_revision', 'instrument_id', 'source_id', 'plan_signature',
            'source_time_ms', 'received_at_ms', 'last_sample_fingerprint', 'clock_quality'))):
        return None
    interval = 1 if params['version'] == manual.MINUTE_VERSION else 5
    return _point(quote, params['slot_key'], interval), state['continuity'] == 'continuous_batch_samples'


def _core_plan(batch, day):
    params = json.loads(batch['parameters_json'])
    members = {item['instrument_id'] for item in params['members']}
    if (digest(params) != batch['parameters_hash'] or params['operation'] != 'core_observation_sample'
            or params['date'] != day or params['version'] != batch['sampling_version']
            or params['config']['revision'] != batch['config_revision']
            or not 0 < len(members) == len(params['members']) == batch['requested_count'] <= manual.CAPACITY
            or any(params[k] != batch[k] for k in ('batch_id', 'slot_key', 'scheduled_at_ms', 'deadline_at_ms'))):
        raise ValueError('核心观察留样与采样计划不符')
    return params, members


def _receipt(batch, day):
    slot = batch['slot_key']
    if slot not in rules.SLOT_POSITIONS:
        return None
    # Full frozen lists can contain 2,000 names. Check all source identifiers
    # on every read, but decode an unchanged list only once.
    key = (day, sha256(batch['parameters_json'].encode()).digest(),
           sha256(batch['manifest_json'].encode()).digest(),
           tuple(batch[k] for k in batch.keys() if k not in ('parameters_json', 'manifest_json')))
    receipt = _plan_cache.read(key)
    if receipt is None:
        receipt = archive.published_receipt(batch, day, slot)
        if receipt:
            receipt['plan_hash'] = batch['parameters_hash']
            _plan_cache.remember(key, receipt)
    return receipt


def _monitor_points(receipt, slot, symbols):
    wanted = tuple(sorted(receipt['symbols'].intersection(symbols)))
    if not wanted:
        return {}
    file = receipt['file']
    verified = archive.verified_bytes(file)
    if not verified:
        raise ValueError('监控采样文件已过期或摘要不符')
    path, body = verified
    key = (str(path), file['sha256'], receipt['plan_hash'], receipt['first'], receipt['last'], wanted)
    cached = _monitor_cache.read(key)
    if cached is not None:
        return cached
    import pyarrow as pa
    import pyarrow.parquet as pq
    try:
        parquet = pq.ParquetFile(pa.BufferReader(body))
        if parquet.metadata.num_rows != len(receipt['symbols']) or parquet.metadata.num_row_groups > 32:
            raise ValueError('监控采样数量与计划不符')
        quotes = parquet.read(use_threads=False, columns=['instrument_id', 'trade_date', 'latest_price', 'previous_close',
            'change_pct', 'high', 'low', 'open', 'turnover', 'volume', 'received_at_ms', 'source_time_ms',
            'quote_time_ms', 'source_sha256', 'quality', 'price_basis', 'valid'])
        # Avoid creating an Arrow array from a Python list (which loads
        # pandas on first use). Decode only the <=20 requested price rows.
        indices = {s: i for i, s in enumerate(quotes['instrument_id'].to_pylist())}
        if indices.keys() != receipt['symbols']:
            raise ValueError('监控采样范围与计划不符')
        rows = [quotes.slice(indices[s], 1).to_pylist()[0] for s in wanted]
    except pa.ArrowException as exc:
        raise ValueError('监控采样文件无法读取') from exc
    result = {}
    for q in rows:
        if (_valid_quote(q, receipt['day'])
                and receipt['first'] <= q['received_at_ms'] <= receipt['last'] and q['received_at_ms'] < receipt['end']
                and receipt['start'] - 120_000 <= q['source_time_ms'] <= q['received_at_ms'] + 5_000):
            result[q['instrument_id']] = _point(q, slot, 10)
    _monitor_cache.remember(key, result)
    return result


def _series(items, ceiling, anchor):
    points = []
    last = None
    last_basis = None
    for point, basis, continuous in items:
        if max(point['received_at_ms'], point['source_time_ms']) > ceiling:
            continue
        if anchor and basis[0] != anchor:
            continue
        interval = point['interval']
        linked = (continuous and last is not None and basis == last_basis
                  and last['interval'] == interval and last['previous_close'] == point['previous_close']
                  and last['source_time_ms'] < point['source_time_ms'] and last['received_at_ms'] < point['received_at_ms']
                  and _slot_minutes(point['slot']) - _slot_minutes(last['slot']) == interval
                  and last['turnover'] <= point['turnover'] and last['volume'] <= point['volume'])
        points.append({**point, 'connected': linked})
        last, last_basis = point, basis
    return points


def _slot_minutes(slot):
    return int(slot[:2]) * 60 + int(slot[3:])


def _timed(point, batch, ceiling):
    """Expose known local timestamps only. In a pinned replay completion can be in the future."""
    queued = batch['created_at_ms']
    started = batch['claimed_at_ms'] if 'claimed_at_ms' in batch.keys() else batch['started_at_ms']
    completed = batch['completed_at_ms']
    received = point['received_at_ms']
    if (not all(type(t) is int for t in (queued, started, completed))
            or not 0 < queued <= started <= received <= completed):
        return point
    return {**point, 'queued_at_ms': queued, 'started_at_ms': started,
            'completed_at_ms': completed if completed <= ceiling else None}


def read(market, ids, *, day=None, through=None, until=None, detail=False):
    """No provider, no worker job, no writes. A timeline is always for one symbol."""
    now = now_china()
    symbols = _select(day, ids, through, until, now)
    if detail and len(symbols) != 1:
        raise ValueError('单股回放只接受一只股票')
    today, current_ms = now.date().isoformat(), int(now.timestamp() * 1000)
    status = market.status()
    snapshot, anchor = status['snapshot_id'], status['data_end']
    if not snapshot or not anchor or anchor > today:
        raise ValueError('当前收盘行情日期无法核验')
    in_session = now.weekday() < 5 and ('09:30' <= now.strftime('%H:%M') <= '11:31'
                                       or '13:00' <= now.strftime('%H:%M') <= '15:02')
    with connect() as db:
        db.execute('BEGIN')
        if day is None:
            # An unobserved *current* session must never look populated by
            # yesterday's prices. Off hours we label the latest published day.
            has_today = db.execute("""SELECT EXISTS(SELECT 1 FROM core_observation_sample_batch
                WHERE trade_date=? AND sampling_version IN (?,?)) OR EXISTS(SELECT 1 FROM intraday_monitor_batch
                WHERE trade_date=?)""", (today, *manual.SAMPLE_VERSIONS, today)).fetchone()[0]
            day = today if has_today or in_session else anchor
        ceiling = min(current_ms, until or (_at(day, through) if through else current_ms))
        last_slot = datetime.fromtimestamp(ceiling / 1000, CHINA).strftime('%H:%M') if day == today or through else '15:00'
        core, samples, monitor = _load(db, day, symbols, last_slot, current_ms, detail)
    active_snapshot = snapshot if day > anchor else None
    lanes = {s: {'core': [], 'monitor': []} for s in symbols}
    issues = set()
    plans = {}
    for b in core:
        try:
            plans[b['batch_id']] = (*_core_plan(b, day), b)
        except _ERRORS:
            issues.add('core')
    for row in sorted(samples, key=lambda x: x['received_at_ms'] or 0):
        try:
            params, members, batch = plans[row['batch_id']]
            if row['instrument_id'] not in members:
                raise ValueError('证券不在本批计划中')
            checked = _core_point(row, params, day)
            if checked:
                quote, continuous = checked
                if detail:
                    quote = _timed(quote, batch, ceiling)
                basis = (params['head']['market_snapshot_id'], params['plan_signature'], params['config']['revision'])
                lanes[row['instrument_id']]['core'].append((quote, basis, continuous))
            elif json.loads(row['state_json']).get('valid') is True:
                issues.add('core')
        except _ERRORS:
            issues.add('core')
    for batch in reversed(monitor):
        try:
            receipt = _receipt(batch, day)
            if not receipt:
                raise ValueError('监控快照凭证不完整')
            basis = receipt['head']['market_snapshot_id'], batch['config_revision']
            points = _monitor_points(receipt, batch['slot_key'], symbols)
            for symbol, point in points.items():
                if detail:
                    point = _timed(point, batch, ceiling)
                lanes[symbol]['monitor'].append((point, basis, True))
        except _ERRORS:
            issues.add('monitor')
    if market.status().get('snapshot_id') != snapshot:
        raise HTTPException(409, '主行情已切换，请刷新留样')
    return {
        'version': VERSION, 'date': day, 'today': today, 'as_of': anchor, 'snapshot_id': snapshot,
        'through': through, 'until_ms': until, 'read_at_ms': current_ms, 'detail': detail,
        'refresh_ms': 20_000 if day == today and in_session and through is None else None,
        'issues': sorted(issues),
        'items': [{'instrument_id': s, **{lane: _series(items, ceiling, active_snapshot)
                      for lane, items in lanes[s].items()}} for s in symbols],
    }
