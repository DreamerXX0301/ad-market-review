"""A completed session keeps its last verified monitoring sample across daily publication."""
from contextlib import contextmanager
from datetime import datetime

import pytest

from app import core
from app.routers.intraday_monitor import router
from app.services import intraday_monitor as monitor, market_alerts
from app.services.noon_collection import CHINA
from test_bell_opportunity_summary import OTHER, STOCK, SUMMARY, TODAY, bell, monitor_event
from test_intraday_monitor import BASE
from test_workspace import ws


def at(time):
    return datetime.fromisoformat(f'{TODAY}T{time}').replace(tzinfo=CHINA)


def stamp(time):
    return int(at(time).timestamp() * 1000)


@pytest.fixture
def session(bell, monkeypatch):
    _, client = bell
    client.app.include_router(router)
    clock = [at('17:00:55')]
    head = {'market_snapshot_id': 'head', 'primary_snapshot_id': 'raw', 'business_date': TODAY}
    monkeypatch.setattr(monitor, 'now_china', lambda: clock[0])
    monkeypatch.setattr(monitor, '_head', lambda _: dict(head))
    monkeypatch.setattr(monitor, '_decorate', lambda items, _: items)

    @contextmanager
    def readonly():
        with core.connect() as db:
            db.execute('PRAGMA query_only=ON')
            yield db

    monkeypatch.setattr(monitor, 'connect', readonly)
    monkeypatch.setattr(market_alerts, 'connect', readonly)
    return client, clock, head


def save_final_batch(db, status='partial'):
    manifest = {'publication_state': 'published', 'market_snapshot_id': 'head', 'primary_snapshot_id': 'raw'}
    db.execute("""INSERT INTO intraday_monitor_batch
        (batch_id,job_id,trade_date,slot_key,status,config_revision,manifest_json,completed_at_ms,
         requested_count,valid_count,unknown_count)
        VALUES('final','fixture-job',?,'15:00',?,0,?,?,3,2,1)""",
        (TODAY, status, core.dumps(manifest), stamp('15:00:43')))


def record(db, identifier, symbol=STOCK, *, status='active', valid=True, time='15:00:13', version=None):
    monitor_event(db, identifier, symbol=symbol, status=status, stamp=stamp('09:50:23'), version=version)
    db.execute("""UPDATE intraday_monitor_state SET slot_key=?,updated_at_ms=?,
        state_json=json_set(state_json,'$.continuity','continuous','$.slot_key',?),
        quote_json=json_set(quote_json,'$.valid',json(?),'$.received_at_ms',?)
        WHERE instrument_id=?""", (time[:5], stamp(time), time[:5], core.dumps(valid), stamp(time), symbol))


def outcomes(client):
    response = client.get(BASE + '/events', params={'date': TODAY, 'scope': 'day'})
    response.raise_for_status()
    events = response.json()
    rows = {row['event_id']: row['signal_status'] for row in events['items']}
    response = client.get(SUMMARY)
    response.raise_for_status()
    bell_view = response.json()
    assert {signal['event_id']: signal['signal_status']
            for stock in bell_view['stock_items'] for signal in stock['signals']} == rows
    assert events['signal_counts']['active_strength'] == sum(status == 'active' for status in rows.values())
    active_stocks = {row['instrument_id'] for row in events['items'] if row['signal_status'] == 'active'}
    assert bell_view['stock_total'] == len(active_stocks)
    return rows


@pytest.mark.parametrize('version', monitor.CONFIRMED_VERSIONS)
def test_close_uses_frozen_basis_for_each_valid_stock_after_publication_and_config_change(session, version):
    client, _, head = session
    with core.connect() as db:
        record(db, 'held', version=version)
        record(db, 'fell', OTHER, status='faded', version=version)
        record(db, 'missing', '600003.SH', valid=False, version=version)
        save_final_batch(db)
    expected = {'held': 'active', 'fell': 'faded', 'missing': 'pending'}
    assert outcomes(client) == expected
    head.update(market_snapshot_id='next-market', primary_snapshot_id='next-daily')
    with core.connect() as db:
        monitor._save(db, monitor.CONFIG_KEY, {**monitor._config(db), 'revision': 1})
    assert outcomes(client) == expected


@pytest.mark.parametrize('changed', ['head', 'settings'])
def test_intraday_sample_still_requires_live_settings_and_head(session, changed):
    client, clock, head = session
    clock[0] = at('14:55:00')
    with core.connect() as db:
        record(db, 'held', time='14:50:11')
    assert outcomes(client) == {'held': 'active'}
    if changed == 'head':
        head.update(market_snapshot_id='different')
    else:
        with core.connect() as db:
            monitor._save(db, monitor.CONFIG_KEY, {**monitor._config(db), 'revision': 1})
    assert outcomes(client) == {'held': 'pending'}


@pytest.mark.parametrize('case', [
    'no_final_batch', 'failed_batch', 'unpublished_manifest', 'different_generation',
    'different_revision', 'different_level', 'different_rule_version', 'earlier_slot', 'earlier_evaluation', 'quote_after_completion',
])
def test_close_does_not_promote_an_unverified_final_observation(session, case):
    client, _, _ = session
    with core.connect() as db:
        time = {'earlier_slot': '14:50:13', 'quote_after_completion': '15:00:44'}.get(case, '15:00:13')
        record(db, 'held', time=time)
        if case != 'no_final_batch':
            save_final_batch(db, 'failed' if case == 'failed_batch' else 'partial')
        if case == 'unpublished_manifest':
            db.execute("UPDATE intraday_monitor_batch SET manifest_json=json_set(manifest_json,"
                       "'$.publication_state','prepared') WHERE batch_id='final'")
        if case == 'different_generation':
            db.execute("UPDATE intraday_monitor_batch SET manifest_json=json_set(manifest_json,"
                       "'$.primary_snapshot_id','other') WHERE batch_id='final'")
        if case == 'different_revision':
            db.execute("UPDATE intraday_monitor_batch SET config_revision=1 WHERE batch_id='final'")
        if case == 'different_level':
            db.execute("UPDATE intraday_monitor_state SET state_json=json_set(state_json,"
                       "'$.levels.held.signature','other') WHERE instrument_id=?", (STOCK,))
        if case == 'different_rule_version':
            db.execute("UPDATE intraday_monitor_state SET state_json=json_set(state_json,'$.version',?)",
                       (next(v for v in monitor.CONFIRMED_VERSIONS if v != monitor.RULES_VERSION),))
        if case == 'earlier_evaluation':
            db.execute("UPDATE intraday_monitor_state SET state_json=json_set(state_json,"
                       "'$.slot_key','14:50') WHERE instrument_id=?", (STOCK,))
    assert outcomes(client) == {'held': 'pending'}
