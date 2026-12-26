"""Adjacent saved observations describe point-in-time pool changes, never tick events."""
from collections import Counter
from datetime import datetime, time, timedelta
from functools import partial
from hashlib import sha256
import json
import re

from app.services.noon_collection import CHINA, STOCK_CODE
from app.services.noon_analysis import number

VERSION = 'intraday-board-changes-v1'
EVIDENCE_VERSION = 'intraday-board-pools-v1'
LABELS = {'new_sealed': '较上档新入封板池', 'new_broken': '较上档新增炸板样本',
          'new_limit_down': '较上档新入跌停池', 'opened': '上档封板、本档炸板',
          'resealed': '上档炸板、本档封板'}
LIMIT = 32
MAX_POOL = 2000
SCOPE = '对照两份已留存观察，非连续分时；新入池不等于首次涨停，池中缺席不代表开板或跌停解除。'


def _record_payload(row, maximum, read_cache=None, *, binding_only=False):
    """Reuse an original row's checked body within one GET.

    A different row, body string or digest must be checked again. The binding
    projection is protected from display enrichments attached to live snapshots.
    """
    text = row['payload_json']
    digest = row['content_sha256']
    records = read_cache.setdefault('record_payloads', {}) if read_cache is not None else None
    entry = records.get(id(row)) if records is not None else None
    if entry is not None and entry[0] is row and entry[1] is text and entry[2] == digest:
        if entry[5] > maximum:
            raise ValueError('快照原文大小或SHA校验失败')
        return entry[4] if binding_only else entry[3]
    raw = text.encode()
    if len(raw) > maximum or sha256(raw).hexdigest() != digest:
        raise ValueError('快照原文大小或SHA校验失败')
    value = json.loads(raw)
    if records is not None and len(records) < 32:
        from copy import deepcopy

        binding = {key: deepcopy(value[key]) for key in (
            'id', 'date', 'slot', 'version', 'collected_start_at', 'collected_end_at',
            'source_binding', 'source_checks', 'sources') if key in value}
        records[id(row)] = row, text, digest, value, binding, len(raw)
        return binding if binding_only else value
    return value


def _binding(snapshot, row, *, read_cache=None):
    if row is None:
        return None
    try:
        maximum = 8 * 1024 * 1024 if snapshot.get('slot') == 'noon' else 2 * 1024 * 1024
        digest = row['content_sha256']
        if not row['payload_json']:
            return None
        original = _record_payload(row, maximum, read_cache, binding_only=True)
        slot = snapshot.get('slot')
        if (original.get('date') != snapshot.get('date') or row['trade_date'] != snapshot.get('date')
                or row['snapshot_id'] != snapshot.get('id')):
            return None
        start, end = (datetime.fromisoformat(original[key]) for key in ('collected_start_at', 'collected_end_at'))
        if (start.tzinfo is None or end.tzinfo is None or start > end
                or any(value.astimezone(CHINA).date().isoformat() != snapshot['date'] for value in (start, end))):
            return None
        if slot == 'close':
            from app.services.intraday_close import VERSION as CLOSE_VERSION

            receipt = original.get('source_binding', {})
            if (original.get('version') != CLOSE_VERSION or original.get('id') != snapshot.get('id')
                    or original.get('slot') != 'close' or receipt != snapshot.get('source_binding')
                    or (receipt.get('snapshot_id'), receipt.get('date'), receipt.get('source_id')) != (
                        snapshot['id'], snapshot['date'], 'fuyao')
                    or not re.fullmatch('[a-f0-9]{64}', str(receipt.get('content_sha256')))
                    or not re.fullmatch('[a-f0-9]{64}', str(receipt.get('reference_sha256')))
                    or start != end or start.astimezone(CHINA).strftime('%H:%M:%S') != '15:00:00'
                    or datetime.fromisoformat(receipt['published_at']) < end):
                return None
            return {**receipt, 'projection_sha256': digest}
        if slot == 'noon':
            if original.get('version') != 'noon-snapshot-v1' or not '11:30' <= start.strftime('%H:%M') <= end.strftime('%H:%M') < '13:00':
                return None
        else:
            from app.services.intraday_service import MODERN_VERSIONS, slots_for_version

            if (original.get('id') != snapshot.get('id') or original.get('slot') != slot or row['slot'] != slot
                    or original.get('version') != snapshot.get('version') or original['version'] not in MODERN_VERSIONS):
                return None
            window = next((value for value in slots_for_version(original['version']) if value['key'] == slot), None)
            if not window or not window['start'] <= start.astimezone(CHINA).strftime('%H:%M') <= end.astimezone(CHINA).strftime('%H:%M') < window['end']:
                return None
        frame = {**original, 'slot': slot, 'id': snapshot['id']}
        if not any(_pool_receipt(frame, key) for key in ('limit_up', 'limit_break', 'limit_down')):
            return None
        return {'snapshot_id': snapshot['id'], 'content_sha256': digest, 'date': snapshot['date'],
                'slot': slot, 'source_id': 'fuyao', 'collected_start_at': start.astimezone(CHINA).isoformat(),
                'collected_end_at': end.astimezone(CHINA).isoformat()}
    except (ValueError, TypeError, KeyError, AttributeError):
        return None


