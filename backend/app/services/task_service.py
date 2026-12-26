"""Durable manual tasks, ordered progress and a single-consumer lease."""
from __future__ import annotations

import json
import os
import re
import sqlite3
from typing import Any

from fastapi import HTTPException

from app.adapters.source_catalog import CATALOG, require_collection_source
from app.core import connect, digest, dumps, new_id, now_ms, raw_dir
from . import increment_source_recovery
from .queue_admission import DAY_REPAIR, MARKET_REPAIR, REPAIRS, REPAIR_READY_SQL

TERMINAL = {"succeeded", "no_change", "partial", "failed", "cancelled"}
CORE_OPERATIONS = ('core_observation_sample', 'core_observation_calendar')


class TaskCancelled(Exception):
    pass


class TaskPaused(Exception):
    pass


def initialization_state(connection=None):
    """A published main-data head survives failed auxiliary jobs and restarts.

    Inspect SQLite inside the caller's write transaction when guarding task
    creation. No file/network I/O or mutable MarketData cache is involved.
    """
    if connection is None:
        with connect() as current:
            return initialization_state(current)
    row = connection.execute("SELECT s.snapshot_id,s.data_end FROM published_head h JOIN dataset_snapshot s ON s.snapshot_id=h.snapshot_id WHERE h.module IN ('daily_raw','analysis_bars') AND s.state='published' ORDER BY h.changed_at_ms DESC LIMIT 1").fetchone()
    return {'can_initialize': row is None, 'main_published': row is not None,
            'state': 'published' if row else 'empty',
            'published_snapshot_id': row['snapshot_id'] if row else None,
            'data_end': row['data_end'] if row else None,
            'reason': '主行情已成功发布，请使用盘后增量；题材或盘面补充失败请单独重试，不要重复首次初始化' if row else None}


def _guard_initialization(connection, kind):
    if kind == 'initialise':
        state = initialization_state(connection)
        if not state['can_initialize']:
            raise HTTPException(409, state['reason'])


def _guard_collection_source(kind, parameters):
    try:
        require_collection_source(kind, parameters)
    except ValueError as error:
        raise HTTPException(409, str(error)) from None


def append_event(connection, job_id: str, stage: str, message: str, level="info", details=None, *, occurred_at_ms=None):
    seq = connection.execute("SELECT coalesce(max(seq),0)+1 FROM job_event WHERE job_id=?", (job_id,)).fetchone()[0]
    connection.execute("INSERT INTO job_event(job_id,seq,occurred_at_ms,level,stage,message,details_json) VALUES(?,?,?,?,?,?,?)", (job_id, seq, now_ms() if occurred_at_ms is None else occurred_at_ms, level, stage, message, dumps(details or {})))


def create_task(kind: str, parameters: dict, target_date: str | None = None, request_key: str | None = None, retry_of: str | None = None, *, chain_parent_id: str | None = None) -> dict:
    if (parameters.get('operation') == 'post_close_check'
            or parameters.get('operation') == 'abnormal_review' and 'scheduled_review' in parameters):
        raise HTTPException(403, '盘后查新仅限唯一工作进程按当天授权创建')
    if parameters.get('operation') in CORE_OPERATIONS:
        raise HTTPException(403, '核心分钟或日历准备只能经独立显式授权登记，不接受通用创建或复制')
    if kind == 'source_check' and parameters.get('operation') == 'auction_snapshot':
        raise HTTPException(403, '竞价只能由唯一worker的每天自动计划登记，不接受通用任务手动创建')
    if kind == 'source_check' and parameters.get('operation') == 'intraday_monitor':
        raise HTTPException(403, '盘中监控只能由唯一worker的已启用自动计划登记，不接受通用任务手动创建')
    request_key = request_key or new_id("request")
    if not isinstance(request_key,str) or not 1<=len(request_key)<=200:
        raise HTTPException(422,'请求标识须为1至200字符')
    logical_key = digest({"kind": kind, "target_date": target_date, "parameters": parameters})
    with connect() as connection:
        connection.execute("BEGIN IMMEDIATE")
        from .automatic_tasks import guard_creation
        guard_creation(connection)
        from .increment_access import business_http_request
        from . import sync_progress
        locked = sync_progress.lock_record(connection)
        if business_http_request.get() and locked and (kind != 'increment' or locked['request_key'] != request_key):
            sync_progress.require_unlocked(connection)
        if kind == 'increment' and connection.execute('SELECT 1 FROM platform_setting WHERE key=?', ('increment-abandoned:' + request_key,)).fetchone():
            raise HTTPException(409, '本次请求已在服务端确认放弃；迟到的提交不会创建任务，请使用新的请求标识')
        if kind in ('selection','backtest') and parameters.get('strategy_id'):
            from .workspace_deletion import require_strategy_present
            require_strategy_present(connection,parameters['strategy_id'])
        old = connection.execute("SELECT job_id,kind,target_date,parameters_hash FROM job WHERE request_key=?", (request_key,)).fetchone()
        if old:
            if old['kind']!=kind or old['target_date']!=target_date or old['parameters_hash']!=digest(parameters):
                raise HTTPException(409,'此请求标识已用于不同任务参数，请使用新的请求标识')
            identifier = old[0]
        else:
            # Generic jobs also carry local and public source identifiers.
            # Never turn a registered probe-only account into a collector.
            source = parameters.get('source_id')
            if isinstance(source, str) and source in CATALOG:
                _guard_collection_source(kind, parameters)
            if business_http_request.get() and not retry_of:
                from .sync_completion import require_available
                require_available(connection, kind, parameters)
            _guard_initialization(connection, kind)
            if kind == 'source_check' and parameters.get('operation') == 'stock_popularity':
                from .stock_popularity.jobs import guard_creation as guard_popularity
                guard_popularity(connection, parameters, target_date, retry_of)
            if kind == 'source_check' and parameters.get('operation') == 'fuyao_review':
                from .fuyao_review.jobs import guard_creation as guard_review
                guard_review(connection, parameters)
            if kind == 'source_check' and parameters.get('operation') == DAY_REPAIR:
                from .stock_day_turnover import guard_start
                guard_start(connection, parameters)
            if kind == 'source_check' and parameters.get('operation') == MARKET_REPAIR:
                from .stock_market_turnover import guard_start
                guard_start(connection, parameters)
            if (kind == 'source_check' and parameters.get('operation') in ('stock_turnover', 'stock_focus', 'stock_close_turnover', DAY_REPAIR)
                    and isinstance(parameters.get('grant'), dict) and parameters['grant'].get('schedule')):
                from .stock_evening import guard_creation as guard_chart_creation
                guard_chart_creation(connection, parameters, target_date, request_key)
            if kind == 'initialise':
                initial = connection.execute("SELECT job_id,logical_key FROM job WHERE kind='initialise' AND status IN ('queued','running','paused') LIMIT 1").fetchone()
                if initial and initial['logical_key'] != logical_key:
                    raise HTTPException(409, '已有首次初始化任务，请查看、继续或取消原任务后再操作')
            active = connection.execute("SELECT job_id FROM job WHERE logical_key=? AND status IN ('queued','running','paused')", (logical_key,)).fetchone()
            if not active and kind == 'source_check' and parameters.get('operation') == 'abnormal_review':
                # A verified calendar can be shorter than the published one. The automated
                # plan still owns this date and generation while its review is in flight.
                active = connection.execute("""SELECT job_id FROM job WHERE kind='source_check'
                    AND target_date=? AND status IN ('queued','running','paused')
                    AND json_extract(parameters_json,'$.operation')='abnormal_review'
                    AND json_extract(parameters_json,'$.snapshot_id')=?
                    AND json_type(parameters_json,'$.scheduled_review')='object' LIMIT 1""",
                    (target_date, parameters.get('snapshot_id'))).fetchone()
            if active:
                if kind == 'increment' and parameters.get('increment_session_version') == sync_progress.LOCK_VERSION:
                    sync_progress.bind_session(connection, connection.execute('SELECT * FROM job WHERE job_id=?', (active[0],)).fetchone())
                return task_view(active[0])
            identifier = new_id("job")
            connection.execute("INSERT INTO job(job_id,request_key,logical_key,kind,target_date,parameters_json,parameters_hash,status,planned_batches,retry_of_job_id,created_at_ms) VALUES(?,?,?,?,?,?,?,'queued',100,?,?)", (identifier, request_key, logical_key, kind, target_date, dumps(parameters), digest(parameters), retry_of, now_ms()))
            append_event(connection, identifier, "queued", "任务已提交，等待工作进程", details={"kind": kind, "target_date": target_date})
            if kind == 'increment' and parameters.get('increment_session_version') == sync_progress.LOCK_VERSION:
                sync_progress.bind_session(connection, connection.execute('SELECT * FROM job WHERE job_id=?', (identifier,)).fetchone())
            elif parameters.get('parent_sync_job_id') and not (retry_of and business_http_request.get()) and (stop_action := sync_progress.chain_stop_action(connection, connection.execute('SELECT * FROM job WHERE job_id=?', (identifier,)).fetchone(),parent_task_id=chain_parent_id)):
                # A stop can arrive between worker planning and committing a
                # child. Freeze that late child stopped before it is runnable.
                stopped = 'paused' if stop_action == 'pause' else 'cancelled'
                connection.execute('UPDATE job SET status=?,finished_at_ms=? WHERE job_id=?', (stopped, now_ms() if stopped == 'cancelled' else None, identifier))
                append_event(connection, identifier, stopped, '本次数据链已请求停止，后续步骤未开始执行')
            if retry_of and business_http_request.get() and kind != 'increment':
                root = sync_progress.root_for_task(connection, retry_of)
                if root is not None:
                    sync_progress.bind_session(connection, root, attempt_task_id=identifier)
                    append_event(connection, retry_of, 'increment_retry_queued', '用户手动重试本步骤，重新锁定完整增量结果', details={'next_task_id': identifier})
    return task_view(identifier)


