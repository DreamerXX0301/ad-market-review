"""A bounded child of a newly authorized close, never an independent timer."""
from __future__ import annotations

import json

from app import core
from app.hosted import hosted_site
from app.services import automatic_tasks as auto, close_plan, sync_progress, task_service as tasks
from app.services.sync_clock import local_now
from . import jobs, store

VERSION = 'close-abnormal-v1'
MARKER = 'abnormal_review_version'
GRANT = 'scheduled_review'
QUEUED = 'close_abnormal_queued'
STARTED = 'close_abnormal_started'
FIXED = 'fixed'


class Expired(Exception):
    pass


def key(day, slot):
    return f'{VERSION}:{day}:{slot}'


def _authorization(db, day, slot):
    """Only the enabled, due, local plan and its verified trading-day receipt."""
    now = local_now()
    config = auto._settings(db)
    close = config['after_close']
    calendar = auto._json(db, auto.CALENDAR_KEY, {})
    if (hosted_site() or now.date().isoformat() != day or not close['enabled']
            or not close_plan._calendar_ok(calendar, day)
            or auto.due_state('after_close', close, now) != 'due'):
        raise Expired()
    if slot == FIXED:
        if close_plan.selected(close):
            raise Expired()
    elif (not close_plan.selected(close) or slot not in close_plan.EVENING
          or close_plan.slot_for('evening', now.strftime('%H:%M')) != slot):
        raise Expired()
    return config['revision'], calendar


def _parent(db, job, params):
    """Validate the actual worker-owned receipt, not a caller-supplied request key."""
    if (job.get('retry_of_job_id') or params.get(MARKER) != VERSION
            or core.digest(params) != job['parameters_hash']):
        raise Expired()
    if job['kind'] == 'increment':
        day, slot = params['sync_completion_date'], FIXED
        if job['request_key'] != auto.request_key('after_close', day) or params.get('close_plan'):
            raise Expired()
        receipt = db.execute("""SELECT details_json FROM job_event
            WHERE job_id=? AND stage='automatic_schedule' ORDER BY seq LIMIT 1""", (job['job_id'],)).fetchone()
        if not receipt or sync_progress.chain_stop_action(db, job):
            raise Expired()
        proof = json.loads(receipt[0])
        if (proof.get('schedule') != 'after_close' or proof.get('date') != day
                or proof.get('version') != auto.VERSION):
            raise Expired()
        revision, sha = proof['configuration_revision'], proof['calendar_source_sha256']
    else:
        day, slot = job['target_date'], params['slot']
        if (job['kind'] != 'source_check' or params.get('operation') != close_plan.OPERATION
                or params.get('stage') != 'evening' or params.get('version') != close_plan.PLAN
                or slot not in close_plan.EVENING or job['request_key'] != close_plan.key(day, 'evening', slot)):
            raise Expired()
        revision, sha = params['revision'], params['calendar_sha256']
    current, calendar = _authorization(db, day, slot)
    if current != revision or calendar['source_sha256'] != sha:
        raise Expired()
    return day, slot, revision, calendar