def _pool_receipt(snapshot, key):
    """Only a same-window, checksummed response can support a saved pool claim."""
    if snapshot.get('slot') == 'close':
        from app.services.intraday_close import VERSION as CLOSE_VERSION

        receipt = snapshot.get('source_binding', {})
        return (snapshot.get('version') == CLOSE_VERSION
                and (receipt.get('snapshot_id'), receipt.get('date'), receipt.get('source_id')) == (
                    snapshot.get('id'), snapshot.get('date'), 'fuyao')
                and bool(re.fullmatch('[a-f0-9]{64}', str(receipt.get('reference_sha256')))))
    noon = snapshot.get('slot') == 'noon'
    checks = snapshot.get('sources' if noon else 'source_checks', ())
    if not isinstance(checks, list):
        return False
    for check in checks:
        if not isinstance(check, dict) or check.get('domain', check.get('name')) != key + '_page_1':
            continue
        digest = check.get('sha256' if noon else 'response_sha256')
        if not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest):
            continue
        stamp = check.get('source_timestamp', {}) if noon else {}
        stamp = stamp.get('time') if isinstance(stamp, dict) and stamp.get('state') == 'observed' else check.get('source_time')
        try:
            clock = datetime.fromisoformat(stamp)
            if clock.tzinfo is None:
                continue
            clock = clock.astimezone(CHINA)
            start, end = (datetime.fromisoformat(snapshot[field]).astimezone(CHINA)
                          for field in ('collected_start_at', 'collected_end_at'))
            lower = datetime.combine(start.date(), time(11, 30), CHINA) if noon else start - timedelta(seconds=60)
            if clock.date().isoformat() != snapshot['date'] or not lower <= clock <= end:
                continue
        except (TypeError, ValueError, KeyError):
            continue
        if noon:
            if (check.get('state') == 'received' and check.get('source') == 'fuyao'
                    and check.get('endpoint') == '/api/a-share/special-data/' + key.replace('_', '-') + '-pool'):
                return True
        elif check.get('state') == 'accepted':
            return True  # The v5 frozen task contract fixes all these endpoints to Fuyao.
    return False


def noon_frame(row, *, read_cache=None):
    """The optional lunchtime baseline is read from its original checksummed body."""
    if row is None:
        return None
    try:
        value = _record_payload(row, 8 * 1024 * 1024, read_cache)
        if value.get('version') != 'noon-snapshot-v1' or value.get('date') != row['trade_date']:
            return None
        frames = read_cache.setdefault('noon_frames', {}) if read_cache is not None else None
        cached = frames.get(id(row)) if frames is not None else None
        identity = row['snapshot_id'], row['trade_date']
        if cached is not None and cached[0] is row and cached[1] is value and cached[2] == identity:
            return cached[3]
        from app.services.noon_service import retained_empty_event_pools

        restored = retained_empty_event_pools(row, value)
        frame = {**value, 'id': row['snapshot_id'], 'slot': 'noon',
                 'events': {**value.get('events', {}), **restored},
                 'comparison_input': {'stocks': value.get('stocks', ())}}
        if frames is not None and len(frames) < 8:
            frames[id(row)] = row, value, identity, frame
        return frame
    except (ValueError, TypeError, KeyError):
        return None


