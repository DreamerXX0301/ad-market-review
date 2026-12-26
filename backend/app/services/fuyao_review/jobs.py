"""Explicit review grants and read-only, generation-scoped projections."""
from __future__ import annotations

import json
import re

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app import core
from app.adapters.providers import quota_day
from app.hosted import hosted_site
from app.services import source_service as sources, task_service as tasks
from .fields import STOCK
from .store import ACTIONS, DETAIL, MORE, OPERATION, SCOPES, VERSION, daily_sections, head, load, project, slot

STALE = '同花顺资料已更新，请刷新后再操作'


class ReviewRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    action: str = Field(max_length=32)
    request_key: str = Field(pattern=r'^[a-zA-Z0-9_.:-]{1,128}$')
    date: str | None = Field(None, pattern=r'^\d{4}-\d{2}-\d{2}$')
    instrument_id: str | None = Field(None, max_length=12)
    instrument_ids: list[str] = Field(default_factory=list, max_length=100)
    item_id: str | None = Field(None, pattern='^[0-9]{1,40}$')
    revision: str | None = Field(None, pattern='^[a-f0-9]{64}$')


def _local():
    if hosted_site():
        raise HTTPException(403, '同花顺补充资料仅限本机使用')


def source_state(db):
    revision = sources._credential_revision(db, 'fuyao')
    if not sources.configured(db, 'fuyao'):
        return None, '请先在数据源中配置并启用同花顺扶摇'
    if sources.fuyao_limit_day(db, revision) == quota_day():
        return None, '同花顺当日额度已用完，请明日再试'
    return core.digest(revision), None


def _scope(scope, day, symbol):
    if (scope not in SCOPES or (scope in ('day', 'stock')) != (day is not None)
            or (scope in ('stock', 'current')) != (symbol is not None)
            or day is not None and not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', day)
            or symbol is not None and not STOCK.fullmatch(symbol)):
        raise ValueError('请匹配资料类型、交易日和完整股票代码')
    return slot(scope, day, symbol)


def market_inputs(action, day, symbol, symbols):
    if action not in ACTIONS:
        raise ValueError('不支持此同花顺操作')
    scope = ACTIONS[action][0]
    key = _scope(scope, day, symbol)
    if ((scope == 'boards') != bool(symbols) or len(symbols) > 100 or len(set(symbols)) != len(symbols)
            or any(not STOCK.fullmatch(code) for code in symbols)):
        raise ValueError('批量反查须提供 1 至 100 个不重复的完整 A 股代码')
    if scope == 'feed':
        return key, None, {}
    market = core.get_market()
    status = market.status()
    if not status.get('ready') or not status.get('snapshot_id'):
        raise ValueError('请先准备本机行情')
    if day and (not status.get('data_end') or day > status['data_end']
                or day < (status.get('data_begin') or '') or day not in market.calendar()):
        raise ValueError('观察日须为本机已发布范围内的交易日')
    master = market.reference().get('master', {})
    if any(master.get(code, {}).get('kind') != 'stock' for code in ([symbol] if symbol else symbols)):
        raise ValueError('只支持本机已收录的 A 股，请核对交易所后缀')
    return key, status['snapshot_id'], master


def _validate_selection(action, sections, item_id):
    if (action in DETAIL) != (item_id is not None):
        raise ValueError('详情须从当前列表选择')
    name = ACTIONS[action][1]
    section = sections.get(name, {})
    if action in MORE and not section.get('_cursor'):
        raise ValueError('暂无可继续读取的下一页')
    if action in DETAIL:
        row = next((row for row in section.get('items', []) if row['id'] == item_id), None)
        if not row or (action == 'article' and not row.get('_encoded')):
            raise ValueError('无法核验所选资料，请重新打开列表')


