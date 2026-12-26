"""One analytics writer; consumes only explicitly authorized durable tasks."""
from __future__ import annotations
import argparse
from contextlib import ExitStack
from datetime import date
import fcntl
import logging
import json
import os
import signal
import threading
import time
from app.core import connect,data_dir,work_dir,ensure_ready,now_ms,set_setting
from app.services import task_service as tasks
from app.infrastructure import worker_timing
from app.adapters.providers import ProviderError
from app.adapters.providers import provider_connection_scope
from app.adapters.source_catalog import require_collection_source

logger=logging.getLogger('shixu.worker')
IDLE_HEARTBEAT_SECONDS = 12


def _parameters(job):return json.loads(job.get('parameters_json','{}'))


def _capture_suspensions(job):
    from app.services.market_suspension_capture import capture_after_market_snapshot

    capture_after_market_snapshot(job, _parameters(job))


def _chart_chain(parameters):
    return (parameters.get('operation')=='sector_charts'
            and parameters.get('initialization_chain') is True
            and parameters.get('data_chain_version')=='sector-charts-v1')


def _increment_chart_chain(parameters):
    return (parameters.get('operation')=='sector_charts'
            and parameters.get('mode')=='increment' and parameters.get('increment_chain') is True
            and parameters.get('data_chain_version')=='sector-charts-increment-v1')


def _chain_authorized(connection,job):
    parameters=_parameters(job)
    recorded=connection.execute("SELECT 1 FROM job_event WHERE job_id=? AND stage='chain_authorized' LIMIT 1",(job['job_id'],)).fetchone()
    return bool(recorded) and (job['kind'] in ('initialise','increment') or (job['kind'] in ('topic_init','topic_refresh') and parameters.get('initialization_chain') is True) or (job['kind']=='source_check' and (_chart_chain(parameters) or _increment_chart_chain(parameters))))


def _authorize_chain(job):
    parameters=_parameters(job)
    if job['kind'] not in ('initialise','increment') and not (job['kind'] in ('topic_init','topic_refresh') and parameters.get('initialization_chain') is True) and not (job['kind']=='source_check' and (_chart_chain(parameters) or _increment_chart_chain(parameters))):return True
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        state=connection.execute('SELECT * FROM job WHERE job_id=?',(job['job_id'],)).fetchone()
        if not state or state['status'] in tasks.TERMINAL or state['status']=='paused':return False
        from app.services import increment_source_recovery
        if increment_source_recovery.enabled(job['kind'], parameters):
            # Time can advance after the scheduler claimed this lease (e.g. a
            # sleeping machine wakes the next morning, before the first GET).
            if (state['status'] != 'running' or state['lease_owner'] != job.get('lease_owner')
                    or increment_source_recovery.expire_on_claim(connection, state, tasks.now_ms())):
                return False
        if not connection.execute("SELECT 1 FROM job_event WHERE job_id=? AND stage='chain_authorized'",(job['job_id'],)).fetchone():
            tasks.append_event(connection,job['job_id'],'chain_authorized','记录本次显式授权任务的后续数据链；中断后只补漏，不扩大原冻结范围')
        return True


def _chain_target(job,completed_result=None):
    """Recover the parent's own completed date, never a newer global clock."""
    with connect() as connection:
        frozen=connection.execute("SELECT details_json FROM job_event WHERE job_id=? AND stage='chain_target_frozen' ORDER BY seq LIMIT 1",(job['job_id'],)).fetchone()
        publication=connection.execute("SELECT data_end FROM dataset_snapshot WHERE job_id=? AND module='daily_raw' AND state='published' ORDER BY published_at_ms DESC LIMIT 1",(job['job_id'],)).fetchone()
    target=json.loads(frozen[0]).get('target_date') if frozen else job.get('target_date')
    if not target and publication:target=publication[0]
    if not target and job['kind'] in ('initialise','increment'):
        from app.core import raw_dir
        checkpoint=raw_dir()/'sync'/job['job_id']/'checkpoint.json'
        if checkpoint.is_file():
            plan=json.loads(checkpoint.read_text()).get('plan',{})
            if plan.get('kind')!=job['kind']:raise ValueError('后续链检查点任务类型冲突')
            target=plan.get('target')
    if not target and completed_result is not None:
        # Only the just-completed dispatch may freeze its execution result's
        # current clock. Recovery has no permission to substitute a newer date.
        target=completed_result.get('business_date') or completed_result.get('data_status',{}).get('data_end')
        if not target:
            from app.core import get_market
            target=get_market().status().get('data_end')
    if not isinstance(target,str) or date.fromisoformat(target).isoformat()!=target:raise ValueError('已完成任务缺少可核验的冻结日期，后续链未排队')
    if publication and target!=publication[0]:raise ValueError('后续链冻结日期与父任务已发布行情日期冲突')
    if not frozen:
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            if not connection.execute("SELECT 1 FROM job_event WHERE job_id=? AND stage='chain_target_frozen'",(job['job_id'],)).fetchone():
                tasks.append_event(connection,job['job_id'],'chain_target_frozen','后续数据链日期已冻结',details={'target_date':target})
    return target


def _supplement_child(parameters, target, request_key, *, chain_parent_id=None):
    """New chains include board quotes; already frozen children keep their scope."""
    with connect() as connection:
        saved=connection.execute('SELECT * FROM job WHERE request_key=?',(request_key,)).fetchone()
    if saved and saved['kind']=='source_check' and saved['target_date']==target:
        old=json.loads(saved['parameters_json'])
        legacy={key:value for key,value in parameters.items() if key!='sector_history'}
        if old==legacy or old=={**legacy,'recent_days':20}:
            return tasks.task_view(saved['job_id'])
    return tasks.create_task('source_check',parameters,target_date=target,request_key=request_key,chain_parent_id=chain_parent_id)


