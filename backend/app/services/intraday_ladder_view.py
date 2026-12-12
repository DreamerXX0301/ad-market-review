"""A complete, read-only ladder where the retained frame supports one.

The compact brief persisted ten examples per height. Keep those examples
untouched in the archive and recover additional rows only from the same
capture's verified pool and quotes. The previous close has its own receipt.
"""
from collections import defaultdict
from math import isfinite

from app.services.intraday_board_changes import frame_quotes, sealed_heights
from app.services.intraday_feedback import stock_themes
from app.services.noon_prior_events import _day


def _previous(frame, reference):
    from app.services.intraday_service import read_prior_cohort

    prior = frame.get('relay_feedback', {}).get('prior_session') or {}
    day = prior.get('date')
    checks = [check for check in frame.get('source_checks', ())
              if check.get('domain') == 'prior_session' and check.get('state') == 'accepted']
    if (len(checks) != 1 or not _day(day) or day >= frame['date']
            or max((d for d in reference.get('calendar', ()) if d < frame['date']), default=None) != day):
        return {}
    check = checks[0]
    result = read_prior_cohort(check.get('generation'), day,
                               include_broken='prior_broken_session' in frame['relay_feedback'])
    source = result.get('source')
    if (not source or any(not source.get(k) or source[k] != check.get(k)
                          for k in ('generation', 'reference_sha256', 'price_sha256'))):
        return {}
    complete = (result['complete'] and prior.get('state') == 'observed'
                and type(prior.get('total')) is int and prior['total'] == len(result['items']))
    return {'date': day, 'complete': complete,
            'sealed': {r['instrument_id']: r for r in result['items']},
            'broken': {r['instrument_id'] for r in result.get('broken', {}).get('items', ())}}


def _previous_fields(code, prior):
    if not prior:
        return {}
    fields = {'prior_day': prior['date']}
    if code in prior['sealed']:
        return {**fields, 'prior_state': 'limit_up',
                'previous_board_count': prior['sealed'][code]['previous_board_count']}
    if code in prior['broken']:
        return {**fields, 'prior_state': 'broken'}
    if prior['complete']:
        return {**fields, 'prior_state': 'outside'}
    return {}


def _themes(reference, day, symbols):
    from app.services.intraday_service import _catalog, _memberships, _planned_board_codes

    if not reference:
        return {}
    catalog, _, _, _ = _catalog(reference)
    codes = _planned_board_codes(catalog)
    members = _memberships(reference, {code: catalog[code] for code in codes}, day)
    sectors = [{'instrument_id': code, **catalog[code]} for code in members]
    return stock_themes(sectors, members, symbols)


def _fill(group, by_height, quotes, master, tags, prior, reasons):
    height = group.get('board_count')
    codes = by_height.get(height, set())
    samples = group.get('items', ())
    original = {r['instrument_id']: r for r in samples}
    if (type(height) is not int or height < 1 or not codes or len(codes) != group.get('count')
            or not codes.issuperset(original) or len(original) != len(samples)):
        return group
    for code, row in original.items():
        if (row.get('board_count') != height or row.get('state') != 'sealed'
                or row.get('change_pct') != quotes[code]['change_pct']):
            return group
    items = []
    for code in sorted(codes):
        quote = quotes[code]
        sample = original.get(code, {})
        amount = quote.get('amount')
        reason = sample.get('source_reason') or reasons.get(code)
        previous = _previous_fields(code, prior)
        old = sample.get('previous_board_count')
        if old is not None and previous and previous.get('previous_board_count') != old:
            previous = {'previous_board_count': None, 'prior_conflict': True}
        items.append({**sample, 'instrument_id': code,
                      'name': sample.get('name') or master.get(code, {}).get('name') or code,
                      'board_count': height, 'continue_day_cnt': height, 'limit_up_state': 'sealed',
                      'state': 'sealed', 'change_pct': quote['change_pct'], 'latest_price': quote['latest_price'],
                      'amount': amount if type(amount) in (int, float) and isfinite(amount) and amount >= 0 else None,
                      'themes': sample.get('themes') or tags.get(code, []),
                      **({'source_reason': reason} if reason else {}), **previous})
    return {**group, 'items': items}


def expanded_ladder(snapshot, read_context):
    frame = read_context.get('snapshots', {}).get(snapshot.get('id'))
    ladder = snapshot.get('ladder') or {}
    if (not frame or not ladder.get('groups') or
            any(frame.get(k) != snapshot.get(k) for k in ('date', 'id', 'slot', 'collected_end_at'))):
        return snapshot
    quotes = frame_quotes(frame, read_context)
    heights = sealed_heights(frame, quotes)
    if not heights:
        return snapshot
    grouped = defaultdict(set)
    for code, height in heights.items():
        if height:
            grouped[height].add(code)
    identity = frame.get('member_reference') or {}
    source = identity.get('generation'), identity.get('date')
    reference = read_context.get('references', {}).get(source, {})
    prior = _previous(frame, reference)
    tags = _themes(reference, frame['date'], heights)
    reasons = {}
    for row in frame.get('sealed_stocks', ()):
        code = row['instrument_id']
        if (code in heights and row.get('continue_day_cnt') == heights[code]
                and quotes[code]['latest_price'] == row.get('latest_price') and row.get('source_reason')):
            reasons[code] = row['source_reason']
    groups = [_fill(group, grouped, quotes, reference.get('master', {}), tags, prior, reasons)
              for group in ladder['groups']]
    return {**snapshot, 'ladder': {**ladder, 'groups': groups}}