_CAPTURE_ARCHIVES = {
    'auction_snapshot': ('market_auction_snapshot', '盘前竞价', '$.gaps'),
    'intraday_snapshot': ('market_intraday_capture', '盘中快照', '$.summary.gaps'),
    'noon_snapshot': ('market_noon_snapshot', '午评快照', '$.gaps'),
}


def _capture_completion(connection, job, operation, *, detail):
    table, label, gap_path = _CAPTURE_ARCHIVES[operation]
    saved = connection.execute(f'''SELECT snapshot_id FROM {table}
        WHERE job_id=? AND trade_date=? AND snapshot_id IS NOT NULL
          AND content_sha256 IS NOT NULL''', (job['job_id'], job['target_date'])).fetchone()
    if not saved:
        return {}
    summary = f'{label}已留存，数据缺口见详情。'
    if detail:
        # History uses only the indexed archive receipt; decode coverage only
        # when opening this task, because an intraday body contains all quotes.
        row = connection.execute(f'''SELECT CASE WHEN json_valid(payload_json)
            THEN json_extract(payload_json, ?) END FROM {table}
            WHERE snapshot_id=?''', (gap_path, saved['snapshot_id'])).fetchone()
        gaps = json.loads(row[0]) if row and isinstance(row[0], str) and row[0].startswith('[') else []
        reasons = [gap['reason'].strip() for gap in gaps if isinstance(gap, dict)
                   and isinstance(gap.get('reason'), str) and gap['reason'].strip()]
        if reasons:
            summary = f'{label}已留存。' + '。'.join(dict.fromkeys(reason.rstrip('。') for reason in reasons[:6])) + '。'
    return {'display_status': 'succeeded', 'coverage_summary': summary}


def _completion_display(connection, job, parameters, *, detail=False):
    if job['status'] != 'partial':
        return {}
    job_id = job['job_id']
    kind, operation = job['kind'], parameters.get('operation')
    if kind == 'source_check' and operation in _CAPTURE_ARCHIVES:
        return _capture_completion(connection, job, operation, detail=detail)
    if operation == 'sector_charts':
        row = connection.execute("""SELECT details_json FROM job_event WHERE job_id=?
            AND stage='板块历史K线核验完成' ORDER BY seq DESC LIMIT 1""", (job_id,)).fetchone()
        if row:
            coverage = json.loads(row[0]).get('coverage', {})
            total = coverage.get('catalog_count')
            if (type(total) is int and total > 0 and coverage.get('collection_complete') is True
                    and coverage.get('available_count') == total and coverage.get('failed_count') == 0):
                return {'display_status': 'succeeded',
                        'coverage_summary': f'已验收 {total}/{total} 个板块 · 全窗 {coverage.get("complete_count", "未知")} · 有历史缺口 {coverage.get("partial_count", "未知")} · 失败 0'}
    elif kind in ('initialise', 'increment', 'topic_init', 'topic_refresh'):
        module = 'topics' if kind in ('topic_init', 'topic_refresh') else 'daily_raw'
        published = connection.execute("""SELECT 1 FROM dataset_snapshot WHERE job_id=? AND module=?
            AND state='published' LIMIT 1""", (job_id, module)).fetchone()
        if not published:
            return {}
        if module == 'daily_raw':
            return {'display_status': 'succeeded', 'coverage_summary': '主行情已发布；数据缺口和后续步骤可分别查看'}
        row = connection.execute("""SELECT message FROM job_event WHERE job_id=? AND stage='题材成员完成'
            ORDER BY seq DESC LIMIT 1""", (job_id,)).fetchone()
        match = re.fullmatch(r'已保存([0-9]+)/([0-9]+)组题材成员', row[0]) if row else None
        if match:
            verified, total = map(int, match.groups())
            return {'coverage_summary': f'题材成员已验收 {verified}/{total} 组 · 缺口 {total - verified} 组',
                    **({'display_status': 'succeeded'} if total > 0 and verified == total else {})}
    elif kind == 'research':
        row = connection.execute("""SELECT details_json FROM job_event WHERE job_id=? AND stage='completed'
            ORDER BY seq DESC LIMIT 1""", (job_id,)).fetchone()
        gaps = json.loads(row[0]).get('gap_titles', []) if row else []
        if not gaps and detail:
            gaps = [row[0] for row in connection.execute("""SELECT DISTINCT json_extract(g.value,'$.title')
                FROM research_report r, json_each(r.report_json,'$.gaps') g WHERE r.job_id=? LIMIT 6""", (job_id,))]
        gaps = [title for title in gaps[:6] if isinstance(title, str) and title]
        return {'coverage_summary': '研究已保存；' + ('待补材料 ' + '、'.join(gaps) if gaps else '材料缺口见研究报告')}
    return {}


def _public_event(event):
    details = json.loads(event['details_json'])
    saved = dict(event)
    saved.pop('details_json')
    return {**saved, 'details': details, 'time': event['occurred_at_ms']}


