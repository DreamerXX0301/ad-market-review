"""Join each disclosure to the actual supplier window visible as of the quote date."""
from __future__ import annotations

from calendar import monthrange
from collections import defaultdict
from datetime import date

from app.services.market_abnormal import _monitor_labels
from app.services.market_history import retained_monitors_for_market_days
from .rules import _previous_session


def _window(start, end, observed, day):
    if not end or end < start:
        return {'state': 'unknown', 'reason': '名单未提供有效的监控止日', 'observed_date': observed}
    state = ('pending' if day < start else 'active' if day < end else
             'last_day' if day == end else 'ended')
    return {'source': 'fuyao', 'state': state, 'observed_date': observed,
            'start_date': start, 'end_date': end}


def _anniversary(end):
    day = date.fromisoformat(end)
    year, month = day.year + (day.month == 12), day.month % 12 + 1
    return date(year, month, min(day.day, monthrange(year, month)[1])).isoformat()


def for_display(events, day):
    """Only the disclosed list ages out. Keep the original inputs for reset warnings."""
    visible, ended = [], []
    for event in events:
        window = event['monitor_window']
        if window['state'] != 'ended':
            visible.append(event)
        elif day <= _anniversary(window['end_date']):
            ended.append(event)
    return visible + ended


def with_windows(events, sessions, base):
    """One dated list can cover multiple rules. Never estimate a date from the threshold."""
    if not events or not sessions:
        return events
    day = sessions[-1]
    identities = defaultdict(set)
    for event in events:
        identities[event['instrument_id'], event['trigger_date']].add(event['direction'])
    first = min(trigger for _, trigger in identities)
    dates = [d for d in sessions if d >= first]
    archives = retained_monitors_for_market_days(dates)
    found = {}
    for observed in reversed(dates):
        if observed in archives:
            labels = _monitor_labels(archives[observed]['abnormal'])
        elif observed == base.get('monitor_observed_date'):
            # Older local imports can have a trusted current list without a catalog entry.
            labels = [{**item, 'symbol': item.get('instrument_id')} for item in base['items']]
        else:
            continue
        for label in labels:
            start = label.get('start_date')
            if label.get('event_type') != '严重异动' or not start or not isinstance(label.get('symbol'), str):
                continue
            trigger = _previous_session(start, sessions)
            identity = label['symbol'], trigger
            if not trigger or trigger > observed or identity not in identities:
                continue
            previous = found.get(identity)
            if previous and previous['observed_date'] != observed:
                continue
            window = _window(start, label.get('end_date'), observed, day)
            if (previous and previous != window) or len(identities[identity]) > 1:
                window = {'state': 'unknown', 'reason': '同日名单区间或披露方向存在冲突',
                          'observed_date': observed}
            found[identity] = window
    unknown = {'state': 'unknown', 'reason': '截至所选日未找到与本次触发对应的监控区间'}
    return [{**event, 'monitor_window': found.get((event['instrument_id'], event['trigger_date']), unknown)}
            for event in events]
