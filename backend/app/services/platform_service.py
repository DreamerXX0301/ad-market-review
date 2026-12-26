"""Small read models for application bootstrap and published data coverage."""
import json
import os
from fastapi import HTTPException
from app.core import APP_NAME,APP_VERSION, business_date, connect, get_market, now_ms, published_dir

MODULES = {
    'calendar': ('交易日历','实际完成的市场交易日'),
    'security_identity': ('证券名录','最新名称与上市日期；历史退市身份尚未完整'),
    'daily_raw': ('个股日K','真实未复权OHLCV；重复键与价格范围校验'),
    'corporate_actions': ('公司行动','现金与送转事件；不冒充已完成复权验收'),
    'analysis_bars': ('分析行情','基于固定原始快照按需聚合日、周、月K'),
    'indicators': ('技术指标','统一MA、MACD、KDJ、量能计算；预热不足为空'),
    'topics': ('题材成员','采集时点的真实成员，支持人工研究覆盖'),
    'market_review': ('盘面事件','已留存涨跌停、炸板、梯队与监控标签'),
}


def summary(market=None, *, include_storage=True, status=None):
    from .published_storage import published_storage
    if status is None:
        status=(market or get_market()).status()
    accounting=published_storage(published_dir(),status.get('snapshot_id')) if include_storage else None
    return {'stock_count':status.get('symbols',0),'row_count':status.get('rows',0),'first_date':status.get('data_begin'),'last_date':status.get('data_end'),'storage_bytes':accounting['logical_bytes'] if accounting is not None else None,'storage_accounting':accounting,'storage_layout':status.get('storage_layout','legacy-single-file'),'retention':status.get('active_window'),'last_storage_write':status.get('storage_write')}


def bootstrap(*, scope='full', include_source_config=True):
    if scope not in ('full', 'navigation'):
        raise ValueError('启动信息范围不受支持')
    from .source_service import list_sources
    market=get_market(); status=market.status()
    quotes=(market.index_quotes() if hasattr(market,'index_quotes') else market.indices()) if status.get('ready') else []
    sources = list_sources(include_supplement=False)['items'] if include_source_config else []
    day = business_date()
    locator = {}
    if day and scope == 'navigation':
        from .market_desk import _close_id
        locator = {'review_snapshot_id': _close_id(day)}
    return {**locator, 'app_name':APP_NAME,'version':APP_VERSION,'instance_label':os.environ.get('SHIXU_INSTANCE_LABEL','')[:120],'data_date':day,'market_snapshot_id':status.get('snapshot_id'),'market_dates':market.calendar(),'data_summary':summary(market, include_storage=scope == 'full'),'indices':quotes,'sources':sources}


def storage_status(expected_snapshot=None):
    status = get_market().status()
    snapshot = status.get('snapshot_id')
    if expected_snapshot is not None and expected_snapshot != snapshot:
        raise HTTPException(409, '数据代际已变化，请刷新工作台后再核算发布文件')
    view = summary(status=status)
    if get_market().status().get('snapshot_id') != snapshot:
        raise HTTPException(409, '核算期间数据代际已变化，请刷新后重试')
    return {'market_snapshot_id': snapshot, 'observed_at_ms': now_ms(), 'summary': view}


def _last_increment_scope(status):
    coverage = status.get('coverage', {})
    appended = coverage.get('increment_new_trade_dates')
    target_dates = coverage.get('event_supplement_target_dates')
    unverified = coverage.get('intermediate_event_gap_dates')
    if not all(isinstance(items, list) for items in (appended, target_dates, unverified)):
        return None
    from .local_coverage_check import valid_date
    if not all(valid_date(day) for items in (appended, target_dates, unverified) for day in items):
        return None
    return {'appended_count': len(appended), 'first_appended': appended[0] if appended else None,
            'last_appended': appended[-1] if appended else None, 'automatic_event_targets': target_dates,
            'event_dates_not_checked_count': len(unverified), 'event_dates_not_checked': unverified[:30]}


def _sync_configuration(items):
    current = next((s for s in items if s['active']), None)
    ready = bool(current and current['sync_supported'] and current['configured'] and current['enabled'])
    return {'ready': ready, 'source_id': current['source_id'] if current else None,
            'name': current['name'] if current else None, 'tier': current['tier'] if current else None,
            'requires_key': current['requires_key'] if current else False,
            'configured': current['configured'] if current else False,
            'reason': None if ready else '请先选择扶摇免费来源，配置Key并启用，再手动同步'}


