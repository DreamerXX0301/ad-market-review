"""Distinct-day activity and its first recurrence, projected from immutable V2 frames."""
from datetime import date, timedelta
import json

from app.core import connect, digest, dumps, now_ms
from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking

WINDOW_DAYS = 7
LIVE_DELAY_MS = 120_000
OPENING_PAIR_MS = 15 * 60_000
MORNING = ('0935', '0945', '1000', '1030', '1100', 'noon')
AFTERNOON = ('1330', '1400', '1430')
ADVANCES = tracking.STAGES | {'confirmed'}


def _date_offset(day, offset):
    return (date.fromisoformat(day) + timedelta(days=offset)).isoformat()


def _evidence(item, point, method, earlier, seals):
    return {**tracking._identity(item), 'at': point, 'method': method,
            'independent_count': len(item['observation']['independent']),
            'sealed_count': seals, 'earlier': earlier}


def _sealed(proof):
    count = proof.get('sealed_count')
    return type(count) is int and count > 0


def _sealed_topics(conn, frame, body, point):
    catalog_sha = body.get('membership_catalog')
    if not catalog_sha:
        return {}
    _, sealed = sources.read_frame_boards(conn, frame, point, source=body.get('source'))
    if not sealed:
        return {}
    row = conn.execute('SELECT * FROM intraday_mainline_membership WHERE content_sha256=?',
                       (catalog_sha,)).fetchone()
    catalog = archive._unpack(row, archive.MAX_MEMBERSHIP) or {}
    sealed_symbols = set(sealed)
    result = {}
    for key, entry in catalog.items():
        count = len(sealed_symbols.intersection(entry['members']))
        if count:
            result[key] = entry['topic']['membership_sha256'], count
    return result


def _same_day_observation(point):
    return bool(point['observed_at']
                and sources.local_time(point['observed_at']).date().isoformat() == point['date'])


def _pair(conn, frame, body, point):
    slot = body.get('prior_slot')
    if not slot:
        return None, {}
    row = conn.execute('''SELECT * FROM intraday_mainline_frame
        WHERE version=? AND trade_date=? AND slot=? AND ordinal<?''',
                       (archive.VERSION, point['date'], slot, frame['ordinal'])).fetchone()
    if row is None:
        return None, {}
    prior, origin = archive._frame_point(row)
    before = body['source'].get('collection_started_at') or point['observed_at']
    if (not tracking._covered(prior) or not _same_day_observation(origin)
            or not tracking._known(origin, {'available_at': before})):
        return None, {}
    return origin, tracking._rows(conn, row)


def _paired(old, item, origin):
    if not archive._basis_compatible(old, item['topic']):
        return False
    prior, current = old['observation'], item['observation']
    if not tracking._strong(prior) or prior['at'] != origin:
        return False
    # A common frozen roster and the two coverage counts prove this intersection
    # lower bound without reading, or reconstructing, old raw quotes.
    left, size = prior['coverage']
    right, current_size = current['coverage']
    return (size == current_size and 100 * (left + right - size) >= 98 * max(left, right)
            and tracking._repeats(current, prior))


def _daily_evidence(conn, frame, body, point):
    if not tracking._covered(body) or not point['available_at'] or not _same_day_observation(point):
        return {}
    sealed_topics = _sealed_topics(conn, frame, body, point)
    if not sealed_topics:
        return {}
    origin, earlier_items = _pair(conn, frame, body, point)
    current = tracking._rows(conn, frame)
    evidence = {}
    for key, item in current.items():
        state, signal = item['round'], item['observation']
        membership, seals = sealed_topics.get(key, (None, 0))
        if (state['status'] != 'open' or state['review'] or not tracking._strong(signal)
                or not seals or membership != item['topic']['membership_sha256']
                or signal['at'] != point or not tracking._known(state['confirmed_at'], point)):
            continue
        event = next((event for event in item['events'] if event['type'] in ADVANCES
                      and event['at'] == point and event['evidence']['at'] == point
                      and event['evidence']['independent'] == signal['independent']), None)
        earlier = event.get('earlier', event.get('first_candidate')) if event else None
        if event and tracking._known(earlier, point):
            evidence[key] = _evidence(item, point, event['type'], earlier, seals)
        elif _paired(earlier_items.get(key), item, origin):
            evidence[key] = _evidence(item, point, 'adjacent', origin, seals)

    if evidence:
        for relation in tracking._related_sources(conn, body, current, point):
            key = relation['primary']['topic']['key']
            secondary = relation['secondary']
            if key in evidence and secondary['topic']['key'] in sealed_topics:
                evidence[key].setdefault('related', []).append(secondary)
    return evidence