def _chain_events(connection, identifier):
    events = connection.execute("""SELECT seq,occurred_at_ms,stage,message,details_json FROM job_event
        WHERE job_id=? AND seq IN (SELECT max(seq) FROM job_event WHERE job_id=?
          AND stage IN ('chain_authorized','followup_queued','chain_blocked') GROUP BY stage)
        ORDER BY seq LIMIT 3""", (identifier, identifier)).fetchall()
    logs = []
    for event in events:
        details = json.loads(event['details_json'])
        small = {key: value[:500] for key, value in details.items()
                 if key in ('next_task_id', 'reason') and isinstance(value, str)}
        logs.append({'seq': event['seq'], 'time': event['occurred_at_ms'], 'stage': event['stage'],
                     'message': event['message'][:160], 'details': small})
    return logs


_SECTOR_PROGRESS_COUNTS = ('completed_count', 'total_count', 'available_count', 'request_count',
                           'cache_hit_count', 'failed_count', 'unrequested_count')
_SECTOR_COVERAGE_FIELDS = ('catalog_count', 'complete_count', 'partial_count', 'collection_complete', 'complete')


def _sector_progress_evidence(connection, identifier):
    counts = {}
    latest_coverage = connection.execute("""SELECT json_extract(details_json,'$.coverage') FROM job_event
        WHERE job_id=? AND json_type(details_json,'$.coverage')='object' ORDER BY seq DESC LIMIT 1""",
        (identifier,)).fetchone()
    saved = json.loads(latest_coverage[0]) if latest_coverage else {}
    coverage = {key: saved[key] for key in _SECTOR_COVERAGE_FIELDS if key in saved}
    events = connection.execute('SELECT details_json FROM job_event WHERE job_id=? ORDER BY seq DESC',
                                (identifier,))
    for event in events:
        details = json.loads(event[0])
        for key in _SECTOR_PROGRESS_COUNTS:
            value = details.get(key)
            if key not in counts and (type(value) is int or
                    (type(value) is float and value.is_integer())) and value >= 0:
                counts[key] = int(value)
        if len(counts) == len(_SECTOR_PROGRESS_COUNTS):
            break
    return {**counts, 'coverage': coverage}


def _source_retry_projection(connection, row):
    """Expose only the receipt which explains this job's current state."""
    if row['kind'] != 'increment' or (row['status'], row['phase']) not in {
        ('queued', increment_source_recovery.WAIT), ('failed', increment_source_recovery.EXHAUSTED),
    }:
        return {}
    event = connection.execute("""SELECT occurred_at_ms,details_json FROM job_event
        WHERE job_id=? AND stage=? ORDER BY seq DESC LIMIT 1""",
        (row['job_id'], row['phase'])).fetchone()
    if not event:
        return {}
    details = (increment_source_recovery.verified_wait_details(connection, row, event)
               if row['phase'] == increment_source_recovery.WAIT else json.loads(event['details_json']))
    if not isinstance(details, dict):
        return {}
    keys = ('source_id', 'code', 'batch_key', 'attempt', 'max_attempts', 'due_ms', 'target_date', 'reason')
    return {'source_retry': {key: details[key] for key in keys if type(details.get(key)) in (str, int)}}


def task_view(identifier: str, after_seq: int = 0, *, view='full', log_limit=100) -> dict:
    with connect() as connection:
        connection.execute('BEGIN')
        row = connection.execute("SELECT * FROM job WHERE job_id=?", (identifier,)).fetchone()
        if not row:
            raise HTTPException(404, "任务不存在")
        parameters = json.loads(row['parameters_json'])
        completion = _completion_display(connection, row, parameters, detail=True)
        operation = parameters.get('operation')
        projection = {}
        if view == 'workbench':
            events = list(reversed(connection.execute("""SELECT * FROM job_event WHERE job_id=? AND seq>?
                ORDER BY seq DESC LIMIT ?""", (identifier, after_seq, log_limit)).fetchall()))
            projection = {
                'title': _task_title(row['kind'], parameters),
                'log_count': connection.execute('SELECT count(*) FROM job_event WHERE job_id=?', (identifier,)).fetchone()[0],
                'chain_logs': _chain_events(connection, identifier),
            }
            if operation == 'sector_charts':
                projection['sector_progress_evidence'] = _sector_progress_evidence(connection, identifier)
        else:
            events = connection.execute("SELECT * FROM job_event WHERE job_id=? AND seq>? ORDER BY seq",
                                        (identifier, after_seq)).fetchall()
        projection.update(_source_retry_projection(connection, row))
        latest = connection.execute('SELECT message FROM job_event WHERE job_id=? ORDER BY seq DESC LIMIT 1',
                                    (identifier,)).fetchone()
        batch = connection.execute("""SELECT details_json FROM job_event WHERE job_id=?
            AND json_type(details_json,'$.actual_total_batches') IS NOT NULL ORDER BY seq DESC LIMIT 1""",
            (identifier,)).fetchone()
        from .collection_controls import protected, estimate
        stop_allowed = not protected(connection, row, parameters=parameters)
        remaining = estimate(connection, row, now_ms()) if row['status'] in ('queued', 'running') and operation in ('auction_snapshot', 'noon_snapshot') else None
        workspace = None
        if row['kind'] == 'increment':
            from .workspace_progress import children, summary
            workspace = summary(connection, row, children(connection, row))
    item = dict(row)
    item.update(interactive_stop_allowed=stop_allowed, estimate=remaining, workspace=workspace, **projection)
    item.pop("parameters_json")
    item.update(task_id=item["job_id"], parameters=_public_parameters(parameters) if view=='workbench' else parameters,
                progress=100 if item["status"] in {"succeeded", "no_change", "partial"} else min(99, item["accepted_batches"]),
                stage=item["phase"], stage_progress=None, **completion)
    if view == 'workbench':
        item['logs'] = [{'seq': event['seq'], 'time': event['occurred_at_ms'], 'stage': event['stage'],
                         'message': event['message'], 'level': event['level']} for event in events]
    else:
        item['logs'] = [_public_event(event) for event in events]
    item["duration_ms"] = (item["finished_at_ms"] or now_ms()) - item["created_at_ms"]
    item['message'] = latest['message'] if latest else item['error_summary']
    if batch:
        details = json.loads(batch['details_json'])
        for key in ('actual_completed_batches','actual_total_batches'):
            item[key] = details.get(key)
    return item


def list_tasks(limit=50,summary=False):
    if summary:
        with connect() as connection:
            connection.execute('BEGIN')
            # The frozen monitor universe, board plan and auction inputs can
            # dwarf the entire history response. Project them out before
            # crossing into Python. This is a read-only display projection;
            # retries, controls, full detail and worker inputs use the original.
            saved = connection.execute("""SELECT job_id,request_key,kind,target_date,status,phase,
                accepted_batches,created_at_ms,finished_at_ms,error_summary,
                CASE WHEN kind='source_check'
                  THEN json_remove(parameters_json,'$.universe','$.boards','$.frozen_inputs')
                  ELSE parameters_json END AS parameters_json
                FROM job ORDER BY created_at_ms DESC,rowid DESC LIMIT ?""", (max(1,min(limit,200)),)).fetchall()
            total=connection.execute('SELECT count(*) FROM job').fetchone()[0]
            observed=now_ms()
            return {'items':[_summary_task_view(connection,row,observed) for row in saved],'total':total,'summary':True}
    with connect() as connection:
        ids = [r[0] for r in connection.execute("SELECT job_id FROM job ORDER BY created_at_ms DESC,rowid DESC LIMIT ?", (max(1, min(limit, 200)),))]
        total = connection.execute("SELECT count(*) FROM job").fetchone()[0]
    return {"items": [task_view(i) for i in ids], "total": total}


