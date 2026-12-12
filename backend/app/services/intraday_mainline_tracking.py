"""Bounded reading summary over immutable V2 evidence. Lifecycle stays with the worker."""
from collections import defaultdict
from typing import NamedTuple
from functools import lru_cache

from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources

LIMIT = 3
RISK_LIMIT = 24
RELATED_LIMIT = 24
STAGES = {'diffusion', 'acceleration', 'same_wave_repair', 'second_wave'}
EARLY = {'found', 'confirmed'}
RISKS = {'retreat', 'expired', 'divergence', 'leader_risk'}
DIRECTION_SCOPE = 'version=? AND trade_date=? AND ordinal=?'


def _rows(conn, frame, *, events_only=False):
    where = DIRECTION_SCOPE + (' AND event_count>0' if events_only else '')
    return {row['topic_key']: archive._unpack_direction(row) for row in conn.execute(
        'SELECT * FROM intraday_mainline_direction WHERE ' + where,
        (archive.VERSION, frame['trade_date'], frame['ordinal']))}


def _known(point, cutoff):
    return bool(point and point['available_at'] and
                sources.local_time(point['available_at']) <= sources.local_time(cutoff['available_at']))


def _covered(body):
    return body['state'] == 'available' and body['coverage']['amount_ok']


def _strong(signal):
    return bool(signal and signal['strong'] and len(signal['independent']) >= 2
                and signal['breadth_excess'] >= .045 and signal['median_excess'] >= .15)


def _repeats(signal, earlier):
    independent = signal['independent']
    return bool(len(independent) >= 3 or set(independent).intersection(earlier['independent']))


def _history(conn, frame, body, point, current, cached):
    """Read event-bearing rows up to this frame only. Reuse selected-frame decoding."""
    history = defaultdict(list)
    frames = conn.execute('''SELECT * FROM intraday_mainline_frame
        WHERE version=? AND trade_date=? AND ordinal<? ORDER BY ordinal''',
                          (archive.VERSION, point['date'], frame['ordinal']))
    for original in (*frames, frame):
        if original is frame:
            saved, origin, items = body, point, current
        else:
            ordinal = original['ordinal']
            if ordinal not in cached:
                saved, origin = archive._frame_point(original)
                if not _covered(saved) or not _known(origin, point):
                    continue
                cached[ordinal] = saved, origin, _rows(conn, original, events_only=True)
            saved, origin, items = cached[ordinal]
        if not _covered(saved) or not _known(origin, point):
            continue
        for key, item in items.items():
            selected = current.get(key)
            if not selected or item['round']['round_id'] != selected['round']['round_id']:
                continue
            for event in item['events']:
                if event['at'] != origin or event['type'] not in EARLY | STAGES | RISKS:
                    continue
                history[key].append((event, item))
    return history


def _previous_close(conn, body, point):
    """Bind to the exact previous trading session already proved by V2 source admission."""
    source = body.get('source', {})
    previous = source.get('previous_date')
    generation = source.get('membership_generation')
    binding = source.get('previous_close')
    known = source.get('previous_close_known_at')
    if not all((previous, generation, binding, known)) or previous >= point['date']:
        return None, {}
    if binding['date'] != previous or binding['snapshot_id'] != generation:
        return None, {}
    row = conn.execute('''SELECT * FROM intraday_mainline_frame
        WHERE version=? AND trade_date=? AND slot='close' AND source_id=?''',
                       (archive.VERSION, previous, generation)).fetchone()
    if not row:
        return None, {}
    prior, origin = archive._frame_point(row)
    before = source.get('collection_started_at') or sources.opening(point['date']).isoformat()
    if (not _covered(prior) or prior.get('source', {}).get('close') != binding
            or prior['source'].get('sql_sha256') != row['source_sha256']
            or not origin['available_at'] or sources.local_time(origin['available_at']) != sources.local_time(known)
            or not _known(origin, {'available_at': before})):
        return None, {}
    return row, prior['close_signals']


def _bound_frame(conn, day, slot, snapshot_id):
    row = conn.execute('''SELECT * FROM intraday_mainline_frame
        WHERE version=? AND trade_date=? AND slot=? AND source_id=?''',
                       (archive.VERSION, day, slot, snapshot_id)).fetchone()
    if row is None:
        return None
    body, origin = archive._frame_point(row)
    return (row, origin) if _covered(body) else None