def _next_frame(conn):
    cursor = conn.execute('''SELECT trade_date,ordinal FROM intraday_mainline_activity_frame
        WHERE version=? ORDER BY trade_date DESC, ordinal DESC LIMIT 1''', (archive.VERSION,)).fetchone()
    after = tuple(cursor) if cursor else ('', -1)
    return conn.execute('''SELECT * FROM intraday_mainline_frame WHERE version=?
        AND (trade_date,ordinal)>(?,?) ORDER BY trade_date,ordinal LIMIT 1''', (archive.VERSION, *after)).fetchone()


def _project(conn, day, evidence):
    recent = {}
    for row in conn.execute('''SELECT topic_key,trade_date,anchor_date,repeat_date
        FROM intraday_mainline_activity_day WHERE version=? AND trade_date BETWEEN ? AND ?
        ORDER BY trade_date''', (archive.VERSION, _date_offset(day, -WINDOW_DAYS), day)):
        recent[row['topic_key']] = row
    for key, proof in evidence.items():
        previous = recent.get(key)
        if previous and previous['trade_date'] == day:
            continue
        anchor, repeat = day, None
        if previous and previous['anchor_date'] >= _date_offset(day, -WINDOW_DAYS):
            anchor, repeat = previous['anchor_date'], previous['repeat_date'] or day
        yield (key, anchor, repeat, dumps(proof))


def step():
    """Consume one retained V2 frame, with a short atomic cursor and evidence write."""
    with connect() as conn:
        conn.execute('BEGIN')
        row = _next_frame(conn)
        if row is None:
            return False
        body, point = archive._frame_point(row)
        evidence = _daily_evidence(conn, row, body, point)
        day, ordinal = point['date'], row['ordinal']
        activity = list(_project(conn, day, evidence)) if evidence else []
    with connect() as conn:
        conn.execute('BEGIN IMMEDIATE')
        current = _next_frame(conn)
        if current is None or (current['trade_date'], current['ordinal'], current['content_sha256']) != (
                day, ordinal, row['content_sha256']):
            return False
        conn.execute('INSERT INTO intraday_mainline_activity_frame VALUES (?,?,?,?)',
                     (archive.VERSION, day, ordinal, now_ms()))
        conn.executemany('INSERT INTO intraday_mainline_activity_day VALUES (?,?,?,?,?,?,?)',
                         ((archive.VERSION, day, key, ordinal, anchor, repeat, proof)
                          for key, anchor, repeat, proof in activity))
    return True


def _empty(state):
    return {'state': state, 'items': [], 'active_count': 0, 'representative_ids': []}


def _activity_rows(conn, day, first_ordinal, last_ordinal):
    return conn.execute('''SELECT a.*, base.evidence_json AS anchor_json, af.published_at_ms,
        vf.recorded_at_ms FROM intraday_mainline_activity_day a
        JOIN intraday_mainline_activity_day base
            ON (base.version,base.trade_date,base.topic_key)=(a.version,a.anchor_date,a.topic_key)
        JOIN intraday_mainline_activity_frame af
            ON (af.version,af.trade_date,af.ordinal)=(a.version,a.trade_date,a.ordinal)
        JOIN intraday_mainline_frame vf
            ON (vf.version,vf.trade_date,vf.ordinal)=(a.version,a.trade_date,a.ordinal)
        WHERE a.version=? AND a.trade_date=? AND a.ordinal BETWEEN ? AND ?
        ORDER BY a.ordinal,a.topic_key''', (archive.VERSION, day, first_ordinal, last_ordinal))