def _task_title(kind, parameters):
    operation = parameters.get('operation')
    if operation == 'abnormal_review':
        return ('盘后自动 · ' if 'scheduled_review' in parameters else '') + '核对严重异动与偏离参考价'
    if operation == 'stock_popularity':
        slot = parameters.get('slot', '')
        return '个股热榜 · ' + ('手动取样' if slot.startswith('manual-') else slot)
    if operation == 'fuyao_review':
        from .fuyao_review.store import ACTIONS, LABELS
        scope, section = ACTIONS.get(parameters.get('action'), (None, None))
        title = LABELS.get(section) or {'feed':'快讯与专题','day':'当日异动与竞价','stock':'个股异动与机构',
                                        'current':'公告与板块归属','boards':'批量核对板块'}.get(scope,'补充资料')
        return title + (' · ' + parameters['instrument_id'] if parameters.get('instrument_id') else '')
    if operation == 'post_close_check':
        from .close_plan import LABELS
        return LABELS.get(parameters.get('stage'), '盘后查新')
    target = parameters.get('target_type')
    preparing_price_baseline = operation == 'automatic_price_alert_check' and parameters.get('origin') == 'configuration'
    return {
        'initialise': '首次初始化', 'increment': '盘后增量', 'research': '个股研究',
        'backtest': '策略回测', 'topic_init': '本地题材导入',
        'topic_refresh': '新增题材同步' if parameters.get('scope') == 'catalog-additions-v1' else '题材库同步',
        'tracking_review': '板块跟踪核对' if target == 'sector' else '个股跟踪核对',
        'selection': '板块策略筛选' if target == 'sector' else '个股策略选股',
        'source_check': {'stock_session': '个股单日分时', 'stock_study': '分钟指标历史', 'stock_notices': '个股近期公告', 'company_verification': '公司资料核对', 'stock_cache_clear': '清理个股临时资料', 'stock_today': '今日个股分时', 'stock_focus': '重点股图表准备', 'stock_turnover': '沪深筹码 · 日换手', 'stock_close_turnover': '重点股收盘换手', 'stock_market_turnover': '沪深换手 · 批量补缺', 'stock_day_turnover': '沪深换手 · 当日批量核对', 'stock_tape': '个股分时、筹码与公告', 'sector_chart': '单板块历史K线', 'sector_charts': '板块K线尾部增量' if parameters.get('mode') == 'increment' else '全库板块历史K线',
                         'market_supplement': '盘面补充', 'dragon_tiger':'龙虎榜补齐', 'local_storage_conversion':'本地存储升级', 'local_coverage_check':'本地数据核验','line_alert_check':'个股划线提醒核验','automatic_price_alert_check':'准备自动提醒参考位' if preparing_price_baseline else '自动量价提醒核验','listing_status_check':'上市身份核验','quote_gap_source_check':'报价缺口来源核验', 'strategy_batch': '板块策略批量筛选' if target == 'sector' else '个股策略批量选股',
                         'strategy_batch_tracking': '板块命中自动入池' if target == 'sector' else '个股命中自动入池',
                         'noon_snapshot': '午评快照采集', 'intraday_snapshot': '盘中快照采集', 'intraday_monitor': '关注池盘中监控', 'core_observation_sample': '核心分钟采样验证', 'core_observation_calendar': '准备今日核心验证日历', 'auction_snapshot': '盘前竞价终态采集'}.get(operation, '数据来源任务'),
    }.get(kind, '后台任务')


def _activity_view(connection, row, *, expand_batch=True, parameters=None):
    """Small display-only receipt; never serialize credentials or full event history."""
    item = dict(row)
    parameters = json.loads(item['parameters_json']) if parameters is None else parameters
    event = connection.execute(
        'SELECT stage,message,details_json FROM job_event WHERE job_id=? ORDER BY seq DESC LIMIT 1',
        (item['job_id'],)).fetchone()
    details = json.loads(event['details_json']) if event else {}
    if not isinstance(details, dict):
        details = {}
    target = 'sector' if parameters.get('target_type') == 'sector' else 'stock'
    strategy_id = parameters.get('strategy_id')
    strategy_name = None
    if strategy_id:
        table = 'sector_strategy' if target == 'sector' else 'strategy'
        strategy = connection.execute('SELECT name FROM '+table+' WHERE strategy_id=?', (strategy_id,)).fetchone()
        strategy_name = strategy['name'] if strategy else None
    operation = parameters.get('operation')
    preparing_price_baseline = operation == 'automatic_price_alert_check' and parameters.get('origin') == 'configuration'
    title = _task_title(item['kind'], parameters)
    # accepted_batches is a weighted percentage only after progress() reports.
    # A freshly started job with the schema default 0 has no measured progress.
    reported = item['accepted_batches'] > 0 or any(key in details for key in
        ('weighted_stage_progress', 'actual_total_batches', 'total_count'))
    progress = 100 if item['status'] in {'succeeded', 'no_change', 'partial'} else (
        min(99, item['accepted_batches']) if reported or item['status'] == 'queued' else None)
    receipt = {
        'job_id': item['job_id'], 'task_id': item['job_id'], 'request_key': item['request_key'],
        'kind': item['kind'], 'operation': operation, 'title': title, 'target_type': target,
        'strategy_id': strategy_id, 'strategy_name': strategy_name,
        'status': item['status'], 'stage': item['phase'], 'progress': progress,
        'message': item['error_summary'] if item['status'] == 'failed' else (event['message'] if event else None),
        'actual_completed_batches': details.get('actual_completed_batches'),
        'actual_total_batches': details.get('actual_total_batches'),
        'target_date': item['target_date'], 'created_at_ms': item['created_at_ms'],
        'finished_at_ms': item['finished_at_ms'],
    }
    receipt.update(_source_retry_projection(connection, row))
    if preparing_price_baseline and item['status'] == 'queued':
        receipt['message'] = '配置已保存，将用已发布行情准备下一交易日参考位。'
    if operation == 'automatic_price_alert_check' and item['status'] == 'queued':
        observed = now_ms()
        online = connection.execute("""SELECT 1 FROM platform_setting
            WHERE key IN ('worker_heartbeat','worker_heartbeat:automatic_price_alert_check')
            AND json_type(value_json,'$.at_ms')='integer' AND json_extract(value_json,'$.at_ms') BETWEEN ? AND ?
            LIMIT 1""", (observed - 45000, observed)).fetchone()
        if online is None:
            receipt.update(waiting_for_worker=True, stage='工作进程离线',
                           message='任务已保存，工作进程恢复后会继续处理。')
    if item['kind']=='source_check' and operation=='auction_snapshot':
        from .auction_automation import activity_fields
        receipt.update(activity_fields(connection,item['job_id'],parameters=parameters))
    receipt.update(_completion_display(connection, row, parameters))
    if expand_batch and operation == 'strategy_batch' and item['kind'] == 'source_check':
        from .strategy_batches import _view as batch_view
        batch = batch_view(connection, row)
        receipt.update(status=batch['status'], progress=batch['progress'],
            actual_completed_batches=batch['completed_steps'], actual_total_batches=batch['total_steps'])
        if batch['auto_add']:
            receipt['title'] = '板块策略筛选并跟踪' if target == 'sector' else '个股策略选股并跟踪'
        if batch['current_strategy']:
            current_item = batch['current_strategy']
            receipt.update(strategy_id=current_item['strategy_id'], strategy_name=current_item['name'],
                stage=current_item['stage'], message=f'已完成策略 {batch["completed_count"]}/{batch["total_count"]} · 步骤 {batch["completed_steps"]}/{batch["total_steps"]} · 正在运行：{current_item["name"]}')
    from .collection_controls import protected, estimate
    receipt['interactive_stop_allowed'] = not protected(connection, row, parameters=parameters)
    if operation in ('auction_snapshot', 'noon_snapshot') and item['status'] in ('queued', 'running'):
        receipt['estimate'] = estimate(connection, row, now_ms())
    return receipt


