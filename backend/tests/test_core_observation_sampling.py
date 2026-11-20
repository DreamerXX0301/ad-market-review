"""Synthetic clocks/sources only: minute quality pilot, never live data."""
from copy import deepcopy
from datetime import datetime, timedelta
import json
import sqlite3

from fastapi import HTTPException
import pytest

from app import core
from app.services import core_observation as domain
from app.services import core_observation_sampling as sampling
from app.services import task_service as tasks
from app.services.noon_collection import CHINA
from test_intraday_monitor import monitored, set_clock, SYMBOL
from test_workspace import ws


DAY = '2026-11-20'


def stamp(slot, seconds=0, day=DAY):
    return int((datetime.fromisoformat(f'{day}T{slot}:00').replace(tzinfo=CHINA) + timedelta(seconds=seconds)).timestamp() * 1000)


def quote(slot, **changes):
    return {'instrument_id': SYMBOL, 'source_id': 'fuyao', 'trade_date': DAY, 'price_basis': 'none',
        'valid': True, 'latest_price': 10, 'source_time_ms': stamp(slot, 5), 'received_at_ms': stamp(slot, 6),
        'quote_time_ms': None, 'quality': 'batch_time_only', **changes}


def evaluate(slot, q=None, previous=None, **changes):
    return sampling.evaluate_sample(q or quote(slot), previous, trade_date=DAY, slot_key=slot,
        scheduled_at_ms=stamp(slot), deadline_at_ms=stamp(slot, 20), config_revision=changes.pop('config_revision', 1),
        plan_signature=changes.pop('plan_signature', 'research-revision-one'), **changes)


def test_minute_windows_are_not_the_old_ten_minute_slots_and_never_catch_up():
    assert len(sampling.SLOTS) == 240
    for clock, creating, captured in [('09:29:59', False, False), ('09:30:00', True, True),
        ('09:30:14', True, True), ('09:30:15', False, True), ('09:30:20', False, False),
        ('11:29:05', True, True), ('11:30:05', False, False), ('12:59:59', False, False),
        ('13:00:05', True, True), ('14:59:05', True, True), ('15:00:05', False, False)]:
        at = datetime.fromisoformat(DAY + 'T' + clock).replace(tzinfo=CHINA)
        assert bool(sampling.slot_at(at, creation=True)) is creating
        assert bool(sampling.slot_at(at)) is captured
    assert sampling.slot_at(datetime.fromisoformat('2026-11-21T09:30:05+08:00')) is None
    with pytest.raises(ValueError):
        sampling.slot_at(datetime.fromisoformat(DAY + 'T09:30:05'))


def test_distinct_source_batches_preserve_three_clocks_but_never_confirm_a_trade():
    first = evaluate('09:30')
    held = evaluate('09:31', previous=first)
    assert held['continuity'] == 'continuous_batch_samples' and held['distinct_batch_samples'] == 2
    assert held['quote_time_ms'] is None and held['clock_quality'] == 'batch_time_only'
    assert held['signal_status'] == 'not_evaluated' and held['minute_signals_verified'] is False
    assert held['source_time_ms'] != held['received_at_ms'] and held['source_age_ms'] == 1000
    lunch = evaluate('13:00', previous=evaluate('11:29'))
    assert lunch['continuity'] == 'continuous_batch_samples'


@pytest.mark.parametrize('changes,reason', [
    ({'valid': False}, 'invalid_quote'), ({'trade_date': '2026-11-19'}, 'invalid_quote'),
    ({'price_basis': 'forward'}, 'invalid_quote'), ({'latest_price': float('nan')}, 'invalid_quote'),
    ({'source_time_ms': None}, 'missing_source_clock'),
    ({'source_time_ms': stamp('09:30') - 1}, 'stale_or_future_source'),
    ({'source_time_ms': stamp('09:30', 19), 'received_at_ms': stamp('09:30', 6)}, 'stale_or_future_source'),
    ({'received_at_ms': stamp('09:30', 20)}, 'outside_capture_window'),
    ({'quote_time_ms': stamp('09:30') - 1}, 'stale_or_invalid_security_clock'),
    ({'source_time_ms': stamp('09:30', 18), 'received_at_ms': stamp('09:30', 18), 'quote_time_ms': stamp('09:30', 21)}, 'stale_or_invalid_security_clock'),
])
def test_unknown_stale_and_inconsistent_quotes_do_not_seed_confirmation(changes, reason):
    result = evaluate('09:30', quote('09:30', **changes))
    assert result['valid'] is False and result['reason'] == reason
    assert result['distinct_batch_samples'] == 0 and result['continuity'] == 'unknown'