def _queue_followup_once(job,completed_result=None):
    """Idempotent repair of the commit-to-child window of an authorized chain."""
    with connect() as connection:
        row=connection.execute('SELECT * FROM job WHERE job_id=?',(job['job_id'],)).fetchone()
        if not row:return None
        job=dict(row)
        from app.services.sync_progress import chain_stop_action
        if chain_stop_action(connection,job):return None
        if job['status'] not in ('succeeded','partial','no_change') or not _chain_authorized(connection,job):return None
        if connection.execute("SELECT 1 FROM job_event WHERE job_id=? AND stage='followup_queued'",(job['job_id'],)).fetchone():return None
        if connection.execute("SELECT 1 FROM job_event WHERE job_id=? AND stage='chain_blocked'",(job['job_id'],)).fetchone():return None
        parameters=_parameters(job)
        if job['kind'] in ('topic_init','topic_refresh') or _chart_chain(parameters) or _increment_chart_chain(parameters):
            parent=parameters.get('parent_sync_job_id')
            ancestor=connection.execute('SELECT status FROM job WHERE job_id=?',(parent,)).fetchone()
            if not ancestor or ancestor[0] not in ('succeeded','partial','no_change'):return None
            if _chart_chain(parameters):
                previous=connection.execute('SELECT status FROM job WHERE job_id=?',(parameters.get('previous_chain_job_id'),)).fetchone()
                if not previous or previous[0] not in ('succeeded','partial','no_change'):return None
    target=_chain_target(job,completed_result)
    # Recovery can be the first code to freeze a no-change parent's date. Queue
    # its short children here too, before creating a long sector child.
    _queue_local_sync_checks(job)
    from app.adapters.public_fund_budget import validate_fund_budget_version
    fund_version=validate_fund_budget_version(parameters.get('fund_request_budget_version'))
    fund_policy={'fund_request_budget_version':fund_version} if fund_version is not None else {}
    from app.services.supplement_policy import validate_fund_flow_policy
    fund_flow_policy=validate_fund_flow_policy(parameters.get('fund_flow_policy'))
    if fund_flow_policy is not None:fund_policy['fund_flow_policy']=fund_flow_policy
    from app.services.dragon_tiger import validate_policy as validate_dragon_tiger
    dragon_tiger_policy=validate_dragon_tiger(parameters.get('dragon_tiger_policy'))
    if dragon_tiger_policy is not None:
        if not isinstance(parameters.get('dragon_tiger_backfill',False),bool):raise ValueError('龙虎榜补齐范围须为布尔')
        fund_policy.update(dragon_tiger_policy=dragon_tiger_policy,dragon_tiger_backfill=parameters.get('dragon_tiger_backfill',False))
    from app.services.retention_policy import validate as validate_retention
    retention_version=validate_retention(parameters.get('retention_policy_version'))
    if retention_version is not None:fund_policy['retention_policy_version']=retention_version
    from app.services.limit_pool_scope import validate as validate_pool_history
    pool_history=validate_pool_history(parameters.get('pool_history_version'))
    if pool_history is not None:fund_policy['pool_history_version']=pool_history
    if (job['kind']=='increment' or _increment_chart_chain(parameters)) and 'after_close_anomaly' in parameters:
        fund_policy['after_close_anomaly']=parameters['after_close_anomaly']
    pool_scope='近一年' if pool_history else '年内'
    if job['kind'] in ('initialise','topic_init','topic_refresh') and 'sector_initial_batch' in parameters:
        fund_policy['sector_initial_batch'] = parameters['sector_initial_batch']
    if job['kind']=='initialise':
        extra={'data_chain_version':'sector-charts-v1'} if parameters.get('data_chain_version')=='sector-charts-v1' else {}
        child=tasks.create_task('topic_refresh',{'source_id':'fuyao','scope':'current-full-catalog','initialization_chain':True,'parent_sync_job_id':job['job_id'],**extra,**fund_policy},target_date=target,request_key='topics-after-initialise:'+job['job_id'])
        message=f'历史行情已发布，完整题材库已排队；新初始化将接续板块历史K线，再补充{pool_scope}统计、目标日封板与资金' if extra else f'历史行情已发布，完整题材库已排队；题材完成后一次回补{pool_scope}统计，并补充目标日封板与资金'
    elif job['kind']=='increment' and parameters.get('data_chain_version')=='sector-charts-increment-v1':
        from app.core import get_market
        from app.services.sector_chart_batch_jobs import create_batch_job
        from app.adapters.providers import validate_sector_tail_pacing
        pacing_version=validate_sector_tail_pacing(parameters.get('sector_tail_request_policy_version'))
        pacing_policy={'sector_tail_request_policy_version':pacing_version} if pacing_version is not None else {}
        child=create_batch_job(get_market(),target,request_key='sector-charts-after-sync:'+job['job_id'],mode='increment',
            chain_parameters={'increment_chain':True,'parent_sync_job_id':job['job_id'],
                              'data_chain_version':'sector-charts-increment-v1',**fund_policy,**pacing_policy})
        message='主行情已发布，板块K线尾部增量已排队；只追加缺少交易日，再接续目标日盘面补充'
    elif job['kind']=='increment':
        child=_supplement_child({'operation':'market_supplement','year_history':False,'sector_history':True,'recent_days':1,'source_id':'fuyao','parent_sync_job_id':job['job_id'],**fund_policy},target,'supplement-after-sync:'+job['job_id'])
        message='本次手动同步的封板、资金及板块日行情补充已排队；失败保留缺口，不阻止行情查询'
    elif job['kind'] in ('topic_init','topic_refresh') and parameters.get('data_chain_version')=='sector-charts-v1':
        from app.core import get_market
        from app.services.sector_chart_batch_jobs import create_batch_job
        child=create_batch_job(get_market(),target,request_key='sector-charts-after-initialise:'+parent,
            chain_parameters={'initialization_chain':True,'parent_sync_job_id':parent,
                              'previous_chain_job_id':job['job_id'],'data_chain_version':'sector-charts-v1',**fund_policy})
        message='完整题材已发布，行业概念历史K线全库补齐已排队；逐板块缓存后接续盘面补充'
    elif _increment_chart_chain(parameters):
        child=_supplement_child({'operation':'market_supplement','year_history':False,'sector_history':True,
            'recent_days':1,'source_id':'fuyao','parent_sync_job_id':parent,**fund_policy},target,'supplement-after-sync:'+parent,chain_parent_id=job['job_id'])
        message='板块K线尾部增量已核验，目标日封板、资金及板块日行情补充已排队；历史缺口继续保留'
    else:
        request_key='full-supplement-after-initialise:'+parent
        parameters={'operation':'market_supplement','year_history':True,'sector_history':True,'recent_days':1,'source_id':'fuyao','parent_sync_job_id':parent,'previous_chain_job_id':job['job_id'],**fund_policy}
        child=_supplement_child(parameters,target,request_key)
        message=f'完整题材已发布，{pool_scope}涨跌停统计一次回补、目标日封板、资金及板块日行情补充已排队；日后增量会自动补当日，失败可单独补缺'
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        if not connection.execute("SELECT 1 FROM job_event WHERE job_id=? AND stage='followup_queued'",(job['job_id'],)).fetchone():
            tasks.append_event(connection,job['job_id'],'followup_queued',message,details={'next_task_id':child['job_id'],'target_date':target,'child_status':child['status']})
    return child


