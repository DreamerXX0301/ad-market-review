"""Read only price references that already existed when the five-minute quote was sampled."""
from datetime import datetime
from hashlib import sha256

from app.core import digest, dumps
from app.services import core_observation_manual_levels as review
from app.services.core_observation_manual_reading import reference_tone
from app.services.chart_read_cache import ChartReadCache
from app.services.noon_collection import finite

_plans = ChartReadCache(entries=72, bytes_limit=8 * 1024 * 1024)


def _receipts(connection, day, selected, batches):
    # Each batch still has an individual signature, frozen universe and clock.
    # The day-level queries recheck live SQLite contents on every request,
    # including edits that retained the original batch ID or claimed hash.
    by_head = {}
    for _, plan in batches.values():
        members = by_head.setdefault(dumps(plan['head']), set())
        members.update(m['instrument_id'] for m in plan['members'])
    pool = tuple(sorted((head, tuple(sorted(members))) for head, members in by_head.items()))
    symbols = sorted(set().union(*by_head.values()))
    saved = tuple((row['instrument_id'], row['market_snapshot_id'], sha256(row['baseline_json'].encode()).digest())
                  for row in connection.execute("""SELECT instrument_id,market_snapshot_id,baseline_json
        FROM intraday_monitor_baseline WHERE trade_date=? AND instrument_id IN (SELECT value FROM json_each(?))
        ORDER BY instrument_id""", (day, dumps(symbols))))
    signed = {}
    for row in connection.execute("""SELECT b.batch_id,b.slot_key,b.manifest_json,j.parameters_json,j.parameters_hash
        FROM intraday_monitor_batch b JOIN job j USING(job_id)
        WHERE b.trade_date=? AND b.batch_id IN (SELECT value FROM json_each(?))""", (day, dumps(sorted(selected)))):
        key = (day, row['slot_key'], row['batch_id'], sha256(row['parameters_json'].encode()).digest(),
               row['parameters_hash'], sha256(row['manifest_json'].encode()).digest(), pool, saved)
        hit = _plans.read(key)
        if hit is None:
            proof = review.receipt_input(connection, day, row['slot_key'], row, batches)
            # An audited absence is also a bounded projection of these exact
            # contents. Any change in the frozen pool or saved baseline misses.
            _plans.remember(key, (proof,))
        else:
            proof, = hit
        if proof:
            run = selected[row['batch_id']]
            signed[row['batch_id']] = {**proof, 'slot': run['slot_key'], 'available_at_ms': run['completed_at_ms']}
    return signed


def inputs(connection, day, batches, now_ms):
    """Select the latest registered monitoring run as of each *completed* manual slot."""
    completed = {slot: plan for slot, (batch, plan) in batches.items()
                 if batch['status'] in ('succeeded', 'partial') and type(batch['completed_at_ms']) is int
                 and batch['completed_at_ms'] <= now_ms}
    if not completed:
        return {}
    last_start = max(plan['scheduled_at_ms'] for plan in completed.values())
    runs = list(connection.execute("""SELECT b.batch_id,b.slot_key,b.status,b.valid_count,b.purged_at_ms,
        b.completed_at_ms,j.created_at_ms FROM intraday_monitor_batch b JOIN job j USING(job_id)
        WHERE b.trade_date=? AND j.created_at_ms<=? ORDER BY j.created_at_ms,b.slot_key""", (day, last_start)))
    by_slot, selected = {}, {}
    index = 0
    for slot, plan in sorted(completed.items()):
        cutoff = plan['scheduled_at_ms']
        while index < len(runs) and runs[index]['created_at_ms'] <= cutoff:
            index += 1
        if not index:
            continue
        run = runs[index - 1]
        if (run['status'] not in ('succeeded', 'partial') or not run['valid_count'] or run['purged_at_ms'] is not None
                or type(run['completed_at_ms']) is not int or not run['created_at_ms'] <= run['completed_at_ms'] <= cutoff):
            continue
        by_slot[slot] = run['batch_id']
        selected[run['batch_id']] = run
    if not selected:
        return {}
    signed = _receipts(connection, day, selected, batches)
    return {slot: proof for slot, identifier in by_slot.items()
            if (proof := signed.get(identifier)) and proof['head'] == completed[slot]['head']}


def replay(proofs):
    """Recompute identical histories once, while each slot keeps its own proof and authorization."""
    checked, by_batch = {}, {}
    for proof in proofs.values():
        if proof['batch'] in by_batch:
            continue
        key = digest([proof[k] for k in ('day', 'head', 'dates', 'rules', 'revision', 'saved')])
        if key not in checked:
            checked[key] = review.replay_levels(proof)
        by_batch[proof['batch']] = checked[key]
    return by_batch


def _same(left, right):
    return all(left.get(key) == right.get(key) for key in
               ('kind', 'label', 'lower', 'upper', 'basis', 'source_id', 'basis_date', 'configuration'))


def _position(price, lower, upper):
    return 'above' if price > upper else 'below' if price < lower else 'inside'


