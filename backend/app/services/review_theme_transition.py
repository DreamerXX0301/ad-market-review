"""Freeze a divergence or a pair before looking at either of the next two closes."""
from app.services import review_theme_map, review_themes
from app.services.noon_analysis import number
from app.services.review_theme_session import Session, issue


def _date(s):
    return s.snapshot.point['date']


def _qualified(session, excluded=frozenset()):
    ids = session.ids - excluded
    return len(ids) >= 3 and any(session.height(k) >= 3 for k in ids)


def _problem(before, at, tracked):
    if gap := issue(before, at):
        return gap[0]
    # The history chart can still show the seal count without these quotes.
    if (not tracked <= before.snapshot.quotes.keys() or not tracked <= at.snapshot.quotes.keys()
            or not at.ids <= at.snapshot.quotes.keys()):
        return '报价待核'
    if any(at.height(k) != 1 for k in at.ids - before.ids):
        return '板高待核'
    return None


def _event(before, at):
    if before.partial or before.ambiguous or not _qualified(before):
        return None
    highs = set(before.tops)
    row = dict(date=_date(at), checks=[], prior=None)
    if reason := _problem(before, at, highs):
        return dict(**row, kind='unknown', held=None, reason=reason)
    kept = len(highs & at.ids)
    if kept == len(highs):
        if len(at.ids) >= len(before.ids):
            return None
        kind = 'hold'
    elif kept:
        kind = 'split'
    elif at.peak < 3:
        kind = 'gap'
    else:
        # A divided lead, a lower tier skipping a rung or a new label is not a takeover.
        kind = 'change'
        if len(highs) == len(at.tops) == 1:
            code = at.tops[0]
            second = max((before.height(k) for k in before.ids - highs), default=0)
            if code in before.ids and before.height(code) == second:
                kind = 'within' if at.branch[code] == before.branch[before.tops[0]] else 'across'
                row['prior'] = before.stock(code)
    return dict(**row, kind=kind, held=kept)


def _follow(at, later):
    # Never pick today's winners to stand in for the original cohort.
    peaks = set(at.tops) if at.peak >= 3 else set()
    alive, prev, problem = at.ids, at, None
    for now in later:
        if not now.close:
            yield dict(date=_date(now), state='pending')
            break
        # A confirmed break cannot be undone by a later restart or relabel.
        if alive:
            problem = problem or _problem(prev, now, alive)
        if problem:
            yield dict(date=_date(now), state='unknown', reason=problem)
            continue
        alive = alive & now.ids
        high, peers = alive & peaks, alive - peaks
        branches = {now.branch[k] for k in high}
        same = {k for k in peers if now.branch[k] in branches}
        # Show one survivor per cohort, preferring a same-branch peer.
        examples = [now.stock(next(k for k in now.ordered if k in codes)) for codes in (high, same or peers) if codes]
        yield dict(date=_date(now), state='verified', high=len(high), peers=len(peers),
                   same=len(same) if high else None, examples=examples)
        prev = now


def _recovery(before, at, later):
    """A broken high can seal again, but never rejoin the D advance count."""
    broken = set(before.tops) - at.ids
    current = later[-1]
    if not broken or not current.close:
        return None
    first, second, outside, missing = 0, 0, 0, 0
    examples = []
    for code in sorted(broken):
        if any(code not in s.snapshot.quotes for s in later):
            missing += 1
            continue
        if code not in current.stocks:
            continue
        consecutive = len(later) == 2 and code in later[0].stocks
        chain = later if consecutive else [current]
        if any(s.height(code) != i for i, s in enumerate(chain, 1)):
            missing += 1
        elif any((s.partial and code not in s.ids) or s.branch.get(code) in review_themes.UNSPECIFIED
                 for s in chain):
            missing += 1
        elif any(s.branch.get(code) != before.branch[code] for s in chain):
            outside += 1
        else:
            first += not consecutive
            second += consecutive
            pct = number(at.snapshot.quotes[code].get('change_pct'))
            examples.append(dict(**current.stock(code), break_pct=round(pct, 2) if pct is not None else None))
    examples.sort(key=lambda r: (-r['height'], r['instrument_id']))
    return dict(total=len(broken), first=first, second=second, outside=outside, missing=missing,
                examples=examples[:3])