def _pool(snapshot, key):
    if not _pool_receipt(snapshot, key):
        return {}, False
    if snapshot.get('slot') == 'noon':
        pool = snapshot.get('events', {}).get(key)
    elif snapshot.get('board_pool_evidence', {}).get('version') == EVIDENCE_VERSION:
        pool = snapshot['board_pool_evidence'].get(key)
    elif key == 'limit_up':
        pool = snapshot.get('sealed_pool_input')
    elif key == 'limit_break':
        pool = snapshot.get('ladder', {}).get('broken_board')
    else:
        # No intraday down pool was collected by v5. A quote near -10% is not evidence.
        pool = None
    if not isinstance(pool, dict) or pool.get('state') not in ('observed', 'partial'):
        return {}, False
    rows = pool.get('items')
    if not isinstance(rows, (list, tuple)) or len(rows) > MAX_POOL:
        return {}, False
    codes = Counter(row.get('instrument_id') for row in rows if isinstance(row, dict))
    values = {row['instrument_id']: row for row in rows if isinstance(row, dict)
              and STOCK_CODE.fullmatch(str(row.get('instrument_id'))) and codes[row['instrument_id']] == 1}
    exact = pool['state'] == 'observed' and len(values) == len(rows)
    count = pool.get('count')
    if count is not None and (type(count) is not int or count != len(values)):
        exact = False
    return values, exact


def _conflicts(snapshot, pools=None):
    pools = pools or {key: _pool(snapshot, key) for key in ('limit_up', 'limit_break', 'limit_down')}
    conflicts = set()
    for left, right in (('limit_up', 'limit_break'), ('limit_up', 'limit_down'), ('limit_break', 'limit_down')):
        conflicts |= pools[left][0].keys() & pools[right][0].keys()
    recorded = snapshot.get('board_pool_evidence', {}).get('conflicts', ())
    if isinstance(recorded, (list, tuple)) and len(recorded) <= MAX_POOL:
        conflicts.update(code for code in recorded if isinstance(code, str) and STOCK_CODE.fullmatch(code))
    return conflicts


def _pools(snapshot):
    pools = {key: _pool(snapshot, key) for key in ('limit_up', 'limit_break', 'limit_down')}
    conflicts = _conflicts(snapshot, pools)
    return {key: ({code: row for code, row in values.items() if code not in conflicts}, exact and not conflicts)
            for key, (values, exact) in pools.items()}


def _quotes(snapshot):
    rows = snapshot.get('comparison_input', {}).get('stocks', ())
    codes = Counter(row.get('instrument_id') for row in rows if isinstance(row, dict))
    result = {}
    for row in rows:
        if not isinstance(row, dict) or codes[row.get('instrument_id')] != 1:
            continue
        price, previous, change = (number(row.get(key), positive=key != 'change_pct')
                                   for key in ('latest_price', 'prev_close', 'change_pct'))
        if (price is not None and previous is not None and change is not None
                and abs((price / previous - 1) * 100 - change) <= .001
                and row.get('price_basis') == 'none' and row.get('currency') == 'CNY'):
            result[row['instrument_id']] = row
    return result


def frame_quotes(snapshot, cache=None):
    """Same immutable input object within one request; never cache across requests or dates."""
    if cache is None:
        return _quotes(snapshot)
    source = snapshot.get('comparison_input')
    key = (id(source), snapshot.get('date'), snapshot.get('slot'), snapshot.get('id'))
    indexed = cache.setdefault('quote_indices', {})
    saved = indexed.get(key)
    if saved is None or saved[0] is not source:
        saved = source, _quotes(snapshot)
        indexed[key] = saved
    return saved[1]


