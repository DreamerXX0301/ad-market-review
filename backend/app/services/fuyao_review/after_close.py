"""One optional market-wide anomaly request from an authorized post-close chain."""
from __future__ import annotations

import json
import os

from app import core
from app.adapters.providers import ProviderError, provider_connection_scope
from app.hosted import hosted_site
from app.services import source_service as sources, task_service as tasks
from .collect import _provider_failure, collect_section
from .jobs import market_inputs, source_state
from .store import OPERATION, bind, head, load, save, slot

MARKER = 'after_close_anomaly'
VERSION = 'market-anomaly-v1'


def enabled():
    return os.environ.get('SHIXU_AFTER_CLOSE_ANOMALY') == '1' and not hosted_site()


def freeze():
    if enabled():
        with core.connect() as db:
            revision, _ = source_state(db)
        if revision:
            return {MARKER: {'version': VERSION, 'credential_hash': revision}}
    return {}


def _owned(db, job):
    row = db.execute('SELECT * FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
    if row and row['status'] == 'paused':
        raise tasks.TaskPaused()
    if (not row or row['status'] != 'running' or not job.get('lease_owner')
            or row['lease_owner'] != job['lease_owner'] or (row['lease_expires_at_ms'] or 0) <= core.now_ms()):
        raise tasks.TaskCancelled()
    if (row['kind'] != 'source_check' or row['target_date'] != job['target_date']
            or row['parameters_json'] != job['parameters_json']
            or row['parameters_hash'] != core.digest(json.loads(job['parameters_json']))):
        raise ValueError('盘面补充任务已变更')


def _guard(db, job, params, key, base):
    _owned(db, job)
    parent = db.execute("""SELECT j.parameters_json,j.parameters_hash FROM job j
        WHERE j.job_id=? AND j.kind='increment' AND j.status IN ('succeeded','partial','no_change')
        AND EXISTS (SELECT 1 FROM job_event WHERE job_id=j.job_id AND stage='chain_authorized')
        AND EXISTS (SELECT 1 FROM job_event WHERE job_id=j.job_id AND stage='chain_target_frozen'
                    AND json_extract(details_json,'$.target_date')=?)""",
        (params.get('parent_sync_job_id'), job['target_date'])).fetchone()
    root = json.loads(parent['parameters_json']) if parent else {}
    grant = params[MARKER]
    if (not enabled() or params.get('operation') != 'market_supplement' or params.get('source_id') != 'fuyao'
            or params.get('year_history') is not False or params.get('recent_days') != 1
            or not parent or core.digest(root) != parent['parameters_hash']
            or root.get('source_id') != 'fuyao' or root.get('data_chain_version') != 'sector-charts-increment-v1'
            or job['target_date'] > root.get('sync_completion_date', '')
            or not isinstance(grant, dict) or root.get(MARKER) != grant or grant.get('version') != VERSION
            or not grant.get('credential_hash') or source_state(db)[0] != grant['credential_hash']
            or head(db, key).get('sha') != base):
        raise ValueError('盘后授权或资料已变更')
    if db.execute("""SELECT 1 FROM job WHERE kind='source_check' AND status IN ('queued','running','paused')
                     AND json_extract(parameters_json,'$.operation')=?
                     AND json_extract(parameters_json,'$.slot')=?""", (OPERATION, key)).fetchone():
        raise ValueError('当日另有资料请求')


@provider_connection_scope()
def _run(job, params):
    day = job['target_date']
    key = slot('day', day)
    with core.connect() as db:
        saved = head(db, key)
    base = saved.get('sha')
    sections = load(key, base)
    old = sections.get('anomaly')
    if old and old.get('start') == day == old.get('end'):
        return '已复用当日异动解读 ' + str(len(old['items'])) + ' 条', False
    _, snapshot, master = market_inputs('day_anomaly', day, None, [])
    if core.get_market().status().get('data_end') != day:
        return '行情已切换，未补取历史异动', True

    def guard():
        with core.connect() as db:
            db.execute('BEGIN')
            _guard(db, job, params, key, base)

    guard()
    client, revision = sources._session('fuyao')
    if core.digest(revision) != params[MARKER]['credential_hash']:
        raise ValueError('凭据已变更')
    with core.connect() as db:
        db.execute('BEGIN IMMEDIATE')
        _guard(db, job, params, key, base)
        # An interrupted transport must not spend the same chain's allowance twice.
        if db.execute("SELECT 1 FROM job_event WHERE job_id=? AND stage='anomaly_attempt'",
                      (job['job_id'],)).fetchone():
            return '当日异动请求曾中断，未重复调用', True
        tasks.append_event(db, job['job_id'], 'anomaly_attempt', '按首次发布日期一次补取全市场异动解读')
    plan = {'action': 'day_anomaly', 'date': day, 'instrument_id': None, 'snapshot_id': snapshot, 'base': base}
    part = collect_section('anomaly', client, guard, plan, old, master, max_attempts=1, timeout=6)
    sha = save(key, {**sections, 'anomaly': part})
    if core.get_market().status().get('snapshot_id') != snapshot:
        raise ValueError('行情已切换')
    message = f"当日异动解读 {len(part['items'])} 条"
    if part.get('warning'):
        message += '，' + part['warning']
    with core.connect() as db:
        db.execute('BEGIN IMMEDIATE')
        _guard(db, job, params, key, base)
        last = {'task_id': job['job_id'], 'status': 'partial' if part.get('warning') else 'succeeded',
                'at_ms': part['fetched_at_ms'], 'action': 'day_anomaly', 'message': message,
                'succeeded': ['anomaly']}
        failures = {k: v for k, v in saved.get('failures', {}).items() if k != 'anomaly'}
        bind(db, key, {'sha': sha, 'last': last, 'failures': failures})
        tasks.append_event(db, job['job_id'], VERSION, message, 'warning' if part.get('warning') else 'info',
                           details={'sha256': sha, 'replaced': base, 'date': day})
    return None


def supplement(job):
    """A missing interpretation does not invalidate the published price generation."""
    params = json.loads(job['parameters_json'])
    if MARKER not in params:
        return
    try:
        result = _run(job, params)
        if not result:
            return
        message, warning = result
    except (tasks.TaskPaused, tasks.TaskCancelled):
        raise
    except ProviderError as exc:
        message, warning = '未补取异动解读，' + _provider_failure(exc)[0], True
    except Exception:
        message, warning = '当日异动解读未通过授权、日期或资料核验，保留原资料', True
    with core.connect() as db:
        db.execute('BEGIN IMMEDIATE')
        _owned(db, job)
        tasks.append_event(db, job['job_id'], VERSION, message, 'warning' if warning else 'info')
