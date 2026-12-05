"""Review regressions using isolated synthetic state and sampling evidence."""
from datetime import date, datetime, timedelta
import errno
import json
import os
from pathlib import Path

import pytest

from app import core
from app.services import intraday_monitor as monitor
from app.services import intraday_monitor_storage as storage
from app.services.intraday_monitor_rules import LEGACY_VERSION, evaluate_snapshot, merge_observations
from app.services.noon_collection import CHINA

SYMBOL = '600001.SH'
DAY = '2026-11-13'


@pytest.fixture
def isolated_monitor(tmp_path, monkeypatch):
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    for key in ('SHIXU_SQLITE_PATH', 'SHIXU_PUBLISHED_DIR', 'SHIXU_RAW_DIR', 'SHIXU_WORK_DIR'):
        monkeypatch.delenv(key, raising=False)
    core.ensure_ready()
    return tmp_path


def batch(identifier, day=DAY, slot='09:40', manifest=None):
    with core.connect() as connection:
        connection.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,target_date,
            parameters_json,parameters_hash,status,created_at_ms)
            VALUES(?,?,?,'source_check',?,'{}',?,'succeeded',1)''',
            (identifier, identifier, identifier, day, 'a' * 64))
        connection.execute('''INSERT INTO intraday_monitor_batch
            (batch_id,job_id,trade_date,slot_key,config_revision,status,manifest_json)
            VALUES(?,?,?,?,1,'succeeded',?)''',
            (identifier, identifier, day, slot, json.dumps(manifest or {})))


def quote(price, day=DAY, slot='09:40'):
    stamp = int(datetime.fromisoformat(day + 'T' + slot).replace(tzinfo=CHINA).timestamp() * 1000)
    return dict(instrument_id=SYMBOL, trade_date=day, latest_price=price, change_pct=0,
                previous_close=price, open=price, high=price, low=price, volume=100,
                turnover=price * 100, received_at_ms=stamp, source_time_ms=stamp,
                quote_time_ms=None, valid=True, quality='batch_time_only', price_basis='none')


def observation(day, phase='observed'):
    return dict(instrument_id=SYMBOL, trade_date=day, slot_key='09:40',
                type='support_reclaim', phase=phase, episode='09:40',
                observed_at_ms=quote(10.2, day)['received_at_ms'], source_time_ms=None,
                price=10.2, lower=10., upper=10., source_kind='manual_line', source_id='stable-line',
                rule_key='manual:stable-line:1', revision=1, title='fixture', label='fixture', evidence={})


def test_same_manual_rule_and_clock_on_next_day_creates_new_card(isolated_monitor):
    previous = '2026-11-12'
    batch('monitor-previous-day', previous)
    batch('monitor-current-day', DAY)
    with core.connect() as connection:
        first = monitor._persist_observation(connection, merge_observations([observation(previous)])[0], 'monitor-previous-day',
                                              {'instrument_id': SYMBOL, 'name': 'fixture'}, quote(10.2, previous))
        second = monitor._persist_observation(connection, merge_observations([observation(DAY)])[0], 'monitor-current-day',
                                               {'instrument_id': SYMBOL, 'name': 'fixture'}, quote(10.2, DAY))
        assert first and second and first != second
        assert [row[0] for row in connection.execute('SELECT trade_date FROM intraday_monitor_event ORDER BY trade_date')] == [previous, DAY]
        assert connection.execute('SELECT count(*) FROM intraday_monitor_evidence').fetchone()[0] == 2


def level(key, lower, upper):
    return dict(key=key, kind='support', source_kind='automatic_zone' if key == 'wide' else 'manual_line',
                source_id=key, revision=1, lower=lower, upper=upper,
                baseline_date='2026-11-12', price_basis='none', evidence={})


def test_disjoint_levels_confirming_in_same_slot_create_only_one_card(isolated_monitor):
    levels = [level('wide', 10, 12), level('lower-manual', 10.5, 10.5), level('upper-manual', 11.5, 11.5)]
    state = None
    previous_close = opening = low = high = 10.5
    volume = turnover = 0
    for slot, price in [('09:30', 10.5), ('09:40', 11.5), ('09:50', 10.25), ('10:00', 12.5), ('10:10', 12.5)]:
        identifier = 'monitor-step-' + slot.replace(':', '')
        batch(identifier, slot=slot)
        high, low = max(high, price), min(low, price)
        volume += 100
        turnover += price * 100
        current_quote = quote(price, slot=slot)
        current_quote.update(previous_close=previous_close, open=opening, high=high, low=low,
                             change_pct=(price / previous_close - 1) * 100, volume=volume, turnover=turnover)
        result = evaluate_snapshot(levels, current_quote, state, trade_date=DAY, slot_key=slot,
                                   prev_5d_avg_volume=1000, ma10=10.4, rules_version=LEGACY_VERSION)
        state = result['state']
        with core.connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            for item in merge_observations(result['observations']):
                monitor._persist_observation(connection, item, identifier,
                                             {'instrument_id': SYMBOL, 'name': 'fixture'}, current_quote)
    with core.connect() as connection:
        row, = connection.execute('SELECT * FROM intraday_monitor_event').fetchall()
        assert row['lower_price'] == row['upper_price'] == 10.5
        assert connection.execute('SELECT count(*) FROM intraday_monitor_evidence').fetchone()[0] == 2


def test_cleanup_resumes_exact_batch_after_one_file_was_unlinked(isolated_monitor, monkeypatch):
    calendar = []
    cursor = date(2026, 7, 1)
    while len(calendar) < 100:
        if cursor.weekday() < 5:
            calendar.append(cursor.isoformat())
        cursor += timedelta(days=1)
    old, today = calendar[0], calendar[-1]
    identifier = 'monitor-expired-fixture'
    manifest = storage.save_capture(identifier, old,
                                    dict(quotes_by_id={SYMBOL: quote(10.2, old)}, sources=[], gaps=[]),
                                    calendar=calendar, generation='fixture-market', primary_snapshot_id='fixture-primary')
    batch(identifier, old, manifest=manifest)
    raw_path = core.raw_dir() / manifest['raw_file']['path']
    quote_path = core.published_dir() / manifest['quote_file']['path']
    original_unlink = type(raw_path).unlink
    failed = False
    def interrupted(path, *args, **kwargs):
        nonlocal failed
        if path == raw_path and not failed:
            failed = True
            raise OSError('synthetic interruption after first unlink')
        return original_unlink(path, *args, **kwargs)
    monkeypatch.setattr(type(raw_path), 'unlink', interrupted)
    try:
        storage.cleanup(calendar, today)
    except (OSError, ValueError):
        pass
    assert failed and not quote_path.exists() and raw_path.exists()
    result = storage.cleanup(calendar, today)
    assert result['removed_batches'] == 1 and not raw_path.exists()
    with core.connect() as connection:
        assert connection.execute('SELECT purged_at_ms FROM intraday_monitor_batch WHERE batch_id=?', (identifier,)).fetchone()[0] is not None


def test_quote_can_remain_visible_when_monitoring_levels_are_unavailable(isolated_monitor, monkeypatch):
    reason = '手动线复权依据缺失，自动参考价位样本不足'
    current = {**quote(10.2), 'monitoring_reason': reason,
               'level_unknowns': [{'source_id': 'manual-fixture', 'reason': reason}]}
    with core.connect() as connection:
        connection.execute('INSERT INTO intraday_monitor_state VALUES(?,?,?,?,?,?,?,?)',
                           (SYMBOL, DAY, '09:40', 0, '{}', json.dumps(current), '[]', 1))
    monkeypatch.setattr(monitor, 'now_china', lambda: datetime(2026, 11, 13, 9, 40, tzinfo=CHINA))
    monkeypatch.setattr(monitor, '_head', lambda _: None)
    monkeypatch.setattr(monitor, '_preconditions', lambda *_: (True, None))
    monkeypatch.setattr(monitor, '_worker_alive', lambda *_: True)
    monkeypatch.setattr(monitor, '_universe', lambda *_, **__: (
        [dict(instrument_id=SYMBOL, name='fixture', code='600001', origins=['watchlist'],
              strategy_count=0, manual_count=1)],
        dict(tracking=0, watchlist=1, manual_lines=1, stocks=1, eligible=1, excluded=0)))
    row = monitor.read_view()['stocks'][0]
    assert row['latest_price'] == 10.2 and row['change_pct'] == 0
    assert row['state'] == 'no_level' and row['reason'] == reason
    assert row['level_count'] == 0


def test_capture_publishes_when_work_raw_and_published_are_different_mounts(isolated_monitor, monkeypatch):
    roots = [core.work_dir().resolve(), core.raw_dir().resolve(), core.published_dir().resolve()]
    original_rename, original_replace = Path.rename, os.replace
    def filesystem(path):
        value = Path(path).resolve()
        return next((root for root in roots if value == root or value.is_relative_to(root)), None)
    def same_mount(source, target):
        if filesystem(source) != filesystem(target):
            raise OSError(errno.EXDEV, 'synthetic separate compose volumes')
    def rename(source, target, *args, **kwargs):
        same_mount(source, target)
        return original_rename(source, target, *args, **kwargs)
    def replace(source, target, *args, **kwargs):
        same_mount(source, target)
        return original_replace(source, target, *args, **kwargs)
    monkeypatch.setattr(Path, 'rename', rename)
    monkeypatch.setattr(os, 'replace', replace)
    manifest = storage.save_capture('monitor-separate-mounts', DAY,
                                    dict(quotes_by_id={SYMBOL: quote(10.2)}, sources=[], gaps=[]),
                                    calendar=[DAY], generation='fixture-market', primary_snapshot_id='fixture-primary')
    assert storage.verify_file(manifest['quote_file']).is_file()
    assert storage.verify_file(manifest['raw_file']).is_file()


@pytest.mark.parametrize('interruption', ['before_registration', 'after_first_publication'])
def test_prepared_capture_recovers_exact_original_without_recollection(isolated_monitor, monkeypatch, interruption):
    class Interrupted(BaseException):
        pass
    identifier = 'monitor-prepared-recovery'
    registered = []
    def register(manifest):
        if interruption == 'before_registration' and not registered:
            raise Interrupted()
        registered.append(manifest)
    original_rename = Path.rename
    def rename(source, target, *args, **kwargs):
        value = original_rename(source, target, *args, **kwargs)
        if interruption == 'after_first_publication' and Path(target).suffix == '.parquet':
            raise Interrupted()
        return value
    monkeypatch.setattr(Path, 'rename', rename)
    captured = dict(quotes_by_id={SYMBOL: quote(10.2)}, sources=[], gaps=[], quality='complete')
    with pytest.raises(Interrupted):
        storage.save_capture(identifier, DAY, captured, calendar=[DAY], generation='fixture-market',
                             primary_snapshot_id='fixture-primary', register_manifest=register)
    monkeypatch.setattr(Path, 'rename', original_rename)
    assert (storage._staging(identifier) / 'manifest.json').is_file()
    existing = registered[-1] if registered else {}
    recovered = storage.recover_prepared(identifier, DAY, existing, register_manifest=registered.append)
    assert recovered['publication_state'] == 'published'
    assert storage.load_capture(recovered, identifier, DAY) == captured
    assert not storage._staging(identifier).exists()


@pytest.mark.parametrize('kind', ['touch_support', 'pressure_fallback', 'support_breakdown', 'risk_breakdown'])
def test_legacy_event_remains_readable_but_new_weakness_never_writes_a_card(isolated_monitor, monkeypatch, kind):
    batch('monitor-legacy')
    monkeypatch.setattr(monitor, 'now_china', lambda: datetime(2026, 11, 13, 10, 0, tzinfo=CHINA))
    current = quote(10.2)
    stamp = current['received_at_ms']
    with core.connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        connection.execute("""INSERT INTO intraday_monitor_event(event_id,instrument_id,name,trade_date,
            type,phase,lower_price,upper_price,first_seen_at_ms,last_seen_at_ms,latest_price)
            VALUES('legacy',?,'fixture',?,?,'holding',10,10,?,?,10.2)""", (SYMBOL, DAY, kind, stamp, stamp))
        observation_group = {**observation(DAY), 'type': kind, 'sources': []}
        assert monitor._persist_observation(connection, observation_group, 'monitor-legacy',
                                            {'instrument_id': SYMBOL, 'name': 'fixture'}, current) is None
        assert connection.execute('SELECT count(*) FROM intraday_monitor_evidence').fetchone()[0] == 0
    items = monitor.read_events(DAY, event_type=kind)
    assert items['total'] == items['unread_count'] == items['type_counts'][kind] == 1
    item, = items['items']
    assert item['event_id'] == 'legacy' and item['title'] == monitor.TITLES[kind]
    assert item['phase'] == 'holding' and item['volume_pace'] is None
