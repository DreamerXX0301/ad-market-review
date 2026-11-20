"""The automatic core plan must stay inside the authorized monitor path."""
import json

from app import core
from app.services import intraday_core_plan as plans
from app.services import intraday_monitor as monitor
from app.services import task_service as tasks

from test_intraday_monitor import BASE, SYMBOL, enable, monitored, run_slot, set_clock, tick
from test_workspace import ws


SECOND = '000001.SZ'


def test_plan_scope_reuses_one_capture_and_leaves_self_selected_lists_alone(monitored, monkeypatch):
    env = monitored
    frozen = []
    called = []
    evidence = [{'snapshot_id': 'archived-observation'}]

    def core_members(connection, day, head):
        return frozen if (day, head) == (env.day, env.head) else []

    def prepare(day, head, calendar, *, guard):
        assert calendar['state'] == 'ready' and calendar['date'] == day == env.day
        assert head == env.head
        guard()
        frozen[:] = [SYMBOL, SECOND]

    def read_topic(day, head):
        with core.connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
        assert (day, head) == (env.day, env.head)
        return evidence

    def retain(connection, day, head, batch_id, slot_key, evaluations, *, topic_evidence):
        assert connection.in_transaction and (day, head) == (env.day, env.head)
        assert slot_key == '09:30' and topic_evidence == evidence and set(evaluations) == {SYMBOL, SECOND}
        assert connection.execute('SELECT status FROM intraday_monitor_batch WHERE batch_id=?',
                                  (batch_id,)).fetchone()[0] == 'succeeded'
        called.append(batch_id)

    monkeypatch.setattr(plans, 'core_members', core_members)
    monkeypatch.setattr(plans, 'prepare_core_plan', prepare)
    monkeypatch.setattr(plans, 'read_core_topic', read_topic)
    monkeypatch.setattr(plans, 'retain_core_quotes', retain)
    assert tick(env) is None
    assert not env.source.calls and not frozen
    original_settings = enable(env, legacy_core_plan=True)

    job, batch = run_slot(env, '09:30:05', 20)
    parameters = json.loads(job['parameters_json'])
    assert parameters['core_plan_version'] == monitor.CORE_PLAN_VERSION
    origins = {row['instrument_id']: row['origins'] for row in parameters['universe']}
    assert origins == {SECOND: ['core_plan'], SYMBOL: ['watchlist', 'core_plan']}
    assert batch['requested_count'] == 2 and called == [batch['batch_id']]
    captures = [request for request in env.source.calls if request['endpoint'].endswith('prices/snapshot')]
    assert len(captures) == 1 and captures[0]['params']['thscodes'].split(',') == [SECOND, SYMBOL]
    view = env.client.get(BASE).json()
    assert view['settings'] == original_settings and view['counts']['core_plan'] == 2
    assert view['counts']['stocks'] == 2
    with core.connect() as connection:
        assert [row[0] for row in connection.execute('SELECT instrument_id FROM watchlist_item')] == [SYMBOL]
        assert connection.execute('SELECT count(*) FROM tracking_round').fetchone()[0] == 0


def test_core_never_displaces_existing_monitor_scope_at_capacity(monitored, monkeypatch):
    env = monitored
    monkeypatch.setattr(plans, 'core_members', lambda *_: [SECOND, SYMBOL])
    monkeypatch.setattr(monitor, 'MAX_STOCKS', 1)
    enable(env, legacy_core_plan=True)

    view = env.client.get(BASE).json()
    assert view['counts']['core_plan'] == 1 and view['counts']['core_plan_deferred'] == 1
    assert view['counts']['stocks'] == 1 and view['counts']['excluded'] == 0
    assert [row['instrument_id'] for row in view['stocks']] == [SYMBOL]
    assert view['stocks'][0]['origins'] == ['watchlist', 'core_plan']


def test_preopen_preparation_reuses_original_calendar_but_capture_verifies_today(monitored, monkeypatch):
    env = monitored
    plan_receipts = []
    previous_receipt = {'date': env.head['business_date'], 'days': list(env.market.days),
                        'state': 'ready', 'source_id': 'fuyao', 'source_sha256': 'a' * 64}
    with core.connect() as connection:
        monitor._save(connection, monitor.CALENDAR_KEY, previous_receipt)

    def prepare(day, head, calendar, *, guard):
        assert day == env.day and head == env.head
        guard()
        plan_receipts.append(calendar)

    monkeypatch.setattr(monitor, '_next_maintenance', 0)
    monkeypatch.setattr(plans, 'prepare_core_plan', prepare)
    set_clock(env, '09:20:00')
    enable(env, legacy_core_plan=True)

    assert tick(env) is None and plan_receipts == [previous_receipt] and env.source.calls == []
    job, batch = run_slot(env, '09:30:05', 20)
    assert batch['requested_count'] == 1 and plan_receipts[-1]['date'] == env.day
    first = env.source.calls[0]
    assert first['endpoint'].endswith('calendar/trading-days')
    assert json.loads(job['parameters_json'])['calendar_sha256'] == plan_receipts[-1]['source_sha256'] != 'a' * 64


def test_older_frozen_capture_keeps_its_original_scope(monitored, monkeypatch):
    env = monitored
    monkeypatch.setattr(plans, 'core_members', lambda *_: [SECOND])
    enable(env, legacy_core_plan=True)
    identifier = tick(env)
    claimed = tasks.claim_next('old-monitor-worker')
    assert claimed and claimed['job_id'] == identifier
    parameters = json.loads(claimed['parameters_json'])
    parameters.pop('core_plan_version')
    parameters['universe'] = [row for row in parameters['universe'] if row['instrument_id'] == SYMBOL]
    parameters['universe_signature'] = monitor._signature(parameters['universe'], parameters['lines'],
                                                          parameters['automatic_rules'])
    with core.connect() as connection:
        assert monitor._guard(connection, claimed, parameters)['date'] == env.day


def test_frozen_config_without_legacy_flag_keeps_old_authorized_core_members(monitored, monkeypatch):
    env = monitored
    monkeypatch.setattr(plans, 'core_members', lambda *_: [SECOND])
    enable(env, legacy_core_plan=True)
    identifier = tick(env)
    claimed = tasks.claim_next('legacy-monitor-worker')
    assert claimed['job_id'] == identifier
    params = json.loads(claimed['parameters_json'])
    params['config'].pop('legacy_core_plan')
    with core.connect() as connection:
        monitor._save(connection, monitor.CONFIG_KEY, params['config'])
        assert monitor._guard(connection, claimed, params)['date'] == env.day
    assert {s['instrument_id'] for s in params['universe']} == {SYMBOL, SECOND}
