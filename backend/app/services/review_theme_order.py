"""Order of positive observations in verified snapshots, never an estimate of first seal time."""
from dataclasses import dataclass, field

from app.services import intraday_mainline as archive, intraday_mainline_sources as source
from app.services import review_height, review_theme_history_sources as history
from app.services.noon_analysis import number


@dataclass
class Tape:
    """Only keep the selected day's sealed symbols. Do not retain whole-market quotes."""
    expected: int
    slots: list[str] = field(default_factory=list)
    first: dict[str, str] = field(default_factory=dict)
    unknown: set[str] = field(default_factory=set)

    def add(self, slot, stocks, heights, quotes):
        self.slots.append(slot)
        for code, current in stocks.items():
            if code in heights:
                if current['height'] != heights[code]:
                    self.unknown.add(code)
                else:
                    self.first.setdefault(code, slot)
            elif code not in self.first and number(quotes.get(code, {}).get('amount'), positive=True) is None:
                self.unknown.add(code)


def _capture(conn, row, target, cutoff, now):
    body, at = archive._frame_point(row)
    slot = at['slot']
    if (at['date'] != target['point']['date'] or slot not in source.SLOTS[:-1]
            or source.SLOTS.index(slot) >= source.SLOTS.index(target['point']['slot'])
            or not history._eligible(row, body, at, now)
            or source.local_time(at['available_at']) > cutoff
            or source.local_time(at['observed_at']) >= cutoff
            or not body.get('membership_catalog') or body['membership_catalog'] != target['membership_catalog']
            or not body['source'].get('previous_date')
            or body['source']['previous_date'] != target['source']['previous_date']
            or body['source']['membership_generation'] != target['source']['membership_generation']):
        raise ValueError('分档时点、目录或前收不符')
    record = source.capture_record(conn, at['date'], slot)
    if (not record or record['snapshot_id'] != at['snapshot_id']
            or record['content_sha256'] != row['source_sha256']):
        raise ValueError('分档原件不符')
    value, point, proof = source.capture_input(record)
    if (point != at or any(body['source'].get(k) != v for k, v in proof.items())
            or not history.capture_reference(body, value, target['source']['previous_date'])):
        raise ValueError('分档回执不符')
    quotes = source.frame_quotes(value)
    pools = source._pools(value)
    heights = source.sealed_heights(value, quotes, pools=pools)
    seals, exact = review_height._seals(at, (quotes, heights, pools))
    if not exact or any(s['height'] is None for s in seals.values()):
        raise ValueError('分档封板证据不齐')
    return slot, {code: s['height'] for code, s in seals.items()}, quotes


def read(conn, snapshot, now):
    """An absent/interrupted slot is a gap. Never look beyond this point, even for yesterday."""
    at = snapshot.point
    day, slot = at['date'], at['slot']
    index = source.SLOTS.index(slot)
    tape = Tape(index + 1)
    if index:
        try:
            target, checked = archive._frame_point(archive._read_frame(conn, day, slot, at['snapshot_id']))
            if checked != at:
                raise ValueError('目标时点不符')
            cutoff = source.local_time(at['observed_at'] if slot == 'close'
                                       else target['source']['collection_started_at'])
            if cutoff.date().isoformat() != day or cutoff > source.local_time(at['observed_at']):
                raise ValueError('档位时限不符')
            rows = conn.execute('''SELECT * FROM intraday_mainline_frame
                WHERE version=? AND trade_date=? AND ordinal>=0 AND ordinal<? ORDER BY ordinal LIMIT ?''',
                                (archive.VERSION, day, index, index))
            for row in rows:
                try:
                    prior, heights, quotes = _capture(conn, row, target, cutoff, now)
                    tape.add(prior, snapshot.stocks, heights, quotes)
                except history.UNVERIFIED:
                    continue
        except history.UNVERIFIED:
            pass
    tape.add(slot, snapshot.stocks, {k: s['height'] for k, s in snapshot.stocks.items()}, {})
    return tape


def eligible(session):
    return (session.peak >= 3 and not session.partial and len(session.ids) > len(session.tops)
            and not session.ambiguous)


def compare(session, tape, high):
    """Tied highs are compared independently to the same, strictly lower cohort."""
    peers = session.ids.difference(session.tops)
    if len(tape.slots) < 2 or high in tape.unknown or high not in tape.first:
        return None, []
    rank = {s: i for i, s in enumerate(tape.slots)}
    seen = tape.first[high]
    earlier, same, later = [], [], []
    for code in peers.difference(tape.unknown):
        if code not in tape.first:
            continue
        pos = rank[tape.first[code]]
        (earlier if pos < rank[seen] else same if pos == rank[seen] else later).append(code)
    def ordered(codes):
        return sorted(codes, key=lambda k: (rank[tape.first[k]], -session.height(k), k))

    examples = [dict(**session.stock(k), slot=tape.first[k])
                for k in (ordered(earlier)[:1] + ordered(later))[:3]]
    result = dict(**session.stock(high), slot=seen, before=len(earlier), together=len(same), after=len(later),
                  same_branch=sum(session.branch[k] == session.branch[high] for k in later),
                  unknown=len(peers) - len(earlier) - len(same) - len(later), examples=examples)
    return result, ordered(later)


def order(session, tape):
    if not tape or not eligible(session):
        return None
    rows = [compare(session, tape, high)[0] for high in session.tops[:3]]
    return dict(slots=tape.slots, expected=tape.expected, rows=[r for r in rows if r])
