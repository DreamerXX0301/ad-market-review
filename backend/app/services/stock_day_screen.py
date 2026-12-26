"""Two vetoes for a plausible but wrong float. Never use yesterday or a listing as today's rate."""
from __future__ import annotations

import json
from math import isfinite

from app.adapters import day_turnover as upstream, free_turnover as feed
from app.analytics import free_turnover as verify, stock_turnover as store
from app.analytics.stock_tape import rate_matches, rate_rows
from app.core import connect
from app.services import stock_day_ledger as ledger, stock_market_ledger as legacy
from app.services import stock_tape_objects as objects, stock_turnover as primary
from app.services.stock_tape_history import ERRORS
from app.services.sync_clock import now_china


def historical(ref, symbol, day, raw):
    body = objects.read_object(ref['sha256'], ref.get('object_id'))
    if isinstance(body, dict) and body.get('provider') == feed.HISTORY:
        return verify.history(body, symbol, body['dates'], {day: raw})[0][day]
    if isinstance(body, dict) and body.get('provider') == feed.CLOSE:
        return verify.close(body, symbol, day, raw)
    if isinstance(body, dict) and body.get('provider') == feed.DAY:
        return ledger.row(body, body, symbol, day, raw)
    return rate_rows(body, symbol, day, baostock=isinstance(body, list), first='1990-01-01')[day]


def _index(day):
    # A checked BaoStock file prevails. Otherwise consider only a roster with a
    # final acknowledgement. Individual records are verified below, outside SQL.
    original = primary.checked([day]).get(day)
    if original:
        return original, None
    with connect() as db:
        for identifier, p in legacy._jobs(db, [day]):
            for entry, in db.execute('SELECT details_json FROM job_event WHERE job_id=? AND stage=?',
                                     (identifier, legacy.DAY)):
                record = json.loads(entry)
                if record.get('day') == day and record.get('covered') is True and legacy._intact(record, p, {}):
                    return record, objects.read_object(record['sha256'], record.get('object_id'))['references']
        for _, p, _, record in ledger._jobs(db, [day]):
            if record.get('covered') is True and ledger._intact(record, p, {}):
                return record, objects.read_object(record['sha256'], record.get('object_id'))['references']
    return {}, {}


def _previous(symbol, day, raw, original, refs):
    if refs is None:
        row = store.read(symbol, original)
    else:
        proof = refs[symbol]
        body = objects.read_object(proof['sha256'], proof.get('object_id'))
        if isinstance(body, dict) and body.get('provider') == feed.DAY:
            row = ledger.row(body, body, symbol, day, raw)
            if row['source'] == feed.TENCENT:
                # A rounded vendor percentage would compound rounding from one
                # session to the next. The prior verified capital avoids this.
                return ledger.lookup(ledger.capitals(body['valuation'], day), symbol)[0]
        else:
            row = historical(proof, symbol, day, raw)
    if rate_matches(raw, row) and 0 < row['turnover_pct'] <= 100:
        inferred = 100 * row['volume'] / row['turnover_pct']
        if isfinite(inferred) and 0 < inferred <= 10**16:
            return inferred
    return None


def collect(universe, calendar, guard):
    day = calendar[-2] if len(calendar) >= 2 else ''
    original, refs = _index(day) if day else ({}, {})
    previous = {}
    for i, symbol in enumerate(universe.symbols):
        if i % 500 == 0:
            guard()
        try:
            value = _previous(symbol, day, universe.bars[symbol][day], original, refs)
            if value:
                previous[symbol] = value
        except ERRORS:
            continue  # Missing evidence requires review, even for an unchanged price.
    listed = {'shares': {}}
    if any(s.endswith('.SZ') for s in universe.symbols):
        listed = upstream.listing(guard=guard)
        listed['observed_at'] = now_china().isoformat(timespec='seconds')
    return dict(day=day, basis={k: original[k] for k in ('sha256', 'object_id') if k in original},
                previous=previous, listing=listed)