def sealed_heights(snapshot, quotes, *, pools=None):
    """Index price-checked positives from this source observation only."""
    up = (pools if pools is not None else _pools(snapshot))['limit_up'][0]
    heights = {}
    for code in quotes.keys() & up.keys():
        event, quote = up[code], quotes[code]
        price = event.get('latest_price')
        # Modern compact rows retain only the identity which passed the original
        # pool/quote price verification. Noon retains the matched event price.
        if price is not None and (number(price, positive=True) is None
                                  or abs(price - quote['latest_price']) > .011):
            continue
        values = [event[key] for key in ('continue_day_cnt', 'board_count') if event.get(key) is not None]
        heights[code] = (values[0] if values and all(type(value) is int and value == values[0] and value > 0
                                                    for value in values) else None)

    if (snapshot.get('slot') != 'noon'
            and snapshot.get('board_pool_evidence', {}).get('version') != EVIDENCE_VERSION):
        # Older captures keep the explicit source heights in same-frame ladder
        # samples, while their compact enumerations retain only identities.
        old_heights = {}
        for group in snapshot.get('ladder', {}).get('groups', ()):
            for item in group.get('items', ()):
                code, count = item.get('instrument_id'), item.get('board_count')
                if (code in heights and type(count) is int and count > 0 and count == group.get('board_count')
                        and item.get('state') == 'sealed' and item.get('change_pct') == quotes[code]['change_pct']):
                    old_heights.setdefault(code, set()).add(count)
        for code, counts in old_heights.items():
            if heights[code] is not None:
                counts.add(heights[code])
            heights[code] = next(iter(counts)) if len(counts) == 1 else None
    return heights


def _read_binding(snapshot, row, cache):
    if cache is None:
        return _binding(snapshot, row)
    if row is None:
        return None
    try:
        record = (id(row['payload_json']), row['content_sha256'], row['trade_date'], row['snapshot_id'])
    except (KeyError, IndexError, TypeError):
        return _binding(snapshot, row)
    key = (id(snapshot), id(row), snapshot.get('id'), snapshot.get('date'), snapshot.get('slot'),
           snapshot.get('collected_start_at'), snapshot.get('collected_end_at'), record)
    bindings = cache.setdefault('frame_bindings', {})
    if key not in bindings:
        bindings[key] = snapshot, row, _binding(snapshot, row, read_cache=cache)
    return bindings[key][2]


