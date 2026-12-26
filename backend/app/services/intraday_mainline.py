"""Append-only mainline replay and live projection owned by the market worker."""
from datetime import date, timedelta
from hashlib import sha256
import gzip
import io
import json
from math import isfinite

from fastapi import HTTPException

from app.core import connect, dumps, now_ms
from app.services import intraday_mainline_queries as queries
from app.services import intraday_mainline_rules as rules, intraday_mainline_sources as sources
from app.services import intraday_service as intraday
from app.services.chart_read_cache import ChartReadCache
from app.services.search_matching import normalized, phonetic_keys

VERSION = rules.VERSION
PREVIOUS_VERSION = 'intraday-mainline-v1'
REPLAY_DAYS = 30
KEEP_DAYS = 60
MAX_FRAME = 512 * 1024
MAX_DIRECTION = 2 * 1024 * 1024
MAX_MEMBERSHIP = 8 * 1024 * 1024
MAX_HISTORY = KEEP_DAYS * len(sources.SLOTS)
MAX_SOURCE_PASSES = 12
EVENT_PRIORITY = {'second_wave': 9, 'retreat': 8, 'repair_watch': 7, 'found': 6,
                  'diffusion': 5, 'confirmed': 5, 'acceleration': 4, 'same_wave_repair': 3,
                  'core_change': 3, 'divergence': 2, 'leader_risk': 2, 'late_join': 1, 'expired': 1}


def _pack(value, cap):
    packed = dumps(value)
    raw = packed.encode()
    if len(raw) > cap:
        raise ValueError('主线投影超过有界容量')
    return packed, sha256(raw).hexdigest()


def _unpack(row, cap):
    if row is None:
        return None
    raw = row['payload_json'].encode()
    if len(raw) > cap or sha256(raw).hexdigest() != row['content_sha256']:
        raise ValueError('主线留存投影SHA核验失败')
    return json.loads(raw)


def _pack_blob(item):
    raw, digest = _pack(item, MAX_DIRECTION)
    return gzip.compress(raw.encode(), compresslevel=3, mtime=0), digest


def _unpack_blob(blob, digest):
    if blob is None or len(blob) > MAX_DIRECTION:
        raise ValueError('主线压缩留存容量或引用待核')
    with gzip.GzipFile(fileobj=io.BytesIO(blob)) as stream:
        raw = stream.read(MAX_DIRECTION + 1)
    if len(raw) > MAX_DIRECTION or sha256(raw).hexdigest() != digest:
        raise ValueError('主线方向留存SHA核验失败')
    return json.loads(raw)


# The current compressed bytes and declared SHA must both match a previously
# verified decode. Identity columns, event selection and visibility are always
# read from this transaction. Readers receive independent, mutable copies.
# A tracked observation can walk both the current session and the qualifying
# prior close. Keep both sets of verified bytes across adjacent selections.
_direction_cache = ChartReadCache(entries=8192, bytes_limit=32 * 1024 * 1024)


def _unpack_direction(row):
    if row is None:
        return None
    blob, expected = row['payload_gzip'], row['content_sha256']
    if blob is None or len(blob) > MAX_DIRECTION:
        raise ValueError('主线压缩留存容量或引用待核')
    key = (sha256(blob).digest(), expected)
    value = _direction_cache.read(key)
    if value is None:
        value = _unpack_blob(blob, expected)
        _direction_cache.remember(key, value)
    if ((value['topic']['key'], value['round']['round_id'], value['participants_sha256']) !=
            (row['topic_key'], row['round_id'], row['participants_sha256'])):
        raise ValueError('主线方向留存身份待核')
    return value


def _participants(conn, sha):
    if sha is None:
        return {}
    row = conn.execute(queries.PARTICIPANTS,
                       (sha,)).fetchone()
    if row is None:
        raise ValueError('主线参与者留存缺失')
    return _unpack_blob(row['payload_gzip'], sha)


def _head(conn):
    return conn.execute('''SELECT * FROM intraday_mainline_frame WHERE version=?
                           ORDER BY trade_date DESC,ordinal DESC LIMIT 1''', (VERSION,)).fetchone()


def _state_rows(conn, frame):
    if frame is None:
        return {}
    states = {}
    for row in conn.execute('''SELECT d.*, p.payload_gzip AS participant_blob
            FROM intraday_mainline_direction d LEFT JOIN intraday_mainline_participants p
                ON p.content_sha256=d.participants_sha256
            WHERE d.version=? AND d.trade_date=? AND d.ordinal=?''',
                            (VERSION, frame['trade_date'], frame['ordinal'])):
        item = _unpack_direction(row)
        item['round']['members'] = (_unpack_blob(row['participant_blob'], item['participants_sha256'])
                                    if item['participants_sha256'] else {})
        states[row['topic_key']] = item
    return states


def _next(conn, cursor, today):
    start = (date.fromisoformat(today) - timedelta(days=REPLAY_DAYS - 1)).isoformat()
    earliest = max(start, cursor['trade_date']) if cursor else start
    last_ordinal = cursor['ordinal'] if cursor and cursor['trade_date'] == earliest else -1
    # Read only IDs for this bounded retained window, then open one source body.
    captures = conn.execute('''SELECT s.trade_date,s.slot FROM market_intraday_capture s
        JOIN job j ON j.job_id=s.job_id WHERE s.trade_date BETWEEN ? AND ? AND s.snapshot_id IS NOT NULL
        AND j.status IN (''' + sources.TERMINAL + ''')
        UNION ALL SELECT s.trade_date,'noon' FROM market_noon_snapshot s JOIN job j ON j.job_id=s.job_id
        WHERE s.trade_date BETWEEN ? AND ? AND j.status IN (''' + sources.TERMINAL + ')',
                            (earliest, today, earliest, today)).fetchall()
    points = {(row['trade_date'], sources.SLOTS.index(row['slot']))
              for row in captures if row['slot'] in sources.SLOTS}
    # Old full imports published later cannot masquerade as a day's close.
    for row in conn.execute(sources.CLOSE_SQL + ''' AND s.data_end BETWEEN ? AND ?
        AND strftime('%Y-%m-%d',s.published_at_ms / 1000,'unixepoch','+8 hours')=s.data_end''', (earliest, today)):
        points.add((row['trade_date'], sources.SLOTS.index('close')))
    for day, ordinal in sorted(points):
        if day == earliest and ordinal <= last_ordinal:
            continue
        slot = sources.SLOTS[ordinal]
        before = sources.opening(day) + timedelta(hours=14, minutes=29, seconds=59)
        row = (sources.close_record(conn, day, before=before) if slot == 'close'
               else sources.capture_record(conn, day, slot))
        if row:
            return day, ordinal, slot, row
    return None