def _bound_direction(conn, frame_lookup, key, point, cutoff):
    if (not _known(point, cutoff) or point['date'] > cutoff['date']
            or point['date'] == cutoff['date'] and sources.SLOTS.index(point['slot']) > sources.SLOTS.index(cutoff['slot'])):
        return None
    bound = frame_lookup(point['date'], point['slot'], point['snapshot_id'])
    if bound is None or bound[1] != point:
        return None
    row, _ = bound
    stored = conn.execute('SELECT * FROM intraday_mainline_direction WHERE ' + DIRECTION_SCOPE + ' AND topic_key=?',
                          (archive.VERSION, row['trade_date'], row['ordinal'], key)).fetchone()
    return archive._unpack_direction(stored)


def _confirmation(conn, frame_lookup, key, item, history, cutoff):
    confirmed = item['round']['confirmed_at']
    originated = next((old for event, old in history
                       if event['type'] in {'confirmed', 'second_wave'} and event['at'] == confirmed), None)
    if not originated:
        originated = _bound_direction(conn, frame_lookup, key, confirmed, cutoff)
    if (not originated or originated['round']['round_id'] != item['round']['round_id']
            or not archive._basis_compatible(originated, item['topic'])):
        return None
    return next((event['evidence'] for event in originated['events']
                 if event['type'] in {'confirmed', 'second_wave'} and event['at'] == confirmed), None)


def _continues(conn, frame_lookup, key, item, compact, point):
    if not _strong(compact) or not _repeats(item['observation'], compact):
        return None
    earlier = _bound_direction(conn, frame_lookup, key, compact['at'], point)
    if (earlier and archive._basis_compatible(earlier, item['topic'])
            and earlier['round']['round_id'] == item['round']['round_id']
            and earlier['round']['status'] == 'open' and not earlier['round']['review']
            and _known(earlier['round']['confirmed_at'], compact['at'])):
        return {'at': compact['at'], 'independent_count': len(compact['independent'])}
    return None


def _stage_events(history, item):
    return [event for event, old in history if event['type'] in STAGES
            and archive._basis_compatible(old, item['topic']) and _strong(old['observation'])]


def _early_links(history, topic, round_id):
    return [{'at': event['at'], 'type': event['type'], 'topic': topic, 'round_id': round_id,
             'independent_count': len(event['evidence']['independent'])}
            for event, _ in history if event['type'] in EARLY]


def _rank(candidate):
    item = candidate['item']
    signal = item['observation']
    independent_share = len(signal['independent']) / signal['coverage'][0]
    continuation = candidate['continuation']
    carried = min(len(signal['independent']), continuation['independent_count']) if continuation else 0
    breadth = independent_share + signal['breadth_excess']
    median = signal['median_excess']
    # Credit current breadth and a sustained group of reasonable size. Bound
    # the count and median contributions so the broadest source cannot win on size alone.
    strength = breadth + min(1, median) * .10 + min(1, carried / 35) * min(1, median / 1.5)
    return (-int(candidate['changed_now']), -round(strength, 6), -int(bool(candidate['changes'])),
            -len(signal['independent']), item['topic']['key'])


def _tracking_rows(conn, current, history, prior, close_signals, point, frame_lookup):
    candidates = []
    for key, item in current.items():
        round_ = item['round']
        observation = item['observation']
        confirmed = round_['confirmed_at']
        if (round_['status'] != 'open' or round_['review'] or not _strong(observation)
                or observation['at'] != point or not _known(confirmed, point)):
            continue
        same_day = confirmed['date'] == point['date']
        changes = _stage_events(history[key], item)
        compact = close_signals.get(key)
        continuation = None
        if prior and compact and archive._basis_compatible(compact, item['topic']):
            continuation = _continues(conn, frame_lookup, key, item, compact['observation'], point)
        if not (same_day or changes or continuation):
            continue
        first = _confirmation(conn, frame_lookup, key, item, history[key], point)
        if not first or not _repeats(observation, first):
            continue
        candidates.append({'item': item, 'changes': changes, 'continuation': continuation,
                           'new': same_day, 'changed_now': any(event['at'] == point for event in changes),
                           'early_events': _early_links(history[key], item['topic'], round_['round_id'])})
    # Keep room for an active newly confirmed round. Among new rounds, favor more
    # independently responding stocks before applying the general ranking.
    fresh = min((item for item in candidates if item['new']),
                key=lambda item: (-len(item['item']['observation']['independent']), _rank(item)), default=None)
    # Keep a newly evidenced second wave visible at its original frame.
    reopened = min((item for item in candidates if any(
        event['type'] == 'second_wave' and event['at'] == point for event in item['changes'])),
                   key=_rank, default=None)
    ordered = [fresh] if fresh is not None else []
    if reopened is not None and reopened is not fresh:
        ordered.append(reopened)
    ordered.extend(item for item in sorted(candidates, key=_rank) if item is not fresh and item is not reopened)
    return ordered[:LIMIT]


