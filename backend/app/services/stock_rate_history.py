"""Historical turnover supplement for one instrument, strictly limited to uncovered dates."""

from app.adapters import free_turnover as feed
from app.adapters.providers import ProviderError
from app.analytics import free_turnover as verify
from app.analytics.stock_tape import _raw_ok, chip_dates, needs_turnover, rate_days, suspended_dates
from app.core import connect, now_ms
from app.services.stock_market_ledger import hold_until
from app.services.stock_tape_objects import store
from app.services.sync_clock import now_china


def capture(identifier, params, market, context, cached, guard):
    symbol, end = params['instrument_id'], params['as_of']
    daily, calendar = context
    previous = {r['date']: r for r in cached.get('days', [])}
    wanted = [
        d for d in calendar[-420:]
        if (d not in previous or needs_turnover(previous[d]))
        and _raw_ok(daily.get(d)) and daily[d].get('corporate_action_coverage_known') is True
    ]
    if not wanted:
        return None
    body = {'provider': feed.HISTORY, 'instrument_id': symbol, 'dates': wanted}
    failures = []
    # The SDK aligns float-share history before slicing. Do this only once,
    # even when the missing dates are scattered across the whole window.
    guard()
    with connect() as db:
        protected = hold_until(db) > now_ms()
    try:
        if protected:
            raise ProviderError('新浪换手处于访问保护期，已跳过')
        body['sina'] = feed.sina(symbol, wanted, guard=guard)
    except ProviderError as error:
        failures.append(str(error))
    guard()
    primary, _ = verify.history(body, symbol, wanted, daily)
    # Cross-check the most recent affected chunk. Only step farther back
    # for actual holes, and never go beyond the cursor's 210-session model.
    remaining = chip_dates(calendar, suspended_dates(previous.values()))
    pages = []
    while remaining:
        chunk = remaining[-feed.SOHU_DAYS:]
        remaining = remaining[:-feed.SOHU_DAYS]
        dates = [d for d in chunk if d in wanted and (not pages or d not in primary)]
        if not dates:
            continue
        guard()
        try:
            page = feed.sohu(symbol, dates, guard=guard)
        except ProviderError as error:
            failures.append(str(error))
            break
        guard()
        if not page.get('rows'):
            break
        pages.append(page)
    if pages:
        body['sohu'] = pages
    if 'sina' not in body and not pages:
        return None
    rows, gaps = verify.history(body, symbol, wanted, daily)
    accepted = []
    if rows:
        actions = market.actions(symbol, start=calendar[-420:][0], end=end)
        try:
            checked = rate_days(rows, symbol, end, daily, calendar, actions)
        except ValueError:
            checked = {'days': []}
        accepted = [r['date'] for r in checked['days'] if 'reason' not in r]
    guard()
    conflict = sum(issue == verify.CONFLICT for issue in gaps.values())
    if not accepted and not conflict:
        return None
    # Retain conflicting evidence for audit. Never publish a conflicted row.
    proof = {
        **store(body, identifier), 'provider': feed.HISTORY,
        'snapshot_id': params['snapshot_id'], 'fetched_at': now_china().isoformat(timespec='seconds'),
        'dates': wanted, 'accepted': accepted, 'conflicts': conflict,
        'cross_checked': sum('confirmed_by' in rows[d] for d in accepted),
        'warnings': failures,
    }
    problem = (verify.CONFLICT if conflict else
               '部分日期未通过换手核验' if len(accepted) < len(wanted) else None)
    return proof, accepted, problem