def _adjacent(frame, head, prior):
    point = frame['point']
    slot = point['slot']
    if prior is None or head['trade_date'] != point['date']:
        return False
    expected = {'noon': '1100', '1330': 'noon', 'close': '1430'}
    plan = frame.get('planned') or []
    if slot not in expected and slot in plan and plan.index(slot):
        expected[slot] = plan[plan.index(slot) - 1]
    return (bool(head['available_at']) and head['slot'] == expected.get(slot)
            and sources.local_time(head['available_at']) <= sources.local_time(
                frame['proof'].get('collection_started_at') or point['observed_at']))


def _previous_quotes(head, frame):
    with connect() as conn:
        row = sources.capture_record(conn, head['trade_date'], head['slot'])
    if row is None or row['snapshot_id'] != head['source_id'] or row['content_sha256'] != head['source_sha256']:
        return {}
    from app.services.intraday_board_changes import _pools, frame_quotes
    value, point, _ = sources.capture_input(row)
    sealed = _pools(value)['limit_up'][0]
    quotes = frame_quotes(value)
    verified = {code for code in quotes.keys() & frame['prior_close'].keys()
                if (quotes[code].get('amount') or 0) > 0
                and abs(quotes[code]['prev_close'] - frame['prior_close'][code]) < .005}
    return {code: {'change_pct': quote['change_pct'], 'sealed': code in sealed, 'at': point}
            for code, quote in quotes.items() if code in verified}


def _basis_compatible(old, topic):
    return bool(old and topic and old['topic']['membership_sha256'] == topic['membership_sha256'])


def _prior_signal(old, topic, *, require_strong=True):
    if not _basis_compatible(old, topic):
        return None
    signal = old.get('observation')
    if not signal or require_strong and not signal['strong']:
        return None
    return signal


def _topic_info(topic):
    return {key: value for key, value in topic.items() if key != 'symbols'}


def _member_catalog(topics):
    return {key: {'topic': _topic_info(topic), 'members': sorted(topic['symbols'])}
            for key, topic in topics.items()}


def _representatives(state, *, exclude=()):
    if not state.get('members') and 'final_representatives' in state:
        return [item for item in state['final_representatives'] if item['instrument_id'] not in exclude]
    if not state.get('members'):
        return []
    role_order = {'leader': 0, 'early': 1, 'capacity': 2, 'late': 3, 'follower': 4}
    point = state['signal']['at']
    members = (item for code, item in state['members'].items() if code not in exclude)
    return sorted(members, key=lambda item: (
        item['last_at'] != point, not item['independent'], bool(item.get('under_review')),
        item['instrument_id'] not in state.get('core', ()), role_order[item['role']],
        -item['change_pct'], item['instrument_id']))[:3]


def _single_rows(frame, scans, returns, ratios):
    support = {code for scan in scans if scan['strong'] for code in scan['independent']}
    codes = sorted((code for code in returns if (returns[code] >= 5 or code in frame['sealed']) and code not in support),
                   key=lambda code: (-returns[code], code))
    return [{'instrument_id': code, 'name': frame['names'].get(code, code), 'change_pct': returns[code],
             'same_slot_ratio': ratios.get(code), 'sealed': code in frame['sealed']} for code in codes[:6]]


def _next_check(state, day, slot, calendar, planned):
    if state['status'] != 'open':
        return None
    if slot == 'close':
        return {'date': next((value for value in calendar if value > day), None), 'slot': '0935',
                'reason': '下一已核市场交易日复核接力及独立广度'}
    expected = [key for key in sources.SLOTS if key in set(planned) | {'noon', 'close'}]
    if slot == 'noon':
        following = '1330'
    else:
        following = next((key for key in expected if sources.SLOTS.index(key) > sources.SLOTS.index(slot)), 'close')
    return {'date': day, 'slot': following, 'reason': '复核独立广度与核心承接' if state.get('review')
            else '复核独立响应、同档量能及范围'}


def _priority(item):
    event = max((EVENT_PRIORITY[change['type']] for change in item['events']), default=0)
    state = item['round']
    score = (item['observation'] or state['signal'])['score']
    return (-int(event >= EVENT_PRIORITY['retreat']),
            -(score + .30 * min(event, 6) + .35 * bool(state['confirmed_at'])), item['topic']['key'])


def _early_event(item):
    observation = item['observation']
    if not observation or not observation['strong'] or item['round']['status'] != 'open':
        return None
    kinds = {event['type'] for event in item['events'] if event['at'] == observation['at']}
    return next((kind for kind in ('confirmed', 'found') if kind in kinds), None)


def _early_priority(item):
    observation = item['observation']
    independent = len(observation['independent'])
    # Keep the market-relative score but credit only independent responses.
    score = observation['score'] - .14 * (min(len(observation['support']), 15) - min(independent, 15))
    return (-round(score, 5), -independent, item['topic']['key'])