def test_duplicate_conflict_gap_and_research_change_cannot_create_continuous_confirmation():
    first = evaluate('09:30')
    repeated = evaluate('09:30', previous=first)
    assert repeated['reason'] == 'duplicate_or_reordered_source'
    conflict = evaluate('09:30', quote('09:30', latest_price=11), first)
    assert conflict['reason'] == 'same_time_conflict'
    assert evaluate('09:32', previous=first)['distinct_batch_samples'] == 1
    broken = evaluate('09:31', quote('09:31', valid=False), first)
    assert evaluate('09:32', previous=broken)['distinct_batch_samples'] == 1
    assert evaluate('09:31', previous=first, config_revision=2)['distinct_batch_samples'] == 1
    assert evaluate('09:31', previous=first, plan_signature='new-candidate-revision')['distinct_batch_samples'] == 1
    assert first['valid'] is True and first['distinct_batch_samples'] == 1


def research(day, symbol=SYMBOL):
    return {'instrument_id': symbol, 'name': '合成核心候选', 'observed_date': day, 'direction': '合成方向',
        'batch': '合成批次', 'paths': ['trend', 'emotion'], 'lifecycle': 'focus', 'reason': '测试冻结研究版本',
        'evidence': [{'date': day, 'title': '测试证据', 'detail': '仅离线合成fixture'}],
        'falsification': ['测试失效条件，非投资建议']}


@pytest.fixture
def pilot(monitored, monkeypatch):
    env = monitored
    monkeypatch.setattr(sampling, 'now_china', lambda: env.clock[0])
    monkeypatch.setattr(sampling, 'now_ms', lambda: int(env.clock[0].timestamp() * 1000))
    monkeypatch.setattr(sampling, '_next_check', 0)
    monkeypatch.setattr(domain, 'today', lambda: env.day)
    env.candidate = domain.create_candidate(research(env.day))
    return env


def settings(enabled=True, symbols=None, revision=0):
    return {'expected_revision': revision, 'enabled': enabled, 'mode': 'validation_only',
            'instrument_ids': [SYMBOL] if symbols is None else symbols}


def calendar(env):
    from app.services import intraday_monitor as monitor
    with core.connect() as connection:
        monitor._save(connection, monitor.CALENDAR_KEY, {'date': env.day, 'state': 'ready', 'source_id': 'fuyao',
            'source_sha256': 'a' * 64, 'days': env.market.days})


def enqueue(env, clock='09:30:05'):
    set_clock(env, clock)
    sampling._next_check = 0
    return sampling.tick_automatic(at=env.clock[0], monotonic=100)


def test_default_off_reads_and_settings_do_not_request_quotes_or_enable_old_monitor(pilot):
    env = pilot
    before = deepcopy(env.source.calls)
    config = sampling.read_settings()
    assert config['enabled'] is False and config['instrument_ids'] == []
    assert config['acceptance']['state'] == 'not_live_validated'
    assert sampling.read_status(env.day)['samples'] == []
    assert sampling.read_status(env.day)['state'] == 'disabled'
    assert enqueue(env) is None
    saved = sampling.save_settings(settings())
    assert saved['enabled'] is True and saved['mode'] == 'validation_only'
    assert sampling.read_status(env.day)['calendar_ready'] is False
    assert sampling.read_status(env.day)['state'] == 'blocked'
    assert enqueue(env) is None  # no calendar I/O in minute fast path
    assert env.source.calls == before
    from app.services import intraday_monitor as monitor
    with core.connect() as connection:
        assert monitor._config(connection)['enabled'] is False


@pytest.mark.parametrize('change', ['too_many', 'duplicate', 'growth', 'unregistered', 'extra', 'production', 'stale_revision'])
def test_explicit_five_stock_research_scope_and_version_are_enforced(pilot, change):
    value = settings()
    if change == 'too_many': value['instrument_ids'] = [f'60000{i}.SH' for i in range(6)]
    elif change == 'duplicate': value['instrument_ids'] *= 2
    elif change == 'growth': value['instrument_ids'] = ['300001.SZ']
    elif change == 'unregistered': value['instrument_ids'] = ['600999.SH']
    elif change == 'extra': value['interval_seconds'] = 1
    elif change == 'production': value['mode'] = 'production'
    else: value['expected_revision'] = 1
    with pytest.raises(HTTPException):
        sampling.save_settings(value)
    assert sampling.read_settings()['enabled'] is False
    assert pilot.source.calls == []


