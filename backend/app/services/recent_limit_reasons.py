"""Read-only presentation of the last verifiable *prior* up-limit source text.

This never changes a monitored universe, board count or trigger. Membership and
an event's explanation have separate clocks, even when their labels happen to
be identical.
"""
from collections import defaultdict
from datetime import datetime, time

from fastapi import HTTPException

from app.services.market_mainline_synthesis import has_source_reason
from app.core import published_dir
from app.services.intraday_close import _prices, _closing_manifest, _closing_reference
from app.services.noon_collection import STOCK_CODE, CHINA
from app.services.noon_context import _event_cohorts
from app.services.noon_prior_events import GENERATION, _day, _reference, MAX_POOL_ROWS

WINDOW = 30


def retained_basis(connection, day):
    """Keep a retained day bound to its original pre-market publication."""
    rows = connection.execute("""
        SELECT DISTINCT json_extract(manifest_json,'$.market_snapshot_id') AS generation
        FROM intraday_monitor_batch WHERE trade_date=? AND status IN ('succeeded','partial')
        AND CASE WHEN json_valid(manifest_json) THEN
            json_extract(manifest_json,'$.publication_state')='published' ELSE 0 END
        LIMIT 2""", (day,)).fetchall()
    return rows[0]['generation'] if len(rows) == 1 else None


def prior_reasons(reference, snapshot_id, day, symbols, read_prices):
    if not _day(day) or not symbols:
        return {}
    calendar = reference['calendar']
    if any(not _day(d) for d in calendar) or calendar != sorted(set(calendar)):
        return {}
    sessions = [d for d in calendar if d < day][-WINDOW:]
    pools = {}
    wanted = set()
    for d in sessions:
        source = (reference if reference.get('pool_trade_date') == d else
                  reference.get('pool_history', {}).get(d, {}))
        if not isinstance(source, dict) or not isinstance(source.get('limitup'), list):
            continue
        if (source.get('source') not in (None, 'fuyao')
                or any(k in source and (not isinstance(source[k], list) or len(source[k]) > MAX_POOL_ROWS)
                       for k in ('limitup', 'limitdown', 'breakpool'))):
            continue
        # Keep other pools for conflict checks. Retain all duplicate rows for
        # an identity so _event_cohorts can reject conflicting facts.
        pools[d] = {k: [r for r in source[k] if isinstance(r, dict) and
                        (r.get('thscode') or r.get('instrument_id')) in symbols]
                    for k in ('limitup', 'limitdown', 'breakpool') if isinstance(source.get(k), list)}
        wanted.update(r.get('thscode') or r.get('instrument_id') for r in pools[d]['limitup']
                      if has_source_reason(r.get('limit_up_reason')))
    if not wanted:
        return {}
    prices = defaultdict(dict)
    targets = sorted(wanted)
    for offset in range(0, len(targets), 512):
        for (d, code), quote in read_prices(list(pools), targets[offset:offset + 512]).items():
            prices[d][code] = quote
    result = {}
    for d, source in pools.items():
        if not source['limitup']:
            continue
        events = _event_cohorts({'pool_trade_date': d, **source}, d, prices[d])
        conflicts = {row['instrument_id'] for row in events['limit_break']['items']}
        for row in events['limit_up']['items']:
            reason = row['theme_text']
            code = row['instrument_id']
            if code not in conflicts and isinstance(reason, str) and has_source_reason(reason):
                result[code] = {'date': d, 'instrument_id': code, 'reason': reason.strip(),
                                'board_count': row['previous_board_count'], 'source': 'limit_up_pool',
                                'snapshot_id': snapshot_id}
    return result


def attach_monitor_reasons(rows, generation, day):
    if not rows or not isinstance(generation, str) or not GENERATION.fullmatch(generation):
        return
    try:
        root = published_dir().resolve()
        # Request the observation day, strictly beyond this named generation,
        # so the reference reader includes its bounded historical pool field.
        reference, _, summary, _ = _reference(root, generation, day, allow_missing_pool=True)
        end = summary['data_end']
        if end >= day:
            return
        _, named, published, _ = _closing_manifest(root, generation, end)
        if named != summary or published >= datetime.combine(datetime.fromisoformat(day).date(), time(9, 30), CHINA):
            return
        calendar = _closing_reference(root, generation, summary, end, pool_only=True, with_names=False)
        symbols = {r['instrument_id'] for r in rows if STOCK_CODE.fullmatch(str(r.get('instrument_id')))}

        def read_prices(days, subset):
            return _prices(root, generation, summary, days, symbols=subset)[0]

        facts = prior_reasons({**reference, **calendar}, generation, day, symbols, read_prices)
    except (OSError, HTTPException, KeyError, TypeError, ValueError, AttributeError):
        # An expired historical generation must not suppress the saved alerts.
        return
    for row in rows:
        if fact := facts.get(row.get('instrument_id')):
            row['previous_limit_reason'] = fact