def _summary(item):
    state = item['round']
    return {'topic': item['topic'], 'round_id': state['round_id'], 'phase': state['phase'],
            'status': state['status'], 'second_wave': state['second_wave'], 'last_change': item['last_change'],
            'started_at': state['started_at'], 'confirmed_at': state['confirmed_at'],
            'last_evidence': state['last_evidence'], 'review': state['review'], 'reason': state['reason'],
            'observation': item['observation'], 'early_event': _early_event(item),
            'representatives': item['representatives'] if 'representatives' in item else _representatives(state),
            'next_check': state['next_check'], 'exit_reason': state['exit_reason']}


def _listed_direction(item):
    # Prefer the phase milestone in this archived slot when, for example, a
    # same-wave repair and a core replacement share that original frame.
    milestone = next((event for event in reversed(item['events']) if event['type'] in (
        'diffusion', 'acceleration', 'same_wave_repair', 'second_wave')), None)
    return {**_summary(item), 'frame_milestone': milestone}


def _shortlist(tracked):
    interesting = sorted(
        (item for item in tracked if item['events'] or item['observation'] and
         item['observation']['strong'] and item['round']['status'] == 'open'), key=_priority)
    early = min((item for item in interesting if _early_event(item)), key=_early_priority, default=None)
    # Each of these events can share the shortlist with an early direction.
    critical = [next((item for item in interesting if any(event['type'] == kind for event in item['events'])), None)
                for kind in ('second_wave', 'retreat')]
    picked, seen, claimed, shown = [], set(), set(), set()
    for item in (early, *critical, *interesting):
        if item is None or item['topic']['key'] in seen:
            continue
        signal = item['observation'] or item['round']['signal']
        support = set(signal['independent'] or item['round'].get('last_strong_support', ()))
        shared = support & claimed
        if shared and len(shared) >= len(support) * .60 and len(support - claimed) < 2:
            continue
        state = item['round']
        exclude = shown | claimed
        if item is early:
            exclude |= state['members'].keys() - support
        representatives = _representatives(state, exclude=exclude)
        shown.update(stock['instrument_id'] for stock in representatives)
        picked.append(_summary({**item, 'representatives': representatives}))
        seen.add(item['topic']['key'])
        claimed.update(support)
        if len(picked) == 3:
            break
    return picked


def project(frame, states, close_states, head, head_body):
    scans, coverage, returns, ratios = rules.scan_topics(
        frame['topics'], frame['quotes'], frame['prior_close'], frame['same_slot'], frame['sealed'],
        declared=frame['declared'])
    frame.update(ratios=ratios, pace=coverage['same_slot_market_ratio'], amount_ok=coverage['amount_ok'])
    day, slot = frame['point']['date'], frame['point']['slot']
    adjacent = _adjacent(frame, head, head_body)
    try:
        previous = _previous_quotes(head, frame) if adjacent else {}
    except (ValueError, KeyError, TypeError, HTTPException):
        adjacent, previous = False, {}
    tracked, close_signals = {}, {}
    by_key = {scan['key']: scan for scan in scans}
    for key in sorted(by_key.keys() | states.keys()):
        old = states.get(key)
        state = old['round'] if old else None
        topic = frame['topics'].get(key)
        scan = by_key.get(key) or {'key': key, 'valid': False, 'reason': '采集时无可核验的来源成员'}
        earlier = _prior_signal(old, topic) if adjacent and topic else None
        if earlier:
            common = len(previous.keys() & scan.get('relative', {}).keys())
            larger = max(earlier['coverage'][0], scan['coverage'][0])
            if common < larger * .98:
                earlier = None
        old_close = _prior_signal(close_states.get(key), topic) if topic else None
        if old_close and old_close['at']['available_at'] >= frame['point']['available_at']:
            old_close = None
        if old and not topic:
            topic = old['topic']
        observation = None
        if scan['valid']:
            observation = {**rules.signal(frame, scan), 'strong': scan['strong']}
        if slot == 'close' and scan.get('strong'):
            # Preserve only the compact formal confirmation basis for tomorrow.
            close_signals[key] = {'topic': {'membership_sha256': topic['membership_sha256']},
                                  'observation': {field: observation[field] for field in
                                      ('strong', 'at', 'independent', 'breadth_excess', 'median_excess')}}
        prior_quotes = {}
        if adjacent and previous and _basis_compatible(old, topic) and old.get('observation'):
            old_observation = old['observation']
            for code in topic.get('symbols', ()):
                if code in previous:
                    prior_quotes[code] = {**previous[code],
                        'excess': previous[code]['change_pct'] - head_body['coverage']['market_median_pct'],
                        'group_excess': old_observation['median_excess']}
        carry_closed = bool(state and state['status'] != 'open')
        if carry_closed:
            state = {**state, 'final_representatives': _representatives(state), 'members': {}}
        state, events = rules.advance(state, scan, frame, prior_signal=earlier,
                                      prior_quotes=prior_quotes, prior_close_signal=old_close)
        if state is None:
            continue
        end = state['exit_at']
        if end and (date.fromisoformat(day) - date.fromisoformat(end['date'])).days >= 24:
            continue
        if state['status'] == 'open':
            state['next_check'] = _next_check(state, day, slot, frame['calendar'], frame.get('planned', []))
        elif not state.get('next_check'):
            state['next_check'] = None
        change = max(events, key=lambda event: EVENT_PRIORITY[event['type']], default=None)
        tracked[key] = {'topic': _topic_info(topic), 'round': state, 'events': events,
                        'observation': observation, 'last_change': change or old['last_change']}
    payload = {'point': frame['point'], 'source': frame['proof'], 'coverage': coverage | {
        'topics_scanned': len(scans), 'topics_comparable': sum(scan['valid'] for scan in scans),
        'signals': sum(scan.get('strong', False) for scan in scans),
        'market_declared': frame['declared'], 'tracked': len(tracked)},
        'prior_slot': head['slot'] if adjacent else None, 'items': _shortlist(tracked.values()),
        'singles': _single_rows(frame, scans, returns, ratios), 'close_signals': close_signals,
        'state': 'available' if coverage['amount_ok'] else 'partial',
        'reason': None if coverage['amount_ok'] else frame.get('reason', '严格可比报价或前日同档成交额覆盖不足')}
    return payload, tracked


