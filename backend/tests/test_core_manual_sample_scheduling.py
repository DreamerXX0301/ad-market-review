"""Competing automatic jobs enter the same single worker with different deadlines."""
from datetime import timedelta
import json

import pytest

from app import core, worker
from app.services import core_observation_sampling as sampling, intraday_service, sync_clock, task_service
from test_core_observation_manual import A_STOCK, add_stock, manual_env, settings
from test_intraday_monitor import monitored, set_clock
from test_workspace import ws


@pytest.mark.parametrize(('seconds', 'prequeued', 'expected'), [
    ('03', False, ['core', 'wide']),
    ('15', False, ['wide']),
    ('03', True, ['wide']),
])
def test_worker_prefers_due_sample_only_to_unstarted_wide_capture(manual_env, monkeypatch, seconds, prequeued, expected):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    settings(env, 0, sampling_enabled=True)
    set_clock(env, '10:30:' + seconds)
    monkeypatch.setattr(sync_clock, 'now_china', lambda: env.clock[0])
    monkeypatch.setattr(worker, 'now_ms', lambda: int(env.clock[0].timestamp() * 1000))
    monkeypatch.setattr(worker.signal, 'signal', lambda *_: None)
    executed = []

    def wide_schedule():
        if not intraday_service.slot_for(env.day, env.clock[0], creation=True):
            return
        with core.connect() as db:
            db.execute("""INSERT OR IGNORE INTO job(job_id,request_key,logical_key,kind,requested_by,
                parameters_json,parameters_hash,status,created_at_ms) VALUES('wide','wide','wide','source_check',
                'automatic','{}',?,'queued',?)""", ('b' * 64, int(env.clock[0].timestamp()*1000)))

    original_dispatch = worker.dispatch
    def dispatch(job):
        if job['job_id'] == 'wide':
            executed.append('wide')
            env.clock[0] += timedelta(seconds=40)
            task_service.finish(job['job_id'])
        else:
            assert json.loads(job['parameters_json'])['operation'] == sampling.OPERATION
            executed.append('core')
            original_dispatch(job)
            env.clock[0] += timedelta(seconds=3)

    monkeypatch.setattr(intraday_service, 'tick_automatic', wide_schedule)
    monkeypatch.setattr(worker, 'dispatch', dispatch)
    if prequeued:
        wide_schedule()
    worker.run(once=True)
    worker.run(once=True)
    assert executed == expected
    with core.connect() as db:
        rows = db.execute('SELECT status,slot_key FROM core_observation_sample_batch').fetchall()
        assert [tuple(r) for r in rows] == ([('succeeded', '10:30')] if 'core' in expected else [])
    assert len(env.source.calls) == expected.count('core')
