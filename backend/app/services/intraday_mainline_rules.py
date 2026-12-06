"""Versioned market-relative evidence and lifecycle. No storage or provider access."""
from collections import defaultdict
from statistics import median

from app.core import digest
from app.services.market_outlook import NORMALIZED_NON_DIRECTION_LABELS

VERSION = 'intraday-mainline-v2'
MIN_MARKET_QUOTES = 1000
MIN_COVERAGE = .8
IDLE_SESSIONS = 5
MAX_SESSIONS = 10
STRENGTH = 1.5


def quote_comparison(quotes, prior_close, same_slot):
    """All amounts are CNY cumulative turnover at the requested slot."""
    changes = {code: quote['change_pct'] for code, quote in quotes.items()
               if code in prior_close and abs(quote['prev_close'] - prior_close[code]) < .005
               and (quote.get('amount') or 0) > 0}
    market = median(changes.values()) if changes else None
    ratios = {code: quotes[code]['amount'] / same_slot[code]
              for code in changes.keys() & same_slot.keys()
              if same_slot[code] and quotes[code].get('amount') and same_slot[code] > 0}
    pace = median(ratios.values()) if ratios else None
    return changes, market, ratios, pace


def _overlap(scans):
    higher = defaultdict(list)
    for current in sorted(scans, key=lambda row: (-row['score'], row['key'])):
        support = current['support']
        if not support:
            continue
        shared = defaultdict(set)
        for code in support:
            for key in higher[code]:
                shared[key].add(code)
        duplicate, common = min(shared.items(), key=lambda pair: (-len(pair[1]), pair[0]),
                                default=(None, set()))
        # Only the strongest substantially overlapping direction claims that
        # shared evidence. The original memberships and both scores stay visible.
        if len(common) >= 2 and len(common) / len(support) >= .60:
            current['overlap_with'] = duplicate
            current['independent'] = sorted(set(support) - common)
        if len(current['independent']) >= 2:
            for code in current['independent']:
                higher[code].append(current['key'])


def scan_topics(topics, quotes, prior_close, same_slot, sealed, *, min_market=MIN_MARKET_QUOTES, declared=None):
    returns, market, ratios, pace = quote_comparison(quotes, prior_close, same_slot)
    market_ok = len(returns) >= min_market and len(returns) / max(1, declared or len(quotes)) >= MIN_COVERAGE
    amount_ok = market_ok and len(ratios) / len(returns) >= MIN_COVERAGE and bool(pace)
    market_breadth = sum(change > 0 for change in returns.values()) / len(returns) if market_ok else None
    market_strong = sum(r >= max(STRENGTH, market + STRENGTH) for r in returns.values()) / len(returns) if market_ok else None
    metrics = {'quote_count': len(quotes), 'comparable_count': len(returns), 'same_slot_count': len(ratios),
               'market_median_pct': market, 'market_up_share': market_breadth, 'same_slot_market_ratio': pace,
               'market_ok': market_ok, 'amount_ok': amount_ok}
    scans = []
    for topic in topics.values():
        if (topic['kind'] == 'concept'
                and topic['name'].strip().casefold() in NORMALIZED_NON_DIRECTION_LABELS):
            continue
        valid = returns.keys() & topic['symbols']
        count = len(valid)
        size = len(topic['symbols'])
        comparable = market_ok and topic['complete'] and count >= 2 and count / size >= MIN_COVERAGE
        if not comparable:
            scans.append({'key': topic['key'], 'score': 0, 'coverage': [count, size], 'valid': False,
                          'support': [], 'independent': [], 'reason': '归属或严格可比报价覆盖不足'})
            continue
        relative = {code: returns[code] - market for code in valid}
        rising = {code for code in valid if returns[code] >= max(STRENGTH, market + STRENGTH)}
        support = sorted(code for code in rising if code in ratios and ratios[code] >= pace * 1.15) if amount_ok else []
        breadth = len(rising) / count - market_strong
        up_excess = sum(returns[code] > 0 for code in valid) / count - market_breadth
        median_excess = median(relative.values())
        score = (min(len(support), 15) * .14 + max(0, breadth) * 5
                 + max(0, up_excess) * 1.5 + max(0, median_excess) * .45)
        scans.append({
            'key': topic['key'], 'valid': True, 'coverage': [count, size],
            'support': support, 'independent': support, 'overlap_with': None,
            'rising': len(rising), 'breadth_excess': round(breadth, 5),
            'up_excess': round(up_excess, 5), 'median_excess': round(median_excess, 5),
            'sealed_count': 0, 'score': round(score, 5),
            'relative': relative,
        })
    _overlap(scans)
    for row in scans:
        row['sealed_count'] = len(set(row['independent']) & sealed)
        row['strong'] = (len(row['independent']) >= 2 and row.get('breadth_excess', 0) >= .025
                         and (row.get('median_excess', 0) >= .10 or row.get('breadth_excess', 0) >= .09))
    return scans, metrics, returns, ratios