def _same_source(conn, day, slot, row):
    if slot == 'close':
        current = sources.close_record(conn, day, before=sources.opening(day) + timedelta(hours=14, minutes=29, seconds=59))
        fields = ('sql_id', 'snapshot_id', 'manifest_sha256', 'published_at_ms')
    else:
        table = 'market_noon_snapshot' if slot == 'noon' else 'market_intraday_capture'
        current = conn.execute(f'''SELECT s.snapshot_id,s.content_sha256,s.job_id,j.finished_at_ms,j.parameters_hash
            FROM {table} s JOIN job j ON j.job_id=s.job_id
            WHERE s.job_id=? AND s.trade_date=? AND j.status IN ({sources.TERMINAL})''',
                               (row['job_id'], day)).fetchone()
        fields = ('snapshot_id', 'content_sha256', 'job_id', 'finished_at_ms', 'parameters_hash')
    return current and all(current[field] == row[field] for field in fields)


def step(*, today=None):
    """One local terminal source per call; owned by the exclusively locked worker."""
    today = today or intraday.now_china().date().isoformat()
    with connect() as conn:
        conn.execute('BEGIN')
        cursor = _head(conn)
        next_source = _next(conn, cursor, today)
        if next_source is None:
            return False
        day, ordinal, slot, row = next_source
        before = _unpack(cursor, MAX_FRAME)
        states = _state_rows(conn, cursor)
    membership = (None, None)
    try:
        symbols = {code for item in states.values() if item['round']['status'] == 'open'
                   for code, member in item['round']['members'].items() if member['role'] in ('early', 'leader')}
        frame = sources.formal_frame(row, symbols) if slot == 'close' else sources.capture_frame(row)
        if cursor and cursor['available_at'] and frame['point']['available_at'] < cursor['available_at']:
            raise ValueError('实际可知时间晚于后续已留档时段')
        generation = frame['proof']['membership_generation']
        previous_day = frame['proof']['previous_date']
        with connect() as conn:
            close_frame = conn.execute('''SELECT * FROM intraday_mainline_frame
                WHERE version=? AND trade_date=? AND slot='close' AND source_id=?''',
                                       (VERSION, previous_day, generation)).fetchone()
        close_signals = (_unpack(close_frame, MAX_FRAME) or {}).get('close_signals', {})
        payload, tracked = project(frame, states, close_signals, cursor, before)
        # A frozen membership catalog is shared across identical frames.
        membership = _pack(_member_catalog(frame['topics']), MAX_MEMBERSHIP)
        payload['membership_catalog'] = membership[1]
    except (OSError, ValueError, TypeError, KeyError, HTTPException) as exc:
        message = exc.detail if isinstance(exc, HTTPException) else str(exc)
        if not message or len(message) > 100 or any(mark in message for mark in ('/', '://', 'token', 'key')):
            message = '原始留档或发布输入无法通过核验'
        stamp = row['published_at_ms'] if slot == 'close' else row['finished_at_ms']
        available = sources.local_stamp(stamp).isoformat() if type(stamp) is int else None
        payload = {'point': {'date': day, 'slot': slot, 'snapshot_id': row['snapshot_id'],
                             'available_at': available, 'observed_at': None},
                   'items': [], 'singles': [], 'state': 'unknown', 'reason': message}
        tracked = {key: {**value, 'observation': None, 'events': []} for key, value in states.items()}
    record_text, record_hash = _pack(payload, MAX_FRAME)
    direction_rows, new_participants = [], {}
    for key, item in tracked.items():
        state, old = item['round'], states.get(key)
        members = state['members']
        participants_sha = None
        if members:
            if old and members == old['round']['members']:
                participants_sha = old['participants_sha256']
            else:
                packed, participants_sha = _pack_blob(members)
                new_participants[participants_sha] = packed
        packed_state = {field: value for field, value in state.items() if field != 'members'}
        packed_item = {**item, 'round': packed_state, 'participants_sha256': participants_sha,
                       'representatives': _representatives(state)}
        direction_rows.append((VERSION, day, ordinal, key, item['topic']['name'], state['round_id'],
            state['status'], -_priority(item)[1], len(item['events']), participants_sha, *_pack_blob(packed_item)))
    source_sha = row['manifest_sha256'] if slot == 'close' else row['content_sha256']
    with connect() as conn:
        conn.execute('BEGIN IMMEDIATE')
        head = _head(conn)
        same_cursor = (head is None and cursor is None or head is not None and cursor is not None
                       and (head['trade_date'], head['ordinal'], head['content_sha256']) ==
                           (cursor['trade_date'], cursor['ordinal'], cursor['content_sha256']))
        if (not same_cursor or head and (head['trade_date'], head['ordinal']) >= (day, ordinal)
                or not _same_source(conn, day, slot, row)):
            return False
        if membership[1]:
            conn.execute('INSERT OR IGNORE INTO intraday_mainline_membership VALUES (?,?)',
                         (membership[1], membership[0]))
        conn.execute('''INSERT INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)''',
                     (VERSION, day, ordinal, slot, row['snapshot_id'], source_sha,
                      payload['point']['available_at'], now_ms(), record_text, record_hash))
        conn.executemany('INSERT OR IGNORE INTO intraday_mainline_participants VALUES (?,?)',
                         new_participants.items())
        conn.executemany('INSERT INTO intraday_mainline_direction VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', direction_rows)
    return True


