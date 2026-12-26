"""Lease-checked, crash-safe worker collection. No network inside transactions."""
from __future__ import annotations

import json
import subprocess

from fastapi import HTTPException
import httpx

from app import core
from app.adapters.providers import ProviderError, provider_connection_scope
from app.services import source_service, task_service as tasks
from app.services.fuyao_review.collect import _provider_failure
from app.services.fuyao_review.fields import Invalid
from app.services.fuyao_review.store import bind, head
from . import sources
from .jobs import checkpoint, discard_checkpoint, validate_grant
from .model import LABELS, LIMIT, SOURCES, VERSION, save, slot_key


def _owned(db, job, plan):
    row = db.execute("""SELECT kind, target_date, status, parameters_hash, parameters_json,
        lease_owner, lease_expires_at_ms FROM job WHERE job_id=?""", (job['job_id'],)).fetchone()
    if row and row['status'] == 'paused':
        raise tasks.TaskPaused()
    if (not row or row['status'] != 'running' or not job.get('lease_owner')
            or row['lease_owner'] != job['lease_owner'] or (row['lease_expires_at_ms'] or 0) <= core.now_ms()):
        raise tasks.TaskCancelled()
    if (row['kind'] != 'source_check' or row['parameters_hash'] != core.digest(plan)
            or row['parameters_json'] != job['parameters_json']):
        raise ValueError('热榜任务冻结参数无法核验')
    try:
        validate_grant(db, plan, row['target_date'])
    except HTTPException as exc:
        raise ValueError(exc.detail) from None
    if head(db, slot_key(plan['date'], plan['slot'])):
        raise ValueError('本档热榜已有记录，拒绝覆盖')
    if plan['credential_hash'] and (not source_service.configured(db, 'fuyao') or
            core.digest(source_service._credential_revision(db, 'fuyao')) != plan['credential_hash']):
        raise ValueError('同花顺授权变化，请在下一档重新采集')


def _request(key, plan, guard):
    try:
        data = {'ths': sources.ths, 'em': sources.em, 'cls': sources.cls}[key](plan, guard)
    except (tasks.TaskCancelled, tasks.TaskPaused, HTTPException):
        raise
    except ProviderError as exc:
        return sources.empty(_provider_failure(exc)[0])
    except Invalid as exc:
        return sources.empty(str(exc))
    except (httpx.TimeoutException, subprocess.TimeoutExpired):
        return sources.empty('请求超时，本档不重复请求')
    except (OSError, httpx.HTTPError, subprocess.SubprocessError):
        return sources.empty('来源连接受限或暂时不可用')
    except (ValueError, OverflowError, TypeError, KeyError, RecursionError):
        return sources.empty('来源响应格式无法核验')
    if 0 < len(data['items']) < LIMIT:
        data['error'] = '本档不足 30 名，仅展示已核验的排名'
    return data


@provider_connection_scope()
def execute(job):
    plan = json.loads(job['parameters_json'])
    key = slot_key(plan['date'], plan['slot'])
    pending = checkpoint(job['job_id'])

    def guard():
        with core.connect() as db:
            db.execute('BEGIN')
            _owned(db, job, plan)

    for position, source in enumerate(SOURCES):
        # Reserve the attempt before I/O. A recovered lease must not repeat a
        # request which may already have consumed a provider's quota.
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            _owned(db, job, plan)
            boards = head(db, pending)
            if source in boards:
                continue
            boards[source] = sources.empty('上次请求中断，结果未确认，本档不重复请求')
            bind(db, pending, boards)
        tasks.progress(job['job_id'], 'popularity_' + source, 5 + 30 * position,
                       '正在核对' + LABELS[source] + '热榜', lease_owner=job['lease_owner'])
        boards[source] = _request(source, plan, guard)
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            _owned(db, job, plan)
            bind(db, pending, boards)
    guard()
    sha = save(plan['date'], plan['slot'], plan['mode'], boards)
    valid = sum(len(board['items']) >= LIMIT for board in boards.values())
    status = 'succeeded' if valid == len(SOURCES) else (
        'partial' if any(b['items'] for b in boards.values()) else 'failed')
    message = '，'.join(f"{LABELS[k]} {len(boards[k]['items'])} 只" if not boards[k]['error']
                       else f"{LABELS[k]} · {boards[k]['error']}" for k in SOURCES)

    def commit(db):
        _owned(db, job, plan)
        bind(db, key, {'sha': sha, 'at_ms': max(b['received_ms'] for b in boards.values()),
                       'mode': plan['mode'], 'task_id': job['job_id'], 'status': status})
        discard_checkpoint(db, job['job_id'])
        tasks.append_event(db, job['job_id'], VERSION, message, details={'sha256': sha})

    tasks.finish(job['job_id'], status, message, message if status == 'failed' else None,
                 lease_owner=job['lease_owner'], on_finish=commit)