def build_changes(current, previous, *, current_row, previous_row=None, read_cache=None):
    """Exact differences require complete enumerations; positive cross-pool matches give lower bounds."""
    from app.services.intraday_service import baseline_for_slot

    baseline = baseline_for_slot(current.get('slot'), current.get('version'))
    result = {'version': VERSION, 'scope': SCOPE, 'baseline_slot': baseline, 'state': 'unknown',
              'source_bindings': {}, 'groups': {key: {'label': label, 'state': 'unknown', 'count': None,
                   'items': [], 'omitted_count': 0, 'reason_code': 'missing_adjacent_snapshot'}
                   for key, label in LABELS.items()}}
    now = _read_binding(current, current_row, read_cache)
    before = _read_binding(previous, previous_row, read_cache) if previous else None
    if now:
        result['source_bindings']['current'] = now
    if before:
        result['source_bindings']['previous'] = before
    if (not baseline or not now or not before or before['slot'] != baseline
            or before['date'] != now['date'] or before['source_id'] != now['source_id']
            or before['collected_end_at'] >= now['collected_start_at']):
        return result
    current_pools, prior_pools = _pools(current), _pools(previous)
    up, up_exact = current_pools['limit_up']; old_up, old_up_exact = prior_pools['limit_up']
    broken, broken_exact = current_pools['limit_break']; old_broken, old_broken_exact = prior_pools['limit_break']
    down, down_exact = current_pools['limit_down']; old_down, old_down_exact = prior_pools['limit_down']
    current_quotes, previous_quotes = frame_quotes(current, read_cache), frame_quotes(previous, read_cache)
    sample_rows = {}
    for snapshot in (current,):
        ladder = snapshot.get('ladder', {})
        for row in [*snapshot.get('stocks', ()), *snapshot.get('sealed_stocks', ()), *(entry for group in ladder.get('groups', ())
                    for entry in group.get('items', ())), *ladder.get('broken_board', {}).get('items', ())]:
            if isinstance(row, dict) and row.get('instrument_id'):
                sample_rows[row['instrument_id']] = row
    candidates = {
        'new_sealed': (set(up) - old_up.keys() if old_up_exact else set(up) & old_broken.keys(), up_exact and old_up_exact),
        'new_broken': (set(broken) - old_broken.keys() if old_broken_exact else set(broken) & old_up.keys(), broken_exact and old_broken_exact),
        'new_limit_down': (set(down) - old_down.keys() if old_down_exact else set(), down_exact and old_down_exact),
        'opened': (set(old_up) & broken.keys(), old_up_exact and broken_exact),
        'resealed': (set(old_broken) & up.keys(), old_broken_exact and up_exact),
    }
    for key, (codes, exact) in candidates.items():
        rows = []
        for code in sorted(codes):
            quote, old_quote = current_quotes.get(code), previous_quotes.get(code)
            if not quote or old_quote and quote['prev_close'] != old_quote['prev_close']:
                exact = False
                continue
            # A state-to-state transition needs real prices in both observations.
            if key in ('opened', 'resealed') and not old_quote:
                exact = False
                continue
            sample = {**sample_rows.get(code, {}), **current_pools[
                'limit_up' if key in ('new_sealed', 'resealed') else 'limit_down' if key == 'new_limit_down' else 'limit_break'][0].get(code, {})}
            height = sample.get('continue_day_cnt', sample.get('board_count'))
            height = height if type(height) is int and height > 0 else None
            rows.append({'instrument_id': code, 'name': quote.get('name') or sample.get('name') or code,
                         'latest_price': quote['latest_price'], 'change_pct': quote['change_pct'],
                         'amount': quote.get('amount'), 'price_basis': 'none', 'currency': 'CNY',
                         'previous_change_pct': old_quote.get('change_pct') if old_quote else None,
                         'board_count': height, 'continue_day_cnt': height,
                         **({'themes': sample['themes']} if sample.get('themes') else {}),
                         **({'board_transition': 'resealed'} if key == 'resealed' else {}),
                         **({'limit_down_state': 'sealed'} if key == 'new_limit_down' else
                            {'limit_up_state': 'sealed' if key in ('new_sealed', 'resealed') else 'broken'}),
                         'quote_context': {'date': now['date'], 'slot': now['slot'], 'snapshot_id': now['snapshot_id']}})
        rows.sort(key=lambda row: (-row['change_pct'], row['instrument_id']))
        state = 'observed' if exact else 'partial' if rows else 'unknown'
        missing_down = key == 'new_limit_down' and 'limit_down' not in current.get('board_pool_evidence', {})
        reason = ('complete_adjacent_pools' if exact else 'confirmed_intersection_only' if rows else
                  'no_saved_down_pool' if missing_down else 'incomplete_pool_evidence')
        result['groups'][key].update(state=state, count=len(rows) if exact or rows else None,
                                   items=rows[:LIMIT], omitted_count=max(0, len(rows) - LIMIT), reason_code=reason)
    states = [group['state'] for group in result['groups'].values()]
    result['state'] = 'observed' if all(state == 'observed' for state in states) else 'partial' if any(
        state != 'unknown' for state in states) else 'unknown'
    return result