def prune(today):
    cutoff = (date.fromisoformat(today) - timedelta(days=KEEP_DAYS - 1)).isoformat()
    with connect() as conn:
        conn.execute('BEGIN IMMEDIATE')
        for version in (VERSION, PREVIOUS_VERSION):
            conn.execute('''DELETE FROM intraday_mainline_frame WHERE version=? AND trade_date<?
                AND trade_date IN (SELECT trade_date FROM intraday_mainline_frame WHERE version=?
                    AND trade_date<? ORDER BY trade_date LIMIT ?)''',
                         (version, cutoff, version, cutoff, MAX_SOURCE_PASSES))
        conn.execute('''DELETE FROM intraday_mainline_participants
            WHERE NOT EXISTS (SELECT 1 FROM intraday_mainline_direction d
                WHERE d.participants_sha256=intraday_mainline_participants.content_sha256)''')
        conn.execute('''DELETE FROM intraday_mainline_membership WHERE content_sha256 NOT IN
            (SELECT json_extract(payload_json,'$.membership_catalog') FROM intraday_mainline_frame
             WHERE json_type(payload_json,'$.membership_catalog')='text')''')


def _read_frame(conn, day, slot, snapshot_id):
    if slot is None:
        return conn.execute('''SELECT * FROM intraday_mainline_frame WHERE version=? AND trade_date=?
                              ORDER BY ordinal DESC LIMIT 1''', (VERSION, day)).fetchone()
    row = conn.execute(queries.FRAME,
                       (VERSION, day, slot)).fetchone()
    if row is not None and row['source_id'] != snapshot_id:
        raise HTTPException(409, '主线留档与所选盘口身份不同，请核对原留档')
    return row


def _visible(row, point):
    # The tracking focus checks this same wall clock on a regular read.
    try:
        return max(sources.local_time(point['available_at']),
                   sources.local_stamp(row['recorded_at_ms'])) <= intraday.now_china()
    except (ValueError, TypeError, KeyError, OverflowError, OSError):
        return False


def _tracked_view(conn, row, value, *, bound, full_risks=False):
    board_cache = {}
    from app.services.intraday_mainline_activity import read_bound
    from app.services.intraday_mainline_tracking import membership_catalog, summarize, _covered

    # Same-slot turnover gates V2 ranking, but does not change a verified seal.
    for_themes = bound and value.get('coverage', {}).get('market_ok') is True
    catalog = membership_catalog(conn, value) if _covered(value) or for_themes else {}
    # Only an explicitly bound intraday risk sheet needs all rows.
    expand = bool(full_risks and bound)
    value.update(summarize(conn, row, value, catalog=catalog, full_risks=expand))
    value['activity'] = read_bound(conn, row, value['point'])
    if bound:
        from app.services import review_focus, review_stocks

        value['focus'] = review_focus.build_slot(conn, row, value)
        value['slot_stocks'], value['height'], value['themes'] = review_stocks.build_slot(
            conn, row, value, board_cache, catalog)
    if bound and value['items']:
        _attach_representative_boards(conn, value['items'], value['point'], board_cache)
    return value


def read(day, slot=None, snapshot_id=None, *, tracking=False, full_risks=False):
    day = intraday.day_value(day)
    base = {'version': VERSION, 'date': day, 'requested_slot': slot, 'requested_snapshot_id': snapshot_id}
    if slot is not None and snapshot_id is None:
        return {**base, 'state': 'empty', 'reason': '所选档位没有可绑定的盘口留档', 'items': [], 'singles': []}
    bound = False
    with connect() as conn:
        if tracking:
            conn.execute('BEGIN')
        row = _read_frame(conn, day, slot, snapshot_id)
        if row is None:
            head = conn.execute('''SELECT trade_date,ordinal FROM intraday_mainline_frame WHERE version=?
                                    ORDER BY trade_date DESC,ordinal DESC LIMIT 1''', (VERSION,)).fetchone()
        if row is not None:
            try:
                value, _ = _frame_point(row) if tracking else (_unpack(row, MAX_FRAME), None)
                if tracking:
                    bound = bool(slot in sources.SLOTS[:-1] and snapshot_id)

                    def build(db):
                        return _tracked_view(db, row, value, bound=bound, full_risks=full_risks)

                    if bound and _visible(row, value['point']):
                        from app.services.intraday_mainline_cache import projection
                        value = projection(conn, row, full_risks, build, day=day, slot=slot)
                    else:
                        value = build(conn)
            except (OSError, ValueError, KeyError, TypeError):
                reason = '主线留存投影SHA或来源身份待核' if tracking else '主线留存投影SHA核验失败'
                return {**base, 'state': 'unknown', 'reason': reason,
                        'items': [], 'singles': []}
    if row is None:
        pending = slot in sources.SLOTS and (head is None or
            (head['trade_date'], head['ordinal']) < (day, sources.SLOTS.index(slot)))
        return {**base, 'state': 'pending' if pending else 'empty',
                'reason': '本档留存等待本地核验' if pending else '该日、该档没有同口径的主线证据',
                'items': [], 'singles': []}
    value.pop('close_signals', None)
    value.pop('membership_catalog', None)
    if value['items'] and not bound:
        with connect() as conn:
            _attach_representative_boards(conn, value['items'], value['point'])
    return {**base, **value, 'recorded_at_ms': row['recorded_at_ms'],
            'replay': sources.local_stamp(row['recorded_at_ms']).date().isoformat() > day}


def _query_scope(conn, day, slot, snapshot_id):
    row = _read_frame(conn, intraday.day_value(day), slot, snapshot_id)
    if row is None:
        raise HTTPException(404, '所选盘口还没有主线证据')
    return row, (VERSION, day, row['ordinal'])


