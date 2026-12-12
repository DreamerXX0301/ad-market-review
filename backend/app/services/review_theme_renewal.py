"""Keep a first-board cohort fixed across up to two later observations, within one theme."""
from collections import defaultdict

from app.services import intraday_mainline_sources as sources
from app.services.noon_analysis import number
from app.services.review_theme_payoff import start_feedback
from app.services.review_theme_session import issue


def _day(session):
    return session.snapshot.point['date']


def _origin(session):
    return (not session.partial and not session.ambiguous
            and session.peak >= 3 and len(session.ids) >= 3)


def needs_order(chain):
    # A fresh second board can precede a first board even when the old high is gone.
    if len(chain) < 4 or not _origin(chain[-3]):
        return False
    now = chain[-1]
    return (now.peak == 2 and not now.partial and not now.ambiguous
            and len(now.ids) > len(now.tops))


def _problem(prev, now):
    if gap := issue(prev, now):
        return gap[0]
    if (not prev.ids <= prev.snapshot.quotes.keys()
            or not (prev.ids | now.ids) <= now.snapshot.quotes.keys()):
        return '报价待核'
    if any(now.height(k) != 1 for k in now.ids - prev.ids):
        return '板高待核'
    return None


def _split(earlier, current):
    """The negative evidence is market-wide. A change of topic cannot make a recent seal new."""
    new, back, pending = set(), set(), set()
    for k in current.ids:
        if current.height(k) != 1:
            continue
        if len(earlier) < 2 or any(k not in day.snapshot.quotes for day in earlier):
            pending.add(k)
        elif any(k in day.stocks for day in earlier):
            back.add(k)
        else:
            new.add(k)
    return new, back, pending


def _example(now, code):
    return dict(**now.stock(code), change_pct=number(now.snapshot.quotes[code].get('change_pct')))


def _originals(base, now, surviving):
    """When both persist, show one original high and one lower starter before taking a second tie."""
    ordered = [k for k in base.ordered if k in surviving]
    if len(ordered) > 2 and base.height(ordered[0]) == base.peak:
        lower = next((k for k in ordered if base.height(k) < base.peak), None)
        if lower is not None:
            ordered = [ordered[0], lower]
    return [dict(**_example(now, k), start_height=base.height(k)) for k in ordered[:2]]


def _order(now, anchors, peers, tape):
    # Only a unique advancing stock and a full prefix can be compared. No claim about causation.
    if not tape or len(anchors) != 1 or not peers:
        return None
    prefix = sources.SLOTS[:sources.SLOTS.index(now.snapshot.point['slot']) + 1]
    if len(prefix) < 2 or tuple(tape.slots) != prefix:
        return None
    ranks = {slot: i for i, slot in enumerate(prefix)}
    if any(k in tape.unknown or tape.first.get(k) not in ranks for k in anchors | peers):
        return None
    slot = tape.first[next(iter(anchors))]
    positions = [ranks[tape.first[k]] - ranks[slot] for k in peers]
    return dict(slot=slot, before=sum(x < 0 for x in positions), together=positions.count(0),
                after=sum(x > 0 for x in positions))


def _lanes(base, now, fresh, second, first, tape):
    # Only the same branch may complete a ladder. Return other branches for a visible counterexample.
    levels = (fresh, first) if second is None else (fresh, second, first)
    groups = defaultdict(set)
    for names in levels:
        for code in names:
            groups[now.branch[code]].add(code)
    previous = {base.branch[k] for k in base.tops}
    paths = []
    for name, ids in groups.items():
        buckets = [ids & names for names in levels]
        examples = [_example(now, min(codes)) for codes in buckets if codes]
        paths.append(dict(branch=name, old_high=name in previous, promoted=len(buckets[0]),
                          second=None if second is None else len(buckets[1]), first=len(buckets[-1]),
                          examples=examples, order=_order(now, buckets[0], buckets[-1], tape)))
    def score(row):
        return (not row['promoted'], row['second'] == 0, not row['first'],
                -row['promoted'], -(row['second'] or 0), -row['first'], row['branch'])
    paths.sort(key=score)
    return len(paths), paths[:3]


def _stock_only(start, later):
    """Follow the same symbols in the verified market pool without assigning a branch."""
    batch = [k for k in start.ordered if start.height(k) == 1]
    if not batch:
        return None
    held, pending = [], 0
    for code in batch:
        for height, day in enumerate(later, 2):
            if code not in day.snapshot.quotes:
                pending += 1
                break
            if code not in day.stocks:
                break  # A later restart cannot undo a known break.
            if day.height(code) != height:
                pending += 1
                break
        else:
            held.append(code)
    end = later[-1]
    examples = [dict(instrument_id=k, name=end.stocks[k]['name'] or k, height=end.height(k),
                     change_pct=number(end.snapshot.quotes[k].get('change_pct'))) for k in held[:3]]
    return dict(total=len(batch), held=len(held), pending=pending, examples=examples)


def _event(chain, index, tape):
    base = chain[index-1]
    past = chain[max(0, index-2):index]
    row = dict(date=_day(chain[index]), prior_date=_day(base),
               since=_day(past[0]) if len(past) == 2 else None, steps=[])
    original = base.ids
    highs = set(base.tops)
    secondary, waiting = set(), set()
    for offset, now in enumerate(chain[index:]):
        if reason := _problem(past[-1], now):
            row['steps'].append(dict(date=_day(now), reason=reason))
            if offset and (raw := _stock_only(chain[index], chain[index+1:])):
                row['stock_only'] = raw
            return row  # The next good day cannot close a gap retroactively.
        original = original & now.ids
        additions, recent, unknown = _split(past, now)
        if not offset:
            row['start_feedback'] = start_feedback(base, now)
            fresh, back, pending = additions, recent, unknown
        else:
            fresh = fresh & now.ids
            back = back & now.ids
            pending = pending & now.ids
        step = dict(date=_day(now), original=len(original), high=len(original & highs),
                    fresh=len(fresh), restart=len(back), pending=len(pending))
        if offset:
            if offset == 2:
                secondary = secondary & now.ids
                waiting = waiting & now.ids
            step.update(first=len(additions), second=None if offset == 1 else len(secondary),
                        uncertain=len(unknown) + (len(waiting) if offset == 2 else 0))
            if offset == 1:
                secondary, waiting = additions, unknown
        row['steps'].append(step)
        past = [*past, now]
    # Only the endpoint gets live links/quotes. Earlier counts never depend on later survival.
    row['originals'] = _originals(base, now, original)
    row['restarts'] = [_example(now, k) for k in sorted(back)[:2]]
    row['unresolved'] = [_example(now, k) for k in sorted(pending)[:2]]
    if offset and fresh:
        row['branches'], row['lanes'] = _lanes(
            base, now, fresh, secondary if offset == 2 else None, additions, tape)
    return row


def build(chain, tape=None):
    events = [_event(chain, i, tape) for i in range(max(1, len(chain)-3), len(chain))
              if _origin(chain[i-1])]
    if events:
        return dict(key=chain[-1].key, point=chain[-1].snapshot.point, events=events)