def _price(session, code, prior=None):
    """Use the archived raw price. A changed reference close breaks the entire path."""
    q = session.snapshot.quotes.get(code, {})
    price = number(q.get('latest_price'), positive=True)
    if (price is None or q.get('instrument_id') != code or q.get('currency') != 'CNY'
            or q.get('price_basis') != 'none' or q.get('date', _date(session)) != _date(session)
            or (session.close and q.get('close', price) != price)):
        return None
    if prior is not None:
        pct = number(q.get('change_pct'))
        if (number(q.get('prev_close'), positive=True) != prior or pct is None
                or abs((price / prior - 1) * 100 - pct) > 0.0001):
            return None
    return price


def _repair(event, before, at, later):
    # Keep two distinct cohorts. B's surviving seals belong to _follow, A's losers to this audit.
    base = {k: x for k in before.ids if (x := _price(before, k)) is not None}
    prices = {k: x for k, ref in base.items() if (x := _price(at, k, ref)) is not None}
    if not base:
        return
    down = {k: x for k, x in prices.items() if x < base[k]}
    tops = set(before.tops)
    origin = event['drawdown'] = dict(base_date=_date(before), valid=len(prices), down=len(down),
                                      high_valid=len(tops & prices.keys()), high_down=len(tops & down.keys()))
    # Freeze the whole list at the break. Never choose winners from a later date or show a partial roster.
    if len(down) <= 64:
        ordered = sorted(down, key=lambda k: (-before.height(k), down[k] / base[k], k))
        origin['members'] = [dict(**before.stock(k), base_price=base[k], price=down[k]) for k in ordered]
    prev, last, recovered = at, down, None
    for check, now in zip(event['checks'], later, strict=True):
        # A complete price path remains informative when the theme's attribution is missing.
        values = {k: x for k, ref in last.items() if (x := _price(now, k, ref)) is not None}
        back = {k for k, x in values.items() if x >= base[k]}
        other = None
        if not _problem(prev, now, prev.ids):
            other = len((prev.ids & now.ids).difference(now.tops))
        check['repair'] = dict(
            valid=len(values), back=len(back), up_below=sum(last[k] < x < base[k] for k, x in values.items()),
            held=len(recovered & back) if recovered is not None else None,
            lost=len((recovered & values.keys()) - back) if recovered is not None else None,
            other=other)
        if 'members' in origin:
            check['repair']['prices'] = {k: values.get(k) for k in ordered}
        prev, last, recovered = now, values, back


def transition(chain):
    events = []
    for i in range(len(chain)-1, max(0, len(chain)-4), -1):
        event = _event(chain[i-1], chain[i])
        if event:
            if event['kind'] != 'unknown':
                event['checks'] = list(_follow(chain[i], chain[i+1:]))
                _repair(event, chain[i-1], chain[i], chain[i+1:])
                for j, check in enumerate(event['checks'], i+1):
                    if recovery := _recovery(chain[i-1], chain[i], chain[i+1:j+1]):
                        check['recovery'] = recovery
            events.append(event)
    if events:
        return dict(key=chain[-1].key, point=chain[-1].snapshot.point, events=events)


def _slice(session, excluded):
    ids = session.ids - excluded
    return dict(sealed=len(ids), highest=max(map(session.height, ids), default=0))


def _rising(before, at, excluded):
    if (_qualified(before, excluded) or not _qualified(at, excluded)
            or len(at.ids - excluded) <= len(before.ids - excluded)):
        return False
    peak = max(at.height(k) for k in at.ids - excluded)
    return any(at.height(k) == peak for k in (at.ids & before.ids) - excluded)