def read_directions(day, slot, snapshot_id, q, page, *, early=False):
    limit = 20
    with connect() as conn:
        row, scope = _query_scope(conn, day, slot, snapshot_id)
        where = '''WHERE version=? AND trade_date=? AND ordinal=?
                   AND (?='' OR instr(topic_name,?)>0 OR instr(lower(topic_key),lower(?))>0)'''
        args = (*scope, q, q, q)
        offset = (page - 1) * limit
        if early:
            # Only a recorded event at this bound frame can qualify.
            rows = conn.execute('SELECT * FROM intraday_mainline_direction ' + where + ' AND event_count>0', args)
            candidates = (_unpack_direction(item) for item in rows)
            candidates = sorted((item for item in candidates if _early_event(item)), key=_early_priority)
            total = len(candidates)
            items = [_listed_direction(item) for item in candidates[offset:offset + limit]]
        else:
            total = conn.execute('SELECT count(*) FROM intraday_mainline_direction ' + where, args).fetchone()[0]
            rows = conn.execute('SELECT * FROM intraday_mainline_direction ' + where +
                                ''' ORDER BY (status='open') DESC,sort_score DESC,topic_key
                                    LIMIT ? OFFSET ?''', (*args, limit, offset))
            items = [_listed_direction(_unpack_direction(item)) for item in rows]
        point = _frame_point(row)[1]
        _attach_representative_boards(conn, items, point)
    return {'point': point, 'page': page, 'total': total, 'limit': limit, 'items': items}


def _frame_point(row):
    body = _unpack(row, MAX_FRAME)
    point = body['point']
    if (point['date'], point['slot'], point['snapshot_id'], point['available_at']) != (
            row['trade_date'], row['slot'], row['source_id'], row['available_at']):
        raise ValueError('主线原帧身份待核')
    return body, point


def _point_boards(conn, point, cutoff, cache):
    try:
        day, slot, identity = (point[field] for field in ('date', 'slot', 'snapshot_id'))
        if (slot not in sources.SLOTS or cutoff['slot'] not in sources.SLOTS or not point['observed_at']
                or (day, sources.SLOTS.index(slot)) > (cutoff['date'], sources.SLOTS.index(cutoff['slot']))
                or (day == cutoff['date'] and slot == cutoff['slot'] and point != cutoff)
                or not cutoff['available_at']
                or sources.local_time(point['available_at']) > sources.local_time(cutoff['available_at'])):
            return {}, {}
        key = (day, slot, identity)
        if key not in cache:
            row = conn.execute(queries.FRAME_BY_SOURCE, (VERSION, *key)).fetchone()
            body, original = _frame_point(row) if row is not None else ({}, None)
            evidence = (sources.read_frame_boards(conn, row, original, source=body.get('source'))
                        if original else ({}, {}))
            cache[key] = original, evidence
        original, evidence = cache[key]
        return evidence if original == point else ({}, {})
    except (OSError, KeyError, TypeError, ValueError):
        return {}, {}


def _with_stock_board(conn, stock, cutoff, cache):
    quotes, heights = _point_boards(conn, stock.get('last_at'), cutoff, cache)
    code = stock['instrument_id']
    change = stock.get('change_pct')
    if (code in heights and type(change) in (float, int) and isfinite(change)
            and quotes.get(code, {}).get('change_pct') == change):
        return {**stock, 'board': {'state': 'sealed', 'count': heights[code]}}
    return stock


def _attach_representative_boards(conn, items, cutoff, cache=None):
    cache = {} if cache is None else cache
    for item in items:
        item['representatives'] = [_with_stock_board(conn, stock, cutoff, cache)
                                   for stock in item['representatives']]


def read_day_events(day, slot, snapshot_id):
    day = intraday.day_value(day)
    if slot not in sources.SLOTS:
        raise HTTPException(422, '主线档位无效')
    ordinal = sources.SLOTS.index(slot)
    scheduled = {'noon': '11:30', 'close': '15:00'}.get(slot, f'{slot[:2]}:{slot[2:]}')
    cutoff = f'{day}T{scheduled}:00+08:00'
    cutoff_time = sources.local_time(cutoff)
    point = None
    checked, partial, unavailable, events = [], [], [], {}
    with connect() as conn:
        conn.execute('BEGIN')
        bound = _read_frame(conn, day, slot, snapshot_id) if snapshot_id else None
        if bound:
            try:
                _, bound_point = _frame_point(bound)
                if bound_point['available_at']:
                    cutoff_time = sources.local_time(bound_point['available_at'])
                    cutoff = bound_point['available_at']
                point = bound_point
            except (ValueError, KeyError, TypeError):
                pass
        # These reads use the existing version/date/ordinal indexes. Only
        # event-bearing direction blobs within usable frames need decoding.
        frames = conn.execute('''SELECT * FROM intraday_mainline_frame
            WHERE version=? AND trade_date=? AND ordinal<=? ORDER BY ordinal''',
                              (VERSION, day, ordinal if bound else ordinal - 1)).fetchall()
        for frame in frames:
            try:
                body, origin = _frame_point(frame)
                if (body['state'] not in ('available', 'partial') or not origin['available_at']
                        or sources.local_time(origin['available_at']) > cutoff_time):
                    unavailable.append(frame['slot'])
                    continue
                checked.append(frame['slot'])
                if body['state'] == 'partial':
                    partial.append(frame['slot'])
            except (ValueError, KeyError, TypeError):
                unavailable.append(frame['slot'])
                continue
            rows = conn.execute('''SELECT * FROM intraday_mainline_direction
                WHERE version=? AND trade_date=? AND ordinal=? AND event_count>0''',
                                (VERSION, day, frame['ordinal']))
            for row in rows:
                try:
                    item = _unpack_direction(row)
                    for event in item['events']:
                        kind = event['type']
                        if kind not in ('found', 'confirmed') or event['at'] != origin:
                            continue
                        evidence = event['evidence']
                        key = (row['topic_key'], row['round_id'], kind, origin['snapshot_id'])
                        events[key] = {'type': kind, 'topic': item['topic'], 'round_id': row['round_id'],
                                       'at': origin, 'independent_count': len(evidence['independent'])}
                except (OSError, ValueError, KeyError, TypeError):
                    if frame['slot'] not in partial:
                        partial.append(frame['slot'])
    ordered = sorted(events.values(), key=lambda event: (
        sources.local_time(event['at']['available_at']), event['topic']['key'], event['type'] != 'found'))
    missing = [key for key in sources.SLOTS[:ordinal + 1] if key not in checked and key not in unavailable]
    return {'date': day, 'slot': slot, 'snapshot_id': snapshot_id, 'point': point, 'cutoff_at': cutoff,
            'coverage': 'none' if not checked else 'partial' if missing or partial or unavailable else 'complete',
            'checked_slots': checked, 'missing_slots': missing, 'partial_slots': partial,
            'unavailable_slots': unavailable, 'items': ordered}


