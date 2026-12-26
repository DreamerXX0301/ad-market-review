"""A record can outlive its monitor list. Only use dated observations as of the quote."""
from datetime import datetime

import pytest

from app import core
from app.services import close_sources, market_history, market_service
from app.services.abnormal_review import intervals, rules, store
from test_market_history import A, B, archives as archives, install_panel, reference

FRIDAY, MONDAY, TUESDAY = DAYS = ['2026-10-16', '2026-10-19', '2026-10-20']


def stamp(day):
    return int(datetime.fromisoformat(day + 'T00:00:00+08:00').timestamp() * 1000) if day else None


def label(symbol=A, start=MONDAY, end=TUESDAY, kind='严重异动'):
    return {'thscode': symbol, 'monitor_label': kind, 'name': '合成甲',
            'start_date_ms': stamp(start), 'end_date_ms': stamp(end)}


def disclosure(symbol=A, day=FRIDAY, rule='up_100'):
    return rules.disclosed(symbol, '合成甲', day, rule, 'sse_main', 'Z5')


def window():
    return {'state': 'last_day', 'source': 'fuyao', 'observed_date': MONDAY,
            'start_date': MONDAY, 'end_date': TUESDAY}


def test_past_dated_list_supplies_the_interval_even_after_it_disappears(archives, monkeypatch):
    _, save = archives
    path, _ = save('market-monday', MONDAY, {**reference(MONDAY), 'abnormal': [label(), label()]})
    current = {**reference(TUESDAY, B), 'abnormal': [label(B)]}
    save('market-current', TUESDAY, current)
    install_panel(monkeypatch, current)
    events = [disclosure(), disclosure(rule='up_200')]
    pointer = store.save('sse_main', [FRIDAY], {'events': events, 'response_sha256': ['1' * 64]})
    with core.connect() as db:
        store.publish(db, {FRIDAY: {'sse_main': pointer}})

    def report(day):
        return market_service.market_page('abnormal', day)
    friday = report(FRIDAY)['abnormal_review']
    assert all(e['monitor_window']['state'] == 'unknown' for e in friday['recent'])
    monday = report(MONDAY)
    assert all(e['monitor_window']['state'] == 'active' for e in monday['abnormal_review']['recent'])
    assert len(monday['items'][0]['trigger_rules']) == 2
    assert monday['items'][0]['official_regulation_end_date'] is None
    tuesday = report(TUESDAY)
    assert [row['instrument_id'] for row in tuesday['items']] == [B]
    recent = tuesday['abnormal_review']['recent']
    assert [e['monitor_window'] for e in recent] == [window(), window()]
    path.write_text(path.read_text().replace(A, B))
    damaged = report(TUESDAY)['abnormal_review']
    assert damaged['revision'] != tuesday['abnormal_review']['revision']
    assert all(e['monitor_window']['state'] == 'unknown' for e in damaged['recent'])
    assert not any('monitor_window' in event for event in events)


@pytest.mark.parametrize('labels', [
    [label(B)], [label(start=TUESDAY)], [label(end=None)], [label(kind='重点监控')],
    [label(end=FRIDAY)], [label(end=MONDAY), label()], [label(start=None)],
    [{**label(), 'thscode': ['unhashable']}],
])
def test_unrelated_or_conflicting_intervals_never_imply_an_expiry(labels, monkeypatch):
    monkeypatch.setattr(intervals, 'retained_monitors_for_market_days', lambda days: {MONDAY: {'abnormal': labels}})
    (event,) = intervals.with_windows([disclosure()], DAYS, {'items': []})
    assert event['monitor_window']['state'] == 'unknown'
    assert event['monitor_window']['reason'] and 'end_date' not in event['monitor_window']


def test_no_backfill_from_later_observation_or_latest_list(archives):
    _, save = archives
    save('market-past', MONDAY, {**reference(MONDAY), 'abnormal': [label()], 'abnormal_observed_date': TUESDAY})
    base = {'monitor_observed_date': TUESDAY, 'items': [
        {'instrument_id': A, 'event_type': '严重异动', 'start_date': MONDAY, 'end_date': TUESDAY}]}
    (event,) = intervals.with_windows([disclosure()], DAYS[:2], base)
    assert event['monitor_window']['state'] == 'unknown'