def test_single_lease_batch_outside_sqlite_network_txn_persists_immutable_samples(pilot):
    env = pilot
    calendar(env)
    sampling.save_settings(settings())
    identifier = enqueue(env)
    assert identifier and enqueue(env) is None
    job = tasks.claim_next('synthetic-core-worker')
    assert job['job_id'] == identifier
    sampling.execute_capture(job)
    first = sampling.read_status(env.day)
    assert first['last_batch']['status'] == 'succeeded'
    assert first['samples'][0]['state']['distinct_batch_samples'] == 1
    assert first['samples'][0]['quote']['quote_time_ms'] is None
    assert len(env.source.calls) == 1 and env.source.calls[0]['endpoint'].endswith('/prices/snapshot')
    with core.connect() as connection:
        assert connection.execute('SELECT status FROM job WHERE job_id=?', (identifier,)).fetchone()[0] == 'succeeded'
        assert connection.execute('SELECT count(*) FROM intraday_monitor_batch').fetchone()[0] == 0
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute("UPDATE core_observation_sample SET quote_json='{}'")
    second_id = enqueue(env, '09:31:05')
    sampling.execute_capture(tasks.claim_next('synthetic-core-worker'))
    assert second_id and sampling.read_status(env.day)['samples'][0]['state']['distinct_batch_samples'] == 2
    assert all(sample['state']['signal_status'] == 'not_evaluated' for sample in sampling.read_status(env.day)['samples'])


def test_busy_worker_missed_creation_and_expired_queued_slot_never_catch_up(pilot):
    env = pilot
    calendar(env)
    sampling.save_settings(settings())
    assert enqueue(env, '09:30:15') is None
    identifier = enqueue(env, '09:31:05')
    assert identifier
    # The same single-consumer queue cannot stack another minute behind it.
    assert enqueue(env, '09:32:05') is None
    assert tasks.claim_next('synthetic-core-worker') is None
    assert env.source.calls == []
    assert sampling.read_status(env.day)['last_batch']['status'] == 'skipped'


@pytest.mark.parametrize('change', ['lease', 'config', 'research'])
def test_lost_lease_or_changed_freeze_cannot_request_or_publish(pilot, change):
    env = pilot
    calendar(env)
    sampling.save_settings(settings())
    enqueue(env)
    job = tasks.claim_next('synthetic-core-worker')
    if change == 'lease': job = {**job, 'lease_owner': 'wrong-owner'}
    elif change == 'config': sampling.save_settings(settings(enabled=False, revision=1))
    else:
        value = research(env.day)
        value.pop('instrument_id')
        domain.revise_candidate(env.candidate['candidate_id'], {**value, 'expected_revision': 1, 'reason': '合成研究版本已变化'})
    with pytest.raises((ValueError, tasks.TaskCancelled)):
        sampling.execute_capture(job)
    assert env.source.calls == []
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM core_observation_sample').fetchone()[0] == 0


def test_late_source_return_and_missing_minute_never_make_a_continuity_claim(pilot):
    env = pilot
    calendar(env)
    sampling.save_settings(settings())
    enqueue(env)
    env.source.on_quote = lambda: set_clock(env, '09:30:21')
    job = tasks.claim_next('synthetic-core-worker')
    with pytest.raises(ValueError, match='窗口已错过'):
        sampling.execute_capture(job)
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM core_observation_sample').fetchone()[0] == 0


def test_stale_batch_is_persisted_as_unknown_and_next_minute_reseeds(pilot, monkeypatch):
    env = pilot
    calendar(env)
    sampling.save_settings(settings())
    original = env.source.request
    def stale(*args, **kwargs):
        result = original(*args, **kwargs)
        result['data']['timestamp'] -= 60_000
        return result
    monkeypatch.setattr(env.source, 'request', stale)
    enqueue(env)
    sampling.execute_capture(tasks.claim_next('synthetic-core-worker'))
    saved = sampling.read_status(env.day)
    assert saved['last_batch']['status'] == 'partial'
    assert saved['samples'][0]['state']['reason'] == 'stale_or_future_source'
    assert saved['samples'][0]['state']['distinct_batch_samples'] == 0
    monkeypatch.setattr(env.source, 'request', original)
    enqueue(env, '09:31:05')
    sampling.execute_capture(tasks.claim_next('synthetic-core-worker'))
    assert sampling.read_status(env.day)['samples'][0]['state']['distinct_batch_samples'] == 1