def read(scope, day=None, symbol=None, section=None, *, view=None):
    _local()
    key = _scope(scope, day, symbol)
    if view is not None and (view != 'summary' or scope not in ('feed', 'boards')):
        raise ValueError('该范围不提供指定的摘要')
    if section is not None and section not in SCOPES[scope]:
        raise ValueError('请求的资料不属于当前范围')
    with core.connect() as db:
        db.execute('BEGIN')
        _, blocked = source_state(db)
        saved = head(db, key)
        daily = head(db, slot('day', day)) if scope == 'stock' and not section else {}
        shared = head(db, slot('membership', symbol=symbol)) if scope == 'current' else {}
        pending = db.execute("""SELECT job_id AS task_id,status,phase,accepted_batches AS progress
            FROM job WHERE status IN ('queued','running','paused') AND kind='source_check'
            AND json_extract(parameters_json,'$.operation')=? AND json_extract(parameters_json,'$.slot')=?
            ORDER BY created_at_ms DESC LIMIT 1""", (OPERATION, key)).fetchone()
    warnings, related = [], {}
    try:
        if scope == 'day' and section == 'auction':
            sections = daily_sections(day, saved.get('sha'), part='auction')
        else:
            sections = load(key, saved.get('sha'))
    except ValueError as exc:
        sections = {}
        warnings.append(str(exc))
    if daily:
        try:
            related = daily_sections(day, daily.get('sha'), symbol=symbol)
        except ValueError as exc:
            warnings.append(str(exc))
    if shared and shared.get('at', 0) > sections.get('boards', {}).get('fetched_at_ms', 0):
        try:
            batch = load(slot('boards'), shared['sha'])['boards']
            matching = [row for row in batch['items'] if row['id'] == symbol and row['indexes'] is not None]
            if len(matching) == 1:
                sections['boards'] = {**batch, 'items': matching, 'missing': [], 'warning': None, 'via_batch': True}
        except (KeyError, ValueError):
            warnings.append('批量板块反查记录未通过核验')
    if section:
        sections = {section: sections[section]} if section in sections else {}
    return {'scope': scope, 'date': day, 'instrument_id': symbol, 'source': '同花顺扶摇',
            **({'day_sections': project(related)} if scope == 'stock' and not section else {}),
            'revision': saved.get('sha'), 'sections': project(sections, summary=view == 'summary'),
            'last': saved.get('last'), 'failures': saved.get('failures', {}), 'blocked': blocked,
            'pending': dict(pending) if pending else None, 'warnings': warnings}


def create(body: ReviewRequest):
    _local()
    args = body.model_dump(exclude={'request_key', 'revision'})
    submission = core.digest({**args, 'revision': body.revision})
    request_key = VERSION + ':' + body.request_key
    with core.connect() as db:
        prior = db.execute('SELECT job_id,parameters_json FROM job WHERE request_key=?', (request_key,)).fetchone()
    if prior:
        if json.loads(prior['parameters_json']).get('submission') != submission:
            raise HTTPException(409, '该请求标识已用于另一组同花顺资料')
        return tasks.task_view(prior['job_id'], view='workbench')
    key, snapshot, _ = market_inputs(body.action, body.date, body.instrument_id, body.instrument_ids)
    with core.connect() as db:
        db.execute('BEGIN')
        revision, reason = source_state(db)
        base = head(db, key).get('sha')
    if reason:
        raise HTTPException(409, reason)
    if body.revision != base:
        raise HTTPException(409, STALE)
    existing = load(key, base) if body.action in MORE or body.action in DETAIL else {}
    _validate_selection(body.action, existing, body.item_id)
    parameters = {'operation': OPERATION, 'version': VERSION, 'source_id': 'fuyao',
                  'slot': key, 'base': base, 'snapshot_id': snapshot, 'credential_hash': revision,
                  'submission': submission, **args}
    task = tasks.create_task('source_check', parameters, target_date=body.date, request_key=request_key)
    return tasks.task_view(task['task_id'], view='workbench')


def guard_creation(db, parameters):
    """Apply to concurrent requests and to a generic retry in the task center."""
    key = parameters['slot']
    if head(db, key).get('sha') != parameters['base']:
        raise HTTPException(409, STALE)
    if hosted_site() or source_state(db)[0] != parameters['credential_hash']:
        raise HTTPException(409, '来源授权已变化，请在原页面刷新后重新提交')
    for row in db.execute("""SELECT parameters_hash FROM job
            WHERE status IN ('running','queued','paused') AND kind='source_check'
            AND json_extract(parameters_json,'$.operation')=? AND json_extract(parameters_json,'$.slot')=?""",
            (OPERATION, key)):
        if row[0] != core.digest(parameters):
            raise HTTPException(409, '该组资料已有任务，请先完成或取消原任务')