def test_observation_can_give_a_future_end_and_an_earlier_end_can_pass(archives, monkeypatch):
    _, save = archives
    save('market-friday', FRIDAY, {**reference(FRIDAY), 'abnormal': [label()]})
    (event,) = intervals.with_windows([disclosure()], [FRIDAY], {'items': []})
    assert event['monitor_window'] == {**window(), 'state': 'pending', 'observed_date': FRIDAY}
    save('market-newer', MONDAY, {**reference(MONDAY), 'abnormal': [label(end=MONDAY)]})
    (event,) = intervals.with_windows([disclosure()], DAYS, {'items': []})
    assert event['monitor_window'] == {**window(), 'state': 'ended', 'end_date': MONDAY}
    later = {'abnormal': [label()], 'abnormal_observed_date': MONDAY,
             'abnormal_fetched_at': MONDAY + 'T20:00:00+08:00'}
    monkeypatch.setattr(close_sources, 'monitors', lambda days: {MONDAY: later})
    (event,) = intervals.with_windows([disclosure()], DAYS, {'items': []})
    assert event['monitor_window'] == window()


def test_multiple_events_same_stock_match_their_own_rule_anchors(archives):
    _, save = archives
    save('market-early', MONDAY, {**reference(MONDAY), 'abnormal': [label()]})
    save('market-later', TUESDAY, {**reference(TUESDAY), 'abnormal': [label(start=TUESDAY, end='2026-11-02')]})
    first, second = intervals.with_windows([disclosure(), disclosure(day=MONDAY)], DAYS, {'items': []})
    assert first['monitor_window'] == window()
    assert second['monitor_window']['end_date'] == '2026-11-02'
    assert second['monitor_window']['state'] == 'active'
    conflicted = intervals.with_windows([disclosure(), disclosure(rule='down_50')], DAYS, {'items': []})
    assert all(e['monitor_window']['state'] == 'unknown' for e in conflicted)


def test_uses_only_requested_monitor_fields_and_skips_unrelated_dates(archives, monkeypatch):
    _, save = archives
    for i, day in enumerate(DAYS):
        save('market-day-' + str(i), day, {**reference(day), 'abnormal': [label()]})
    original = market_history._read_reference_fields
    accesses = []
    def select(path, signature, fields, **kw):
        accesses.append(path.parent.name)
        assert set(fields) == {'abnormal', 'abnormal_observed_date', 'abnormal_fetched_at'}
        return original(path, signature, fields, **kw)
    monkeypatch.setattr(market_history, '_read_reference_fields', select)
    (event,) = intervals.with_windows([disclosure()], [FRIDAY], {'items': []})
    assert event['monitor_window']['state'] == 'pending'
    assert accesses == ['market-day-0']


@pytest.mark.parametrize('end,last_day,following', [
    ('2026-11-08', '2026-12-08', '2026-12-09'),
    ('2026-12-31', '2027-01-31', '2027-02-01'),
    ('2026-01-31', '2026-02-28', '2026-03-01'),
    ('2024-01-31', '2024-02-29', '2024-03-01'),
])
def test_only_past_a_full_calendar_month_from_list_end_is_removed(end, last_day, following):
    ended = {'monitor_window': {'state': 'ended', 'end_date': end}}
    unresolved = {'monitor_window': {'state': 'unknown'}}
    active = {'monitor_window': {'state': 'active'}}
    rows = [ended, active, unresolved]
    assert intervals.for_display(rows, last_day) == [active, unresolved, ended]
    assert intervals.for_display(rows, following) == [active, unresolved]
    assert rows[0] == ended


def test_expired_display_does_not_remove_disclosure_or_change_reset_notes(monkeypatch):
    from types import SimpleNamespace
    from app.services.abnormal_review import read
    day = '2026-11-23'
    days = ['2026-10-15', *DAYS, day]
    market = SimpleNamespace(calendar=lambda: days)
    facts = {'date': day, 'evidence_sha256': 'f' * 64,
             'items': [{'instrument_id': A, 'date': day, 'base_date': days[0]}]}
    monkeypatch.setattr(read, 'load', lambda *args, **kwargs: (
        {key: days for key in store.SOURCES}, [disclosure()], facts if args[0][-1] == day else None, None))
    monkeypatch.setattr(intervals, 'retained_monitors_for_market_days',
                        lambda scope: {MONDAY: {'abnormal': [label()]}})
    now = {'items': []}
    read.enrich(now, market, {'snapshot_id': 'local'}, day)
    report = now['abnormal_review']
    assert not report['recent'] and report['expired_count'] == 1
    assert report['rolling']['items'][0]['crossed_disclosure_date'] == FRIDAY
    before = {'items': []}
    read.enrich(before, market, {'snapshot_id': 'local'}, TUESDAY)
    assert before['abnormal_review']['recent'][0]['monitor_window'] == window()