def _item(row, first, latest):
    return {'id': digest([archive.VERSION, row['topic_key'], row['anchor_date'], row['repeat_date']]),
            'first': first, 'latest': latest, 'first_repeat': row['repeat_date'] == row['trade_date'],
            'published_at_ms': row['published_at_ms'], 'recorded_at_ms': row['recorded_at_ms']}


def _bind_earlier(conn, proof):
    point = proof['earlier']
    row = conn.execute('''SELECT d.round_id FROM intraday_mainline_direction d
        JOIN intraday_mainline_frame f USING (version,trade_date,ordinal)
        WHERE d.version=? AND d.trade_date=? AND d.ordinal=? AND d.topic_key=? AND f.source_id=?''',
                       (archive.VERSION, point['date'], sources.SLOTS.index(point['slot']),
                        proof['topic']['key'], point['snapshot_id'])).fetchone()
    if row:
        proof['earlier_round_id'] = row['round_id']


def _proof_signal(conn, proof):
    point = proof['at']
    row = conn.execute('''SELECT d.* FROM intraday_mainline_direction d
        JOIN intraday_mainline_frame f USING (version,trade_date,ordinal)
        WHERE d.version=? AND d.trade_date=? AND d.ordinal=?
        AND d.topic_key=? AND d.round_id=? AND f.source_id=?''',
                       (archive.VERSION, point['date'], sources.SLOTS.index(point['slot']),
                        proof['topic']['key'], proof['round_id'], point['snapshot_id'])).fetchone()
    direction = archive._unpack_direction(row)
    signal = direction['observation'] if direction else None
    if (tracking._strong(signal) and _sealed(proof) and signal['at'] == point
            and len(signal['independent']) == proof['independent_count']):
        return signal
    return None


def _qualified(conn, items):
    for item in items:
        first, latest = (_proof_signal(conn, item[key]) for key in ('first', 'latest'))
        if first is None or latest is None:
            continue
        count = min(len(first['independent']), len(latest['independent']))
        breadth = min(first['breadth_excess'], latest['breadth_excess'])
        median = min(first['median_excess'], latest['median_excess'])
        item['comparison'] = {'breadth_excess': breadth, 'median_excess': median}
        if (count >= 5 and breadth >= .08 and median >= .50) or (count >= 12 and median >= .60):
            strength = min(count, 50) * min(breadth, .30) * min(median, 1.50)
            yield item, strength, set(latest['independent'])


def _representatives(conn, candidates, limit):
    """Prefer qualifying directions also tracked in the first day's known close."""
    by_day = {}

    def order(candidate):
        item, strength, _ = candidate
        first, latest = item['first'], item['latest']
        day, key = first['at']['date'], first['topic']['key']
        if first['round_id'] != latest['round_id']:
            return 0, -strength, key
        if day not in by_day:
            frame = conn.execute('''SELECT * FROM intraday_mainline_frame
                WHERE version=? AND trade_date=? AND slot='close' ''',
                                 (archive.VERSION, day)).fetchone()
            rows = []
            if frame is not None:
                body, origin = archive._frame_point(frame)
                if tracking._known(origin, latest['at']):
                    rows = tracking.summarize(conn, frame, body)['items']
            by_day[day] = {(row['topic']['key'], row['round_id']) for row in rows}
        tracked = (key, first['round_id']) in by_day[day]
        return -int(tracked), -strength, key

    selected = []
    for item, _, symbols in sorted(candidates, key=order):
        name = item['latest']['topic']['name'].strip().casefold()
        if any(name == label or len(symbols & other) >= .60 * min(len(symbols), len(other))
               for label, other in selected):
            continue
        selected.append((name, symbols))
        yield item
        if len(selected) == limit:
            break