_SUMMARY_PARAMETERS = ('mode','operation','target_type','strategy_id','window','data_chain_version',
                       'initialization_chain','increment_chain','parent_sync_job_id','previous_chain_job_id',
                       'year_history','recent_days','revalidate_only','pool_history_version',
                       'topic_code','source_code','source_name','source_id','period','version','plan_version','auto_add','scope')


def _public_parameters(parameters):
    public={key:value[:200] if isinstance(value,str) else value
            for key,value in parameters.items() if key in _SUMMARY_PARAMETERS and
            (value is None or isinstance(value,(str,bool,int,float)))}
    if parameters.get('operation') == 'abnormal_review' and isinstance(parameters.get('scheduled_review'), dict):
        public['scheduled_slot'] = parameters['scheduled_review'].get('slot')
    if parameters.get('operation') in ('stock_turnover', 'stock_focus', 'stock_close_turnover', DAY_REPAIR):
        grant = parameters.get('grant')
        if isinstance(grant, dict) and grant.get('schedule'):
            public['chart_slot'] = grant.get('slot')
    instrument=parameters.get('instrument')
    if isinstance(instrument,dict):
        public['instrument']={key:value[:120] for key,value in instrument.items()
                              if key in ('name','topic_code','source_code','kind') and isinstance(value,str)}
    return public


def _summary_task_view(connection,row,observed):
    """A bounded display receipt; selected-task detail retains the full audit."""
    item=dict(row)
    parameters=json.loads(item['parameters_json'])
    receipt=_activity_view(connection,row,expand_batch=False,parameters=parameters)
    for key in ('message','strategy_name','title'):
        if isinstance(receipt.get(key),str):receipt[key]=receipt[key][:160]
    logs = _chain_events(connection, item['job_id'])
    receipt.update(parameters=_public_parameters(parameters),logs=logs,duration_ms=max(0,(item['finished_at_ms'] or observed)-item['created_at_ms']),
                   row_count=None,accepted_rows=None,summary=True)
    return receipt


def task_activity(observation_date=None, *, historical=False):
    """Active work is never hidden behind a history page; recent terminals are bounded."""
    from .read_revisions import observation_day, read_revisions
    day = observation_day(observation_date)
    with connect() as connection:
        connection.execute('BEGIN')
        auction_waiting = "status='failed' AND EXISTS(SELECT 1 FROM market_auction_automation_run ar WHERE ar.job_id=job.job_id AND ar.state='waiting_retry' AND ar.automatic_control=1)"
        active_filter = "(status IN ('running','queued') OR ("+auction_waiting+")) AND NOT (status='queued' AND coalesce(json_extract(parameters_json,'$.operation'),'') IN ('strategy_batch_item','strategy_batch_tracking'))"
        active = connection.execute('SELECT * FROM job WHERE '+active_filter+" ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END,created_at_ms,rowid LIMIT 200").fetchall()
        recent = connection.execute("SELECT * FROM job WHERE status NOT IN ('running','queued') AND NOT ("+auction_waiting+") ORDER BY coalesce(finished_at_ms,created_at_ms) DESC,created_at_ms DESC,rowid DESC LIMIT 5").fetchall()
        active_count = connection.execute('SELECT count(*) FROM job WHERE '+active_filter).fetchone()[0]
        from .close_status import progress
        close = progress(connection)
        return {'items': [_activity_view(connection, row) for row in active+recent],
                **({'post_close': close} if close else {}),
                'active_count': active_count,
                'read_revisions': read_revisions(connection, day, historical=historical and active_count == 0),
                'observed_at_ms': now_ms()}


def active_task_conflict(connection, fallback='已有任务正在运行，请查看任务进度后重试'):
    row = connection.execute("SELECT * FROM job WHERE status='running' LIMIT 1").fetchone()
    if row:
        active = _activity_view(connection, row)
        label = active['title'] + (' · '+active['strategy_name'] if active['strategy_name'] else '')
        raise HTTPException(409, {'message': f'正在运行：{label}。请查看上方任务进度，完成后再运行。', 'active_task': active})
    raise HTTPException(409, fallback)


def _increment_frozen_target(identifier, declared_target):
    """Read a small checkpoint outside the SQLite write transaction."""
    path=raw_dir()/'sync'/identifier/'checkpoint.json'
    if not path.is_file():return None
    try:
        plan=json.loads(path.read_text()).get('plan')
        if plan is None:return None
        if not isinstance(plan,dict) or plan.get('kind')!='increment':raise ValueError()
        target=plan.get('target')
        from datetime import date
        if not isinstance(target,str) or date.fromisoformat(target).isoformat()!=target:raise ValueError()
        if declared_target is not None and target!=declared_target:raise ValueError()
        return target
    except (OSError,ValueError,TypeError,AttributeError):
        raise HTTPException(409,'增量任务检查点缺失有效冻结日期或与任务冲突，请核对后在17:00后新建重试')


