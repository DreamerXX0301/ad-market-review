"""Price feedback on frozen cohorts. No inference about tradeability, leadership or the next session."""
from statistics import median

from app.services import intraday_mainline as archive, intraday_mainline_sources as sources
from app.services import review_theme_order as timing
from app.services.noon_analysis import number


def _date(session):
    return session.snapshot.point['date']


def _price(session, code):
    # Snapshot excludes quote conflicts and suspensions. An unavailable reference close stays unknown.
    pct = number(session.snapshot.quotes.get(code, {}).get('change_pct'))
    return round(pct, 10) if pct is not None else None


def start_feedback(base, start):
    """Keep prices tied to the day of the new cohort, including originals that stopped sealing."""
    prices = {k: _price(start, k) for k in base.ids}

    def declines(codes):
        known = [prices[k] for k in codes if prices[k] is not None]
        return dict(valid=len(known), down=sum(v < 0 for v in known), deep=sum(v <= -5 for v in known))

    return dict(all=declines(base.ids), high=declines(base.tops),
                single_pct=prices[base.tops[0]] if len(base.tops) == 1 else None)


def _usable(session):
    return not session.partial and not session.ambiguous


def _qualified(session):
    return _usable(session) and len(session.ids) >= 3 and session.peak >= 3


def _unique(session):
    return _qualified(session) and len(session.tops) == 1


def earlier_order(conn, chains, now):
    """At most one additional tape for a two-session lag. Skip reading payloads on a known gap."""
    if not chains or len(chains[0]) < 3 or not any(_unique(c[-3]) for c in chains):
        return None
    base = chains[0][-3]
    slots = conn.execute('''SELECT slot FROM intraday_mainline_frame
        WHERE version=? AND trade_date=? ORDER BY ordinal LIMIT ?''',
                         (archive.VERSION, _date(base), len(sources.SLOTS) + 1))
    if tuple(row[0] for row in slots) != sources.SLOTS:
        return None
    return timing.read(conn, base.snapshot, now)


def _later(base, tape):
    if not _unique(base) or not tape or tuple(tape.slots) != sources.SLOTS:
        return None
    proof, ids = timing.compare(base, tape, base.tops[0])
    return set(ids) if proof and not proof['unknown'] else None


def _quote(base, now, code, quotes):
    entry = quotes.get(code, {}) if code in now.snapshot.quotes else {}
    if entry.get('state') == 'normal' and code in now.snapshot.feedback_conflicts:
        return dict(**base.stock(code), quote=dict(state='unknown', change_pct=_price(now, code),
                    board_count=None, reason=now.snapshot.feedback_conflicts[code]))
    return dict(**base.stock(code), quote=dict(state=entry.get('state', 'unknown'),
                change_pct=_price(now, code), board_count=entry.get('board_count')))


def _score(base, now, codes, quotes, *, examples=False):
    prices = {k: _price(now, k) for k in codes}
    valid = {k: v for k, v in prices.items() if v is not None}
    states = [quotes.get(k, {}).get('state', 'unknown') if k in now.snapshot.quotes else 'unknown'
              for k in codes]
    row = dict(total=len(codes), valid=len(valid), up=sum(v > 0 for v in valid.values()),
               down=sum(v < 0 for v in valid.values()), deep=sum(v <= -5 for v in valid.values()),
               failed=sum(v < 0 and k not in now.stocks for k, v in valid.items()),
               median_pct=median(valid.values()) if valid else None,
               resealed=len(codes & now.stocks.keys()), limit_down=states.count('limit_down'),
               board_unknown=states.count('unknown'))
    if examples:
        # Show a small tier in full. For a larger tier keep both extremes and another severe case.
        ordered = sorted(valid, key=lambda k: (valid[k], k))
        shown = ordered
        if len(ordered) > 3:
            extra = next((k for k in ordered[1:-1] if quotes.get(k, {}).get('state') == 'limit_down'), None)
            shown = [ordered[0], extra or ordered[1], ordered[-1]]
        row['examples'] = [_quote(base, now, k, quotes) for k in shown]
    return row


def _tier(base, now, codes, quotes, levels):
    if not codes:
        return None
    row = _score(base, now, codes, quotes, examples=True)
    # Require all quotes for the external reference. The theme itself can still show partial coverage.
    peers = [k for k, stock in base.stocks.items() if k not in base.ids and stock['height'] in levels]
    prices = [v for k in peers if (v := _price(now, k)) is not None]
    reference = median(prices) if len(prices) == len(peers) >= 5 else None
    row['outside'] = dict(total=len(peers), valid=len(prices), median_pct=reference)
    return row