def signal(frame, scan):
    return {key: scan[key] for key in ('coverage', 'rising', 'breadth_excess', 'up_excess',
            'median_excess', 'support', 'independent', 'sealed_count', 'overlap_with', 'score')} | {'at': frame['point']}


def _event(events, kind, frame, **evidence):
    events.append({'type': kind, 'at': frame['point'], **evidence})


def _distance(days, left, right):
    if left not in days or right not in days:
        return None
    return days.index(right) - days.index(left)


def _improvement(current, earlier, *, breadth=.025):
    return (current['rising'] >= earlier['rising'] + 2
            and current['breadth_excess'] >= earlier['breadth_excess'] + breadth
            and current['median_excess'] >= earlier['median_excess'] - .25)


def _repeated(current, earlier):
    current_ids, old_ids = set(current['independent']), set(earlier['independent'])
    return len(current_ids | old_ids) >= 2 and (bool(current_ids & old_ids) or len(current_ids) >= 3)


def _assign_roles(state, scan, frame, earlier_signal, prior_quotes, events):
    """Store every independently evidenced participant and its first role proofs."""
    current = state['signal']
    quotes, ratios = frame['quotes'], frame['ratios']
    old = set(earlier_signal['independent']) if earlier_signal else set()
    members = state['members']
    supported = set(scan['support'])
    eligible = sorted(current['independent'], key=lambda code: (-scan['relative'][code], code))
    for code in sorted(supported):
        item = members.get(code)
        if item is None:
            item = members[code] = {
                'instrument_id': code, 'name': frame['names'].get(code, code),
                'first_at': frame['point'], 'last_at': frame['point'], 'role': 'follower', 'proofs': [],
            }
        item.update(last_at=frame['point'], change_pct=quotes[code]['change_pct'],
                    amount=quotes[code]['amount'], same_slot_ratio=round(ratios[code], 3),
                    independent=code in current['independent'])
        if code not in eligible:
            continue
        role, proof = None, {}
        if not earlier_signal and state['phase'] == 'found' and code in eligible[:2]:
            role = 'early'
        if code in old and code in eligible[:2] and item['role'] in ('early', 'follower'):
            role = 'leader'
        before = item.get('before_start')
        previous = prior_quotes.get(code)
        if (earlier_signal and code not in old and item['first_at'] == frame['point']
                and previous and previous['excess'] <= .5 and previous['group_excess'] >= .5):
            before = item['before_start'] = previous
        if (before and code in old and item['first_at'] != state['started_at']
                and item['role'] in ('follower', 'leader')):
            role, proof = 'late', {'before_start': before, 'first_at': item['first_at']}
        if role and role != item['role']:
            item['role'] = role
            item['proofs'].append({'role': role, 'at': frame['point'], 'same_slot_ratio': item['same_slot_ratio'], **proof})
            if role == 'late':
                _event(events, 'late_join', frame, instrument_id=code, **proof)
    if earlier_signal and len(eligible) >= 3:
        top = max(eligible, key=lambda code: (quotes[code]['amount'], code))
        typical = median(quotes[code]['amount'] for code in eligible)
        item = members[top]
        if top in old and item['role'] == 'follower' and quotes[top]['amount'] >= typical * 2:
            item['role'] = 'capacity'
            item['proofs'].append({'role': 'capacity', 'at': frame['point'], 'amount': item['amount'],
                                   'participant_median_amount': typical})
    core = state.setdefault('core', [])
    sustained = [code for code in eligible if code in old and members[code]['role'] in ('leader', 'capacity', 'late')]
    if not core:
        core.extend((sustained or [code for code in eligible[:2] if members[code]['role'] == 'early'])[:2])
    if earlier_signal:
        replacement = next((code for code in sustained if code not in core), None)
        lost = next((code for code in core if code not in support_set(current)
                     and (code not in old or members[code].get('under_review'))), None)
        if lost and replacement and state.get('last_core_change_day') != frame['point']['date']:
            core[core.index(lost)] = replacement
            state['last_core_change_day'] = frame['point']['date']
            _event(events, 'core_change', frame, previous=lost, instrument_id=replacement)


