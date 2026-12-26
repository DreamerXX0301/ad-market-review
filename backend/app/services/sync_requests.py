"""Shared manual/explicitly enabled scheduled sync creation; never runs collection."""
from fastapi import HTTPException
from app.services import task_service,source_service
from app.adapters.public_fund_budget import FUND_REQUEST_BUDGET_VERSION


def create_sync_request(payload: dict):
    if set(payload) - {'mode', 'window', 'request_key', 'interaction'}:
        raise HTTPException(422, '同步只接受模式、窗口和请求标识，不能指定来源或授权付费采集')
    mode=payload.get('mode')
    if 'interaction' in payload:
        from app.hosted import hosted_site
        if mode != 'increment' or payload['interaction'] != 'background-v1' or hosted_site():
            raise HTTPException(422, '后台浏览只适用于本机盘后更新')
    if mode not in ('initialise','increment'):raise HTTPException(422,'请选择首次初始化或盘后增量')
    from app.core import connect
    from app.services.sync_progress import lock_record,require_unlocked,LOCK_VERSION
    with connect() as connection:
        locked=lock_record(connection)
        if locked:
            if mode=='increment' and payload.get('request_key')==locked['request_key']:
                return task_service.task_view(locked['root_task_id'])
            require_unlocked(connection)
    if mode=='increment':
        from app.services.sync_clock import require_new_increment
        try:require_new_increment()
        except ValueError as error:raise HTTPException(409,str(error)) from error
    try:
        adapter=source_service.client()
    except source_service.ProviderError as error:
        raise HTTPException(422, str(error)) from None
    if adapter.source_id!='fuyao':raise HTTPException(422,'当前全市场同步已适配扶摇；TickFlow可用于指数和个股核验，请切换扶摇后初始化')
    if not adapter.key:raise HTTPException(422,'请先在数据源配置扶摇免费Key并验证连接')
    from app.services.history_window import resolve_initial_window
    window=resolve_initial_window(payload,for_new_task=True)['window'] if mode=='initialise' else None
    from app.services.retention_policy import VERSION as retention_version
    from app.adapters.providers import new_sector_tail_policy
    from app.services.supplement_policy import FUND_FLOW_RETIRED
    parameters={'source_id':adapter.source_id,'line_alert_check_version':'explicit-local-line-alert-v1','listing_status_check_version':'listing-evidence-v1','fund_request_budget_version':FUND_REQUEST_BUDGET_VERSION,'retention_policy_version':retention_version,**({'window':window,'data_chain_version':'sector-charts-v1'} if window else {'data_chain_version':'sector-charts-increment-v1','increment_session_version':LOCK_VERSION,'sector_tail_request_policy_version':new_sector_tail_policy()})}
    from app.services.limit_pool_scope import VERSION as pool_history_version
    parameters.update(fund_flow_policy=FUND_FLOW_RETIRED,pool_history_version=pool_history_version)
    if mode == 'initialise':
        from app.adapters.providers import initial_batch_policy
        parameters.update(initial_batch_policy())
    parameters['automatic_price_alert_check_version'] = 'automatic-price-alert-v1'
    from app.adapters.dragon_tiger import VERSION as dragon_tiger_version
    parameters.update(dragon_tiger_policy=dragon_tiger_version,dragon_tiger_backfill=mode=='initialise')
    if mode=='increment':
        from .automatic_tasks import fixed_close_submission, split_submission
        from .close_plan import PLAN
        if payload.get('interaction') == 'background-v1' or split_submission():
            parameters['interaction'] = 'background-v1'
        if split_submission():
            parameters['close_plan'] = PLAN
            parameters.pop('dragon_tiger_policy')
            parameters.pop('dragon_tiger_backfill')
        elif fixed_close_submission():
            from .abnormal_review.after_close import MARKER as review_marker, VERSION as review_version
            parameters[review_marker] = review_version
        from app.services import increment_source_recovery
        from app.services import stock_prepare
        chart_grant = stock_prepare.freeze()
        if chart_grant:
            parameters[stock_prepare.MARKER] = chart_grant
        parameters[increment_source_recovery.MARKER] = increment_source_recovery.VERSION
        from app.services.sync_workspace_followup import MARKER, VERSION as workspace_followup_version
        parameters[MARKER]=workspace_followup_version
        from app.services.workspace_automation import (
            SECTOR_AUTOMATION_MARKER, SECTOR_AUTOMATION_PLAN, SECTOR_AUTOMATION_VERSION, freeze_sector_settings,
        )
        parameters[SECTOR_AUTOMATION_MARKER] = SECTOR_AUTOMATION_VERSION
        parameters[SECTOR_AUTOMATION_PLAN] = freeze_sector_settings()
        from app.services.sync_clock import safe_completion_date
        parameters['sync_completion_date']=safe_completion_date()
        from app.services.sync_service import INDEX_TAIL_PLAN
        parameters['index_tail_policy'] = INDEX_TAIL_PLAN
        from app.adapters.providers import INDEX_TAIL_BATCH_VERSION, index_tail_batch_enabled
        if index_tail_batch_enabled():
            parameters['index_tail_batch'] = INDEX_TAIL_BATCH_VERSION
        from app.services.fuyao_review.after_close import freeze as freeze_anomaly
        parameters.update(freeze_anomaly())
        from app.services.line_alert_retention import VERSION as line_retention_version
        parameters['line_alert_retention_version']=line_retention_version
        from app.services.noon_retention import VERSION as noon_retention_version
        from app.services.auction_retention import DISCOVERY_POLICY, VERSION as auction_retention_version
        parameters['noon_retention_policy']=noon_retention_version
        parameters['auction_retention_policy']=auction_retention_version
        parameters['auction_discovery_retention_policy']=DISCOVERY_POLICY
        parameters['noon_close_policy']='noon-close-v1'
    return task_service.create_task(mode,parameters,request_key=payload.get('request_key'))