def _affiliations(catalog, symbols, *, day):
    from app.services.review_height import frozen_topics

    result = {symbol: [] for symbol in symbols}
    for entry in frozen_topics(catalog, symbols, day):
        for symbol in entry['symbols']:
            result[symbol].append(catalog[entry['key']]['topic'])
    for topics in result.values():
        topics.sort(key=lambda t: (t['kind'] != 'industry', t['code']))
    return result


def _select_members(entries, core, query, member_filter):
    term = normalized(query)
    if term:
        entries = [stock for stock in entries if term in normalized(stock['instrument_id'])
                   or term in normalized(stock['name'])
                   or any(term in key for key in phonetic_keys(stock['name']))]
    if member_filter == 'core':
        entries = [stock for stock in entries if stock['instrument_id'] in core]
    elif member_filter == 'independent':
        entries = [stock for stock in entries if stock.get('independent') is True]
    return list(entries)


def _ordered_members(entries, field, direction, core, links, topic_key):
    """Sort the filtered round before paging. Missing values stay last in either direction."""
    def value(stock):
        code = stock['instrument_id']
        if field == 'name':
            return phonetic_keys(stock['name'])[0] or None
        if field in ('first_at', 'last_at'):
            at = stock.get(field) or {}
            if at.get('slot') in sources.SLOTS and at.get('date'):
                return at['date'], sources.SLOTS.index(at['slot'])
            return None
        if field == 'role':
            role = {'leader': 5, 'early': 4, 'capacity': 3, 'late': 2, 'follower': 1}.get(stock.get('role'))
            return (code in core, role) if role else None
        if field == 'independent':
            flag = stock.get('independent')
            return flag if type(flag) is bool else None
        if field in ('affiliations', 'other_count'):
            topics = links.get(code)
            if not topics:
                return None
            if field == 'other_count':
                return sum(t['key'] != topic_key for t in topics)
            return tuple(phonetic_keys(t['name'])[0] for t in topics)
        if field == 'board':
            n = (stock.get('board') or {}).get('count')
            return n if type(n) is int and n > 0 else None
        n = stock.get('change_pct' if field == 'native' else field)
        return n if type(n) in (int, float) and isfinite(n) else None

    # Keep the archive tie-breaks invariant under reversal. This also prevents
    # duplicate or skipped stocks at a page boundary with many equal values.
    def tie(stock):
        return ('' if field == 'name' else stock['first_at']['available_at'], stock['instrument_id'])

    known, missing = [], []
    for stock in sorted(entries, key=tie):
        key = value(stock)
        if key is None:
            missing.append(stock)
        else:
            known.append((key, stock))
    known.sort(key=lambda pair: pair[0], reverse=direction == 'desc')
    return [stock for _, stock in known] + missing


def _event_page(rows, event_filter, offset, limit):
    # Each row represents one point. Drop empty groups before counting and paging.
    risk = {'leader_risk', 'divergence', 'retreat', 'expired'}

    def matches(event):
        if event_filter == 'risk':
            return event['type'] in risk
        return bool(event.get('instrument_id')) == (event_filter == 'person')

    events, count = [], 0
    for row in rows:
        group = [e for e in _unpack_direction(row)['events'] if matches(e)]
        if not group:
            continue
        if offset <= count < offset + limit:
            events.extend(group)
        count += 1
    return events, count