def verified_close(frame, body):
    point = body['point']
    source = body['source']
    binding = source['close']
    day = point['date']
    known = sources.local_time(point['available_at'])
    return (frame['version'] == archive.VERSION and frame['ordinal'] == sources.SLOTS.index('close')
            and frame['slot'] == point['slot'] == binding['slot'] == 'close'
            and day == frame['trade_date'] == binding['date'] == known.date().isoformat()
            and point['snapshot_id'] == frame['source_id'] == binding['snapshot_id']
            and point['available_at'] == frame['available_at']
            and sources.local_time(point['observed_at']) == sources.closing(day) <= known
            and source['sql_sha256'] == frame['source_sha256']
            and source['sha256'] == binding['content_sha256'] and _covered(body))


class PriorRanking(NamedTuple):
    frame: object
    body: dict
    current: dict
    selected: list
    history: dict
    signals: dict


def prior_ranking(conn, body):
    """Rebuild the preceding official close within the caller's read transaction.

    Focus and rotation use the same ranking. Keep this value local to the
    selected frame and never reuse it across connections or archive versions.
    """
    row, signals = _previous_close(conn, body, body['point'])
    if row is None:
        return None
    prior, point = archive._frame_point(row)
    if not verified_close(row, prior):
        return None
    current = _rows(conn, row)
    if prior['coverage'].get('tracked', len(current)) != len(current):
        return None
    history = _history(conn, row, prior, point, current, {})
    earlier, old_signals = _previous_close(conn, prior, point)

    @lru_cache(maxsize=archive.MAX_HISTORY)
    def lookup(*identity):
        return _bound_frame(conn, *identity)

    selected = _tracking_rows(conn, current, history, earlier, old_signals, point, lookup)
    return PriorRanking(row, prior, current, selected, history, signals)


def membership_catalog(conn, body):
    """One SHA-checked roster for the tracker and all UI projections of this frame."""
    row = conn.execute('''SELECT * FROM intraday_mainline_membership WHERE content_sha256=?''',
                       (body.get('membership_catalog'),)).fetchone()
    return archive._unpack(row, archive.MAX_MEMBERSHIP) or {}


def _related_sources(conn, body, current, point, *, catalog=None):
    if catalog is None:
        catalog = membership_catalog(conn, body)
    signals, inverted = {}, defaultdict(list)
    for key, item in current.items():
        observation = item['observation']
        frozen = catalog.get(key)
        if (not observation or observation['at'] != point or len(observation['support']) < 2
                or not frozen or not archive._basis_compatible(frozen, item['topic'])):
            continue
        signals[key] = observation
        for symbol in observation['support']:
            inverted[symbol].append(key)
    overlap = {}
    for weak, signal in signals.items():
        if len(signal['independent']) >= 2:
            continue
        counts = defaultdict(int)
        for symbol in signal['support']:
            for other in inverted[symbol]:
                if weak != other:
                    counts[other] += 1
        for other, count in counts.items():
            if count >= 2:
                overlap[tuple(sorted((weak, other)))] = count
    related = []
    members = {}
    for (a, b), common in overlap.items():
        raw_a, raw_b = len(signals[a]['support']), len(signals[b]['support'])
        if common < 2 or 5 * common < 3 * max(raw_a, raw_b):
            continue
        for key in (a, b):
            if key not in members:
                members[key] = set(catalog[key]['members'])
        small, large = sorted((len(members[a]), len(members[b])))
        intersect = len(members[a] & members[b])
        if 2 * intersect < small + large - intersect and (5 * intersect < 4 * small or 20 * intersect < 7 * large):
            continue
        pairs = [(first, other) for first, other in ((a, b), (b, a))
                 if len(signals[other]['independent']) < 2 and len(signals[other]['support']) - common < 2]
        if not pairs:
            continue
        primary, secondary = min(pairs, key=lambda pair: (
            -len(signals[pair[0]]['independent']), len(members[pair[0]]), pair))
        related.append((primary, secondary, common, intersect, small, large))
    associations, assigned, primaries = [], set(), set()
    for primary, secondary, common, intersect, small, large in sorted(related, key=lambda pair: (
            -len(signals[pair[0]]['independent']), not bool(current[pair[0]]['round']['confirmed_at']),
            -pair[3] / (pair[4] + pair[5] - pair[3]), -pair[2], pair[:2])):
        if secondary in assigned or secondary in primaries or primary in assigned:
            continue
        associations.append({
            'primary': _identity(current[primary]), 'secondary': _identity(current[secondary]),
            'shared_count': common, 'primary_support': len(signals[primary]['support']),
            'secondary_support': len(signals[secondary]['support']),
            'secondary_independent': len(signals[secondary]['independent']),
            'secondary_remainder': len(signals[secondary]['support']) - common,
            'membership_overlap': [intersect, small, large],
        })
        assigned.add(secondary)
        primaries.add(primary)
    return associations


