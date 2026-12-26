"""Dispatch and frozen roster checks run against local fixtures only."""
from datetime import timedelta, timezone
import json
import pytest

from app import core
from app.services import automatic_tasks, intraday_monitor as monitor, task_service as tasks
from app.services.sync_clock import aligned_check_delay
from test_automatic_tasks import NOW, actual_jobs, enable as enable_daily, scheduled
from test_intraday_monitor import enable, monitored, set_clock, tick, ws


@pytest.mark.parametrize('interval', [30, 60])
def test_all_poll_phases_protect_boundary_without_increasing_poll_frequency(interval):
    target = NOW.replace(hour=17, minute=0)
    for i in range(interval * 100):
        left = (100 * interval + i) / 100
        now = (target - timedelta(seconds=left)).astimezone(timezone.utc)
        delay = aligned_check_delay(now, interval, ['12:05', '17:00'])
        assert delay == left and interval <= delay < 2 * interval
        assert now + timedelta(seconds=delay) == target
    for sec in [-1, 0, interval - .01, 2 * interval, 3600]:
        assert aligned_check_delay(target - timedelta(seconds=sec), interval, ['17:00']) == interval


def test_aligned_wait_never_fetches_early_and_rechecks_current_setting(scheduled):
    source, clock = scheduled
    enable_daily(noon=False, after_close=True, close_time='17:00')
    scheduler = automatic_tasks.AutomaticReviewScheduler()
    clock[0] = NOW.replace(hour=16, minute=58, second=58)
    assert scheduler.tick(monotonic=10)['checked']
    assert scheduler.next_check == 72
    clock[0] += timedelta(seconds=61)
    assert not scheduler.tick(monotonic=71)['checked']
    assert not source.calls and not actual_jobs()
    enable_daily(noon=False, after_close=True, close_time='17:02')
    clock[0] += timedelta(seconds=1)
    assert scheduler.tick(monotonic=72)['created'] == []
    assert not source.calls and not actual_jobs()
    clock[0] += timedelta(minutes=2)
    job, = scheduler.tick(monotonic=192)['created']
    assert len(source.calls) == 1
    with core.connect() as db:
        event = db.execute("SELECT details_json FROM job_event WHERE job_id=? AND stage='automatic_schedule'", (job,)).fetchone()
        assert json.loads(event[0])['checked_at_ms'] == int(clock[0].timestamp() * 1000)


def test_monitor_aligns_to_known_slot_and_never_repeats(monitored):
    env = monitored
    enable(env)
    set_clock(env, '09:29:08')
    assert not monitor.tick_automatic(at=env.clock[0], monotonic=1)
    assert monitor._next_check == 53
    set_clock(env, '09:29:59')
    assert not monitor.tick_automatic(at=env.clock[0], monotonic=52)
    assert not env.source.calls
    set_clock(env, '09:30:00')
    job = monitor.tick_automatic(at=env.clock[0], monotonic=53)
    assert job and len(env.source.calls) == 1
    assert not monitor.tick_automatic(at=env.clock[0], monotonic=83)
    assert len(env.source.calls) == 1


def frozen(env):
    enable(env)
    job_id = tick(env)
    job = tasks.claim_next('guard-test')
    assert job['job_id'] == job_id
    return job, json.loads(job['parameters_json'])


def test_stable_roster_reused_only_on_same_handle_and_without_commits(monitored, monkeypatch):
    job, params = frozen(monitored)
    calls = []
    original = monitor._verify_scope

    def count(*args):
        calls.append(1)
        return original(*args)

    monkeypatch.setattr(monitor, '_verify_scope', count)
    with core.connect() as reader:
        check = monitor._capture_guard(reader, job, params)
        for _ in range(57):
            check()
            assert not reader.in_transaction
        assert len(calls) == 1
        with core.connect() as other:
            other.execute('UPDATE job SET lease_expires_at_ms=123 WHERE job_id=?', (job['job_id'],))
        check()
        assert len(calls) == 2
        with core.connect() as other:
            other.execute('DELETE FROM watchlist_item')
        with pytest.raises(ValueError, match='关注范围'):
            check()
    assert len(calls) == 3


def test_guard_still_checks_clock_lease_and_inflight_edits(monitored, monkeypatch):
    job, params = frozen(monitored)
    with core.connect() as reader:
        check = monitor._capture_guard(reader, job, params)
        check()
        monitored.clock[0] += timedelta(seconds=120)
        with pytest.raises(ValueError, match='过期'):
            check()
        monitored.clock[0] -= timedelta(seconds=120)
        original = monitor._guard
        def changed(*args, **kwargs):
            value = original(*args, **kwargs)
            if kwargs.get('_scope_checked'):
                with core.connect() as other:
                    other.execute("UPDATE job SET lease_owner='changed' WHERE job_id=?", (job['job_id'],))
            return value
        monkeypatch.setattr(monitor, '_guard', changed)
        with pytest.raises(tasks.TaskCancelled):
            check()


def test_capture_guard_rejects_open_transaction(monitored):
    job, params = frozen(monitored)
    with core.connect() as reader:
        check = monitor._capture_guard(reader, job, params)
        reader.execute('BEGIN')
        with pytest.raises(RuntimeError, match='事务'):
            check()