def _queue_followup(job,completed_result=None):
    try:return _queue_followup_once(job,completed_result)
    except Exception as error:
        reason=str(error) if isinstance(error,ValueError) else type(error).__name__
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            previous=connection.execute("SELECT details_json FROM job_event WHERE job_id=? AND stage='chain_blocked' ORDER BY seq DESC LIMIT 1",(job['job_id'],)).fetchone()
            if not previous or json.loads(previous[0]).get('reason')!=reason:
                tasks.append_event(connection,job['job_id'],'chain_blocked','后续数据链排队失败；不会自动反复尝试，请核对后手动重试父任务','error',{'reason':reason})
        raise


def recover_followups(limit=20):
    """Repair only already authorized successful parents; never resume a stop."""
    with connect() as connection:
        # Use the existing kind/operation index before looking at any events.
        # Almost all completed jobs are samples, outside these chains.
        rows=connection.execute("""SELECT j.* FROM job j WHERE j.rowid IN (
                SELECT rowid FROM job WHERE kind IN ('initialise','increment','topic_init','topic_refresh')
                UNION ALL
                SELECT rowid FROM job WHERE kind='source_check'
                    AND json_extract(parameters_json,'$.operation')='sector_charts'
            ) AND j.status IN ('succeeded','partial','no_change')
            AND NOT EXISTS(SELECT 1 FROM job_event e WHERE e.job_id=j.job_id AND e.stage='followup_queued')
            AND NOT EXISTS(SELECT 1 FROM job_event e WHERE e.job_id=j.job_id AND e.stage='chain_blocked')
            AND EXISTS(SELECT 1 FROM job_event e WHERE e.job_id=j.job_id AND e.stage='chain_authorized')
            AND (j.kind IN ('initialise','increment')
                OR ((j.kind IN ('topic_init','topic_refresh') AND json_extract(j.parameters_json,'$.initialization_chain')=1
                      OR (j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')='sector_charts'
                          AND json_extract(j.parameters_json,'$.initialization_chain')=1
                          AND json_extract(j.parameters_json,'$.data_chain_version')='sector-charts-v1')
                      OR (j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')='sector_charts'
                          AND json_extract(j.parameters_json,'$.mode')='increment'
                          AND json_extract(j.parameters_json,'$.increment_chain')=1
                          AND json_extract(j.parameters_json,'$.data_chain_version')='sector-charts-increment-v1'))
                    AND EXISTS(SELECT 1 FROM job p WHERE p.job_id=json_extract(j.parameters_json,'$.parent_sync_job_id') AND p.status IN ('succeeded','partial','no_change'))))
            ORDER BY j.created_at_ms LIMIT ?""",(max(1,min(limit,100)),)).fetchall()
    result=[]
    for row in rows:
        try:
            child=_queue_followup(dict(row))
            if child is not None:result.append(child)
        except Exception as error:
            # _queue_followup has persisted a visible blocked state. Isolate a
            # broken historical parent so other authorized work can continue.
            logger.error('后续链已阻断 %s %s；需手动重试父任务',row['job_id'],type(error).__name__)
    return result


def _queue_local_sync_checks(job, completed_result=None):
    """Queue short local checks before the sector chain, without changing FIFO."""
    if job['kind'] not in ('initialise','increment','topic_init','topic_refresh'):return
    from app.services import line_alerts,listing_status,automatic_price_alerts
    checks=(('listing_status',listing_status.after_sync),)
    if job['kind'] in ('initialise','increment'):
        from app.services.sync_progress import chain_stop_action
        with connect() as connection:
            if chain_stop_action(connection,job):return
        parameters=_parameters(job)
        if not (parameters.get('line_alert_check_version')==line_alerts.VERSION
                or parameters.get('automatic_price_alert_check_version')==automatic_price_alerts.VERSION
                or parameters.get('listing_status_check_version')==listing_status.VERSION):return
        # A no-change request may not have a target. Freeze its own completed
        # date before either child is created; never borrow a later global head.
        try:_chain_target(job,completed_result)
        except Exception:
            logger.warning('本地核验未排队 %s：同步日期未能冻结',job['job_id'])
            return
        from app.services.sync_workspace_followup import enabled
        if not enabled(parameters):checks=(('line_alerts',line_alerts.after_sync),('automatic_price_alerts',automatic_price_alerts.after_sync),*checks)
    for name,callback in checks:
        try:callback(job)
        except Exception as error:
            # An isolated local check must not suppress the other child or the
            # already authorized data chain. Its existing recovery is idempotent.
            logger.warning('本地核验排队稍后重试 %s %s %s',job['job_id'],name,type(error).__name__)
            with connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                stage='local_check_queue_error:'+name
                if not connection.execute('SELECT 1 FROM job_event WHERE job_id=? AND stage=?',(job['job_id'],stage)).fetchone():
                    tasks.append_event(connection,job['job_id'],stage,'本地核验暂未排队；重启时按原授权补漏，不影响后续数据链','warning',
                        {'check':name,'reason_code':type(error).__name__})


