"""Observations within one frozen theme. Never writes or promotes an archived role."""
from app.services import review_stocks, review_theme_order as timing, review_themes
from app.services import review_theme_renewal
from app.services.noon_analysis import number


def _advance(prev, now, code):
    """Return None for missing or changed attribution, even if the stock itself still sealed."""
    if code not in now.snapshot.quotes or now.disputed_close(code):
        return None
    if code not in now.stocks:
        return False
    if (prev.branch.get(code) != now.branch.get(code)
            or prev.branch[code] in review_themes.UNSPECIFIED
            or now.height(code) != prev.height(code) + 1):
        return None
    return True


def _support(prev, now, comparable):
    if not comparable or now.peak < 3 or len(now.ids) < 3:
        return None
    branches = {now.branch[k] for k in now.tops if k in prev.ids and _advance(prev, now, k)}
    if not branches:
        return None
    peers = [k for k in now.ordered if k not in now.tops and k in prev.ids and _advance(prev, now, k)]
    peers.sort(key=lambda k: now.branch[k] not in branches)
    return dict(total=len(peers), same_branch=sum(now.branch[k] in branches for k in peers),
                examples=[now.stock(k) for k in peers[:3]])


def _growth(left, right, code):
    values = [number(s.snapshot.quotes.get(code, {}).get('change_pct')) for s in (left, right)]
    if any(x is None or x <= -100 for x in values):
        return None
    return (1 + values[0] / 100) * (1 + values[1] / 100)


def _origin(history, now, code):
    # A recent seal in ANY theme prevents a claim of a fresh start.
    base = history[-1] if history else None
    if not base or base.partial or base.ambiguous:
        return 'unknown', {}
    if code in base.stocks:  # incompatible with yesterday being a first board
        return 'unknown', {}
    for past in reversed(history[:-1]):
        if code in past.stocks:
            return 'restart', dict(prior_date=past.snapshot.point['date'], prior_height=past.height(code))
    if base.peak < 3 or len(base.ids) < 3:
        return 'early', {}
    if len(history) < 3 or any(code not in s.snapshot.quotes for s in history):
        return 'unknown', {}
    # Use three closes to disprove novelty. Compare relative returns over a fixed two days.
    left = history[-2]
    stock = _growth(left, base, code)
    if stock is None:
        return 'unknown', {}
    highs = [k for k in base.tops if base.branch[k] == now.branch[code]]
    if not highs:
        return 'cross', {}
    changes = [_growth(left, base, k) if k in left.ids and _advance(left, base, k) else None
               for k in highs]
    if any(x is None for x in changes):
        return 'unknown', {}
    reference = min(changes)
    lead = highs[changes.index(reference)]
    pct, reference_pct = round((stock - 1) * 100, 2), round((reference - 1) * 100, 2)
    return ('lag' if pct < reference_pct else 'parallel'), dict(
        change_pct=pct, reference=base.stock(lead), reference_pct=reference_pct)


def _low(chain, comparable):
    """Freeze every first board before looking at today's response, including failures."""
    if not comparable:
        return None
    prev, now = chain[-2:]
    first = [k for k in prev.ordered if prev.height(k) == 1]
    if not first:
        return None
    counts = dict(lag=0, restart=0, cross=0, early=0, parallel=0, unknown=0)
    examples, missing = [], 0
    for code in first:
        result = _advance(prev, now, code)
        if result is None:
            missing += 1
        elif result:
            kind, proof = _origin(chain[-5:-2], now, code)
            counts[kind] += 1
            examples.append(dict(**now.stock(code), kind=kind, **proof))
    examples.sort(key=lambda row: (list(counts).index(row['kind']), row['instrument_id']))
    return dict(total=len(first), promoted=len(examples), missing=missing, counts=counts, examples=examples[:3])


def _risk(prev, quotes):
    if not prev or prev.partial or prev.peak < 3:
        return None
    codes = [k for k in prev.ordered if prev.height(k) >= 3]
    weak, unknown = [], 0
    for code in codes:
        quote = quotes.get(code, {})
        state = quote.get('state', 'unknown')
        pct = number(quote.get('change_pct'))
        if state == 'limit_down' or (state == 'normal' and pct is not None and pct <= -5):
            weak.append(dict(**prev.stock(code), state=state, change_pct=pct))
        elif state == 'unknown' or (pct is None and state != 'limit_up'):
            unknown += 1
    weak.sort(key=lambda s: (s['state'] != 'limit_down', s['change_pct'] is None, s['change_pct']))
    return dict(total=len(codes), negative=len(weak), unknown=unknown, examples=weak[:3])