def read_direction(day, slot, snapshot_id, key, round_id, page, event_page, *,
                   q='', member_filter='all', sort_by='native', sort_direction=None, event_filter='all'):
    member_limit, event_limit = 30, 6
    with connect() as conn:
        conn.execute('BEGIN')
        frame, scope = _query_scope(conn, day, slot, snapshot_id)
        current = conn.execute('''SELECT * FROM intraday_mainline_direction WHERE
            version=? AND trade_date=? AND ordinal=? AND topic_key=?''', (*scope, key)).fetchone()
        if current is None:
            raise HTTPException(404, '所选盘口没有该来源题材的跟踪证据')
        scope = (VERSION, key, day, frame['ordinal'])
        where = 'version=? AND topic_key=? AND (trade_date,ordinal)<=(?,?)'
        rounds = conn.execute(f'''SELECT round_id, max(trade_date || ':' || printf('%02d',ordinal)) AS last
            FROM intraday_mainline_direction WHERE {where} GROUP BY round_id
            ORDER BY last DESC LIMIT ?''', (*scope, MAX_HISTORY)).fetchall()
        selected = round_id or current['round_id']
        saved = conn.execute(f'''SELECT * FROM intraday_mainline_direction WHERE {where} AND round_id=?
            ORDER BY (status='open' OR event_count>0) DESC,trade_date DESC,ordinal DESC LIMIT 1''',
                             (*scope, selected)).fetchone()
        if saved is None:
            raise HTTPException(404, '所选轮次在该时点尚无留存')
        selected_current_round = selected == current['round_id']
        comparison = current if selected_current_round else saved
        previous = conn.execute('''SELECT d.*, f.slot, f.source_id, f.available_at
            FROM intraday_mainline_direction d JOIN intraday_mainline_frame f
            USING (version, trade_date, ordinal)
            WHERE d.version=? AND d.topic_key=? AND (d.trade_date,d.ordinal)<(?,?)
            ORDER BY d.trade_date DESC,d.ordinal DESC LIMIT 1''',
                                (VERSION, key, comparison['trade_date'], comparison['ordinal'])).fetchone()
        previous_stage = None
        if previous:
            prior = _unpack_direction(previous)['round']
            previous_stage = {'phase': prior['phase'], 'status': prior['status'], 'second_wave': prior['second_wave'],
                              'at': {'date': previous['trade_date'], 'slot': previous['slot'],
                                     'snapshot_id': previous['source_id'], 'available_at': previous['available_at']}}
        mark_sql = f'''SELECT * FROM intraday_mainline_direction
            WHERE {where} AND round_id=? AND event_count>0 ORDER BY trade_date DESC,ordinal DESC'''
        event_offset = (event_page - 1) * event_limit
        if event_filter == 'all':
            marks = conn.execute(mark_sql + ' LIMIT ? OFFSET ?',
                                 (*scope, selected, event_limit, event_offset)).fetchall()
            mark_count = conn.execute(f'''SELECT count(*) FROM intraday_mainline_direction
                WHERE {where} AND round_id=? AND event_count>0''', (*scope, selected)).fetchone()[0]
        else:
            marks = conn.execute(mark_sql, (*scope, selected)).fetchall()
        origin = conn.execute('''SELECT * FROM intraday_mainline_frame WHERE version=? AND trade_date=? AND ordinal=?''',
                              (VERSION, saved['trade_date'], saved['ordinal'])).fetchone()
        proof, evidence_point = _frame_point(origin)
        catalog_row = conn.execute('''SELECT * FROM intraday_mainline_membership WHERE content_sha256=?''',
                                   (proof.get('membership_catalog'),)).fetchone()
        item = _unpack_direction(saved)
        state = item['round']
        participants_sha = item['participants_sha256']
        if state.get('exit_at') and not participants_sha:
            end = state['exit_at']
            original = conn.execute('''SELECT * FROM intraday_mainline_direction
                WHERE version=? AND topic_key=? AND trade_date=? AND ordinal=? AND round_id=?''',
                                    (VERSION, key, end['date'], sources.SLOTS.index(end['slot']), selected)).fetchone()
            if original:
                participants_sha = _unpack_direction(original)['participants_sha256']
        participants = _participants(conn, participants_sha)
        continuation = None
        if selected_current_round and current == saved and proof.get('state') == 'available':
            from app.services.intraday_mainline_tracking import direction_continuation

            try:
                continuation = direction_continuation(conn, proof, item)
            except (OSError, ValueError, KeyError, TypeError):
                pass  # The bound direction and its original events remain readable.
    sort_direction = sort_direction or ('asc' if sort_by in ('name', 'affiliations') else 'desc')
    core = state.get('core') or ()
    entries = _select_members(participants.values(), core, q, member_filter)
    catalog = _unpack(catalog_row, MAX_MEMBERSHIP) or {}
    if event_filter == 'all':
        events = [event for row in marks for event in _unpack_direction(row)['events']]
    else:
        events, mark_count = _event_page(marks, event_filter, event_offset, event_limit)
    event_names = {code: participants[code]['name'] for e in events
                   if (code := e.get('instrument_id')) in participants}
    cutoff = _frame_point(frame)[1]
    direction = _summary(_unpack_direction(current) if selected_current_round and current != saved else item)
    topic_sealed_count = None
    board_structure = None
    with connect() as conn:
        cache = {}
        roster = catalog.get(key)
        bound = (selected_current_round and current == saved and proof['point'] == cutoff
                 and (item['observation'] or {}).get('at') == cutoff and _basis_compatible(roster, item['topic']))
        if bound:
            from app.services import review_height
            board_structure = review_height.detail_structure(
                conn, frame, cutoff, proof.get('source'), catalog, item, cache)
        _attach_representative_boards(conn, [direction], evidence_point, cache)
        representatives = {s['instrument_id'] for s in direction['representatives']}
        # Only board and classification sorts need their respective evidence
        # across all matches. Other reads enrich just the requested page.
        all_boards = member_filter == 'board' or sort_by == 'board'
        if all_boards:
            entries = [_with_stock_board(conn, stock, evidence_point, cache) for stock in entries]
            if member_filter == 'board':
                entries = [stock for stock in entries if stock.get('board')]
        links = (_affiliations(catalog, representatives | {s['instrument_id'] for s in entries},
                               day=evidence_point['date'])
                 if sort_by in ('affiliations', 'other_count') else None)
        entries = _ordered_members(entries, sort_by, sort_direction, core, links, key)
        members = entries[(page - 1) * member_limit:page * member_limit]
        if not all_boards:
            members = [_with_stock_board(conn, stock, evidence_point, cache) for stock in members]
        if bound:
            _, sealed = _point_boards(conn, proof['point'], cutoff, cache)
            topic_sealed_count = len(sealed.keys() & set(roster['members'])) or None
    if links is None:
        links = _affiliations(catalog, representatives | {s['instrument_id'] for s in members},
                              day=evidence_point['date'])
    # The representative strip must not inherit the last page or filter the user visited.
    direction['representatives'] = [
        {**s, 'affiliations': topics} if (topics := links[s['instrument_id']]) else s
        for s in direction['representatives']]
    members = [{**stock, 'affiliations': links[stock['instrument_id']]} for stock in members]
    return {'point': cutoff, 'direction': direction, 'topic_sealed_count': topic_sealed_count,
            'board_structure': board_structure,
            'evidence_point': proof['point'], 'previous_stage': previous_stage,
            'rounds': [{'id': row['round_id'], 'last_date': row['last'].split(':')[0]} for row in rounds],
            'round': {name: value for name, value in state.items() if name not in ('members', 'growth_pending')},
            'source': proof.get('source'), 'coverage': proof.get('coverage'), 'continuation': continuation, 'page': page,
            'member_count': len(entries), 'member_limit': member_limit, 'member_total': len(participants),
            'q': q, 'member_filter': member_filter, 'sort_by': sort_by, 'sort_direction': sort_direction,
            'event_filter': event_filter,
            'members': members, 'event_names': event_names,
            'events': events, 'event_page': event_page, 'event_slot_count': mark_count, 'event_slot_limit': event_limit}