def _current(base, now, comparable, tape, quotes):
    if not _usable(base) or not base.ids:
        return None
    high = set(base.tops) if base.peak >= 2 else set()
    first = {k for k in base.ids if base.height(k) == 1}
    mid = base.ids - high - first
    after = _later(base, tape)
    advanced = None
    if (_qualified(base) and comparable and high <= now.snapshot.quotes.keys()
            and all(now.height(k) == 1 for k in now.ids - base.ids)):
        advanced = len(high & now.ids)
    return dict(all=_score(base, now, base.ids, quotes), advanced=advanced,
                high=_tier(base, now, high, quotes, {base.peak}),
                middle=_tier(base, now, mid, quotes, range(2, base.peak)),
                first=_tier(base, now, first, quotes, {1}),
                later=_score(base, now, after, quotes) if after is not None else None)


def _path(base, before, now, leaders, peers, quotes):
    if not peers:
        return None
    # Both legs refer to the same symbols. Do not count consecutive losses as a delayed first drop.
    head = {k: v for k in leaders if (v := _price(before, k)) is not None}
    weak = sorted((k for k in head if head[k] <= -5), key=lambda k: (head[k], k))
    source = dict(**base.stock(weak[0]), previous_pct=head[weak[0]]) if weak else None
    pairs = {k: (a, b) for k in peers if (a := _price(before, k)) is not None
             and (b := _price(now, k)) is not None}
    ordered = sorted(pairs, key=lambda k: (pairs[k][0] < 0, pairs[k][1], k))
    examples = [dict(**_quote(base, now, k, quotes), previous_pct=pairs[k][0])
                for k in ordered if pairs[k][1] < 0][:2]
    return dict(leaders=len(leaders), leader_valid=len(head), weak=len(weak), source=source,
                total=len(peers), valid=len(pairs), held=sum(a >= 0 for a, b in pairs.values()),
                turned=sum(a >= 0 > b for a, b in pairs.values()),
                deep=sum(a >= 0 and b <= -5 for a, b in pairs.values()),
                repeated=sum(a < 0 and b < 0 for a, b in pairs.values()), examples=examples)


def _lost_middle(base, prev, now, quotes):
    # The very stocks that failed yesterday are absent from yesterday's sealed list.
    middle = {k for k in base.ids if 1 < base.height(k) < base.peak}
    if len(middle) < 2 or any(_price(prev, k) is None for k in middle):
        return None
    failed = {k for k in middle if k not in prev.stocks and _price(prev, k) < 0}
    if len(failed) < 2 or len(failed) * 2 < len(middle):
        return None
    row = _score(base, now, failed, quotes, examples=True)
    for stock in row['examples']:
        stock['previous_pct'] = _price(prev, stock['instrument_id'])
    return dict(original=len(middle), **row)


def _carry(base, before, prev, now, quotes):
    """Select by the first three closes alone. The fourth price can be up, down or missing."""
    if not _qualified(base):
        return None
    first = {k for k in base.ids if base.height(k) == 1}
    origin = _path(base, before, prev, base.ids - first, first, {})
    if (not origin or not origin['weak'] or not origin['deep'] or origin['valid'] < origin['total']
            or origin['leader_valid'] < origin['leaders']):
        return None
    cohort = {k for k in first if _price(before, k) >= 0 and _price(prev, k) <= -5}
    row = _score(base, now, cohort, quotes, examples=True)
    for stock in row['examples']:
        code = stock['instrument_id']
        stock.update(start_pct=_price(before, code), previous_pct=_price(prev, code))
    return dict(date=_date(base), source=origin['source'], held=origin['held'], **row)


def build(chain, comparable, tapes, quotes, earlier=None):
    if len(chain) < 2:
        return None
    prev, now = chain[-2:]
    current = _current(prev, now, comparable, tapes.get(_date(prev)), quotes)
    lag = None
    if len(chain) >= 3 and _qualified(chain[-3]):
        base = chain[-3]
        first = {k for k in base.ids if base.height(k) == 1}
        later = _later(base, earlier)
        middle = _lost_middle(base, prev, now, quotes)
        if first or later or middle:
            lag = dict(date=_date(base), middle=middle,
                       first=_path(base, prev, now, base.ids - first, first, quotes),
                       later=_path(base, prev, now, set(base.tops), later, quotes),
                       later_total=len(later) if later is not None else None)
    carry = _carry(*chain[-4:], quotes) if len(chain) >= 4 else None
    if current is None and lag is None and carry is None:
        return None
    return dict(key=now.key, point=now.snapshot.point, prior_date=_date(prev), current=current, lag=lag,
                carry=carry)