def read_noon_row(connection, day):
    if not connection.execute("SELECT 1 FROM sqlite_master WHERE name='market_noon_snapshot'").fetchone():
        return None
    return connection.execute('''SELECT * FROM market_noon_snapshot WHERE trade_date=?
        AND length(CAST(payload_json AS BLOB))<=?''', (day, 8 * 1024 * 1024)).fetchone()


def read_monitor_boards(day=None, mode='auto'):
    """Read the latest saved board-pool positives, without running the market view."""
    from fastapi import HTTPException
    from app.core import connect
    from app.services.intraday_service import MAX_PAYLOAD, baseline_for_slot, decode_snapshot, day_value, now_china
    from app.services.intraday_monitor_close import close_board_observations, monitor_close_generations, read_monitor_close

    if mode not in ('auto', 'intraday'):
        raise HTTPException(422, '请选择收盘优先或盘中观察')
    day = day_value(day) if day is not None else now_china().date().isoformat()
    body = {'date': day, 'phase': 'intraday', 'mode': mode, 'snapshot_id': None, 'observed_at': None,
            'source_label': '扶摇 · 盘中观察', 'items': [],
            'notice': '暂无本日已核验的盘中板况。盘中观察与十分钟报价采样各有采集时点。'}
    with connect() as connection:
        connection.execute('BEGIN')
        generations = monitor_close_generations(connection, day) if mode == 'auto' else ()
        row = connection.execute('''SELECT * FROM market_intraday_capture
            WHERE trade_date=? AND snapshot_id IS NOT NULL AND slot GLOB '[0-9][0-9][0-9][0-9]'
              AND length(CAST(payload_json AS BLOB))<=? ORDER BY slot DESC LIMIT 1''',
            (day, MAX_PAYLOAD)).fetchone()
    closing = close_board_observations(read_monitor_close(day, generations))
    if closing:
        return closing
    if not row:
        return body
    read_cache = {}
    try:
        current = decode_snapshot(row, read_context=read_cache)
    except (HTTPException, ValueError):
        return {**body, 'notice': '最新盘中板况快照未通过核验。'}
    binding = _read_binding(current, row, read_cache)
    if not binding:
        return {**body, 'notice': '最新盘中观察没有可核验的板况来源回执。'}
    baseline = baseline_for_slot(current['slot'], current['version'])
    previous_row = None
    if baseline:
        with connect() as connection:
            previous_row = (read_noon_row(connection, day) if baseline == 'noon'
                            else connection.execute('''SELECT * FROM market_intraday_capture
                WHERE trade_date=? AND slot=? AND snapshot_id IS NOT NULL
                  AND length(CAST(payload_json AS BLOB))<=?''', (day, baseline, MAX_PAYLOAD)).fetchone())
    previous = None
    if previous_row is not None:
        try:
            previous = (noon_frame(previous_row, read_cache=read_cache) if baseline == 'noon'
                        else decode_snapshot(previous_row, read_context=read_cache))
        except (HTTPException, ValueError):
            pass
    pools = _pools(current)
    earlier = _read_binding(previous, previous_row, read_cache) if previous else None
    resealed = set()
    reseal_comparable = False
    if (earlier and earlier['slot'] == baseline and earlier['date'] == day
            and earlier['collected_end_at'] < binding['collected_start_at']):
        prior_broken, prior_exact = _pools(previous)['limit_break']
        current_quotes, old_quotes = frame_quotes(current, read_cache), frame_quotes(previous, read_cache)
        candidates = prior_broken.keys() & pools['limit_up'][0].keys()
        resealed = {code for code in candidates
                    if code in current_quotes and code in old_quotes
                    and current_quotes[code]['prev_close'] == old_quotes[code]['prev_close']}
        reseal_comparable = prior_exact and pools['limit_up'][1] and resealed == candidates
    heights = sealed_heights(current, frame_quotes(current, read_cache), pools=pools)
    items = [{'instrument_id': code, 'type': 'resealed' if code in resealed else kind,
              'board_count': heights.get(code)}
             for pool, kind in (('limit_up', 'sealed'), ('limit_break', 'broken'), ('limit_down', 'limit_down'))
             for code in sorted(pools[pool][0])]
    return {**body, 'slot': current['slot'], 'snapshot_id': binding['snapshot_id'], 'observed_at': binding['collected_end_at'],
            'pools_complete': all(exact for _, exact in pools.values()),
            'reseal_comparable': reseal_comparable,
            'items': items, 'notice': '显示该档来源池已核验样本。回封依据相邻两档；缺席不代表未触板。'}