def change_task(identifier: str, action: str):
    with connect() as batch_check:
        batch = batch_check.execute("SELECT kind,parameters_json FROM job WHERE job_id=?", (identifier,)).fetchone()
    if batch and action in ('retry', 'resume'):
        parameters = json.loads(batch['parameters_json'])
        _guard_collection_source(batch['kind'], parameters)
        if parameters.get('operation') in REPAIRS and action == 'retry':
            raise HTTPException(409, '请回到个股图表资料，按最新缺口重新核对范围')
        if (batch['kind'] == 'source_check' and parameters.get('operation') in ('stock_turnover', 'stock_focus', 'stock_close_turnover', DAY_REPAIR)
                and isinstance(parameters.get('grant'), dict) and parameters['grant'].get('schedule')
                and action == 'retry'):
            raise HTTPException(409, '分时段准备不复制旧档，请到个股图表按实际缺口补齐')
        if batch['kind'] == 'source_check' and parameters.get('operation') == 'stock_turnover':
            from app.adapters import baostock_access
            if baostock_access.restriction():
                raise HTTPException(409, baostock_access.MESSAGE)
    if (batch and action != 'cancel' and json.loads(batch['parameters_json']).get('operation') == 'abnormal_review'
            and 'scheduled_review' in json.loads(batch['parameters_json'])):
        raise HTTPException(422, '盘后异动自动核对仅可取消，需补缺时请在异动与监管页手动核对')
    if batch and json.loads(batch['parameters_json']).get('operation') == 'post_close_check' and action != 'cancel':
        raise HTTPException(422, '限时查新仅可取消，不复制、暂停或恢复过期批次')
    if batch and json.loads(batch['parameters_json']).get('operation')=='company_verification' and action in ('pause','retry','resume'):
        raise HTTPException(409, '公司核对仅支持取消，请回个股页重新核对缺项')
    if batch and json.loads(batch['parameters_json']).get('operation')=='stock_notices' and action in ('pause','retry','resume'):
        raise HTTPException(409, '近期公告自动查询仅支持取消，需要时可手动加载近 90 日公告')
    if batch and json.loads(batch['parameters_json']).get('operation')=='stock_today' and action in ('pause','retry','resume'):
        raise HTTPException(409, '今日分时仅支持取消，请在个股图表中重新查看当前分钟')
    if batch and json.loads(batch['parameters_json']).get('operation') in CORE_OPERATIONS and action in ('pause', 'retry', 'resume'):
        raise HTTPException(409, '核心分钟或日历准备仅支持取消；不可暂停后继续、复制或自动重试，请回独立入口核验')
    if batch and json.loads(batch['parameters_json']).get('operation')=='auction_snapshot' and action in ('pause','cancel'):
        from .auction_automation import stop_waiting
        stopped=stop_waiting(identifier,action)
        if stopped is not None:return stopped
    if batch and json.loads(batch['parameters_json']).get('operation')=='auction_snapshot' and action in ('retry','resume'):
        from .auction_service import requeue_capture
        return requeue_capture(identifier, action)
    if batch and json.loads(batch['parameters_json']).get('operation') in ('intraday_snapshot','intraday_monitor') and action in ('retry','resume'):
        raise HTTPException(409,'盘中观察每时段只提交一次；未完成时可等下一观察时段')
    if batch and json.loads(batch['parameters_json']).get('operation')=='noon_snapshot':
        if action=='retry':
            raise HTTPException(409,'午评每天仅允许提交一次；失败、取消或到期清理后也不能新建第二次采集')
        if action=='resume':
            from .sync_clock import local_now
            from .noon_collection import in_window
            current=local_now()
            with connect() as noon_check:
                capture=noon_check.execute('SELECT trade_date FROM market_noon_capture WHERE job_id=?',(identifier,)).fetchone()
            if (not capture or current.weekday()>=5 or not in_window(capture['trade_date'],current)):
                raise HTTPException(409,'原午评已超出当天11:31至13:00前的采集窗口，不能继续或补造历史午评')
    if batch and json.loads(batch['parameters_json']).get('operation')=='local_storage_conversion' and action in ('pause','resume','retry'):
        raise HTTPException(422,'离线维护记录，请停止服务后使用存储转换工具，不在同步中心重跑')
    if batch and batch['kind']=='cleanup' and json.loads(batch['parameters_json']).get('operation')=='workspace_purge':
        if action=='retry':
            from .workspace_purge import retry
            return retry(json.loads(batch['parameters_json'])['purge_id'])
        raise HTTPException(422,'永久删除授权不能暂停、取消或复制；失败后请重试原清理任务')
    if batch and batch['kind']=='source_check' and json.loads(batch['parameters_json']).get('operation')=='strategy_batch':
        from .strategy_batches import change_batch
        return change_batch(identifier, action)
    if batch and json.loads(batch['parameters_json']).get('operation') in ('strategy_batch_item','strategy_batch_tracking'):
        raise HTTPException(422, '请在策略页控制整个批次；重试需新建批次，不能单独复制或恢复内部步骤')
    frozen_target=None
    if action in ('retry','resume'):
        with connect() as preparation:
            prepared=preparation.execute('SELECT kind,status,target_date,parameters_json FROM job WHERE job_id=?',(identifier,)).fetchone()
        if prepared and prepared['kind']=='source_check':
            prepared_parameters=json.loads(prepared['parameters_json'])
            if (prepared_parameters.get('operation')=='sector_charts'
                    and prepared_parameters.get('mode','initial')=='initial'):
                from .sector_chart_batch_jobs import require_initialization_allowed
                require_initialization_allowed()
        if prepared and prepared['kind']=='increment' and ((action=='resume' and prepared['status']=='paused') or (action=='retry' and prepared['status'] in TERMINAL)):
            frozen_target=_increment_frozen_target(identifier,prepared['target_date'])
    with connect() as connection:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute("SELECT * FROM job WHERE job_id=?", (identifier,)).fetchone()
        if not row:
            raise HTTPException(404, "任务不存在")
        from .increment_access import business_http_request
        if business_http_request.get() and action in ('resume','retry'):
            from .sync_progress import require_unlocked
            require_unlocked(connection)
        if row['kind'] in ('selection','tracking_review') and action in ('pause','resume','retry'):
            raise HTTPException(422,'本地即时计算支持取消；请在策略或跟踪页面重新运行')
        if action == "cancel" and row["status"] not in TERMINAL:
            from .sync_progress import mark_stop
            mark_stop(connection, identifier, row['status'] == 'running')
            connection.execute("UPDATE job SET status='cancelled',finished_at_ms=?,lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id=?", (now_ms(), identifier))
            append_event(connection, identifier, "cancelled", "用户取消任务，已发布数据保持有效")
            if json.loads(row['parameters_json']).get('operation') == 'stock_popularity':
                from .stock_popularity.jobs import discard_checkpoint
                discard_checkpoint(connection, identifier)
            elif json.loads(row['parameters_json']).get('operation') == 'core_observation_sample':
                connection.execute("""UPDATE core_observation_sample_batch SET status='skipped',completed_at_ms=?,reason='用户取消，本分钟不恢复或重采'
                    WHERE job_id=? AND status IN ('queued','running')""", (now_ms(), identifier))
            elif json.loads(row['parameters_json']).get('operation') == 'core_observation_calendar':
                from .core_observation_sampling import stop_calendar
                stop_calendar(connection, row, '用户取消日历准备，未自动继续或重试')
        elif action == "pause" and row["status"] in {"queued", "running"}:
            from .sync_progress import mark_stop
            mark_stop(connection, identifier, row['status'] == 'running')
            connection.execute("UPDATE job SET status='paused',lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id=?", (identifier,))
            append_event(connection, identifier, "paused", "用户暂停任务，需手动继续")
        elif action == "resume" and row["status"] == "paused":
            from .increment_access import business_http_request
            if business_http_request.get():
                from .sync_progress import root_for_task, bind_session
                root = root_for_task(connection, identifier)
                if root is not None:
                    bind_session(connection, root, attempt_task_id=identifier)
            _guard_initialization(connection, row['kind'])
            if row['kind'] == 'source_check' and json.loads(row['parameters_json']).get('operation') == 'stock_popularity':
                from .stock_popularity.jobs import validate_grant
                validate_grant(connection, json.loads(row['parameters_json']), row['target_date'])
            if row['kind'] == 'source_check' and json.loads(row['parameters_json']).get('operation') == DAY_REPAIR:
                from .stock_day_turnover import guard_start
                guard_start(connection, json.loads(row['parameters_json']), resume=True)
            if row['kind'] == 'source_check' and json.loads(row['parameters_json']).get('operation') == MARKET_REPAIR:
                from .stock_market_turnover import guard_start
                guard_start(connection, json.loads(row['parameters_json']), resume=True)
            if row['kind']=='increment':
                from .sync_clock import require_resume
                try:require_resume(frozen_target)
                except ValueError as error:raise HTTPException(409,str(error)) from error
            connection.execute("UPDATE job SET status='queued',phase='queued' WHERE job_id=?", (identifier,))
            append_event(connection, identifier, "queued", "用户继续原任务，已确认批次将幂等复用")
        elif action == "retry" and row["status"] in TERMINAL:
            if row['kind'] not in ('initialise','increment','research','topic_init','topic_refresh','source_check'):
                raise HTTPException(422,'请回到对应功能页重新运行，以冻结新的策略与输入；同步中心仅重试同步和研究任务')
            if row['kind']=='increment':
                from .sync_clock import require_new_increment
                try:require_new_increment()
                except ValueError as error:raise HTTPException(409,str(error)) from error
            parameters = json.loads(row["parameters_json"])
            target, kind = frozen_target or row["target_date"], row["kind"]
        else:
            return task_view(identifier)
    if action == "retry":
        from .increment_access import business_http_request
        if business_http_request.get() and kind == 'increment':
            from .sync_progress import LOCK_VERSION
            parameters = {**parameters, 'increment_session_version': LOCK_VERSION}
        return create_task(kind, parameters, target, retry_of=identifier)
    if batch and json.loads(batch['parameters_json']).get('operation') in REPAIRS:
        return task_view(identifier, view='workbench', log_limit=10)
    return task_view(identifier)


