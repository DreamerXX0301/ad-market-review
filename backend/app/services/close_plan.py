"""Fixed Beijing slots for the opt-in split plan. No generic task creator or timer."""
from __future__ import annotations

import json

from app.core import connect, digest, dumps, new_id
from app.hosted import hosted_site
from . import task_service as tasks
from .sync_clock import local_now

PLAN = 'split-close-v1'
OPERATION = 'post_close_check'
PROBES = ('15:30', '15:45', '16:15')
DRAGON = ('17:00', '17:15', '17:45', '18:30')
EVENING = ('20:00', '20:30', '21:00')
SLOTS = {'probe': PROBES, 'dragon': DRAGON, 'evening': EVENING}
BOUNDARIES = PROBES + DRAGON + EVENING
NOTICE_LIMIT = 30
RESULT = 'post_close_result'
LABELS = {'probe': '收盘行情试查', 'dragon': '龙虎榜分项核验', 'evening': '晚间异动与公告'}
# The download API currently provides a URL, not a verifiable end-of-day
# settlement receipt. A successful early observation is never a publication.
FORMAL = DRAGON[0]


def selected(config):
    return config.get('plan') == PLAN and config.get('time') == PROBES[0]


def enabled(config):
    return selected(config) and config['enabled'] and not hosted_site()


def key(day, stage, slot):
    return ':'.join((PLAN, day, stage, slot))


def slot_for(stage, clock):
    # Only the most recent due slot of a family can be registered on wake.
    if (stage == 'probe' and clock >= FORMAL or
            stage == 'dragon' and clock >= EVENING[0] or clock > EVENING[-1]):
        return None
    return next((s for s in reversed(SLOTS[stage]) if s <= clock), None)


def _calendar_ok(record, day):
    return (record.get('state') == 'ready' and record.get('date') == day and day in record.get('days', [])
            and record.get('source_id') == 'fuyao' and len(record.get('source_sha256') or '') == 64)


def _rows(db, day, stage):
    keys = [key(day, stage, slot) for slot in SLOTS[stage]]
    return db.execute(
        'SELECT job_id,status,request_key FROM job WHERE request_key IN (' +
        ','.join('?' for _ in keys) + ') ORDER BY request_key DESC', keys).fetchall()


def _symbols(db, day):
    from .stock_prepare import SYMBOL, _roster
    watch = [row[0] for row in db.execute(
        'SELECT instrument_id FROM watchlist_item WHERE added_business_date<=? '
        'ORDER BY created_at_ms DESC,instrument_id LIMIT ?', (day, NOTICE_LIMIT)) if SYMBOL.fullmatch(row[0])]
    return list(dict.fromkeys(watch + _roster(db, day)))[:NOTICE_LIMIT]


def _stopped(db, day, stage):
    rows = _rows(db, day, stage)
    if any(r['status'] in ('failed', 'paused', 'cancelled') for r in rows):
        return True
    if stage == 'dragon' and any(r['status'] == 'succeeded' for r in rows):
        return True
    return False


def _register(day, stage, slot, revision, calendar):
    """Recheck calendar, opt-in, snapshot and slot together with the durable receipt."""
    from . import automatic_tasks as auto
    from .sync_progress import lock_record
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        config = auto._settings(db)
        now = local_now()
        saved = auto._json(db, auto.CALENDAR_KEY, {})
        if (config['revision'] != revision or not enabled(config['after_close'])
                or not _calendar_ok(saved, day) or saved['source_sha256'] != calendar.get('source_sha256')
                or now.date().isoformat() != day or slot_for(stage, now.strftime('%H:%M')) != slot
                or _stopped(db, day, stage)):
            return
        lock = lock_record(db)
        if lock and not lock.get('background'):
            return
        head = tasks.initialization_state(db)
        if not head['main_published'] or (head['data_end'] >= day if stage == 'probe' else head['data_end'] != day):
            return
        if stage == 'probe' and auto._existing(db, 'after_close', day):
            return
        request_key = key(day, stage, slot)
        if any(r['request_key'] >= request_key or r['status'] in ('queued', 'running')
               for r in _rows(db, day, stage)):
            return
        lineage = db.execute("SELECT json_extract(lineage_json,'$.market_snapshot_id') "
                             "FROM dataset_snapshot WHERE snapshot_id=?", (head['published_snapshot_id'],)).fetchone()
        parameters = {'operation': OPERATION, 'version': PLAN, 'stage': stage, 'slot': slot,
                      'source_id': 'fuyao', 'snapshot_id': head['published_snapshot_id'], 'generation': lineage[0],
                      'calendar_sha256': saved['source_sha256'], 'revision': revision}
        if stage == 'evening':
            from . import notice_fallback
            from .abnormal_review import after_close
            parameters[after_close.MARKER] = after_close.VERSION
            parameters['symbols'] = _symbols(db, day)
            parameters.update(notice_fallback.freeze(db))
        tasks._guard_collection_source('source_check', parameters)
        job_id = new_id('job')
        db.execute("""INSERT INTO job(job_id,request_key,logical_key,kind,target_date,parameters_json,
                      parameters_hash,status,planned_batches,created_at_ms)
                      VALUES(?,?,?,'source_check',?,?,?,'queued',100,?)""",
                   (job_id, request_key, digest({'key': request_key, 'parameters': parameters}),
                    day, dumps(parameters), digest(parameters), tasks.now_ms()))
        tasks.append_event(db, job_id, 'queued', slot + ' ' + LABELS[stage] + '已排队，继续使用已发布的数据',
                           details={'version': PLAN, 'date': day, 'slot': slot, 'stage': stage,
                                    'calendar_sha256': saved['source_sha256']})
        return job_id


