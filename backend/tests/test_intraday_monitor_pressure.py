"""Published batch observations must not weaken or write signal confirmations."""
from datetime import timedelta
import json
from types import SimpleNamespace

import pytest

from app import core
from app.services import intraday_monitor_pressure as watch
from test_intraday_monitor import BASE, SYMBOL, add_line, count, enable, monitored, run_slot, set_clock, tick
from test_workspace import ws


def read(env, day=None):
    response = env.client.get(BASE + '/pressure', params={'date': day} if day else {})
    assert response.headers['cache-control'] == 'no-store'
    assert response.status_code == 200, response.text
    return response.json()


def manual(env):
    add_line(env, 15.2)
    enable(env, automatic_enabled=False)


def test_projection_is_lazy_and_publication_bound(monitored):
    env = monitored
    assert read(env, env.day)['coverage'] is None
    for invalid in ('', 'noday', '9999-12-31'):
        assert env.client.get(BASE + '/pressure', params={'date': invalid}).status_code == 422
    assert env.source.calls == []
    manual(env)
    run_slot(env, '09:30:05', 15.10)
    calls = len(env.source.calls)
    doc = read(env, env.day)
    assert doc['mode'] == 'current', doc
    assert doc['price_basis'] == 'none'
    assert doc['coverage'] == {'requested': 1, 'verified': 1, 'comparable': 1, 'unavailable': 0,
                               'unverified': 0, 'no_pressure': 0, 'outside': 0}
    first = doc['items'][0]
    assert first['instrument_id'] == SYMBOL and first['previous_close'] == 15
    assert first['vwap'] == pytest.approx(15.10)
    assert first['group_ids'] == [] and doc['topics']['classified'] is None
    level = first['levels'][0]
    assert level['stage'] == 'near' and level['confirmed'] is False
    assert level['distance_pct'] == pytest.approx((15.1 / 15.2 - 1) * 100)
    assert doc['expires_at_ms'] - doc['server_now_ms'] == 595_000
    assert len(env.source.calls) == calls
    assert count('intraday_monitor_event') == 0 and count('intraday_monitor_evidence') == 0
    assert read(env)['sample'] == doc['sample']


def test_separate_pressure_phases_do_not_modify_confirmed_event(monitored):
    env = monitored
    manual(env)
    for slot, price, stage, events in (
            ('09:30:05', 15.15, 'near', 0), ('09:40:05', 15.30, 'over', 0),
            ('09:50:05', 15.40, 'held', 1), ('10:00:05', 15.65, 'extended', 1),
            ('10:10:05', 15.15, 'faded', 1)):
        run_slot(env, slot, price)
        before = env.client.get(BASE + '/events', params={'date': env.day, 'scope': 'day'}).json()
        assert count('intraday_monitor_event') == events
        level = read(env, env.day)['items'][0]['levels'][0]
        assert level['stage'] == stage, (slot, level)
        assert level['confirmed'] == (stage in ('held', 'extended'))
        assert before == env.client.get(BASE + '/events', params={'date': env.day, 'scope': 'day'}).json()


def test_stale_changed_or_out_of_session_samples_stay_read_only(monitored):
    env = monitored
    manual(env)
    run_slot(env, '09:30:05', 15.15)
    for slot, mode in [('09:40:05', 'expired'), ('11:30:08', 'break'), ('13:00:05', 'waiting'), ('15:00:01', 'closed')]:
        set_clock(env, slot)
        packet = read(env, env.day)
        assert packet['mode'] == mode and packet['expires_at_ms'] is None
        assert packet['items'][0]['latest_price'] == 15.15
    env.clock[0] += timedelta(days=1)
    assert read(env, env.day)['mode'] == 'archive'
    set_clock(env, '09:36:00')
    enable(env, enabled=False)
    assert read(env, env.day)['mode'] == 'disabled'
    enable(env, automatic_enabled=False)
    assert read(env, env.day)['mode'] == 'changed'
    set_clock(env, '09:40:08')
    assert tick(env)
    doc = read(env, env.day)
    assert doc['mode'] == 'collecting' and doc['latest_task']['slot_key'] == '09:40'
    assert doc['sample']['slot_key'] == '09:30'



def test_below_band_is_positive_prior_evidence_not_missing_quote(monitored):
    env = monitored
    manual(env)
    run_slot(env, '09:30:05', 14.60)
    before = read(env)
    assert before['coverage']['outside'] == 1 and not before['items']
    run_slot(env, '09:40:05', 15.15)
    after = read(env)
    assert before['watch_context'] == after['watch_context']
    assert before['below'] == [after['items'][0]['levels'][0]['identity']]
    assert after['items'][0]['levels'][0]['stage'] == 'near'
    assert not after['below'] and not count('intraday_monitor_event')
    assert not env.client.get(BASE + '/events', params={'date': env.day, 'scope': 'day'}).json()['items']


def test_no_replacement_after_newer_stock_state(monitored):
    env = monitored
    manual(env)
    run_slot(env, '09:30:05', 15.15)
    with core.connect() as connection:
        connection.execute("UPDATE intraday_monitor_state SET slot_key='09:40'")
    doc = read(env)
    assert doc['sample']['valid_count'] == 1 and doc['coverage']['verified'] == 0
    assert doc['coverage']['unavailable'] == 1 and doc['gap'] and not doc['items']
    assert doc['mode'] == 'unavailable' and doc['expires_at_ms'] is None