def test_forged_batch_identity_cannot_change_another_jobs_batch(pilot):
    env = pilot
    calendar(env)
    sampling.save_settings(settings())
    enqueue(env)
    job = tasks.claim_next('synthetic-core-worker')
    with pytest.raises(ValueError, match='批次不存在'):
        sampling.execute_capture({**job, 'job_id': 'unrelated-job'})
    assert sampling.read_status(env.day)['last_batch']['status'] == 'queued'
    assert env.source.calls == []


@pytest.mark.parametrize('kind', ['source_check', 'research'])
def test_generic_creation_cannot_authorize_a_core_minute_even_with_retry_identity(pilot, kind):
    with pytest.raises(HTTPException) as caught:
        tasks.create_task(kind, {'operation': sampling.OPERATION}, target_date=pilot.day, retry_of='forged-retry')
    assert caught.value.status_code == 403
    assert pilot.source.calls == []


@pytest.mark.parametrize('action', ['pause', 'resume', 'retry'])
def test_minute_controls_cannot_pause_resume_or_clone_the_frozen_slot(pilot, action):
    calendar(pilot)
    sampling.save_settings(settings())
    identifier = enqueue(pilot)
    with pytest.raises(HTTPException) as caught:
        tasks.change_task(identifier, action)
    assert caught.value.status_code == 409
    assert pilot.source.calls == []


def test_cancel_revokes_queued_minute_and_does_not_revive_on_next_tick(pilot):
    calendar(pilot)
    sampling.save_settings(settings())
    identifier = enqueue(pilot)
    tasks.change_task(identifier, 'cancel')
    assert enqueue(pilot) is None
    assert tasks.claim_next('synthetic-core-worker') is None
    assert sampling.read_status(pilot.day)['last_batch']['status'] == 'skipped'
    assert pilot.source.calls == []


def test_expired_minute_lease_never_retries_network_even_inside_original_window(pilot):
    calendar(pilot)
    sampling.save_settings(settings())
    identifier = enqueue(pilot)
    tasks.claim_next('old-core-worker')
    with core.connect() as connection:
        connection.execute('UPDATE job SET lease_expires_at_ms=? WHERE job_id=?', (int(pilot.clock[0].timestamp() * 1000)-1, identifier))
    assert tasks.claim_next('new-core-worker') is None
    with core.connect() as connection:
        job = connection.execute('SELECT status,recovery_count,lease_owner FROM job WHERE job_id=?', (identifier,)).fetchone()
        assert tuple(job) == ('failed', 0, None)
    assert sampling.read_status(pilot.day)['last_batch']['status'] == 'skipped'
    assert pilot.source.calls == []


def test_committed_minute_is_finalized_without_recollecting_after_worker_crash(pilot, monkeypatch):
    calendar(pilot)
    sampling.save_settings(settings())
    identifier = enqueue(pilot)
    job = tasks.claim_next('old-core-worker')
    finish = tasks.finish
    monkeypatch.setattr(tasks, 'finish', lambda *_a, **_k: None)
    sampling.execute_capture(job)
    monkeypatch.setattr(tasks, 'finish', finish)
    with core.connect() as connection:
        connection.execute('UPDATE job SET lease_expires_at_ms=? WHERE job_id=?', (int(pilot.clock[0].timestamp() * 1000)-1, identifier))
    assert tasks.claim_next('new-core-worker') is None
    assert len(pilot.source.calls) == 1
    with core.connect() as connection:
        assert connection.execute('SELECT status FROM job WHERE job_id=?', (identifier,)).fetchone()[0] == 'succeeded'
        assert connection.execute('SELECT count(*) FROM core_observation_sample').fetchone()[0] == 1


def test_unregistered_legacy_core_queue_fails_before_a_lease_or_request(pilot):
    params = {'operation': sampling.OPERATION, 'version': sampling.VERSION}
    with core.connect() as connection:
        connection.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,target_date,requested_by,
            parameters_json,parameters_hash,status,created_at_ms)
            VALUES('forged-core','forged-core','forged-core','source_check',?,'automatic',?,?,'queued',1)''',
            (pilot.day, core.dumps(params), core.digest(params)))
    assert tasks.claim_next('synthetic-core-worker') is None
    with core.connect() as connection:
        assert connection.execute("SELECT status FROM job WHERE job_id='forged-core'").fetchone()[0] == 'failed'
    assert pilot.source.calls == []
