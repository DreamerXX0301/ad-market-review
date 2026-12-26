"""As-of joins only. No request, recalculation or task is initiated by reads."""
from __future__ import annotations

from app import core
from app.hosted import hosted_site
from .evidence import local_seats
from .intervals import for_display, with_windows
from .rules import attach
from .store import load, SOURCES


def _unique(events):
    # Keep simultaneous rules, while preferring the exchange to a republication.
    unique = {}
    for event in events:
        identity = (event['instrument_id'], event['trigger_date'], event['rule'])
        if identity not in unique or event['source'] in ('sse_main', 'sse_star', 'cninfo'):
            unique[identity] = event
    return sorted(unique.values(), key=lambda e: (e['trigger_date'], e['instrument_id'], e['window']),
                  reverse=True)


def _with_reset_note(rolling, events):
    if not rolling:
        return None
    result = []
    for row in rolling['items']:
        trigger = next((e for e in events if e['instrument_id'] == row['instrument_id']
                        and row['base_date'] < e['trigger_date'] <= row['date']), None)
        result.append({**row, 'crossed_disclosure_date': trigger['trigger_date'] if trigger else None})
    return {**rolling, 'items': result}


def enrich(base, market, status, day):
    calendar = getattr(market, 'calendar', lambda: [])()
    sessions = [d for d in calendar if d <= day][-30:]
    observed = base.get('monitor_observed_date')
    if not sessions or sessions[-1] != day:
        attach(base['items'], [], [], observed)
        return
    sources, saved, rolling, job = load(sessions, status['snapshot_id'],
                                       factory=getattr(market, 'business_read_connection', None))
    # Avoid opening up to 30 seat archives once the independent daily
    # disclosures are available. Older local captures may lack late filings.
    remaining = [d for d in sessions if d not in sources['eastmoney_lhb']]
    local, records = local_seats(remaining) if remaining else ([], [])
    all_events = _unique([*saved, *records])
    attach(base['items'], all_events, sessions, observed)
    recent = for_display(with_windows(all_events, sessions, base), day)
    sources['eastmoney_lhb'] = sorted(set(sources['eastmoney_lhb']) | set(local))
    coverage = {key: {'label': label, 'verified_days': sources[key],
                     'missing_days': [d for d in sessions if d not in sources[key]]}
                for key, label in SOURCES.items()}
    coverage['eastmoney_lhb']['local_seat_days'] = local
    revision = core.digest([coverage, all_events, recent, rolling and rolling['evidence_sha256']])
    base['review_revision'] = revision
    base['abnormal_review'] = {'date': day, 'start_date': sessions[0], 'sessions': len(sessions),
                               'recent': recent, 'expired_count': len(all_events) - len(recent),
                               'coverage': coverage, 'job': job,
                               'revision': revision, 'can_collect': not hosted_site(),
                               'rolling': _with_reset_note(rolling, all_events)}