def _compare(ref, row, previous):
    price, low, high = row['price'], ref['lower'], ref['upper']
    now = _position(price, low, high)
    state = now
    label = None
    bound = f'{low:.2f}–{high:.2f}' if low != high else f'{low:.2f}'
    name = ref['label']
    prior = (next((r for r in previous['reading'].get('level_references', ()) if _same(ref, r)), None)
             if previous else None)
    if prior:
        before = _position(previous['price'], low, high)
        if now != before:
            if ref['basis'] == 'previous_session':
                if now == 'above':
                    label = '越过昨高' if name == '昨高' else '重回昨低上方'
                elif now == 'below':
                    label = '跌破昨低' if name == '昨低' else '跌回昨高下方'
                else:
                    label = '触及' + name
                state = 'crossed_above' if now == 'above' else 'crossed_below' if now == 'below' else 'tested'
            elif ref['kind'] == 'resistance':
                if now == 'above':
                    state, label = 'breakout', '突破' + name
                elif now == 'below':
                    state, label = ('lost_breakout', '跌回' + name + '下方') if before == 'above' else ('rejected', '遇' + name + '回落')
                else:
                    state, label = 'tested', ('回到' if before == 'above' else '触及') + name
            else:
                if now == 'below':
                    state, label = 'broken', '跌破' + name
                elif now == 'above':
                    state, label = ('recovered', '收复' + name) if before == 'below' else ('bounced', '从' + name + '回升')
                else:
                    state, label = 'tested', ('重返' if before == 'below' else '触及') + name
    position = (f'高于上沿 {(price / high - 1) * 100:.2f}%' if now == 'above' else
                f'低于下沿 {(1 - price / low) * 100:.2f}%' if now == 'below' else '处于区间内')
    if high == low:
        position = position.replace('上沿', '该价').replace('下沿', '该价') if now != 'inside' else '与该价持平'
    source = ref['monitor_slot'] + ' 已留存' if ref['basis'] == 'automatic' else ref['basis_date']
    detail = (f"{previous['slot']} {previous['price']:.2f} → {row['slot']} {price:.2f} 元，{label}（{bound} 元，{source}）"
              if label else f'{name} {bound} 元，本档{position}（{source}）')
    return {**ref, 'state': state, 'position': now, 'interaction': label, 'detail': detail,
            'evidence_slot': previous['slot'] if label else None}


def references(row, prior, plan, proof, levels, previous):
    if not prior or row.get('source_id') != 'fuyao' or row.get('price_basis') != 'none':
        return []
    head = plan['head']
    if (row.get('previous_close') != prior['close'] or not finite(row.get('price')) or row['price'] <= 0
            or prior.get('price_basis') != 'none' or prior['source_id'] != head['market_snapshot_id']
            or prior['basis_date'] != head['business_date'] or not plan.get('prior_days')
            or plan['prior_days'][-1] != prior['basis_date'] or prior['basis_date'] >= plan['date']
            or not row.get('sampled_at')):
        return []
    observed = datetime.fromisoformat(row['sampled_at'])
    published = datetime.fromisoformat(prior['published_at'])
    if (published.tzinfo is None or observed.tzinfo is None or observed < published
            or observed.date().isoformat() != plan['date']):
        return []
    origin = dict(source_id=prior['source_id'], basis_date=prior['basis_date'], price_basis='none')
    refs = []
    if (proof and proof['head'] == head and proof['available_at_ms'] <= int(observed.timestamp() * 1000)
            and proof['saved'].get(row['instrument_id'], {}).get('previous_close') == prior['close']):
        symbol = row['instrument_id']
        config = digest([proof['revision'], proof['rules'].get(symbol), head['primary_snapshot_id']])
        for kind, label, lower, upper in levels.get(symbol, ()):
            if kind in ('support', 'resistance'):
                refs.append(dict(origin, kind=kind, label=label, lower=lower, upper=upper, basis='automatic',
                    batch_id=proof['batch'], monitor_slot=proof['slot'], available_at_ms=proof['available_at_ms'],
                    configuration=config))
    for kind, bound, label in [('support', 'low', '昨低'), ('resistance', 'high', '昨高')]:
        if not any(ref['kind'] == kind for ref in refs):
            refs.append(dict(origin, kind=kind, label=label, lower=prior[bound], upper=prior[bound],
                             basis='previous_session'))
    return [_compare(ref, row, previous) for ref in refs]


def _oscillating(row, preceding, refs):
    if len(preceding) < 3:
        return None
    prices = [r['price'] for r in preceding[-3:]] + [row['price']]
    moves = [b - a for a, b in zip(prices, prices[1:])]
    if not all(a * b < 0 for a, b in zip(moves, moves[1:])):
        return None
    stable = [ref for ref in refs if ref['basis'] == 'automatic' and all(any(_same(ref, old)
              for old in item['reading'].get('level_references', ())) for item in preceding[-3:])]
    support = max((ref['upper'] for ref in stable if ref['kind'] == 'support' and ref['upper'] < min(prices)), default=None)
    pressure = min((ref['lower'] for ref in stable if ref['kind'] == 'resistance' and ref['lower'] > max(prices)), default=None)
    if support is not None and pressure is not None:
        return f"{preceding[-3]['slot']}–{row['slot']} 连续四档在支撑上沿 {support:.2f} 与压力下沿 {pressure:.2f} 元之间两度折返"
    return None


def describe(row, preceding, result, refs, *, manual_interaction):
    result['level_references'] = refs
    if not refs:
        return
    events = [r for r in refs if r['interaction']]
    def rank(ref):
        distance = min(abs(row['price'] - ref['lower']), abs(row['price'] - ref['upper']))
        return (ref['basis'] != 'automatic', ref['state'] == 'tested', distance)
    chosen = min(events or refs, key=rank)
    bounded = _oscillating(row, preceding, refs) if not events else None
    if not manual_interaction:
        if events:
            result['label'] = chosen['interaction']
            result['tone'] = reference_tone(chosen['state'])
        elif bounded:
            result['label'] = '支撑与压力之间震荡'
            result['tone'] = 'info'
    detail = bounded or chosen['detail']
    if not events and not bounded:
        other = [ref for ref in refs if ref['kind'] != chosen['kind']]
        if other:
            detail += '；' + min(other, key=rank)['detail']
    result['detail'] += '。' + detail