def support_set(signal):
    return set(signal['independent'])


def _new_round(previous, frame, scan, events, *, second=False):
    at = frame['point']
    key = digest([VERSION, scan['key'], at['date'], at['slot'], at['snapshot_id']])[:24]
    state = {'round_id': key, 'previous_round_id': previous['round_id'] if previous else None,
             'second_wave': second, 'phase': 'tracking' if second else 'found', 'status': 'open',
             'started_at': at, 'first_candidate': previous.get('repair_at', at) if second else at,
             'confirmed_at': at if second else None, 'diffused_at': None, 'accelerated_at': None,
             'last_evidence': at, 'exit_at': None, 'exit_reason': None, 'members': {},
             'weak_close': None, 'review': False, 'signal': signal(frame, scan), 'reason': None}
    _event(events, 'second_wave' if second else 'found', frame, prior_round=state['previous_round_id'],
           first_candidate=state['first_candidate'], evidence=state['signal'])
    return state


def _apply_risk(state, scan, frame, quote_before, events):
    current = state['signal']
    active = state.get('core', [])
    risks = {}
    for code in active:
        quote = frame['quotes'].get(code)
        if quote is None or code not in scan.get('relative', {}):
            continue
        before = quote_before.get(code)
        ma10 = frame.get('ma10', {}).get(code)
        price_risk = (before and before['change_pct'] - quote['change_pct'] >= 3
                      and scan['relative'][code] <= .5)
        close_risk = (frame['point']['slot'] == 'close' and quote['change_pct'] <= -3
                      and scan['relative'][code] <= -2)
        opened = (before and before['sealed'] and code in frame['broken']
                  and quote['change_pct'] < before['change_pct'] and frame['pace']
                  and frame['ratios'].get(code, 0) >= frame['pace'] * 1.15)
        if frame['point']['slot'] == 'close' and ma10 and ma10['price'] < ma10['ma10'] and ma10['previous_price'] >= ma10['previous_ma10']:
            risks[code] = {'reason': 'ma10_break', **ma10}
        elif opened or price_risk or close_risk:
            risks[code] = {'reason': 'open_and_weak' if opened else 'price_weak', 'prior': before,
                           'change_pct': quote['change_pct'], 'market_excess_pct': scan['relative'][code],
                           'same_slot_ratio': frame['ratios'].get(code)}
    for code, item in risks.items():
        member = state['members'][code]
        if member.get('risk_date') != frame['point']['date'] or item['reason'] == 'ma10_break':
            _event(events, 'leader_risk', frame, instrument_id=code, evidence=item)
            member['risk_date'] = frame['point']['date']
        member['under_review'] = item['reason']
        state['last_core_risk'] = frame['point']
    for code in support_set(current) - risks.keys():
        if code in state['members']:
            state['members'][code].pop('under_review', None)


