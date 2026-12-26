"""Dated public-review plans. A read never starts collection."""
from __future__ import annotations

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app import core
from app.hosted import hosted_site
from app.services import task_service as tasks
from .store import OPERATION, VERSION
from .notice import LIMIT

CALENDAR_LIMIT = 31


class Request(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    date: str = Field(pattern=r'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    request_key: str = Field(pattern=r'^[A-Za-z0-9_.:-]{1,120}$')


def parameters(day, snapshot, days):
    return {'operation': OPERATION, 'version': VERSION, 'source_id': 'abnormal-public',
            'date': day, 'issuer_check_limit': LIMIT, 'days': days, 'snapshot_id': snapshot}


def plan_for(market, day):
    if hosted_site():
        raise HTTPException(403, '请在本机核对异动')
    status = market.status()
    calendar = market.calendar()
    if not status.get('snapshot_id') or day not in calendar or day > status['data_end']:
        raise HTTPException(422, '请选择已发布的行情交易日')
    end = calendar.index(day) + 1
    return parameters(day, status['snapshot_id'], calendar[max(0, end-CALENDAR_LIMIT):end])


def create(body):
    plan = plan_for(core.get_market(), body.date)
    job = tasks.create_task('source_check', plan, target_date=body.date, request_key=VERSION + ':' + body.request_key)
    return tasks.task_view(job['task_id'], view='workbench')