def read_sample_boards(day, samples, *, now):
    """Match independent samples only to the identical source clock and quote."""
    from fastapi import HTTPException
    from app.core import connect
    from app.services.intraday_service import MAX_PAYLOAD, decode_snapshot

    by_time = {}
    for sample in samples:
        if (sample['state'] == 'observed' and sample['sampled_at'] and sample['price'] is not None
                and sample['change_pct'] is not None
                and re.fullmatch('[a-f0-9]{64}', str(sample['source_sha256']))):
            by_time.setdefault(sample['sampled_at'], {})[sample['instrument_id']] = sample
    if not by_time:
        return {}
    # The JSON predicate is only a prefilter for the few fixed intraday slots.
    # Each returned body is still checked against its original SHA and receipts.
    with connect() as connection:
        rows = connection.execute('''SELECT c.* FROM market_intraday_capture c JOIN job j USING(job_id)
            WHERE c.trade_date=? AND c.snapshot_id IS NOT NULL AND c.slot GLOB '[0-9][0-9][0-9][0-9]'
              AND length(CAST(c.payload_json AS BLOB))<=? AND j.target_date=c.trade_date
              AND j.status IN ('succeeded','partial','no_change') AND j.finished_at_ms<=?
              AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(c.payload_json)
                  THEN c.payload_json ELSE '{}' END, '$.source_checks') source
                  WHERE json_extract(CASE WHEN source.type='object' THEN source.value END,
                      '$.domain')='limit_up_page_1'
                  AND json_extract(CASE WHEN source.type='object' THEN source.value END,
                      '$.source_time') IN (SELECT value FROM json_each(?)))''',
            (day, MAX_PAYLOAD, int(now.timestamp() * 1000), json.dumps(list(by_time)))).fetchall()
    matches, conflicts = {}, set()
    for row in rows:
        try:
            cache = {}
            snapshot = decode_snapshot(row, read_context=cache)
            binding = _binding(snapshot, row, read_cache=cache)
            if not binding or datetime.fromisoformat(binding['collected_end_at']) > now:
                continue
            # Compact saved rows have no individual page number. All accepted
            # pages must therefore share the same clock before joining samples.
            checks = [item for item in snapshot['source_checks'] if isinstance(item, dict)
                      and item.get('domain', '') in ('limit_up_page_1', 'limit_up_page_2')
                      and item.get('state') == 'accepted']
            stamps = {item.get('source_time') for item in checks}
            if (len(stamps) != 1 or not all(re.fullmatch('[a-f0-9]{64}', str(item.get('response_sha256')))
                                            for item in checks)):
                continue
            stamp = next(iter(stamps))
            candidates = by_time.get(stamp, {})
            quotes = frame_quotes(snapshot)
            for code, height in sealed_heights(snapshot, quotes).items():
                sample = candidates.get(code)
                quote = quotes[code]
                if (not sample or sample['price'] != quote['latest_price'] or sample['previous_close'] != quote['prev_close']
                        or abs(sample['change_pct'] - quote['change_pct']) > .001):
                    continue
                key = (code, stamp)
                if key in matches:
                    conflicts.add(key)
                matches[key] = {'state': 'sealed', 'board_count': height, 'source_id': binding['snapshot_id'],
                                'observed_at': stamp}
        except (HTTPException, ValueError, TypeError, KeyError):
            continue
    return {key: value for key, value in matches.items() if key not in conflicts}