def _close_core_sample(connection, job, reason):
    """Finish committed evidence or fail an interrupted minute without I/O."""
    if json.loads(job['parameters_json']).get('operation') == 'core_observation_calendar':
        from .core_observation_sampling import calendar_committed, stop_calendar
        completed = calendar_committed(connection, job)
        status = 'succeeded' if completed else 'failed'
        phase = 'core_calendar_finalized' if completed else 'core_calendar_skipped'
        message = '日历回执已提交，仅收尾台账，未重新请求' if completed else reason
        connection.execute("""UPDATE job SET status=?,phase=?,finished_at_ms=?,error_summary=?,lease_owner=NULL,
            lease_expires_at_ms=NULL WHERE job_id=?""", (status, phase, now_ms(), None if completed else reason, job['job_id']))
        if not completed:
            stop_calendar(connection, job, reason)
        append_event(connection, job['job_id'], phase, message, 'warning')
        return
    batch = connection.execute('SELECT status FROM core_observation_sample_batch WHERE job_id=?', (job['job_id'],)).fetchone()
    completed = batch and batch['status'] in ('succeeded', 'partial')
    status = batch['status'] if completed else 'failed'
    phase = 'core_sample_finalized' if completed else 'core_sample_skipped'
    message = '核心分钟原样本已提交，仅收尾任务台账；未重新取数' if completed else reason
    connection.execute("""UPDATE job SET status=?,phase=?,finished_at_ms=?,error_summary=?,lease_owner=NULL,
        lease_expires_at_ms=NULL,accepted_batches=CASE WHEN ? THEN 100 ELSE accepted_batches END WHERE job_id=?""",
        (status, phase, now_ms(), None if completed else reason, bool(completed), job['job_id']))
    connection.execute("""UPDATE core_observation_sample_batch SET status='skipped',completed_at_ms=?,reason=?
        WHERE job_id=? AND status IN ('queued','running')""", (now_ms(), reason, job['job_id']))
    append_event(connection, job['job_id'], phase, message, 'warning')


def claim_next(owner: str, *, source_check_operation: str | None = None, defer_preparation=False):
    """Claim existing work, optionally restricted to one source-check operation."""
    # Cheap admission hint only. The existing write transaction still checks
    # the current lease, queue policy and exact operation before changing state.
    with connect() as connection:
        at_ms = now_ms()
        candidate = connection.execute(f"""WITH running AS (
            SELECT lease_expires_at_ms,kind,parameters_json FROM job WHERE status='running' LIMIT 1
        ) SELECT CASE WHEN EXISTS(SELECT 1 FROM running)
            THEN EXISTS(SELECT 1 FROM running WHERE lease_expires_at_ms < ? OR
                (lease_expires_at_ms IS NULL AND kind='source_check' AND json_extract(parameters_json,'$.operation') IN ('core_observation_sample','core_observation_calendar')))
            ELSE EXISTS(SELECT 1 FROM job j WHERE status='queued' AND {increment_source_recovery.READY_SQL} AND {REPAIR_READY_SQL}
                AND (?=0 OR coalesce(json_extract(j.parameters_json,'$.operation'),'')
                    NOT IN ('stock_session','stock_study','stock_cache_clear','stock_turnover','stock_focus','stock_close_turnover','stock_day_turnover','stock_market_turnover','stock_notices','company_verification','stock_today'))) END""",
            (at_ms, at_ms, at_ms, at_ms, int(defer_preparation))).fetchone()[0]
    if not candidate:
        return None
    with connect() as connection:
        connection.execute("BEGIN IMMEDIATE")
        running = connection.execute("SELECT * FROM job WHERE status='running' LIMIT 1").fetchone()
        if running:
            if source_check_operation and (running['kind'] != 'source_check'
                    or json.loads(running['parameters_json']).get('operation') != source_check_operation):
                return None
            core_sample = json.loads(running['parameters_json']).get('operation') in CORE_OPERATIONS
            if (running["lease_expires_at_ms"] is not None and running["lease_expires_at_ms"] < now_ms()) or (core_sample and running['lease_expires_at_ms'] is None):
                recoverable_selection = running['kind']=='selection' and json.loads(running['parameters_json']).get('operation')=='strategy_batch_item'
                if core_sample:
                    _close_core_sample(connection, running, '核心验证或日历准备租约中断，不重领或联网重试')
                elif json.loads(running['parameters_json']).get('operation') in ('stock_today','stock_notices','company_verification'):
                    reason = ('盘中请求已中断，请在个股图表中重新查看当前分时'
                              if json.loads(running['parameters_json']).get('operation') == 'stock_today'
                              else '公司资料核对中断，不自动重试' if json.loads(running['parameters_json']).get('operation') == 'company_verification'
                              else '近期公告请求中断，不自动重试')
                    connection.execute("""UPDATE job SET status='failed',phase='interrupted',finished_at_ms=?,
                        error_summary=?,lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id=?""",
                        (now_ms(),reason,running['job_id']))
                    append_event(connection,running['job_id'],'interrupted',reason,'warning')
                elif increment_source_recovery.expire_on_claim(connection, running, now_ms()):
                    pass
                elif running['kind'] in ('selection','tracking_review') and not recoverable_selection:
                    connection.execute("UPDATE job SET status='failed',phase='interrupted',finished_at_ms=?,error_summary='API计算进程中断，请手动重跑',lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id=?",(now_ms(),running['job_id']))
                    append_event(connection,running['job_id'],'interrupted','API计算租约已过期，请在原模块手动重跑','error')
                else:
                    if (json.loads(running['parameters_json']).get('operation') in ('fuyao_review', 'stock_popularity', 'abnormal_review')
                            or increment_source_recovery.enabled(running['kind'], json.loads(running['parameters_json']))
                            or recoverable_selection or (running['kind']=='source_check' and json.loads(running['parameters_json']).get('operation') in ('strategy_batch','strategy_batch_tracking','line_alert_check','automatic_price_alert_check','listing_status_check','quote_gap_source_check','stock_tape','stock_session','stock_study','stock_cache_clear','stock_turnover','stock_focus','stock_close_turnover','stock_day_turnover','stock_market_turnover','noon_snapshot','auction_snapshot','intraday_snapshot','intraday_monitor'))):
                        owner = owner+':'+new_id('attempt')
                    if recoverable_selection:
                        connection.execute("UPDATE job SET accepted_batches=0,phase='recovery' WHERE job_id=?", (running['job_id'],))
                    connection.execute("UPDATE job SET lease_owner=?,lease_expires_at_ms=?,recovery_count=recovery_count+1 WHERE job_id=?", (owner, now_ms() + 60_000, running["job_id"]))
                    append_event(connection, running["job_id"], "recovery", "恢复已授权的中断任务，复用原任务与幂等批次")
                    return dict(connection.execute("SELECT * FROM job WHERE job_id=?", (running["job_id"],)).fetchone())
            else:return None
        queued = _next_queued(connection, source_check_operation, defer_preparation)
        # A legacy queue may predate the creation guard. Do not let a second
        # initialization replace an already published main dataset, and do not
        # block unrelated queued work behind that obsolete request.
        while queued:
            if queued['phase'] == increment_source_recovery.WAIT and increment_source_recovery.expire_on_claim(connection, queued, now_ms()):
                pass
            elif queued['kind'] == 'initialise' and initialization_state(connection)['main_published']:
                reason = initialization_state(connection)['reason']
                connection.execute("UPDATE job SET status='failed',phase='initialization_blocked',finished_at_ms=?,error_summary=?,lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id=?", (now_ms(), reason, queued['job_id']))
                append_event(connection, queued['job_id'], 'initialization_blocked', reason, 'warning')
            elif json.loads(queued['parameters_json']).get('operation') in CORE_OPERATIONS:
                from .core_observation_sampling import claim_rejection, claim_calendar_rejection
                validator = claim_calendar_rejection if json.loads(queued['parameters_json']).get('operation') == 'core_observation_calendar' else claim_rejection
                reason = validator(connection, queued, at_ms=now_ms())
                if reason is None:
                    break
                _close_core_sample(connection, queued, reason)
            else:
                break
            queued = _next_queued(connection, source_check_operation, defer_preparation)
        if not queued:
            return None
        parameters = json.loads(queued['parameters_json'])
        if increment_source_recovery.enabled(queued['kind'], parameters) or parameters.get('operation') in ('fuyao_review','stock_popularity','abnormal_review','strategy_batch','strategy_batch_item','strategy_batch_tracking','line_alert_check','automatic_price_alert_check','listing_status_check','quote_gap_source_check','stock_tape','stock_session','stock_study','stock_cache_clear','stock_turnover','stock_focus','stock_close_turnover','stock_day_turnover','stock_market_turnover','stock_notices','company_verification','stock_today','noon_snapshot','auction_snapshot','intraday_snapshot','intraday_monitor','core_observation_sample','core_observation_calendar'):
            owner = owner+':'+new_id('attempt')
        connection.execute("UPDATE job SET status='running',phase='starting',lease_owner=?,lease_expires_at_ms=? WHERE job_id=?", (owner, now_ms() + 60_000, queued["job_id"]))
        if parameters.get('operation') not in REPAIRS or queued['phase'] == 'queued':
            append_event(connection, queued["job_id"], "starting", "工作进程已领取任务")
        return dict(connection.execute("SELECT * FROM job WHERE job_id=?", (queued["job_id"],)).fetchone())