def test_frozen_quote_signature_and_batch_alignment(monitored):
    env = monitored
    manual(env)
    run_slot(env, '09:30:05', 15.15)
    with core.connect() as connection:
        row = connection.execute('SELECT * FROM intraday_monitor_state').fetchone()
        original = json.loads(row['quote_json'])
        for patch in (
            {'source_time_ms': original['received_at_ms'] + 5001},
            {'source_time_ms': original['received_at_ms'] - 126000},
            {'price_basis': 'adjusted'}, {'source_sha256': None}, {'high': 14.0},
            {'instrument_id': '600088.SH'}, {'received_at_ms': original['received_at_ms'] + 1},
            {'previous_close_comparison': {**original['previous_close_comparison'], 'snapshot_id': 'wrong'}},
        ):
            connection.execute('UPDATE intraday_monitor_state SET quote_json=?', (json.dumps({**original, **patch}),))
            connection.commit()
            doc = read(env)
            assert doc['coverage']['unverified'] == 1 and not doc['items'] and not doc['below'], patch
        connection.execute('UPDATE intraday_monitor_state SET quote_json=?', (row['quote_json'],))
        levels = json.loads(row['levels_json'])
        for invalid in ([{**levels[0], 'upper': 15.01}], levels * 2):
            connection.execute('UPDATE intraday_monitor_state SET levels_json=?', (json.dumps(invalid),))
            connection.commit()
            doc = read(env)
            assert doc['coverage']['no_pressure'] == 1 and not doc['items'] and not doc['below']
        connection.execute('UPDATE intraday_monitor_state SET levels_json=?', (row['levels_json'],))
        connection.execute("UPDATE intraday_monitor_batch SET manifest_json=json_set(manifest_json,'$.publication_state','pending')")
        connection.commit()
        doc = read(env)
        assert doc['sample'] is None and doc['gap'] and not doc['items'] and doc['coverage'] is None


def test_dated_topic_context_excludes_future_qualifications_and_different_market(monitored):
    env = monitored
    scope = [SYMBOL, '000009.SZ', '600022.SH', '000888.SZ']
    params = {'head': env.head, 'universe': [{'instrument_id': key} for key in scope]}
    previous = env.head['business_date']
    def label(name, **other):
        return {'kind': 'concept', 'name': name, 'topic_id': name, 'instrument_ids': scope,
                'source': 'fuyao', 'observed_date': previous, **other}
    groups = [label('合成产业', kind='industry'), label('合成题材', instrument_ids=scope[:2]),
              label('合成产业', kind='industry'), label('融资融券'), label('人工', kind='manual'),
              label('未来', observed_date=env.day)]
    market = SimpleNamespace(status=env.market.status, reference=lambda: {'topics': groups})
    items = [{'instrument_id': SYMBOL, 'group_ids': []}]
    changes = dict(zip(scope, [5, -2, 1]))  # Fourth member has no valid quote.
    result = watch._topic_context(market, params, changes, items)
    assert result['classified'] == 4 and len(items[0]['group_ids']) == 2
    assert len(result['groups']) == 2
    by_name = {g['name']: g for g in result['groups']}
    assert by_name['合成题材']['strength'] == 'unknown'
    assert by_name['合成产业']['strength'] == 'strong' and by_name['合成产业']['median_pct'] == 1
    assert by_name['合成产业']['valid'] == 3 and by_name['合成产业']['members'] == 4
    mismatch = {**params, 'head': {**params['head'], 'market_snapshot_id': 'other'}}
    assert watch._topic_context(market, mismatch, changes, items)['classified'] is None



def test_trading_session_requires_calendar_and_is_separate_from_permission(monitored):
    env = monitored
    manual(env)
    assert not env.client.get(BASE + '?view=summary').json()['in_trading_session']
    run_slot(env, '09:30:05', 15.15)
    for time, valid in (('09:31:00', True), ('11:30:00', False), ('12:45:00', False),
                        ('13:00:00', True), ('14:59:59', True), ('15:00:00', False)):
        set_clock(env, time)
        doc = env.client.get(BASE + '?view=summary').json()
        assert doc['in_trading_session'] == valid
        assert doc['server_now_ms'] == int(env.clock[0].timestamp() * 1000)
    set_clock(env, '09:33:00')
    with core.connect() as connection:
        watch.monitor._save(connection, watch.monitor.CALENDAR_KEY, {})
    assert read(env)['mode'] == 'waiting'


def test_immutable_pressure_survives_missing_topic_catalog(monitored, monkeypatch):
    env = monitored
    manual(env)
    run_slot(env, '09:30:05', 15.15)

    def missing():
        raise OSError('catalog missing')

    monkeypatch.setattr(watch.monitor, 'get_market', missing)
    doc = read(env, env.day)
    assert doc['topics']['classified'] is None and doc['topics']['reason']
    assert doc['coverage']['verified'] == 1 and doc['items'][0]['latest_price'] == 15.15