def _register(db, parent, params):
    day, slot, revision, calendar = _parent(db, parent, params)
    owner = db.execute("""SELECT 1 FROM job WHERE job_id=? AND kind=? AND request_key=?
        AND parameters_hash=? AND status='running' AND lease_owner=?""",
        (parent['job_id'], parent['kind'], parent['request_key'], parent['parameters_hash'],
         parent['lease_owner'])).fetchone()
    if not owner:
        raise Expired()
    head = tasks.initialization_state(db)
    source = db.execute("""SELECT json_extract(lineage_json,'$.market_snapshot_id')
        FROM dataset_snapshot WHERE snapshot_id=?""", (head['published_snapshot_id'],)).fetchone()
    if (head['data_end'] != day or not source or not source[0]
            or slot != FIXED and (params['snapshot_id'] != head['published_snapshot_id']
                                 or params['generation'] != source[0])):
        raise Expired()
    snapshot = source[0]
    request = key(day, slot)
    if db.execute('SELECT 1 FROM job WHERE request_key=?', (request,)).fetchone():
        return
    # Reuse a manual request. A later split slot can fill gaps after a partial
    # result, but it must not revive a stopped request or repeat a complete one.
    latest = db.execute("""SELECT status,json_extract(parameters_json,'$.snapshot_id') AS snapshot
        FROM job WHERE target_date=? AND kind='source_check' AND json_extract(parameters_json,'$.operation')=?
        ORDER BY created_at_ms DESC,rowid DESC LIMIT 1""", (day, store.OPERATION)).fetchone()
    if latest and (latest['status'] in ('running', 'queued', 'paused', 'cancelled', 'failed')
                   or latest['status'] == 'succeeded' and latest['snapshot'] == snapshot):
        return
    days = [d for d in calendar['days'] if d <= day][-jobs.CALENDAR_LIMIT:]
    if not days or days[-1] != day or days != sorted(set(days)):
        raise Expired()
    plan = jobs.parameters(day, snapshot, days)
    logical = core.digest({'kind': 'source_check', 'target_date': day, 'parameters': plan})
    grant = {'version': VERSION, 'slot': slot, 'parent_id': parent['job_id'], 'revision': revision,
             'calendar_sha256': calendar['source_sha256'], 'published_snapshot_id': head['published_snapshot_id']}
    frozen = {**plan, GRANT: grant}
    tasks._guard_collection_source('source_check', frozen)
    identifier = core.new_id('job')
    db.execute("""INSERT INTO job(job_id,request_key,logical_key,kind,target_date,parameters_json,
        parameters_hash,status,planned_batches,created_at_ms)
        VALUES(?,?,?,'source_check',?,?,?,'queued',100,?)""",
        (identifier, request, logical, day, core.dumps(frozen), core.digest(frozen), tasks.now_ms()))
    tasks.append_event(db, identifier, 'queued', '盘后核对严重异动并测算收盘参考价', details=grant)
    tasks.append_event(db, parent['job_id'], QUEUED, '异动提醒已排队，已发布行情可继续使用',
                       details={'review_task_id': identifier, 'date': day, 'slot': slot})


def on_finish(parent):
    """Called inside the parent's successful finish transaction. SQLite only."""
    params = json.loads(parent['parameters_json'])
    if params.get(MARKER) != VERSION:
        return None

    def register(db):
        db.execute('SAVEPOINT close_abnormal')
        try:
            _register(db, parent, params)
        except Exception as exc:
            # Never undo the close, its notices or a previous day's evidence.
            db.execute('ROLLBACK TO close_abnormal')
            text = ('授权、日期或行情已变化，未安排自动核对' if isinstance(exc, Expired)
                    else '自动核对未排队，可在异动与监管页手动核对')
            tasks.append_event(db, parent['job_id'], 'close_abnormal_skipped', text, 'warning')
        finally:
            db.execute('RELEASE close_abnormal')
    return register


def guard(db, job, plan):
    """Recheck before each provider request and inside the final publication."""
    grant = plan[GRANT]
    day, slot = job['target_date'], grant['slot']
    revision, calendar = _authorization(db, day, slot)
    head = tasks.initialization_state(db)
    if (grant['version'] != VERSION or job['request_key'] != key(day, slot) or job.get('retry_of_job_id')
            or grant['revision'] != revision or grant['calendar_sha256'] != calendar['source_sha256']
            or plan['days'] != [d for d in calendar['days'] if d <= day][-jobs.CALENDAR_LIMIT:]
            or head['published_snapshot_id'] != grant['published_snapshot_id'] or head['data_end'] != day):
        raise Expired()
    receipt = db.execute("""SELECT 1 FROM job j JOIN job_event e USING(job_id)
        WHERE j.job_id=? AND j.status IN ('succeeded','partial','no_change') AND e.stage=?
        AND json_extract(e.details_json,'$.review_task_id')=?""",
        (grant['parent_id'], QUEUED, job['job_id'])).fetchone()
    if not receipt:
        raise Expired()
    if slot == FIXED:
        lock = sync_progress.lock_record(db)
        if lock and lock['root_task_id'] == grant['parent_id'] and lock.get('stop_action'):
            raise Expired()


def begin(db, job):
    """A lease lost after the first request must not replay that slot."""
    if db.execute('SELECT 1 FROM job_event WHERE job_id=? AND stage=?',
                  (job['job_id'], STARTED)).fetchone():
        raise Expired()
    tasks.append_event(db, job['job_id'], STARTED, '开始本次盘后异动核对，已核验的资料将复用')
