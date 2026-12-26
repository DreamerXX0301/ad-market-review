"""Local-only grants for hourly collection on every Beijing calendar day."""
from __future__ import annotations

import json
import time

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app import core
from app.hosted import hosted_site
from app.services import news_plan, sync_clock, task_service as tasks
from app.services.fuyao_review.jobs import source_state
from app.services.fuyao_review.store import bind, head
from app.services.increment_access import require_business_unlocked
from .model import CONFIG, HOURS, OPERATION, SOURCES, VERSION, current_slot, slot_key, validate_day

SCHEDULE = 'daily-hourly-v1'
CALENDAR = VERSION + ':calendar'


class Plan(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    enabled: bool
    revision: int = Field(ge=0)


class Request(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    date: str = Field(pattern=r'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    request_key: str = Field(pattern=r'^[A-Za-z0-9_.:-]{1,120}$')


def local():
    if hosted_site():
        raise HTTPException(403, '个股热榜仅限本机使用')


def config(db):
    saved = head(db, CONFIG)
    if not saved:
        return {'enabled': False, 'revision': 0}
    if (not isinstance(saved, dict) or type(saved.get('enabled')) is not bool
            or type(saved.get('revision')) is not int or saved['revision'] < 0):
        raise ValueError('热榜采集设置无法核验')
    return {'enabled': saved['enabled'], 'revision': saved['revision']}


def configure(body):
    local()
    with core.connect() as db:
        db.execute('BEGIN IMMEDIATE')
        require_business_unlocked(db)
        current = config(db)
        if current['revision'] != body.revision:
            raise HTTPException(409, '热榜计划已变化，请刷新后再操作')
        new = {'enabled': body.enabled, 'revision': body.revision + 1}
        bind(db, CONFIG, new)
    return new


def receipt(db, day):
    """Read existing calendar evidence for display, core plans and legacy grants only."""
    for key in (CALENDAR, *news_plan.CALENDAR_KEYS):
        saved = head(db, key)
        if not isinstance(saved, dict):
            continue
        for candidate in (saved, saved.get('last_ready')):
            if news_plan.verified_calendar(candidate, day):
                return candidate
    return {}


def checkpoint(task_id):
    return VERSION + ':pending:' + task_id


def discard_checkpoint(db, task_id):
    db.execute('DELETE FROM platform_setting WHERE key=?', (checkpoint(task_id),))


def job_for(db, day, slot):
    row = db.execute("""SELECT job_id AS task_id, status, phase, error_summary, accepted_batches AS progress
        FROM job WHERE target_date=? AND kind='source_check' AND json_extract(parameters_json,'$.operation')=?
        AND json_extract(parameters_json,'$.slot')=? ORDER BY created_at_ms DESC LIMIT 1""",
                     (day, OPERATION, slot)).fetchone()
    return dict(row) if row else None


def validate_grant(db, plan, day):
    local()
    now = sync_clock.local_now()
    if (plan.get('version') != VERSION or plan.get('operation') != OPERATION
            or plan.get('source_id') != 'popularity-public' or plan.get('sources') != list(SOURCES)
            or plan.get('mode') not in ('manual', 'auto') or plan.get('date') != day
            or day != now.date().isoformat() or plan.get('slot') != current_slot(now)):
        raise HTTPException(409, '热榜时段已过或范围已变化，未跨档采集')
    if plan['mode'] == 'auto':
        saved = config(db)
        if not saved['enabled'] or saved['revision'] != plan.get('revision') or plan['slot'] not in HOURS:
            raise HTTPException(409, '个股热榜计划已关闭或修订，停止采集')
        if 'schedule' not in plan:
            # Older grants were tied to a verified 09:00–15:00 trading session.
            cal = receipt(db, day)
            if (not '09:00' <= plan['slot'] <= '15:00' or day not in cal.get('days', [])
                    or cal['source_sha256'] != plan.get('calendar_sha256')):
                raise HTTPException(409, '原热榜任务的交易日回执或时段已变化，停止采集')
        elif plan['schedule'] != SCHEDULE:
            raise HTTPException(409, '热榜任务的采集时段无法核验')


def guard_creation(db, plan, day, retry_of):
    validate_grant(db, plan, day)
    slot = plan['slot']
    if retry_of or head(db, slot_key(day, slot)) or job_for(db, day, slot):
        raise HTTPException(409, '当前热榜档位已有记录或任务，请查看原任务，下一档可再采集')
    if plan['credential_hash'] != source_state(db)[0]:
        raise HTTPException(409, '同花顺来源配置已变化，请重新提交')


def create(body: Request, *, auto=None):
    local()
    day = validate_day(body.date)
    key = VERSION + (':auto:' if auto else ':user:') + body.request_key
    with core.connect() as db:
        db.execute('BEGIN')
        prior = db.execute('SELECT job_id, target_date, parameters_json FROM job WHERE request_key=?',
                           (key,)).fetchone()
        revision, gap = source_state(db)
    if prior:
        if prior['target_date'] != day or json.loads(prior['parameters_json']).get('operation') != OPERATION:
            raise HTTPException(409, '该请求标识已用于其他任务')
        return tasks.task_view(prior['job_id'], view='workbench')
    slot = auto['slot'] if auto else current_slot(sync_clock.local_now())
    parameters = {'version': VERSION, 'operation': OPERATION, 'source_id': 'popularity-public',
                  'sources': list(SOURCES), 'date': day, 'slot': slot,
                  'mode': 'auto' if auto else 'manual', 'credential_hash': revision, 'ths_gap': gap,
                  'revision': auto['revision'] if auto else None}
    if auto:
        parameters['schedule'] = SCHEDULE
    result = tasks.create_task('source_check', parameters, target_date=day, request_key=key)
    return tasks.task_view(result['task_id'], view='workbench')


def tick():
    if hosted_site():
        return False
    now = sync_clock.local_now()
    day, slot = now.date().isoformat(), current_slot(now)
    # A cached hour list can still be stamped yesterday in the first seconds
    # after midnight. Give sources one minute to roll over before the only
    # automatic attempt. Manual requests keep the original five-minute window.
    if slot not in HOURS or (slot == '00:00' and now.minute == 0):
        return False
    with core.connect() as db:
        db.execute('BEGIN')
        setting = config(db)
        if (not setting['enabled'] or head(db, slot_key(day, slot)) or job_for(db, day, slot)):
            return False
    create(Request(date=day, request_key=f'{day}:{slot}'),
           auto={'revision': setting['revision'], 'slot': slot})
    return True


class Schedule:
    def __init__(self):
        self.next_check = 0

    def due(self):
        if time.monotonic() < self.next_check:
            return False
        self.next_check = time.monotonic() + 5
        return tick()