def data_status(*, view='full', include_source_config=True):
    from .sector_chart_batch_jobs import batch_status
    from .task_service import initialization_state, task_view
    from .sync_clock import sync_window
    from .sync_completion import read_view as sync_completion_view
    from .history_window import initialization_window_status
    compact = view == 'workbench'
    market=get_market(); status=market.status();datasets=[]
    from .data_coverage import dataset_progress, snapshot_quality_view
    reference=market.reference() if callable(getattr(market,'reference',None)) else {}
    # A head switch during the read must not combine different generations.
    if reference and market.status().get('snapshot_id')!=status.get('snapshot_id'):reference={}
    with connect() as c:
        initialization=initialization_state(c)
        rows=c.execute("SELECT s.*,v.observed_rows,v.unexplained_missing,v.expected_rows FROM published_head h JOIN dataset_snapshot s ON h.snapshot_id=s.snapshot_id LEFT JOIN snapshot_coverage v ON v.snapshot_id=s.snapshot_id AND v.feature=s.module ORDER BY s.module").fetchall()
        latest=c.execute("SELECT job_id FROM job WHERE kind IN ('initialise','increment','topic_init','topic_refresh','source_check') ORDER BY created_at_ms DESC,rowid DESC LIMIT 1").fetchone()
    raw=next((json.loads(r['lineage_json']).get('coverage',{}) for r in rows if r['module']=='daily_raw'),{})
    from .local_coverage_check import read_view
    audit=read_view(market)
    local_report=audit.get('report') if audit.get('snapshot_id')==status.get('snapshot_id') else None
    for r in rows:
        if r['module'] not in MODULES: continue
        name,description=MODULES[r['module']]
        coverage=json.loads(r['lineage_json']).get('coverage',{});identity_unknown=coverage.get('identity_unknown_count',0)
        reason=(f"{identity_unknown}只证券上市日期未知，总缺口待核验；已确认缺口至少{r['unexplained_missing']}条" if identity_unknown and r['module']=='daily_raw' else f"{identity_unknown}只已收录证券的上市日期未知，历史身份完整度待核验" if identity_unknown and r['module']=='security_identity' else f"{r['unexplained_missing']}条预期记录待解释" if r['unexplained_missing'] else None)
        progress=dataset_progress(dict(r),reference,status.get('snapshot_id'),raw,local_report)
        datasets.append({'module':r['module'],'name':name,'description':description,'snapshot_id':r['snapshot_id'],'status':r['quality'],'row_count':r['observed_rows'],'first_date':r['data_begin'],'last_date':r['data_end'],'missing':None if identity_unknown else r['unexplained_missing'],'missing_confirmed_lower_bound':r['unexplained_missing'],'expected_rows':r['expected_rows'],'reason':reason,'coverage_progress':progress,**snapshot_quality_view(dict(r),progress)})
    from .source_service import list_sources, supplement_status
    if include_source_config:
        sources = list_sources()
        supplement = sources['public_supplement']
        configuration = _sync_configuration(sources['items'])
    else:
        supplement = supplement_status()
        configuration = {'ready': False, 'reason': '公开站点不提供手动同步'}
    window=initialization_window_status(market.reference() if status.get('ready') else None)
    from .automatic_tasks import enabled as automatic_enabled
    latest_task = (task_view(latest[0], view='workbench', log_limit=0) if compact
                   else task_view(latest[0])) if latest else None
    sector = batch_status(market, compact=True) if compact else batch_status(market)
    return {'business_date':business_date(),'market_snapshot_id':status.get('snapshot_id'),'initialization':initialization,'initialization_window':window,'sync_window':sync_window(),'sync_operations':sync_completion_view(status.get('snapshot_id'),status.get('data_end')),'last_increment_scope':_last_increment_scope(status),'summary':summary(status=status, include_storage=not compact),'datasets':datasets,'coverage_check':audit,'latest_task':latest_task,'public_supplement':supplement,'sector_charts':sector,'warnings':status.get('warnings',[]),'automatic_schedule':automatic_enabled(),'sync_configuration':configuration}