def attach_changes(snapshots, rows, noon_row=None, *, read_cache=None, cache_market=None):
    from app.services.intraday_service import MODERN_VERSIONS, baseline_for_slot
    from app.services.pane_read_cache import read_block

    records = {row['slot']: row for row in rows}
    by_slot = {snapshot['slot']: snapshot for snapshot in snapshots}
    noon = noon_frame(noon_row, read_cache=read_cache)
    cacheable = []
    for snapshot in snapshots:
        if snapshot.get('version') not in MODERN_VERSIONS:
            continue
        key = baseline_for_slot(snapshot['slot'], snapshot['version'])
        prior = noon if key == 'noon' else by_slot.get(key)
        current_row = records.get(snapshot['slot'])
        previous_row = noon_row if key == 'noon' else records.get(key)
        project = partial(build_changes, snapshot, prior, current_row=current_row,
                          previous_row=previous_row, read_cache=read_cache)
        if cache_market is not None and prior is not None:
            current_proof = _read_binding(snapshot, current_row, read_cache)
            prior_proof = _read_binding(prior, previous_row, read_cache)
            if current_proof is not None and prior_proof is not None:
                # The noon frame can recover a true zero only while its raw
                # receipt still exists. The snapshot SHA alone cannot bind it.
                noon_evidence = prior['events'] if key == 'noon' else None
                cacheable.append((snapshot, (current_proof, prior_proof, noon_evidence), project))
                continue
        snapshot['board_changes'] = project()
    if cacheable:
        projections = read_block(
            'intraday-board-changes', cacheable[0][0]['date'], [proof for _, proof, _ in cacheable],
            lambda: {snapshot['slot']: project() for snapshot, _, project in cacheable}, market=cache_market,
        )
        for snapshot, _, _ in cacheable:
            snapshot['board_changes'] = projections[snapshot['slot']]


def stock_rows(snapshot):
    for group in snapshot.get('board_changes', {}).get('groups', {}).values():
        yield from group.get('items', ())


def attach_current_states(snapshot):
    """Keep feedback's historical state and add only this snapshot's positive pool state."""
    from app.services.intraday_feedback import feedback_stock_rows
    pools = _pools(snapshot)
    conflicts = _conflicts(snapshot)
    sealed, broken, down = (pools[key][0] for key in ('limit_up', 'limit_break', 'limit_down'))
    resealed_group = snapshot.get('board_changes', {}).get('groups', {}).get('resealed', {})
    resealed = ({row['instrument_id'] for row in resealed_group.get('items', ())}
                if resealed_group.get('state') in ('observed', 'partial') else set())
    heights = {row['instrument_id']: row.get('continue_day_cnt') for row in snapshot.get('sealed_stocks', ())}
    for group in snapshot.get('ladder', {}).get('groups', ()):
        heights.update({row['instrument_id']: group.get('board_count') for row in group.get('items', ())})
    rows = [*feedback_stock_rows(snapshot), *snapshot.get('stocks', ()), *snapshot.get('candidates', ()),
            *snapshot.get('sealed_stocks', ()), *snapshot.get('broken_stocks', ()), *stock_rows(snapshot)]
    for key in ('strong_sectors', 'limit_up_sectors', 'wide_limit_up_sectors', 'index_only_sectors'):
        rows.extend(row for board in snapshot.get(key, ()) for row in board.get('candidates', ()))
    rows.extend(row for board in snapshot.get('board_stocks', {}).values() for row in board.get('items', ()))
    for row in rows:
        code = row.get('instrument_id')
        if code in conflicts:
            row.update(limit_up_state='unknown', limit_down_state='unknown', continue_day_cnt=None)
            row.pop('board_transition', None)
            continue
        if code in sealed or code in broken:
            row['limit_up_state'] = 'sealed' if code in sealed else 'broken'
            if code in sealed and code in resealed:
                row['board_transition'] = 'resealed'
            height = sealed.get(code, broken.get(code, {})).get('continue_day_cnt', heights.get(code))
            if type(height) is int and height > 0:
                row['continue_day_cnt'] = height
        if code in down:
            row['limit_down_state'] = 'sealed'