def _follow(prev, now, tape, comparable):
    if not tape or not timing.eligible(prev) or len(prev.tops) != 1 or len(prev.ids) < 3:
        return None
    high = prev.tops[0]
    proof, followers = timing.compare(prev, tape, high)
    if not proof or not followers:
        return None
    # Recheck yesterday's exact cohort, including the names no longer present.
    outcomes = {k: _advance(prev, now, k) if comparable else None for k in followers}
    promoted = [k for k in followers if outcomes[k]]
    same = [k for k in promoted if prev.branch[k] == prev.branch[high]]
    return dict(date=prev.snapshot.point['date'], high=prev.stock(high),
                high_advanced=_advance(prev, now, high) if comparable else None,
                complete=len(tape.slots) == tape.expected and not proof['unknown'],
                before=proof['before'], after=len(followers), same_branch=proof['same_branch'],
                promoted=len(promoted), same_advanced=len(same),
                unknown=sum(result is None for result in outcomes.values()),
                examples=[now.stock(k) for k in promoted[:3]])


def _finding(now, order, follow, risk):
    if now.partial or now.ambiguous:
        return 'unknown'
    if now.peak < 3:
        return 'early'
    if len(now.tops) > 1:
        return 'tied'
    if len(now.ids) < 3:
        return 'narrow'
    if not order or not order['rows']:
        return 'unseen'
    row = order['rows'][0]
    if row['before']:
        return 'behind'
    if order['expected'] != len(order['slots']) or row['unknown']:
        return 'gap'
    if row['after'] < 2:
        return 'few'
    if not row['same_branch']:
        return 'cross'
    if (now.close and follow and follow['complete'] and not follow['unknown']
            and not follow['before'] and follow['after'] >= 2 and follow['same_advanced']
            and follow['high_advanced'] and follow['high']['instrument_id'] == now.tops[0]
            and risk and not risk['negative'] and not risk['unknown']):
        return 'repeated'
    return 'observed'


def _cell(session, code):
    if code in session.ids:
        return dict(height=session.height(code), branch=session.branch[code])
    if code in session.stocks:
        return None if session.partial else 'outside'
    # Keep a comparable price without turning a disputed close into a confirmed zero.
    return 0 if code in session.snapshot.quotes and not session.disputed_close(code) else None


def _tracks(chain, risk, low, support, follow):
    """Choose examples at the endpoint. Never infer an earlier theme from a later seal."""
    today = chain[-1]
    yesterday = chain[-2] if len(chain) > 1 else None
    codes = list(today.tops[:3]) if today.peak >= 3 else []
    if risk:
        codes.extend(x['instrument_id'] for x in risk['examples'])
    if yesterday and yesterday.peak >= 3:
        codes.extend(yesterday.tops[:3])
    for group in (low, support, follow):
        if group:
            codes.extend(x['instrument_id'] for x in group['examples'])
    rows = []
    for code in list(dict.fromkeys(codes))[:6]:
        member = next(s.stock(code) for s in reversed(chain) if code in s.ids)
        rows.append(dict(instrument_id=code, name=member['name'], cells=[_cell(s, code) for s in chain]))
    return rows


def build(chain, comparable, tapes, quotes):
    now = chain[-1]
    prev = chain[-2] if len(chain) > 1 else None
    order = timing.order(now, tapes.get(now.snapshot.point['date']))
    follow = _follow(prev, now, tapes.get(prev.snapshot.point['date']), comparable) if prev else None
    risk = _risk(prev, quotes)
    support = _support(prev, now, comparable)
    low = _low(chain, comparable)
    return dict(key=now.key, point=now.snapshot.point, finding=_finding(now, order, follow, risk),
                order=order, follow=follow, risk=risk, support=support, low=low,
                tracks=_tracks(chain, risk, low, support, follow))


def evidence(conn, chains, selected, now):
    """Read a single tape per date across all themes. Never fan out per stock."""
    tapes, names = {}, {}
    for chain in chains:
        for base in chain[-4:-1]:
            names.update({k: base.stocks[k]['name'] for k in base.ids})
        for i, session in enumerate(reversed(chain[-2:])):
            day = session.snapshot.point['date']
            if i:
                if len(session.tops) != 1 or len(session.ids) < 3:
                    continue
            if day not in tapes and (timing.eligible(session) or (not i and review_theme_renewal.needs_order(chain))):
                tapes[day] = timing.read(conn, session.snapshot, now)
    quotes = {}
    if names:
        try:
            # Risk and payoff aggregates use the original pool evidence, not display-only labels.
            quotes = (review_stocks._pool_feedback(names, selected) if chains[0][-1].close
                      else review_stocks._slot_feedback(names, *selected))
        except review_themes.PROOF:
            pass
    return tapes, quotes