def advance(previous, scan, frame, *, prior_signal=None, prior_quotes=None, prior_close_signal=None):
    events = []
    strong = scan.get('strong') and frame['point']['slot'] != 'close'
    at, day = frame['point'], frame['point']['date']
    calendar = frame['calendar']
    prior_quotes = prior_quotes or {}
    if previous is None:
        if not strong:
            return None, events
        state = _new_round(None, frame, scan, events)
    else:
        # JSON-compatible copy separates this step from the historical ledger.
        from copy import deepcopy
        state = deepcopy(previous)
        if state['status'] != 'open':
            if not strong:
                state.pop('repair_at', None)
                return state, events
            if state['phase'] == 'retreat':
                saved = state.get('repair_at')
                repaired = (saved and prior_signal and saved == prior_signal['at']
                            and _repeated(scan, prior_signal)
                            and (len(support_set(scan) - support_set(prior_signal)) >= 1
                                 or len(support_set(scan) & support_set(prior_signal)) >= 2)
                            and scan['breadth_excess'] >= max(.055, prior_signal['breadth_excess'] - .015)
                            and scan['median_excess'] >= .3
                            and len(support_set(scan) - set(state.get('retreat_support', ()))) >= 2)
                if not repaired:
                    state['repair_at'] = at
                    if not saved:
                        _event(events, 'repair_watch', frame, evidence=signal(frame, scan))
                    return state, events
                state = _new_round(previous, frame, scan, events, second=True)
            elif state['exit_at']['date'] < day:
                state = _new_round(previous, frame, scan, events)
            else:
                return state, events

    elapsed = _distance(calendar, state['started_at']['date'], day)
    inactive = _distance(calendar, state['last_evidence']['date'], day)
    if scan.get('valid'):
        state['signal'] = signal(frame, scan)
    state['reason'] = (scan.get('reason') if not scan.get('valid') else
                       '同档成交额基准覆盖不足' if not frame['amount_ok'] else
                       '共享响应较多，独立支撑不足' if scan.get('overlap_with') and not strong else None)
    if elapsed is None:
        state['reason'] = '连续市场交易日的回执待核'
    if not scan.get('valid') and at['slot'] == 'close':
        state['weak_close'] = None

    if scan.get('valid'):
        _apply_risk(state, scan, frame, prior_quotes, events)
        if strong:
            _assign_roles(state, scan, frame, prior_signal, prior_quotes, events)
            state['last_strong_support'] = scan['independent']
        weak = (frame['amount_ok'] and scan['up_excess'] <= -.09 and scan['median_excess'] <= -.4
                and len(scan['independent']) < 2)
        risk = state.get('last_core_risk', {})
        fresh_risk = _distance(calendar, risk.get('date'), day) in (0, 1)
        if weak and state['confirmed_at'] and not state['review']:
            state['review'] = True
            _event(events, 'divergence', frame, evidence=state['signal'])
        if at['slot'] == 'close':
            prior_weak = state['weak_close']
            state['weak_close'] = day if weak else None
            if (weak and prior_weak and _distance(calendar, prior_weak, day) == 1 and fresh_risk
                    and state['confirmed_at']):
                state.update(phase='retreat', status='exited', exit_at=at, exit_reason='two_weak_closes',
                             retreat_support=scan['independent'])
                _event(events, 'retreat', frame, first_weak_close=prior_weak, core_risk=risk, evidence=state['signal'])
                return state, events

    # The tenth session is the last usable session. A new response on its
    # close cannot extend a round, and missing observations never imply retreat.
    expiry = ('max_sessions' if elapsed is not None and
              (elapsed >= MAX_SESSIONS or elapsed == MAX_SESSIONS - 1 and at['slot'] == 'close')
              else 'idle_sessions' if inactive is not None and
              (inactive > IDLE_SESSIONS or inactive == IDLE_SESSIONS and at['slot'] == 'close') else None)
    if expiry:
        state.update(status='expired', exit_at=at, exit_reason=expiry)
        _event(events, 'expired', frame, reason=expiry, elapsed=elapsed, idle=inactive)
        return state, events

    if not strong:
        return state, events
    current = state['signal']
    pair = prior_signal and _repeated(current, prior_signal)
    cross_day = (prior_close_signal and _repeated(current, prior_close_signal)
                 and prior_close_signal['breadth_excess'] >= .045
                 and prior_close_signal['median_excess'] >= .15)
    if pair or cross_day:
        old = prior_signal if pair else prior_close_signal
        novel = support_set(current) - support_set(old)
        pending = state.get('growth_pending')
        if state['phase'] == 'found':
            state.update(phase='tracking', confirmed_at=at)
            _event(events, 'confirmed', frame, earlier=old['at'], evidence=current)
        if state['review'] and pair and not any(event['type'] == 'divergence' for event in events):
            state['review'] = False
            _event(events, 'same_wave_repair', frame, earlier=old['at'], evidence=current)
        if state['phase'] == 'tracking':
            if (pair and pending and pending['seen_at'] == old['at']
                    and _improvement(current, pending['baseline'])
                    and len(support_set(current) - support_set(pending['baseline'])) >= 2):
                state.update(phase='diffusion', diffused_at=at)
                _event(events, 'diffusion', frame, earlier=pending['baseline']['at'], evidence=current)
            state['growth_pending'] = ({'seen_at': at, 'baseline': old}
                                       if pair and _improvement(current, old) and len(novel) >= 2 else None)
        elif (state['phase'] == 'diffusion' and pair and state['diffused_at'] != at
              and current['median_excess'] >= old['median_excess'] + .35
              and (_improvement(current, old, breadth=.035) and len(novel) >= 2
                   or current['sealed_count'] >= old['sealed_count'] + 2 and len(current['independent']) >= 4)):
            state.update(phase='acceleration', accelerated_at=at)
            _event(events, 'acceleration', frame, earlier=old['at'], evidence=current)
        if novel or state['last_evidence'] == state['started_at'] or state['review']:
            state['last_evidence'] = at
    return state, events