def _identity(item):
    return {'topic': item['topic'], 'round_id': item['round']['round_id']}


def direction_continuation(conn, body, item):
    """Expose the same formal-day proof when reading a direction outside the shortlist."""
    point = body['point']
    if (not _covered(body) or not _strong(item['observation']) or item['observation']['at'] != point
            or item['round']['status'] != 'open' or item['round']['review']):
        return None
    _, signals = _previous_close(conn, body, point)
    compact = signals.get(item['topic']['key'])
    if not archive._basis_compatible(compact, item['topic']):
        return None
    return _continues(conn, lambda *identity: _bound_frame(conn, *identity), item['topic']['key'],
                      item, compact['observation'], point)


def _risks(current, history, point):
    rows = []
    for key, item in current.items():
        round_ = item['round']
        events = [event for event, _ in history[key] if event['type'] in RISKS]
        signal = item['observation']
        earlier = next((old for event, old in reversed(history[key])
                        if event['type'] in STAGES | {'confirmed'} and event['at'] != point
                        and archive._basis_compatible(old, item['topic']) and _strong(old['observation'])), None)
        withdrawal = (round_['status'] == 'open' and signal and signal['at'] == point
                      and len(signal['independent']) < 2 and earlier)
        event = max(events, key=lambda change: (
            {'retreat': 3, 'expired': 2, 'divergence': 1}.get(change['type'], 0),
            change.get('evidence', {}).get('reason') == 'ma10_break', change['at']['available_at']), default=None)
        if event or withdrawal:
            rows.append({**_identity(item), 'event': event, 'withdrawn': bool(withdrawal),
                         'independent_count': len(signal['independent']) if signal else None})
    rows.sort(key=lambda item: (
        -int(item['withdrawn'] or bool(item['event'] and item['event']['type'] == 'retreat')),
        -int(item['withdrawn']),
        -int(bool(item['event'] and item['event'].get('evidence', {}).get('reason') == 'ma10_break')),
        item['topic']['key']))
    return rows


def _adjacent_frame(conn, body):
    point = body['point']
    slot = body.get('prior_slot')
    if slot is None:
        return None
    row = conn.execute('''SELECT * FROM intraday_mainline_frame
        WHERE version=? AND trade_date=? AND slot=?''',
                       (archive.VERSION, point['date'], slot)).fetchone()
    if row is None:
        return None
    saved, earlier = archive._frame_point(row)
    before = body.get('source', {}).get('collection_started_at') or point['observed_at']
    if (row['ordinal'] >= sources.SLOTS.index(point['slot']) or not _covered(saved)
            or not _known(earlier, {'available_at': before})):
        return None
    return row, saved