def _auction_after_increment(job, completed_result=None):
    """竞价清理仅在原授权成功发布后执行，失败不影响行情。"""
    if job['kind']!='increment':return
    try:
        from app.services.auction_retention import after_increment, retention_window
        if retention_window(_parameters(job).get('auction_retention_policy')) is None:return
        return after_increment(job,completed_result)
    except Exception as error:
        logger.warning('竞价到期清理暂未完成 %s %s',job['job_id'],type(error).__name__)
        try:
            with connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                tasks.append_event(connection,job['job_id'],'auction_retention_warning',
                    '竞价到期清理未完成，下次盘后增量补清；已发布行情保持有效','warning',
                    {'error_type':type(error).__name__})
        except Exception:
            logger.warning('竞价清理警告回执暂未保存 %s',job['job_id'])


def _noon_after_increment(job, completed_result=None):
    """An independent, versioned cleanup cannot roll back an accepted market day."""
    if job['kind']!='increment':return
    try:
        from app.services.noon_retention import after_increment, SUPPORTED_POLICIES
        policy = _parameters(job).get('noon_retention_policy')
        if not isinstance(policy, str) or policy not in SUPPORTED_POLICIES:return
        return after_increment(job,completed_result)
    except Exception as error:
        logger.warning('午评到期清理暂未完成 %s %s',job['job_id'],type(error).__name__)
        try:
            with connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                tasks.append_event(connection,job['job_id'],'noon_retention_warning',
                    '午评到期清理未完成，下次盘后增量补清；已发布行情保持有效','warning',
                    {'error_type':type(error).__name__})
        except Exception:
            logger.warning('午评清理警告回执暂未保存 %s',job['job_id'])


def _noon_close_after_increment(job, completed_result=None, *, allow_running=False, progress=None):
    """A new manual plan derives local results before releasing its UI gate."""
    if job['kind']!='increment' or _parameters(job).get('noon_close_policy')!='noon-close-v1':return
    try:
        from app.services.noon_close_service import after_increment
        return after_increment(job,completed_result,allow_running=allow_running,progress=progress)
    except (tasks.TaskPaused,tasks.TaskCancelled):
        raise
    except Exception as error:
        logger.warning('午评收盘核验暂未完成 %s %s',job['job_id'],type(error).__name__)
        try:
            with connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                tasks.append_event(connection,job['job_id'],'noon_close_review_warning',
                    '午评收盘核验未完成，下次成功盘后增量补做；已发布行情保持有效','warning',
                    {'error_type':type(error).__name__})
        except Exception:
            logger.warning('午评收盘核验警告回执暂未保存 %s',job['job_id'])


def _noon_close_after_supplement(job, progress=None):
    parent_id=_parameters(job).get('parent_sync_job_id')
    if not parent_id:return
    with connect() as connection:
        parent=connection.execute('SELECT * FROM job WHERE job_id=?',(parent_id,)).fetchone()
    if parent and parent['kind']=='increment' and parent['status'] in ('succeeded','partial','no_change'):
        return _noon_close_after_increment(dict(parent),progress=progress)


def _workspace_after_data(job):
    from app.services.sync_workspace_followup import run
    root_id=job['job_id'] if job['kind']=='increment' else _parameters(job).get('parent_sync_job_id')
    if root_id:
        try:return run(root_id)
        except (tasks.TaskPaused,tasks.TaskCancelled):return None


def _prepare_home(job):
    """Only after the root has a terminal receipt. One bounded local step per reader."""
    if _parameters(job).get('interaction') != 'background-v1':
        return
    from app.services import intraday_mainline, review_ledger, market_service
    day = _parameters(job)['sync_completion_date']
    for action in (intraday_mainline.step, review_ledger.step, lambda: market_service.index_overview(day)):
        try:
            action()
        except Exception as error:
            logger.warning('首页资料稍后核验 %s', type(error).__name__)


def _warm_pane_after_supplement(job, result):
    """Warm the published initial or closing chain after its supplement."""
    try:
        parameters = _parameters(job)
        parent_id = parameters.get('parent_sync_job_id')
        day = job.get('target_date')
        snapshot = result.get('snapshot_id')
        if (not parent_id or not day or not snapshot or result.get('job_id') != job['job_id']
                or result.get('target_date') != day or result.get('quality') not in ('complete', 'partial')):
            return
        from app.services.sync_progress import chain_stop_action
        with connect() as connection:
            parent = connection.execute("SELECT * FROM job WHERE job_id=? AND kind IN ('initialise','increment')",
                                        (parent_id,)).fetchone()
            if (not parent or parent['status'] not in ('succeeded', 'partial', 'no_change')
                    or _parameters(dict(parent)).get('data_chain_version') != (
                        'sector-charts-v1' if parent['kind'] == 'initialise' else 'sector-charts-increment-v1')
                    or chain_stop_action(connection, job)):
                return
            # The daily_raw SQL snapshot id differs from the filesystem market
            # generation id. Join by the recorded lineage and the active head.
            published = connection.execute("""SELECT 1 FROM (
                SELECT snapshot_id FROM published_head WHERE module='daily_raw'
                ORDER BY changed_at_ms DESC LIMIT 1
            ) h
                JOIN dataset_snapshot s ON s.snapshot_id=h.snapshot_id
                JOIN job j ON j.job_id=? AND j.status IN ('succeeded','partial')
                WHERE s.state='published' AND s.job_id=?
                    AND s.data_end=? AND json_extract(s.lineage_json,'$.market_snapshot_id')=?""",
                (job['job_id'], parent_id, day, snapshot)).fetchone()
        if published:
            from app.services.pane_read_cache import warm_closed_day
            warm_closed_day(day)
            return True
    except Exception as error:
        logger.warning('已发布盘面读取缓存预热暂未完成 %s %s', job['job_id'], type(error).__name__)


