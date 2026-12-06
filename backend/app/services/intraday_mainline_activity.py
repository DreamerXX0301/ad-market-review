"""Distinct-day activity and its first recurrence, projected from immutable V2 frames."""
from datetime import date, timedelta
import json

from app.core import connect, digest, dumps, now_ms
from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking

WINDOW_DAYS = 7
LIVE_DELAY_MS = 120_000
ADVANCES = tracking.STAGES | {'confirmed'}


def _date_offset(day, offset):
    return (date.fromisoformat(day) + timedelta(days=offset)).isoformat()


def _evidence(item, point, method, earlier):
    return {**tracking._identity(item), 'at': point, 'method': method,
            'independent_count': len(item['observation']['independent']), 'earlier': earlier}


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
    origin, earlier_items = _pair(conn, frame, body, point)
    current = tracking._rows(conn, frame)
    evidence = {}
    for key, item in current.items():
        state, signal = item['round'], item['observation']
        if (state['status'] != 'open' or state['review'] or not tracking._strong(signal)
                or signal['at'] != point or not tracking._known(state['confirmed_at'], point)):
            continue
        event = next((event for event in item['events'] if event['type'] in ADVANCES
                      and event['at'] == point and event['evidence']['at'] == point
                      and event['evidence']['independent'] == signal['independent']), None)
        earlier = event.get('earlier', event.get('first_candidate')) if event else None
        if event and tracking._known(earlier, point):
            evidence[key] = _evidence(item, point, event['type'], earlier)
        elif _paired(earlier_items.get(key), item, origin):
            evidence[key] = _evidence(item, point, 'adjacent', origin)

    if evidence:
        for relation in tracking._related_sources(conn, body, current, point):
            key = relation['primary']['topic']['key']
            if key in evidence:
                evidence[key].setdefault('related', []).append(relation['secondary'])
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
    return {'state': state, 'items': [], 'active_count': 0}


def read_bound(conn, frame, point):
    """No row may pass the selected V2 ordinal or original available time."""
    scope = (archive.VERSION, frame['trade_date'], frame['ordinal'])
    if conn.execute('''SELECT 1 FROM intraday_mainline_activity_frame
        WHERE version=? AND trade_date=? AND ordinal=?''', scope).fetchone() is None:
        return _empty('pending')
    if not point['available_at']:
        return _empty('unknown')
    rows = conn.execute('''SELECT a.*, base.evidence_json AS anchor_json, af.published_at_ms,
        vf.recorded_at_ms FROM intraday_mainline_activity_day a
        JOIN intraday_mainline_activity_day base
            ON (base.version,base.trade_date,base.topic_key)=(a.version,a.anchor_date,a.topic_key)
        JOIN intraday_mainline_activity_frame af
            ON (af.version,af.trade_date,af.ordinal)=(a.version,a.trade_date,a.ordinal)
        JOIN intraday_mainline_frame vf
            ON (vf.version,vf.trade_date,vf.ordinal)=(a.version,a.trade_date,a.ordinal)
        WHERE a.version=? AND a.trade_date=? AND a.ordinal<=?
        ORDER BY a.ordinal,a.topic_key''', scope)
    items, active_count = [], 0
    for row in rows:
        latest = json.loads(row['evidence_json'])
        first = json.loads(row['anchor_json'])
        if not tracking._known(latest['at'], point) or not tracking._known(first['at'], latest['at']):
            continue
        active_count += 1
        if row['repeat_date'] is None:
            continue
        first_repeat = row['repeat_date'] == row['trade_date']
        items.append({'id': digest([archive.VERSION, row['topic_key'], row['anchor_date'], row['repeat_date']]),
                      'first': first, 'latest': latest, 'first_repeat': first_repeat,
                      'published_at_ms': row['published_at_ms'], 'recorded_at_ms': row['recorded_at_ms']})
    return {'state': 'available', 'items': items, 'active_count': active_count}


def live(day):
    """Return same-session first repeats near their original and local publication."""
    day = archive.intraday.day_value(day)
    now = now_ms()
    if day != sources.local_stamp(now).date().isoformat():
        return {'date': day, 'checked_at_ms': now, 'items': []}
    with connect() as conn:
        conn.execute('BEGIN')
        # The latest derived frame can lag V2 very briefly. Read through that
        # cursor so the prior alert remains visible while the worker catches up.
        frame = conn.execute('''SELECT f.* FROM intraday_mainline_activity_frame a
            JOIN intraday_mainline_frame f USING (version,trade_date,ordinal)
            WHERE a.version=? AND a.trade_date=? AND json_extract(f.payload_json,'$.state')='available'
            ORDER BY a.ordinal DESC LIMIT 1''',
                             (archive.VERSION, day)).fetchone()
        if frame is None:
            return {'date': day, 'checked_at_ms': now, 'items': []}
        _, point = archive._frame_point(frame)
        result = read_bound(conn, frame, point)
    items = []
    for item in result['items']:
        source_at = sources.local_time(item['latest']['at']['available_at'])
        source_ms = int(source_at.timestamp() * 1000)
        published = item['published_at_ms']
        if (item['first_repeat'] and source_at.date().isoformat() == day
                and source_ms <= item['recorded_at_ms'] <= published <= now
                and now - source_ms <= LIVE_DELAY_MS):
            items.append({'id': item['id'], 'name': item['latest']['topic']['name'],
                          'slot': item['latest']['at']['slot'], 'source_at_ms': source_ms,
                          'published_at_ms': published})
    return {'date': day, 'checked_at_ms': now, 'items': items}
