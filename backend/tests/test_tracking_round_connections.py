"""Synthetic stock reviews exercise the actual follow-up, HTTP and SQLite paths."""
import asyncio
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app import core
from app.infrastructure import database
from app.services import supplement_access as access, task_service, tracking, workspace_automation, workspace_common
from test_workspace import ws, add_one, advance, make_strategy


def assert_closed(connections):
    for connection in set(connections):
        with pytest.raises(sqlite3.ProgrammingError, match='closed'):
            _ = connection.in_transaction


@pytest.fixture
def review(ws, monkeypatch):
    _, client = ws
    positive = {'field': 'close', 'op': '>', 'value': 0}
    run, _ = add_one(client, make_strategy(client, positive, {'alerts': [positive]}))
    phases = []
    policy = tracking._policy_at
    def observe(c, row, day):
        if phases and phases[-1][0] != row['round_id']:
            assert_closed([phases[-1][3]])
        phases.append((row['round_id'], day, c.in_transaction, c))
        return policy(c, row, day)
    monkeypatch.setattr(tracking, '_policy_at', observe)
    yield run, phases
    assert_closed([p[3] for p in phases])


def test_only_sync_followup_reuses_one_handle_per_round(ws, review):
    market, client = ws
    run, phases = review
    tracking.add_tracking({'run_id': run['run_id'], 'instrument_ids': list(market.data)})
    advance(market, 72)
    result = workspace_automation.run_after_sync('fixture-job')[0]['tracking_review']
    assert result['reviewed'] == 6
    rounds = list(dict.fromkeys(p[0] for p in phases))
    assert len(rounds) == len({p[3] for p in phases}) == 2
    assert [p[:3] for p in phases] == [(r, d, write) for r in rounds for d in market.days[70:73] for write in (False, True)]
    assert all(len({p[3] for p in phases if p[0] == r}) == 1 for r in rounds)
    assert_closed([p[3] for p in phases])
    assert tracking.review_tracking({'request_key': 'fixture-job:tracking-review'}) == result
    assert len(phases) == 12
    forged = {'request_key': 'forged:tracking-review', 'reuse_round_connection': True, 'after_sync': True}
    response = client.post('/api/v1/tracking-rounds/review', json=forged)
    assert response.status_code == 200 and response.json()['skipped'] == 6
    assert len({p[3] for p in phases[12:]}) == 12
    assert tracking.review_tracking(dict(forged, request_key='manual:tracking-review'))['skipped'] == 6
    assert len({p[3] for p in phases[24:]}) == 12


def test_request_lease_preserves_close_before_compute_and_rejects_late_write(review, monkeypatch):
    _, phases = review
    replay = tracking._level_replay
    async def scenario():
        async with access.supplement_write_access() as lease:
            assert tracking.review_tracking_after_sync('bound')['reviewed'] == 1
            assert phases[0][3] is not phases[1][3]
            def close_request(*args):
                assert_closed([p[3] for p in phases])
                lease.close()
                return replay(*args)
            monkeypatch.setattr(tracking, '_level_replay', close_request)
            with pytest.raises(ValueError, match='HTTP请求已结束'):
                tracking._review_tracking_impl(reuse_round_connection=True)
            assert len(phases) == 3
    asyncio.run(scenario())