def read_bound(conn, frame, point):
    """No row may pass the selected V2 ordinal or original available time."""
    day, ordinal = frame['trade_date'], frame['ordinal']
    if conn.execute('''SELECT 1 FROM intraday_mainline_activity_frame
        WHERE version=? AND trade_date=? AND ordinal=?''', (archive.VERSION, day, ordinal)).fetchone() is None:
        return _empty('pending')
    if not point['available_at']:
        return _empty('unknown')
    items, active_count = [], 0
    for row in _activity_rows(conn, day, 0, ordinal):
        latest = json.loads(row['evidence_json'])
        first = json.loads(row['anchor_json'])
        if (not _sealed(first) or not _sealed(latest)
                or not tracking._known(latest['at'], point)
                or not tracking._known(first['at'], latest['at'])):
            continue
        active_count += 1
        if row['repeat_date'] is not None:
            _bind_earlier(conn, first)
            _bind_earlier(conn, latest)
            items.append(_item(row, first, latest))
    candidates = _qualified(conn, (item for item in items if item['first_repeat']))
    representatives = [item['id'] for item in _representatives(conn, candidates, 3)]
    return {'state': 'available', 'items': items, 'active_count': active_count,
            'representative_ids': representatives}


def _timely_frame(frame, day, now):
    if not frame['available_at']:
        return None
    at = sources.local_time(frame['available_at'])
    ms = int(at.timestamp() * 1000)
    published = frame['published_at_ms']
    if (at.date().isoformat() == day and ms <= frame['recorded_at_ms'] <= published <= now
            and published - ms < LIVE_DELAY_MS):
        return ms
    return None


def _live_batch(conn, day, now, session, slots):
    start, end = map(sources.SLOTS.index, (slots[0], slots[-1]))
    frames = conn.execute('''SELECT f.*, a.published_at_ms FROM intraday_mainline_activity_frame a
        JOIN intraday_mainline_frame f USING (version,trade_date,ordinal)
        WHERE a.version=? AND a.trade_date=? AND a.ordinal BETWEEN ? AND ?
        ORDER BY a.ordinal''', (archive.VERSION, day, start, end)).fetchall()
    opening = None
    for frame in frames:
        slot, ordinal = frame['slot'], frame['ordinal']
        source_ms = _timely_frame(frame, day, now)
        if source_ms is None:
            continue
        if slot == '0935':
            opening = source_ms, frame['published_at_ms'], ordinal
            continue
        first_ordinal = ordinal
        if (slot == '0945' and opening and 0 < source_ms - opening[0] <= OPENING_PAIR_MS
                and opening[1] <= source_ms):
            first_ordinal = opening[2]
        body, point = archive._frame_point(frame)
        if not tracking._covered(body):
            continue
        repeats = []
        for row in _activity_rows(conn, day, first_ordinal, ordinal):
            if row['repeat_date'] != day:
                continue
            first, latest = (json.loads(row[key]) for key in ('anchor_json', 'evidence_json'))
            if tracking._known(latest['at'], point) and tracking._known(first['at'], latest['at']):
                repeats.append(_item(row, first, latest))
        candidates = list(_qualified(conn, repeats))
        if not candidates:
            continue
        # The earliest qualified batch owns this half-day even after its delivery window.
        if now - source_ms >= LIVE_DELAY_MS:
            return None
        examples = [
            {'name': item['latest']['topic']['name'], 'slot': item['latest']['at']['slot'],
             'first_count': item['first']['independent_count'], 'latest_count': item['latest']['independent_count']}
            for item in _representatives(conn, candidates, 2)
        ]
        return {'id': digest([archive.VERSION, day, session]), 'session': session, 'slot': slot,
                'source_at_ms': source_ms, 'published_at_ms': frame['published_at_ms'],
                'qualified_count': len(candidates), 'representatives': examples}
    return None


def live(day):
    """Return at most the current half-day's earliest timely qualified batch."""
    day = archive.intraday.day_value(day)
    now = now_ms()
    stamp = sources.local_stamp(now)
    feed = {'date': day, 'checked_at_ms': now, 'items': []}
    if day != stamp.date().isoformat() or not 9 <= stamp.hour < 15:
        return feed
    session, slots = ('am', MORNING) if stamp.hour < 13 else ('pm', AFTERNOON)
    with connect() as conn:
        conn.execute('BEGIN')
        batch = _live_batch(conn, day, now, session, slots)
    if batch:
        feed['items'].append(batch)
    return feed