def schedule(config, observed):
    """Return new auxiliary ids and whether the normal increment is due."""
    from . import automatic_tasks as auto
    day, clock = observed.date().isoformat(), observed.strftime('%H:%M')
    if not enabled(config['after_close']) or not PROBES[0] <= clock <= EVENING[-1]:
        return [], False
    stage = 'probe' if clock < FORMAL else 'dragon' if clock < EVENING[0] else 'evening'
    slot = slot_for(stage, clock)
    with connect() as db:
        head = tasks.initialization_state(db)
        if not head['main_published']:
            return [], clock >= FORMAL
        if any(r['status'] in ('paused', 'cancelled') for r in _rows(db, day, 'probe')):
            return [], False
        need_main = clock >= FORMAL and head['data_end'] < day
        if need_main:
            return [], True
        existing = _rows(db, day, stage)
        if any(r['request_key'] >= key(day, stage, slot) for r in existing) or _stopped(db, day, stage):
            return [], False
        if stage == 'probe' and (head['data_end'] >= day or auto._existing(db, 'after_close', day)):
            return [], False
        from .sync_progress import lock_record
        lock = lock_record(db)
        if lock and not lock.get('background'):
            return [], False
    try:
        calendar = auto._calendar('after_close', day, observed)
    except Exception:
        calendar = {}
    if not _calendar_ok(calendar, day):
        days = calendar.get('days') or []
        closed = bool(days and days[0] <= day <= days[-1] and day not in days)
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            auto._state(db, 'after_close', day, 'not_trading' if closed else 'calendar_unknown',
                        '正式交易日历确认当天休市' if closed else '交易日未核验，保留上次结果', observed)
        return [], False
    job_id = _register(day, stage, slot, config['revision'], calendar)
    return ([job_id] if job_id else []), False


def after_publication(job):
    """Let the same worker see the board window before it starts the sector batch."""
    if json.loads(job['parameters_json']).get('close_plan') != PLAN:
        return
    from .automatic_tasks import _settings
    with connect() as db:
        config = _settings(db)
    observed = local_now()
    if observed.date().isoformat() == json.loads(job['parameters_json']).get('sync_completion_date'):
        schedule(config, observed)


class Expired(Exception):
    pass


def _guard(db, job, params):
    from . import automatic_tasks as auto
    owner = db.execute('SELECT status,lease_owner FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
    if not owner or owner['status'] != 'running' or owner['lease_owner'] != job['lease_owner']:
        raise tasks.TaskCancelled()
    day, stamp = job['target_date'], local_now()
    config = auto._settings(db)
    cal = auto._json(db, auto.CALENDAR_KEY, {})
    if (not enabled(config['after_close']) or config['revision'] != params['revision']
            or stamp.date().isoformat() != day
            or slot_for(params['stage'], stamp.strftime('%H:%M')) != params['slot']
            or not _calendar_ok(cal, day) or cal['source_sha256'] != params['calendar_sha256']
            or tasks.initialization_state(db)['published_snapshot_id'] != params['snapshot_id']):
        raise Expired()


def execute(job, progress):
    """Never revive an interrupted network attempt or log supplier exceptions."""
    from . import close_sources
    p = json.loads(job['parameters_json'])
    day, stage, identifier = job['target_date'], p['stage'], job['job_id']
    if (job['kind'] != 'source_check' or p['version'] != PLAN or p['operation'] != OPERATION
            or p['slot'] not in SLOTS[stage] or digest(p) != job['parameters_hash']
            or job['request_key'] != key(day, stage, p['slot']) or job.get('retry_of_job_id')):
        raise ValueError('盘后查新任务与冻结计划不一致')

    def guard(db=None):
        if db is not None:
            _guard(db, job, p)
        else:
            with connect() as current:
                _guard(current, job, p)

    try:
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            guard(db)
            if db.execute("SELECT 1 FROM job_event WHERE job_id=? AND stage='post_close_started'", (identifier,)).fetchone():
                raise Expired()
            tasks.append_event(db, identifier, 'post_close_started', LABELS[stage] + '开始核验')
        progress(LABELS[stage], 1)
        result = {'probe': close_sources.probe, 'dragon': close_sources.dragon,
                  'evening': close_sources.evening}[stage](job, p, guard)
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            guard(db)
            tasks.append_event(db, identifier, RESULT, result['message'], details=result)
        status = 'succeeded' if result['ready'] else 'partial'
        from .abnormal_review import after_close
        tasks.finish(identifier, status, result['message'], lease_owner=job['lease_owner'],
                     on_finish=after_close.on_finish(job))
    except Expired:
        tasks.finish(identifier, 'partial', '窗口、授权或行情版本已变化，未继续请求', lease_owner=job['lease_owner'])
    except (tasks.TaskCancelled, tasks.TaskPaused):
        raise
    except Exception:
        # Errors that are not validated source gaps consume this family's attempt.
        tasks.finish(identifier, 'failed', LABELS[stage] + '未完成', '请在数据中心检查来源及权限',
                     lease_owner=job['lease_owner'])