def _pairs(left, right):
    falling, rising = [], []
    # Only groups with enough seals on at least one side can enter the comparison.
    keys = {k for s in (left, right) for k, g in s.groups.items() if len(g.codes) >= 3}
    for key in sorted(keys):
        a, b = Session(left, key), Session(right, key)
        if _problem(a, b, a.ids):
            continue
        if _qualified(a) and len(b.ids) < len(a.ids):
            falling.append((a, b))
        elif _rising(a, b, set()):
            rising.append((a, b))
    for old, now in falling:
        for before, new in rising:
            shared = (old.ids | now.ids) & (before.ids | new.ids)
            if (not _qualified(old, shared) or len(now.ids - shared) >= len(old.ids - shared)
                    or not _rising(before, new, shared)):
                continue
            # Selection and ordering use D-1 and D only, never presentation order or future survival.
            rank = (_qualified(now, shared), -len(old.ids - shared), -_slice(old, shared)['highest'],
                    -len(new.ids - shared), -_slice(new, shared)['highest'], old.key, new.key)
            yield rank, (old, now, before, new, shared)


def _side(before, at, excluded):
    group = at.snapshot.groups.get(at.key) or before.snapshot.groups[before.key]
    return dict(key=at.key, name=group.name, before=_slice(before, excluded), at=_slice(at, excluded))


def _result(old_ok, new_ok, first, earlier, supported, other):
    if old_ok:
        return 'both' if new_ok else 'old'
    if not new_ok:
        return 'neither'
    if first and first['result'] == 'new' and first['peers'] and other and supported and earlier is not None:
        return 'return' if earlier else 'shift'
    return 'new'


def _supported(session, shared):
    ids = session.ids - shared
    if session.key == review_theme_map.CONSUMER:
        if not session.snapshot.scope or not review_themes._consumer_check(session.snapshot, ids)[1]:
            return False
    named_st = {k for k in ids if (session.stocks[k]['name'] or '').upper().startswith(('ST', '*ST'))}
    return _qualified(session, shared | named_st)


def _check_pair(pair, later, earlier):
    old, a, before, b, shared = pair
    seen_old, seen_new = old.ids | a.ids, before.ids | b.ids
    alive = b.ids - shared
    peak = max(map(b.height, alive))
    highs = {k for k in alive if b.height(k) == peak}
    first, problem = None, None
    supported = _supported(b, shared)
    for s in later:
        date = s.point['date']
        if s.point['slot'] != 'close':
            yield dict(date=date, state='pending')
            break
        x, y = Session(s, a.key), Session(s, b.key)
        problem = problem or _problem(a, x, a.ids) or _problem(b, y, b.ids)
        if problem:
            yield dict(date=date, state='unknown', reason=problem)
            continue
        # A later overlap removes a name going forward, never revises the frozen event.
        seen_old, seen_new = seen_old | x.ids, seen_new | y.ids
        shared = seen_old & seen_new
        alive = (alive & y.ids) - shared
        supported = supported and _supported(y, shared)
        # On D+2 a D+1 first board may support the group, but cannot join the D cohort.
        other = len((b.ids & y.ids) - shared - highs)
        result = _result(_qualified(x, shared), _qualified(y, shared) and alive, first, earlier, supported, other)
        check = dict(date=date, state='verified', result=result, old=_slice(x, shared),
                     rising=_slice(y, shared), excluded=len(shared), kept=len(alive), peers=len(alive-highs),
                     other=other, supported=supported)
        yield check
        first, a, b = check, x, y


def comparison(snapshots):
    """Read all complete groups, even if an earlier pair has fallen out of the visible six."""
    events = []
    for i in range(len(snapshots)-1, max(0, len(snapshots)-4), -1):
        selected = min(_pairs(snapshots[i-1], snapshots[i]), key=lambda candidate: candidate[0], default=None)
        if not selected:
            continue
        _, pair = selected
        old, now, before, new, shared = pair
        earlier = None
        if i >= 2:
            prior = Session(snapshots[i-2], new.key)
            if not prior.partial and not prior.ambiguous:
                earlier = _qualified(prior)
        events.append(dict(date=_date(now), old=_side(old, now, shared), rising=_side(before, new, shared),
                           excluded=len(shared), earlier=earlier,
                           checks=list(_check_pair(pair, snapshots[i+1:], earlier))))
    if events:
        return dict(point=snapshots[-1].point, events=events)