def _observed_comparison(old, current, earlier, point):
    if not current or not archive._basis_compatible(old, current['topic']):
        return None
    if old['round']['round_id'] != current['round']['round_id']:
        return None
    previous, now = old['observation'], current['observation']
    if not previous or not now or previous['at'] != earlier or now['at'] != point:
        return None
    old_count, old_members = previous['coverage']
    now_count, members = now['coverage']
    # The frozen membership is the same. Inclusion-exclusion gives a lower
    # bound on the common price sample without reopening the original quotes.
    shared_minimum = old_count + now_count - members
    if (old_members != members or not 0 < min(old_count, now_count) <= max(old_count, now_count) <= members
            or 100 * shared_minimum < 98 * max(old_count, now_count)):
        return None
    return {'independent_count': {'previous': len(previous['independent']), 'current': len(now['independent'])},
            'median_excess': {'previous': previous['median_excess'], 'current': now['median_excess']}}


def _slot_comparison(conn, body, current, selected, previous_frame, cached, frame_lookup):
    point = body['point']
    if previous_frame is None:
        return {'state': 'opening' if point['slot'] == '0935' else 'unavailable',
                'point': None, 'rows': []}
    frame, saved, previous = previous_frame
    earlier = saved['point']
    prior_history = _history(conn, frame, saved, earlier, previous, cached)
    prior_close, prior_signals = _previous_close(conn, saved, earlier)
    prior_shortlist = _tracking_rows(conn, previous, prior_history, prior_close, prior_signals, earlier, frame_lookup)
    old_priorities = {entry['item']['topic']['key']: entry['item'] for entry in prior_shortlist}
    identities = {entry['item']['topic']['key']: entry['item'] for entry in selected}
    rows = [
        {**_identity(identities.get(key) or old_priorities[key]), 'was_priority': key in old_priorities,
         'is_priority': key in identities,
         'change': _observed_comparison(previous.get(key), current.get(key), earlier, point)}
        for key in identities | old_priorities
    ]
    return {'state': 'available', 'point': earlier, 'rows': rows}


def summarize(conn, frame, body, *, catalog=None, full_risks=False, compare_slots=True):
    if not _covered(body):
        return {'items': [], 'risks': [], 'risk_count': 0, 'related_sources': []}

    @lru_cache(maxsize=len(sources.SLOTS) * archive.KEEP_DAYS)
    def frame_lookup(day, slot, snapshot_id):
        return _bound_frame(conn, day, slot, snapshot_id)

    point = body['point']
    current = _rows(conn, frame)
    cached = {}
    previous = None
    try:
        adjacent = _adjacent_frame(conn, body) if compare_slots else None
        if adjacent:
            old_frame, old_body = adjacent
            old_rows = _rows(conn, old_frame)
            cached[old_frame['ordinal']] = old_body, old_body['point'], old_rows
            previous = old_frame, old_body, old_rows
    except (OSError, KeyError, TypeError, ValueError):
        # The comparison needs all previous direction rows. A damaged
        # comparison-only row need not suppress the current observation.
        pass
    history = _history(conn, frame, body, point, current, cached)
    prior, signals = _previous_close(conn, body, point)
    selected = _tracking_rows(conn, current, history, prior, signals, point, frame_lookup)
    try:
        comparison = (_slot_comparison(conn, body, current, selected, previous, cached, frame_lookup)
                      if compare_slots else None)
    except (OSError, KeyError, TypeError, ValueError):
        comparison = {'state': 'unavailable', 'point': None, 'rows': []}
    rows, shown = [], set()
    for entry in selected:
        item = entry['item']
        state = item['round']
        eligible = set(item['observation']['independent']) - shown
        members = archive._participants(conn, item['participants_sha256'])
        representatives = archive._representatives({**state, 'members': members},
                                                   exclude=members.keys() - eligible)[:2]
        shown.update(stock['instrument_id'] for stock in representatives)
        rows.append({**archive._summary({**item, 'representatives': representatives}), 'tracking': {
            'changes': [{'type': event['type'], 'at': event['at']} for event in entry['changes']],
            'continuation': entry['continuation'], 'early_events': entry['early_events'],
        }})
    related = _related_sources(conn, body, current, point, catalog=catalog)
    selected_keys = {row['topic']['key'] for row in rows}
    related.sort(key=lambda pair: pair['primary']['topic']['key'] not in selected_keys)
    risks = _risks(current, history, point)
    return {'items': rows, 'risks': risks if full_risks else risks[:RISK_LIMIT], 'risk_count': len(risks),
            'related_sources': related[:RELATED_LIMIT], 'comparison': comparison}
