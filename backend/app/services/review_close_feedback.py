"""Optional UI evidence from the same closing generation, independent of the sealed cohort."""
from app.analytics.market_storage import load_reference
from app.services.market_ladder import guard_ladder_up_state
from app.services.noon_prior_events import MAX_REFERENCE, _file, _json
from app.services.stock_limit_reference import price_tick


IDENTITY = ('instrument_id', 'kind', 'list_date', 'end_date', 'is_st', 'is_st_date', 'identity_date')


def _identities(root, summary, market):
    # The regular close reader intentionally skips the V2 master when with_names=False.
    # Verify just the keys and dated identity columns, never a newer name or membership.
    path, digest = _file(root, market['generation'], summary, 'reference.json', ('reference.json',), MAX_REFERENCE)
    if digest != market['source_binding']['reference_sha256']:
        return {}
    descriptor = _json(path, MAX_REFERENCE)
    if 'master_columns' not in descriptor:
        return market['reference'].get('master', {})
    master = descriptor['master_columns']
    columns = {k: master['columns'][k] for k in IDENTITY if k in master['columns']}
    refs = [master['keys'], *(column['reference'] for column in columns.values())]
    if not all(type(ref['bytes']) is int and 0 < ref['bytes'] <= 1024 * 1024 for ref in refs):
        return {}
    selected = {'storage_version': descriptor['storage_version'], 'fields': {}, 'indices': {},
                'master_columns': {'keys': master['keys'], 'columns': columns}}
    return load_reference(path, document=selected)['master']


def price_conflicts(root, summary, market, previous, prices, actions):
    """Only challenge a verified negative. A break-pool entry alone decides neither way."""
    day, pools = market['date'], market['pools']
    sides = ('limit_up', 'limit_down')
    if not all(pools[side]['state'] == 'observed' for side in sides):
        return {}
    excluded = set(market['conflicts'])
    excluded.update(row['instrument_id'] for side in sides for row in pools[side]['items'])
    # prev_close already requires a unique previous quote and comparable corporate actions.
    candidates = [code for code, quote in market['quotes'].items()
                  if code not in excluded and quote['prev_close'] is not None
                  and quote['close'] > quote['prev_close'] and price_tick(quote['high']) == price_tick(quote['close'])]
    if not candidates:
        return {}
    try:
        master = _identities(root, summary, market)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        # The optional identity projection cannot invalidate verified pool hits or other stocks.
        return {}
    if not isinstance(master, dict):
        return {}
    result = {}
    for code in candidates:
        identity = master.get(code)
        if not isinstance(identity, dict):
            continue
        try:
            proof = guard_ladder_up_state(
                {'state': False, 'status': 'source_absent'}, symbol=code, day=day, previous_day=previous,
                calendar=market['reference']['calendar'], identity=identity, snapshot_id=market['generation'],
                quotes={d: prices[d, code] for d in (previous, day)}, action_dates=actions.get(code, ()))
        except (ValueError, KeyError, TypeError, ArithmeticError):
            continue
        if proof['status'] == 'conflict':
            ref = proof['price_reference']
            result[code] = (f"{previous} 未复权前收 {ref['previous_close']:.2f} 元。{day} 最高价和收盘价"
                            f"均为 {ref['reference_price']:.2f} 元，与常规涨停参考价相同，"
                            "但完整涨停池未收录，封板状态待核。")
    return result