@pytest.mark.parametrize('cancel', [False, True])
def test_prefix_visible_failure_rolls_back_and_retry_rechecks_history(ws, review, monkeypatch, cancel):
    market, _ = ws
    _, phases = review
    advance(market, 72)
    replay = tracking._level_replay
    def dates(c):
        return [r[0] for r in c.execute("SELECT business_date FROM tracking_event WHERE event_type='review' ORDER BY 1")]
    def between_phases(row, policy, day, *args):
        assert not phases[-1][3].in_transaction
        with core.connect() as other:
            other.execute('PRAGMA busy_timeout=0')
            other.execute('BEGIN IMMEDIATE')
            assert dates(other) == market.days[70:market.days.index(day)]
            job = other.execute("SELECT job_id FROM job WHERE kind='tracking_review' AND status='running'").fetchone()[0]
            other.execute('UPDATE job SET lease_expires_at_ms=lease_expires_at_ms+1 WHERE job_id=?', (job,))
            other.commit()
            assert tuple(other.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()) == (0, 0, 0)
            if day == market.days[72] and not cancel:
                other.execute("DELETE FROM retention_pin WHERE owner_kind='tracking' AND snapshot_id='raw'")
                other.execute("""CREATE TRIGGER fail_alert BEFORE INSERT ON tracking_event
                    WHEN NEW.event_type='alert' BEGIN SELECT RAISE(ABORT,'synthetic alert'); END""")
        if day == market.days[72] and cancel:
            task_service.change_task(job, 'cancel')
        return replay(row, policy, day, *args)
    monkeypatch.setattr(tracking, '_level_replay', between_phases)
    with pytest.raises(HTTPException if cancel else sqlite3.IntegrityError,
                       match='任务已取消' if cancel else 'synthetic alert'):
        tracking.review_tracking_after_sync('first')
    assert_closed([p[3] for p in phases])
    monkeypatch.setattr(tracking, '_level_replay', replay)
    with core.connect() as c:
        assert dates(c) == market.days[70:72]
        assert tuple(c.execute("SELECT status,lease_owner FROM job WHERE kind='tracking_review'").fetchone()) == (
            'cancelled' if cancel else 'failed', None)
        assert not c.execute("SELECT 1 FROM retention_pin WHERE owner_kind='request'").fetchone()
        if not cancel:
            assert not c.execute("SELECT 1 FROM retention_pin WHERE owner_kind='tracking' AND snapshot_id='raw'").fetchone()
            c.execute('DROP TRIGGER fail_alert')
    with pytest.raises(HTTPException) as duplicate:
        tracking.review_tracking_after_sync('first')
    assert duplicate.value.status_code == 409
    phase_count = len(phases)
    retry = tracking.review_tracking_after_sync('second')
    assert (retry['reviewed'], retry['skipped']) == (1, 2)
    assert tracking.review_tracking_after_sync('second') == retry
    assert len(phases) == phase_count + 6
    with core.connect() as c:
        assert dates(c) == market.days[70:73]
        assert c.execute("SELECT 1 FROM retention_pin WHERE owner_kind='tracking' AND snapshot_id='raw'").fetchone()


def test_heartbeat_can_renew_during_computation(review, monkeypatch):
    tick, renewed = threading.Event(), threading.Event()
    class Clock(threading.Event):
        first = True
        def wait(self, timeout):
            if self.first:
                self.first = False
                return not tick.wait(5)
            renewed.set()
            return super().wait(timeout)
    monkeypatch.setattr(workspace_common, 'threading', SimpleNamespace(Event=Clock, Thread=threading.Thread))
    replay = tracking._level_replay
    def compute(*args):
        with core.connect() as c:
            c.execute("UPDATE job SET lease_expires_at_ms=1 WHERE kind='tracking_review'")
        tick.set()
        assert renewed.wait(5)
        with core.connect() as c:
            assert c.execute("SELECT lease_expires_at_ms FROM job WHERE kind='tracking_review'").fetchone()[0] > core.now_ms()
        return replay(*args)
    monkeypatch.setattr(tracking, '_level_replay', compute)
    assert tracking.review_tracking_after_sync('pulse')['reviewed'] == 1


def test_every_phase_checks_access_and_migrations_even_on_reuse(ws):
    with patch.object(access, 'supplement_request_access', wraps=access.supplement_request_access) as guard, \
         patch.object(database, 'ensure_ready', wraps=database.ensure_ready) as ready:
        with database.round_connections() as phase:
            def try_phase():
                with phase():
                    pytest.fail('round handle escaped its owner')
            with ThreadPoolExecutor(max_workers=1) as pool, pytest.raises(RuntimeError, match='线程和轮次'):
                pool.submit(try_phase).result(timeout=5)
            assert guard.call_count == ready.call_count == 0
            with phase() as first:
                assert [first.execute('PRAGMA '+k).fetchone()[0] for k in
                        ('foreign_keys', 'recursive_triggers', 'busy_timeout', 'synchronous')] == [1, 1, 10000, 2]
            with phase() as second:
                assert first is second and not second.in_transaction
            assert guard.call_count == ready.call_count == 2
        assert_closed([first])
        with pytest.raises(RuntimeError, match='线程和轮次'):
            try_phase()