def _warm_pane_after_snapshot(job, result, *, kind):
    try:
        day = job.get('target_date')
        snapshot = result.get('snapshot_id')
        if not day or not snapshot:
            return
        table = {'auction': 'market_auction_snapshot', 'noon': 'market_noon_snapshot'}[kind]
        with connect() as connection:
            saved = connection.execute(f"""SELECT 1 FROM {table} s
                JOIN job j ON j.job_id=s.job_id AND j.status IN ('succeeded','partial')
                WHERE s.job_id=? AND s.trade_date=? AND s.snapshot_id=?""",
                (job['job_id'], day, snapshot)).fetchone()
        if saved:
            from app.services import pane_read_cache
            warm = pane_read_cache.warm_auction if kind == 'auction' else pane_read_cache.warm_noon
            warm(day)
    except Exception as error:
        logger.warning('快照读取缓存预热暂未完成 %s %s %s', kind, job['job_id'], type(error).__name__)


@provider_connection_scope()
def dispatch(job):
    with connect() as connection:
        state=connection.execute('SELECT status FROM job WHERE job_id=?',(job['job_id'],)).fetchone()
        from app.services.sync_progress import chain_stop_action
        stop_action=chain_stop_action(connection,job)
    if state and state[0] in ('queued','running') and stop_action:
        tasks.change_task(job['job_id'],stop_action)
        return
    if not state or state[0] in tasks.TERMINAL:
        if state and state[0] in ('succeeded','partial','no_change'):
            _noon_close_after_increment(job)
            _noon_after_increment(job)
            _auction_after_increment(job)
            _queue_local_sync_checks(job)
            _queue_followup(job)
            _workspace_after_data(job)
        return
    if state[0]=='paused':raise tasks.TaskPaused()
    require_collection_source(job['kind'], _parameters(job))
    if not _authorize_chain(job):
        return
    identifier=job['job_id']
    callback=lambda stage,percent,message=None,details=None:tasks.progress(identifier,stage,percent,message,details)
    kind=job['kind']
    if kind in ('initialise','increment'):
        from app.services import increment_source_recovery
        from app.services.sync_service import execute_sync
        market_callback=callback
        if increment_source_recovery.enabled(kind, _parameters(job)):
            market_callback=lambda stage,percent,message=None,details=None:tasks.progress(
                identifier,stage,percent,message,details,lease_owner=job['lease_owner'])
        try:
            result=execute_sync(identifier,market_callback)
        except increment_source_recovery.TemporaryBatchFailure as failure:
            increment_source_recovery.defer(job, failure)
            return
        status='no_change' if result.get('no_change') or result.get('status')=='no_change' else 'partial' if result.get('quality')=='partial' else 'succeeded'
        _noon_close_after_increment(job,result,allow_running=True,progress=callback)
        from app.services.abnormal_review import after_close as abnormal_close
        tasks.finish(identifier,status,result.get('message','行情数据已校验并发布'),
                     on_finish=abnormal_close.on_finish(job))
        if _parameters(job).get('close_plan'):
            try:
                from app.services.close_plan import after_publication
                after_publication(job)
            except Exception as error:
                logger.warning('后续查新留待独立时段核验 %s', type(error).__name__)
        _prepare_home(job)
        _noon_after_increment(job,result)
        _auction_after_increment(job,result)
        _queue_local_sync_checks(job,result)
        from app.services.sync_workspace_followup import enabled
        if not enabled(_parameters(job)):
            from app.services.workspace_automation import run_after_sync
            started=time.monotonic()
            run_after_sync(identifier)
            with connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                tasks.append_event(connection,identifier,'workspace_followup_timing','主行情已可用，本地策略与跟踪核对已结束；轻量核验已先排队',
                    details={'elapsed_ms':round((time.monotonic()-started)*1000),'queue_order':'local-checks-before-sector-chain-v1'})
        _queue_followup(job,result)
        _workspace_after_data(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='auction_snapshot':
        from app.services.auction_service import execute_capture
        auction_callback=lambda stage,percent,message=None,details=None:tasks.progress(
            identifier,stage,percent,message,details,lease_owner=job.get('lease_owner'))
        result=execute_capture(job,auction_callback)
        tasks.finish(identifier,'no_change' if result.get('status')=='no_change' else 'succeeded' if result.get('quality')=='complete' else 'partial',
                     result.get('message','竞价终态已独立留存，缺口见详情'),lease_owner=job.get('lease_owner'))
        if result.get('status') != 'no_change':
            _capture_suspensions(job)
            _warm_pane_after_snapshot(job,result,kind='auction')
    elif kind=='source_check' and _parameters(job).get('operation')=='intraday_monitor':
        from app.services.intraday_monitor import execute_capture
        execute_capture(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='core_observation_sample':
        from app.services.core_observation_sampling import execute_capture
        execute_capture(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='core_observation_calendar':
        from app.services.core_observation_sampling import execute_calendar
        execute_calendar(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='intraday_snapshot':
        from app.services.intraday_service import execute_capture
        result=execute_capture(job,lambda stage,percent:tasks.progress(
            identifier,stage,percent,lease_owner=job.get('lease_owner')))
        tasks.finish(identifier,'succeeded' if result.get('quality')=='complete' else 'partial',
                     result.get('message','盘中快照已留存'),lease_owner=job.get('lease_owner'))
        _capture_suspensions(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='noon_snapshot':
        from app.services.noon_service import execute_capture
        noon_callback=lambda stage,percent,message=None,details=None:tasks.progress(
            identifier,stage,percent,message,details,lease_owner=job.get('lease_owner'))
        result=execute_capture(job,noon_callback)
        tasks.finish(identifier,'succeeded' if result.get('quality')=='complete' else 'partial',
                     result.get('message','午评快照已独立留存，缺口见详情'),lease_owner=job.get('lease_owner'))
        _capture_suspensions(job)
        _warm_pane_after_snapshot(job,result,kind='noon')
    elif kind=='cleanup' and _parameters(job).get('operation')=='workspace_purge':
        from app.services.workspace_purge import execute
        execute(job)
    elif kind=='backtest':
        from app.analytics.backtest_store import execute_backtest
        execute_backtest(identifier,callback)
        tasks.finish(identifier,'succeeded','回测账本与七项指标已发布')
    elif kind=='research':
        from app.services.research_service import execute_research
        result=execute_research(identifier,callback)
        tasks.finish(identifier,'partial' if result.get('status')=='partial' else 'succeeded','指定标的研究已留存；材料缺口见报告' if result.get('status')=='partial' else '指定标的研究已留存')
    elif kind in ('topic_init','topic_refresh'):
        from app.services import topic_catalog_additions
        if _parameters(job).get('scope') == topic_catalog_additions.SCOPE:
            result = topic_catalog_additions.execute(job, callback)
            tasks.finish(identifier, result['status'], result['message'])
        else:
            from app.services.topic_collection import execute_topic_collection
            result=execute_topic_collection(identifier,callback)
            tasks.finish(identifier,'partial','真实当前题材库已发布')
        _queue_local_sync_checks(job)
        _queue_followup(job,result)
    elif kind=='source_check' and _parameters(job).get('operation')=='local_coverage_check':
        from app.services.local_coverage_check import execute_check
        result=execute_check(identifier,callback)
        tasks.finish(identifier,'partial' if result.get('quality')!='complete' else 'succeeded',result['message'])
    elif kind=='source_check' and _parameters(job).get('operation')=='line_alert_check':
        from app.services.line_alerts import execute_check
        execute_check(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='automatic_price_alert_check':
        from app.services.automatic_price_alerts import execute_check
        execute_check(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='listing_status_check':
        from app.services.listing_status import execute_check
        execute_check(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='quote_gap_source_check':
        from app.services.quote_gap_source_check import execute_check
        execute_check(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='post_close_check':
        from app.services.close_plan import execute
        execute(job, callback)
    elif kind=='source_check' and _parameters(job).get('operation')=='dragon_tiger':
        from app.services.dragon_tiger import execute_job
        result=execute_job(job,callback)
        tasks.finish(identifier,'succeeded' if result.get('quality')=='complete' else 'partial',result.get('message','龙虎榜已核验'))
    elif kind=='source_check' and json.loads(job.get('parameters_json','{}')).get('operation')=='market_supplement':
        from app.services.market_supplement import execute_supplement
        result=execute_supplement(identifier,callback)
        _noon_close_after_supplement(job,callback)
        if 'after_close_anomaly' in _parameters(job):
            from app.services.fuyao_review.after_close import supplement
            supplement(job)
        tasks.finish(identifier,'partial' if result.get('quality')!='complete' else 'succeeded',result.get('message','盘面补充数据已核验'))
        _workspace_after_data(job)
        return _warm_pane_after_supplement(job,result)
    elif kind=='source_check' and _parameters(job).get('operation')=='company_verification':
        from app.services.company_verification import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='abnormal_review':
        from app.services.abnormal_review.collect import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_popularity':
        from app.services.stock_popularity.collect import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='fuyao_review':
        from app.services.fuyao_review.collect import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_notices':
        from app.services.stock_notices import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_study':
        from app.services.stock_study import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation') in ('stock_session','stock_cache_clear'):
        from app.services.stock_session import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_today':
        from app.services.stock_today import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_day_turnover':
        from app.services.stock_day_turnover import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_market_turnover':
        from app.services.stock_market_turnover import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_close_turnover':
        from app.services.stock_close_turnover import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_focus':
        from app.services.stock_prepare import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_turnover':
        from app.services.stock_turnover import execute
        execute(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='stock_tape':
        from app.services.stock_tape import execute
        result=execute(job, lambda stage,percent,message: tasks.progress(
            identifier,stage,percent,message,lease_owner=job['lease_owner']))
        tasks.finish(identifier,'succeeded' if result['quality']=='complete' else 'partial',
                     result['message'],lease_owner=job['lease_owner'])
    elif kind=='source_check' and _parameters(job).get('operation')=='sector_chart':
        from app.services.sector_chart_jobs import execute_chart_job
        result=execute_chart_job(identifier,callback)
        tasks.finish(identifier,'succeeded' if result.get('quality')=='complete' else 'partial',result.get('message','板块历史K线已核验并缓存'))
    elif kind=='source_check' and _parameters(job).get('operation')=='sector_charts':
        from app.services.sector_chart_batch_jobs import execute_batch_job
        result=execute_batch_job(identifier,callback)
        tasks.finish(identifier,'succeeded' if result.get('quality')=='complete' else 'partial',result.get('message','全量板块历史K线已核验并缓存'))
        _queue_followup(job,result)
    elif kind=='selection' and _parameters(job).get('operation')=='strategy_batch_item':
        from app.services.strategy_batches import execute_item
        execute_item(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='strategy_batch_tracking':
        from app.services.strategy_batches import execute_tracking
        execute_tracking(job)
    elif kind=='source_check' and _parameters(job).get('operation')=='strategy_batch':
        from app.services.strategy_batches import finish_batch
        finish_batch(job)
    else:raise ValueError('该任务类型尚未实现工作进程执行，请通过对应模块手动运行')


def _finish_legacy_core_auction():
    """Complete the local comparison for a retained, originally authorized auction."""
    try:
        from app.services.core_observation_auction import worker_results
        worker_results(frozen_only=True)
    except Exception as error:
        logger.warning('旧核心竞价留档稍后核验 %s', type(error).__name__)


def _worker_heartbeat(owner, news_scheduler, task_id=None):
    heartbeat = {'owner': owner, 'at_ms': now_ms()}
    if task_id is not None:
        heartbeat['task_id'] = task_id
    # The API may run in a separate container. A one-shot worker has no
    # scheduler and cannot attest to the long-running worker's source grant.
    if news_scheduler is not None:
        heartbeat['news_authorized'] = news_scheduler.flash_enabled
    set_setting('worker_heartbeat', heartbeat)


def run(once=False):
    ensure_ready(); stop=threading.Event();owner='worker-'+str(os.getpid())
    lock_path=work_dir()/'worker.lock'
    with lock_path.open('a+b') as lock, ExitStack() as cleanup:
        try:fcntl.flock(lock.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise SystemExit('已有工作进程运行，拒绝第二个分析写入者')
        from app.services.sync_progress import worker_released, settle_background
        # Holding this existing EX worker lock proves an earlier execution
        # cannot still write, including a process that died before finally.
        worker_released(recovered=True)
        if not once:
            # This is a control thread in this same exclusively locked worker,
            # not a second task-consuming process. Main market jobs retain
            # their existing single-running admission and dispatch behavior.
            try:
                from app.services.worker_ai_control import WorkerAIControl
                ai_control = WorkerAIControl(owner)
                cleanup.callback(ai_control.close)
                ai_control.start()
            except Exception as error:
                logger.warning('AI任务控制尚未启动：%s', type(error).__name__)
            try:
                from app.services.intraday_brief import start_brief_worker
                cleanup.callback(start_brief_worker())
            except Exception as error:
                logger.warning('盘中简报控制尚未启动：%s', type(error).__name__)
        for signum in (signal.SIGTERM,signal.SIGINT):
            signal.signal(signum,lambda *_:stop.set())
        next_research_cleanup=0
        next_idle_heartbeat=0
        next_mainline_check=0
        next_ledger_check=0
        next_stock_cleanup=0
        from app.services.stock_evening import EveningChecks
        from app.services.queue_admission import idle_delay
        stock_evening = EveningChecks()
        from app.services.automatic_tasks import AutomaticReviewScheduler
        automatic_scheduler=AutomaticReviewScheduler()
        from app.services.stock_popularity.jobs import Schedule
        popularity_schedule = Schedule()
        from app.services.news_scheduler import NewsScheduler, PROTECTED_START, PROTECTED_END
        from app.services.sync_clock import now_china
        news_scheduler=NewsScheduler() if not once else None
        from app.services.pane_read_cache import recent_pane_warm_steps, prune_historical
        pane_cache = recent_pane_warm_steps() if not once else None
        while not stop.is_set():
            if time.monotonic() >= next_idle_heartbeat:
                _worker_heartbeat(owner, news_scheduler)
                next_idle_heartbeat = time.monotonic() + IDLE_HEARTBEAT_SECONDS
            _finish_legacy_core_auction()
            if time.monotonic()>=next_research_cleanup:
                try:
                    from app.services.research_service import cleanup_expired
                    cleanup_expired(limit=100)
                except Exception:
                    logger.warning('个股研究缓存清理稍后重试')
                try:
                    prune_historical()
                    from app.services.intraday_mainline import prune as prune_mainline
                    prune_mainline(now_china().date().isoformat())
                except OSError:
                    logger.warning('历史盘面临时缓存清理稍后重试')
                next_research_cleanup=time.monotonic()+3600
            from app.services.line_alerts import recover_sync_followups
            from app.services.listing_status import recover_sync_followups as recover_listing_followups
            from app.services.automatic_price_alerts import recover_sync_followups as recover_automatic_price_followups
            for name,recover in (('line_alerts',recover_sync_followups),('automatic_price_alerts',recover_automatic_price_followups),('listing_status',recover_listing_followups)):
                try:recover()
                except Exception as error:
                    logger.warning('本地核验补漏稍后重试 %s %s',name,type(error).__name__)
            recover_followups()
            try:
                from app.services.sync_workspace_followup import recover as recover_workspace
                recover_workspace()
            except Exception as error:
                logger.warning('同步后计算阶段补漏暂未完成 %s',type(error).__name__)
            try:
                settle_background()
                automatic_scheduler.tick()
            except Exception as error:
                logger.warning('自动复盘检查暂未完成 %s',type(error).__name__)
            job=tasks.claim_next(owner, defer_preparation=True)
            if not job:
                try:
                    from app.services.auction_automation import tick
                    tick(manual_core=True)
                except Exception as error:
                    logger.warning('自动竞价计划核验稍后重试 %s',type(error).__name__)
                job=tasks.claim_next(owner, defer_preparation=True)
            if not job:
                try:
                    from app.services.core_observation_auction import tick_automatic as tick_core_auction
                    tick_core_auction(manual_mode=True)
                except Exception as error:
                    logger.warning('核心竞价独立计划核验稍后重试 %s',type(error).__name__)
                job=tasks.claim_next(owner, defer_preparation=True)
            if not job:
                # The stock sample accepts a single quote for 20 seconds. A new
                # snapshot or monitor job has a longer admission window and may
                # spend that entire short slot fetching its own source data.
                try:
                    from app.services.core_observation_sampling import register_due_sample
                    if register_due_sample(now_china(), manual_mode=True):
                        job=tasks.claim_next(owner, defer_preparation=True)
                except Exception as error:
                    logger.warning('手动核心采样时隙核验稍后重试 %s',type(error).__name__)
            if not job:
                try:
                    from app.services.intraday_service import tick_automatic
                    tick_automatic()
                except Exception as error:
                    logger.warning('盘中自动计划核验稍后重试 %s',type(error).__name__)
                job=tasks.claim_next(owner, defer_preparation=True)
            if not job:
                try:
                    from app.services.intraday_monitor import tick_automatic as tick_monitor
                    tick_monitor()
                except Exception as error:
                    logger.warning('盘中关注池计划核验稍后重试 %s',type(error).__name__)
                job=tasks.claim_next(owner, defer_preparation=True)
            if not job and not once:
                try:
                    if popularity_schedule.due():
                        job=tasks.claim_next(owner, defer_preparation=True)
                except Exception as error:
                    logger.warning('个股热榜定时检查尚未完成 %s', type(error).__name__)
            if not job:
                # Existing task and automatic-plan admission keeps priority.
                # Manual observation never interrupts a dispatch or catches up.
                try:
                    from app.services.core_observation_sampling import tick_automatic as tick_core_sampling
                    tick_core_sampling(manual_mode=True)
                except Exception as error:
                    logger.warning('手动核心采样尚未就绪 %s',type(error).__name__)
                # The two large free-chart preparations yield after every
                # date/stock. Admit the next slice only after timed work.
                try:
                    stock_evening.tick()
                except Exception as error:
                    logger.warning('盘后图表分时核验暂未完成 %s', type(error).__name__)
                job=tasks.claim_next(owner)
            if not job:
                if once:return
                if time.monotonic() >= next_mainline_check:
                    from app.services.intraday_mainline import step as project_mainline
                    from app.services.intraday_mainline_activity import step as project_activity
                    try:
                        advanced = project_mainline()
                        if advanced:
                            next_ledger_check = 0
                        activity_advanced = project_activity()
                        next_mainline_check = time.monotonic() + (0 if advanced or activity_advanced else 20)
                    except Exception as error:
                        next_mainline_check = time.monotonic() + 60
                        logger.warning('盘中主线本地留档稍后核验 %s', type(error).__name__)
                if time.monotonic() >= next_ledger_check:
                    try:
                        from app.services.review_ledger import step as project_ledger
                        ledger_advanced = project_ledger()
                        next_ledger_check = time.monotonic() + (0 if ledger_advanced else 20)
                    except Exception as error:
                        next_ledger_check = time.monotonic() + 60
                        logger.warning('收盘判断复核稍后重试 %s', type(error).__name__)
                if news_scheduler is not None:
                    try:news_scheduler.tick()
                    except Exception as error:
                        logger.warning('消息与事件采集检查暂未完成 %s',type(error).__name__)
                if pane_cache is not None and not PROTECTED_START <= now_china().time() < PROTECTED_END:
                    try:
                        next(pane_cache)
                    except StopIteration:
                        pane_cache = None
                    except Exception as error:
                        pane_cache = None
                        logger.warning('近七个交易日盘面缓存预热暂未完成 %s', type(error).__name__)
                if time.monotonic() >= next_stock_cleanup:
                    next_stock_cleanup = time.monotonic() + 3600
                    try:
                        from app.services.stock_view_cache import idle_cleanup
                        if idle_cleanup(now_china()):
                            next_stock_cleanup = time.monotonic() + 30
                    except Exception as error:
                        logger.warning('分时临时文件稍后回收 %s',type(error).__name__)
                with connect() as db:
                    delay = idle_delay(db, now_ms())
                stop.wait(delay);continue
            heartbeat_stop=threading.Event()
            def heartbeat(identifier=job['job_id'],stop_event=heartbeat_stop,lease_owner=job['lease_owner']):
                while not stop_event.wait(15):
                    with connect() as c:
                        c.execute("UPDATE job SET lease_expires_at_ms=? WHERE job_id=? AND status='running' AND lease_owner=?",(now_ms()+60_000,identifier,lease_owner))
                    _worker_heartbeat(owner, news_scheduler, identifier)
            thread=threading.Thread(target=heartbeat,daemon=True);thread.start()
            with worker_timing.scope(job):
                try:
                    logger.info('执行 %s %s',job['kind'],job['job_id'])
                    if dispatch(job) and not once:
                        pane_cache = recent_pane_warm_steps()
                    elif (not once and job['kind'] == 'source_check'
                          and _parameters(job).get('operation') in ('intraday_snapshot', 'noon_snapshot')):
                        # The worker resumes this generator only after pending
                        # work and the protected capture window. Never delay
                        # the capture's own completion with a replay.
                        pane_cache = recent_pane_warm_steps(live_only=pane_cache is None)
                except tasks.TaskPaused:logger.info('任务已暂停 %s',job['job_id'])
                except tasks.TaskCancelled:logger.info('任务已取消 %s',job['job_id'])
                except Exception as error:
                    # Never log URLs, signed downloads, request headers or arbitrary remote bodies.
                    message=str(error) if isinstance(error,(ProviderError,ValueError)) else '任务未完成：'+type(error).__name__
                    logger.error('%s %s',job['job_id'],message)
                    tasks.finish(job['job_id'],'failed',message,message,lease_owner=job['lease_owner'])
                finally:
                    heartbeat_stop.set();thread.join(timeout=2)
                    worker_released(job['job_id'])
                    try:
                        settle_background()
                    except Exception as error:
                        logger.warning('盘后更新收尾稍后再核验 %s', type(error).__name__)
                    _finish_legacy_core_auction()
                    next_idle_heartbeat = 0
                    next_mainline_check = 0
            if once:return


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--once',action='store_true')
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(levelname)s %(message)s')
    logging.getLogger('httpx').setLevel(logging.WARNING)
    logging.getLogger('httpcore').setLevel(logging.WARNING)
    run(parser.parse_args().once)