def _next_queued(connection, source_check_operation=None, defer_preparation=False):
    # Batch parents summarize only after their persisted children are terminal.
    # Explicit rowid ordering keeps siblings ordered even within one millisecond.
    at_ms = now_ms()
    return connection.execute(f"""SELECT j.* FROM job j WHERE j.status='queued'
        AND {increment_source_recovery.READY_SQL} AND {REPAIR_READY_SQL}
        AND (? IS NULL OR (j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')=?))
        AND (?=0 OR coalesce(json_extract(j.parameters_json,'$.operation'),'')
            NOT IN ('stock_session','stock_study','stock_cache_clear','stock_turnover','stock_focus','stock_close_turnover','stock_day_turnover','stock_market_turnover','stock_notices','company_verification','stock_today'))
        AND NOT (j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')='strategy_batch'
            AND EXISTS (SELECT 1 FROM json_each(j.parameters_json,'$.items') i
                LEFT JOIN job child ON child.job_id=json_extract(i.value,'$.job_id')
                LEFT JOIN job tracked ON tracked.job_id=json_extract(i.value,'$.tracking_job_id')
                WHERE child.status IN ('queued','running','paused') OR tracked.status IN ('queued','running','paused')))
        AND (coalesce(json_extract(j.parameters_json,'$.operation'),'') NOT IN ('strategy_batch_item','strategy_batch_tracking')
            OR EXISTS (SELECT 1 FROM job parent WHERE parent.job_id=json_extract(j.parameters_json,'$.batch_job_id')
                AND parent.status IN ('queued','running')
                AND NOT EXISTS (SELECT 1 FROM json_each(parent.parameters_json,'$.items') i
                    LEFT JOIN job prior ON prior.job_id=json_extract(i.value,'$.job_id')
                    LEFT JOIN job tracked ON tracked.job_id=json_extract(i.value,'$.tracking_job_id')
                    WHERE json_extract(i.value,'$.sequence') < json_extract(j.parameters_json,'$.sequence')
                        AND (prior.status IS NULL OR prior.status NOT IN ('succeeded','no_change','partial','failed','cancelled')
                            OR json_extract(i.value,'$.tracking_job_id') IS NOT NULL AND (tracked.status IS NULL OR tracked.status NOT IN ('succeeded','no_change','partial','failed','cancelled'))))))
        AND (coalesce(json_extract(j.parameters_json,'$.operation'),'')!='strategy_batch_tracking'
            OR EXISTS (SELECT 1 FROM job selected WHERE selected.job_id=json_extract(j.parameters_json,'$.selection_job_id')
                AND selected.status IN ('succeeded','no_change','partial','failed','cancelled')))
        ORDER BY CASE json_extract(j.parameters_json,'$.operation')
                     WHEN 'post_close_check' THEN -1
                     WHEN 'abnormal_review' THEN
                         CASE WHEN json_type(j.parameters_json,'$.scheduled_review')='object' THEN 1 ELSE 0 END
                     WHEN 'stock_turnover' THEN
                         CASE WHEN json_extract(j.parameters_json,'$.grant.root') IS NOT NULL THEN 1 ELSE 3 END
                     WHEN 'stock_close_turnover' THEN 1
                     WHEN 'stock_day_turnover' THEN 3
                     WHEN 'stock_market_turnover' THEN 4
                     WHEN 'stock_focus' THEN 2 ELSE 0 END,
                 j.created_at_ms,j.rowid LIMIT 1""", (at_ms, at_ms, at_ms, source_check_operation, source_check_operation,
                                                        int(defer_preparation))).fetchone()


def progress(identifier: str, stage: str, percent: int, message=None, details=None, *, lease_owner=None):
    with connect() as connection:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute("SELECT status,accepted_batches,lease_owner FROM job WHERE job_id=?", (identifier,)).fetchone()
        if lease_owner is not None and (not row or row['status']!='running' or row['lease_owner']!=lease_owner):
            raise TaskCancelled()
        if not row or row["status"] == "cancelled":
            raise TaskCancelled()
        if row["status"] == "paused":
            raise TaskPaused()
        percent = max(row["accepted_batches"], min(99, max(0, int(percent))))
        connection.execute("UPDATE job SET phase=?,accepted_batches=?,lease_expires_at_ms=? WHERE job_id=?", (stage, percent, now_ms() + 60_000, identifier))
        append_event(connection, identifier, stage, message or stage, details=details or {"weighted_stage_progress": percent})


def finish(identifier: str, status="succeeded", message="任务完成", error=None, *, lease_owner=None, on_finish=None):
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        row = connection.execute("SELECT status,lease_owner,request_key FROM job WHERE job_id=?", (identifier,)).fetchone()
        if lease_owner is not None and (not row or row['status']!='running' or row['lease_owner']!=lease_owner):
            return
        if not row or row["status"] in TERMINAL or row['status']=='paused':
            return
        if on_finish is not None:
            on_finish(connection)  # Commit the verified local pointer and terminal task state together.
        elif status == 'failed' and (row['request_key'] or '').startswith('stock-popularity-v1:'):
            from .stock_popularity.jobs import discard_checkpoint
            discard_checkpoint(connection, identifier)
        connection.execute("UPDATE job SET status=?,phase=?,accepted_batches=CASE WHEN ? IN ('succeeded','no_change','partial') THEN 100 ELSE accepted_batches END,finished_at_ms=?,error_summary=?,lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id=?", (status, status, status, now_ms(), error, identifier))
        from app.infrastructure import worker_timing
        append_event(connection, identifier, status, message, "error" if status == "failed" else "warning" if status == "partial" else "info",
                     details=worker_timing.details(identifier))
