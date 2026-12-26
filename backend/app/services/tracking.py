"""tracking application workflows; persistence and side effects live here."""
from __future__ import annotations
import hashlib,json,sqlite3
from contextlib import nullcontext
from datetime import date
from decimal import Decimal,ROUND_HALF_UP
from functools import partial
from fastapi import HTTPException
from app.analytics import zone_watch
from app.analytics.support_resistance import _day as valid_quote_date
from app.core import connect,get_market,now_ms,new_id
from app.infrastructure.database import round_connections
from app.domain.conditions import validate,evaluate,metrics_for,names,specs,topic_dependencies,finite,past_limit_up_metrics
from app.services.strategy_limits import LIMIT_FIELDS, DAILY_LIMIT_FIELDS, COUNT_FIELD, LimitConditionEvidence, quote_index
from app.services.workspace_common import *
from app.services.topics import topic_map,complete_topic_ids
from app.domain.tracking import trading_age,condition_decisions,terminal_status,review_evidence
from app.domain import tracking_level_prune as level_prune
from app.services.strategies import policy_view, strategy_view, save_policy, policy_normalized, apply_tracking_policy
from app.services.entry_high import FIELD as ENTRY_HIGH_FIELD, load_entry_highs, entry_high_for, condition_metrics as entry_high_metrics, load_action_evidence
from app.services.entry_high import LOW_FIELD as ENTRY_LOW_FIELD, load_entry_lows, entry_low_for, low_condition_metrics as entry_low_metrics
from app.domain.history_events import HistoryContext, nodes as history_nodes, retain_start as history_retain_start
from app.services.tracking_quotes import tracking_quotes
from app.services.strategy_periods import add_period_metrics
from app.services.selection_candidate_storage import candidate_evidence
from app.services import stock_daily_once

TRACKING_BROWSE_VERSION = 'tracking-browse-v1'
LEVEL_EVENT_TYPES = {'level_prune_started', 'level_watch_started', 'level_recovered', 'resistance_watch_started',
                     'resistance_recovered', 'resistance_watch_to_level_watch'}
RESULT_REUSE_CONTRACT = 'stock-tracking-result-reuse-v1'
CURRENT_TOPICS_SCOPE = '当前业务日有效的本地来源成员与人工修改；不是历史归属，未完整分类的缺席不能判为不属于。'
_ROUND_COLUMNS = ('round_id', 'strategy_id', 'entry_strategy_version', 'origin_run_id', 'instrument_id',
                  'entry_business_date', 'entry_price_e8', 'entry_snapshot_id', 'entry_policy_version',
                  'current_policy_version', 'status', 'end_business_date', 'end_reason', 'created_at_ms',
                  'level_prune_state_json')


def _entry_basis_columns(keys):
    return 'json_object(' + ','.join(f"'{key}',json_extract(r.entry_basis_json,'$.{key}')" for key in keys) + ') AS entry_basis_json'


_BROWSE_ENTRY_COLUMNS = _entry_basis_columns(('price_basis', 'signal_price_basis', 'entry_high', 'entry_low'))
_BROWSE_EVENT_ENTRY_COLUMNS = _entry_basis_columns(('price_basis', 'signal_price_basis'))


def _counts(connection, strategy_id, *, alerts=False):
    # Keep the global browse counts on the round ID, active-round and
    # event indexes. The schema binds every alert to one round and strategy.
    # One statement gives active and total the same SQLite read snapshot.
    if not strategy_id:
        fields = """(SELECT count(*) FROM tracking_round),
                    (SELECT count(*) FROM tracking_round WHERE status='tracking')"""
        if alerts:
            fields += ", (SELECT count(*) FROM tracking_event WHERE event_type='alert')"
        counts = connection.execute('SELECT ' + fields).fetchone()
        result = {'active': counts[1], 'history': counts[0] - counts[1]}
        if alerts:
            result['alerts'] = counts[2]
        return result
    grouped = rows(connection, 'SELECT status,count(*) AS count FROM tracking_round WHERE strategy_id=? GROUP BY status', [strategy_id])
    result = {'active': sum(row['count'] for row in grouped if row['status']=='tracking'),
              'history': sum(row['count'] for row in grouped if row['status']!='tracking')}
    if alerts:
        result['alerts'] = connection.execute("""SELECT count(*) FROM tracking_event e
          JOIN tracking_round r USING(round_id) JOIN strategy s USING(strategy_id)
          WHERE e.event_type='alert' AND r.strategy_id=?""", [strategy_id]).fetchone()[0]
    return result


def _browse_topics(day, memberships, items):
    catalog = {}
    memberships_by_instrument = {}
    for symbol in dict.fromkeys(row['instrument_id'] for row in items):
        topics = memberships.get(symbol, [])
        memberships_by_instrument[symbol] = [item['topic_id'] for item in topics]
        catalog.update((item['topic_id'], item['name']) for item in topics)
    return {'view': 'browse', 'projection_version': TRACKING_BROWSE_VERSION,
            'current_topics_observed_date': day, 'current_topic_catalog': catalog,
            'current_topic_ids_by_instrument': memberships_by_instrument}


def _signal_price_basis(round_, basis=None):
    """A round keeps its entry version's signal basis, independently of policies."""
    basis=obj(round_.get('entry_basis_json'), {}) if basis is None else basis
    return 'forward' if basis.get('signal_price_basis') == 'forward' else 'none'


def _comparison_metrics(round_, day, price, price_context, generation):
    """Freeze a same-day price comparison; this is not a dividend cash account."""
    from app.domain.strategy_prices import project_reference_price
    reference, proof = project_reference_price(money(round_['entry_price_e8']), round_['entry_business_date'], price_context)
    quotes=[row for row in price_context.get('raw_rows',[]) if row.get('date')==day]
    traded=len(quotes)==1 and finite(quotes[0].get('volume')) is not None and quotes[0]['volume']>0
    valid = traded and reference is not None and price is not None and reference > 0 and price > 0
    return {'tracking_reference_price': reference,
            'tracking_reference_price_basis': 'forward_event_affine',
            'tracking_comparison_anchor': day,
            'tracking_comparison_market_snapshot_id': generation,
            'tracking_reference_evidence': proof,
            'tracking_change_pct': (price/reference-1)*100 if valid else None,
            'close_below_entry': price < reference if valid else None,
            'tracking_comparison_scope': '同观察日前复权价格变化；不含分红到账、送转股数或配股权益记账'}


def _reused_tracking_run(connection, selected, strategy, prepared_inputs):
    """Materialize a current-version receipt without claiming a new evaluation.

    The caller owns the same short transaction as the tracking insert. Sharing
    the original computation job is deliberate; job lookups exclude receipts.
    Completed source rows, all candidate bytes and input lineage stay intact.
    """
    source = selected
    previous = obj(selected['universe_definition_json'], {}).get('result_reuse')
    if previous:
        if previous.get('contract') != RESULT_REUSE_CONTRACT:
            fail('保存结果的复用来源无效，请重新运行策略。', 409)
        source = one(connection, 'SELECT * FROM selection_run WHERE run_id=?',
                     (previous.get('source_run_id'),), '保存结果的原始运行不存在')
        if obj(source['universe_definition_json'], {}).get('result_reuse'):
            fail('保存结果的原始来源无效，请重新运行策略。', 409)
    if not stock_daily_once.selected_result_is_current(
            connection, strategy, source, prepared_inputs=prepared_inputs):
        fail('所选结果的规则、行情或补充数据已变化，请重新运行后加入跟踪。', 409)
    marker = {'contract': RESULT_REUSE_CONTRACT, 'source_run_id': source['run_id'],
              'source_strategy_version': source['strategy_version'],
              'target_strategy_version': strategy['version'],
              'input_fingerprint': source['input_sha256']}
    rid = 'run_reuse_' + digest([RESULT_REUSE_CONTRACT, source['run_id'], strategy['version']])
    universe = obj(source['universe_definition_json'], {}) | {'result_reuse': marker}
    saved = {key: source[key] for key in ('job_id', 'strategy_id', 'business_date',
             'primary_snapshot_id', 'input_snapshots_json', 'input_sha256')}
    saved.update(run_id=rid, strategy_version=strategy['version'],
                 universe_definition_json=js(universe))
    existing = connection.execute('SELECT * FROM selection_run WHERE run_id=?', (rid,)).fetchone()
    if existing:
        if existing['status'] != 'completed' or any(existing[key] != value for key, value in saved.items()):
            fail('保存结果的复用回执不一致，请刷新后重试。', 409)
        return dict(existing)
    insert(connection, 'selection_run', saved | {'status': 'running', 'created_at_ms': now_ms()})
    # Schema 47's packed frame contains the exact original JSON text. Do not
    # decode/repack it or omit unmatched/unknown rows from this full receipt.
    connection.execute('''INSERT INTO selection_candidate
        (run_id,instrument_id,decision,close_price_e8,checks_json,metrics_json,topic_snapshot_json,packed_evidence)
        SELECT ?,instrument_id,decision,close_price_e8,checks_json,metrics_json,topic_snapshot_json,packed_evidence
        FROM selection_candidate WHERE run_id=?''', (rid, source['run_id']))
    connection.execute("UPDATE selection_run SET status='completed',completed_at_ms=? WHERE run_id=?",
                       (now_ms(), rid))
    for snapshot in set(obj(source['input_snapshots_json'], {}).values()):
        pin(connection, snapshot, 'selection', rid)
    return one(connection, 'SELECT * FROM selection_run WHERE run_id=?', (rid,))


def add_tracking(payload, *, automatic=False, transaction_guard=None, on_commit=None):
    rid=payload.get('run_id');ids=payload.get('instrument_ids',[])
    if not isinstance(ids,list) or not ids or len(ids)>500:fail('请选择1至500只已命中股票')
    # Resolve exact original daily highs before acquiring the write transaction.
    # The second phase rechecks the business date/run/version before insertion.
    with connect() as c:
        prepared_run=one(c,'SELECT * FROM selection_run WHERE run_id=?',(rid,),'策略运行不存在')
        prepared_snapshot=one(c,'SELECT * FROM dataset_snapshot WHERE snapshot_id=?',(prepared_run['primary_snapshot_id'],))
        prepared=[]
        for ident in dict.fromkeys(str(value).upper() for value in ids):
            candidate=c.execute('SELECT close_price_e8,decision FROM selection_candidate WHERE run_id=? AND instrument_id=?',(rid,ident)).fetchone()
            if candidate and candidate['decision']=='matched' and candidate['close_price_e8']:
                prepared.append({'entry_snapshot_id':prepared_run['primary_snapshot_id'],'instrument_id':ident,'entry_business_date':prepared_run['business_date'],'entry_price_e8':candidate['close_price_e8'],'entry_basis_json':js({'price_basis':prepared_snapshot['price_basis']})})
    entry_highs=load_entry_highs(prepared)
    entry_lows=load_entry_lows(prepared)
    prepared_inputs=stock_daily_once.prepare_inputs([prepared_run['strategy_id']]) if not automatic else None
    added=[];skipped=[]
    with connect() as c:
        c.execute("BEGIN IMMEDIATE")
        if transaction_guard: transaction_guard(c)
        day=current(c);run=one(c,'SELECT * FROM selection_run WHERE run_id=?',(rid,),'策略运行不存在')
        from .workspace_deletion import require_strategy_present
        require_strategy_present(c,run['strategy_id'])
        if run['business_date']!=day:fail('只能从当前业务日的运行结果入池，请重新运行策略。',409)
        strategy=strategy_view(c,run['strategy_id'])
        needs_receipt=strategy['version']!=run['strategy_version']
        cross_version=needs_receipt
        if needs_receipt and (automatic or not stock_daily_once.selected_result_is_current(
                c,strategy,run,prepared_inputs=prepared_inputs)):
            fail('策略或所选结果的输入已修改，请重新运行后加入跟踪。',409)
        snapshot=one(c,'SELECT * FROM dataset_snapshot WHERE snapshot_id=?',(run['primary_snapshot_id'],))
        for ident in dict.fromkeys(str(x).upper() for x in ids):
            found=c.execute('SELECT * FROM selection_candidate WHERE run_id=? AND instrument_id=?',(rid,ident)).fetchone()
            if not found or found['decision']!='matched' or not found['close_price_e8']:
                skipped.append({'instrument_id':ident,'reason':'未命中或没有可用入池价','reason_code':'invalid_candidate'});continue
            if c.execute("SELECT 1 FROM tracking_round WHERE strategy_id=? AND instrument_id=? AND status='tracking'",(run['strategy_id'],ident)).fetchone():
                skipped.append({'instrument_id':ident,'reason':'此策略已在跟踪，不重复入池','reason_code':'already_tracking'});continue
            if c.execute('SELECT 1 FROM tracking_ignore WHERE strategy_id=? AND instrument_id=? AND active=1',(run['strategy_id'],ident)).fetchone():
                skipped.append({'instrument_id':ident,'reason':'已手动忽略，再次入池前先解除忽略','reason_code':'ignored'});continue
            if automatic and c.execute('SELECT 1 FROM tracking_round WHERE origin_run_id=? AND instrument_id=?',(rid,ident)).fetchone():
                skipped.append({'instrument_id':ident,'reason':'本次运行已生成过跟踪轮次，保留原结束状态','reason_code':'already_recorded'});continue
            if needs_receipt:
                run=_reused_tracking_run(c,run,strategy,prepared_inputs)
                rid=run['run_id'];needs_receipt=False
            checks, metrics, topics = candidate_evidence(found)
            tid=new_id('tracking');basis={'comparison_basis_id':snapshot['snapshot_id']+':'+snapshot['price_basis']+':'+str(snapshot['adjustment_anchor']),'price_basis':snapshot['price_basis'],'adjustment_anchor':snapshot['adjustment_anchor'],'algorithm_version':snapshot['algorithm_version'],'entry_snapshot_id':snapshot['snapshot_id'],'source_lineage':obj(snapshot['lineage_json'],{}),'entry_topics':topics,'entry_checks':checks,'entry_complete_topic_ids':metrics.get('_complete_topic_ids',[]),'entry_price_date':day,'signal_date':metrics.get('signal_date',day),'signal_price':metrics.get('signal_close',money(found['close_price_e8'])),'signal_period':metrics.get('indicator_period','D')}
            basis['signal_price_basis']=strategy.get('price_basis','none')
            if basis['signal_price_basis']=='forward':
                from app.domain.strategy_prices import VERSION as price_version
                basis['signal_price_contract']=price_version
            basis['entry_high']=entry_high_for({'entry_snapshot_id':snapshot['snapshot_id'],'instrument_id':ident,'entry_business_date':day,'entry_price_e8':found['close_price_e8']},entry_highs)
            basis['entry_low']=entry_low_for({'entry_snapshot_id':snapshot['snapshot_id'],'instrument_id':ident,'entry_business_date':day,'entry_price_e8':found['close_price_e8']},entry_lows)
            insert(c,'tracking_round',dict(round_id=tid,strategy_id=run['strategy_id'],entry_strategy_version=run['strategy_version'],origin_run_id=rid,instrument_id=ident,entry_business_date=day,entry_price_e8=found['close_price_e8'],entry_snapshot_id=snapshot['snapshot_id'],entry_policy_version=strategy['current_policy_version'],current_policy_version=strategy['current_policy_version'],entry_basis_json=js(basis),level_prune_state_json='{}',created_at_ms=now_ms()))
            insert(c,'tracking_event',dict(event_id=new_id('event'),event_key=tid+':'+day+':entry',round_id=tid,event_type='entry',business_date=day,data_snapshot_id=snapshot['snapshot_id'],data_state='ready',outcome='not_applicable',trading_age=0,evidence_json=js({'entry_price_e8':found['close_price_e8'],'policy_version':strategy['current_policy_version'],'basis':basis}),recorded_at_ms=now_ms()))
            for snapid in set(obj(run['input_snapshots_json'],{}).values()):pin(c,snapid,'tracking',tid)
            added.append({'round_id':tid,'instrument_id':ident,'status':'tracking','entry_business_date':day,'entry_price':money(found['close_price_e8'])})
        if needs_receipt:
            original=obj(run['universe_definition_json'],{}).get('result_reuse') or {}
            receipt_id='run_reuse_'+digest([RESULT_REUSE_CONTRACT,original.get('source_run_id',rid),strategy['version']])
            if c.execute('SELECT 1 FROM selection_run WHERE run_id=?',(receipt_id,)).fetchone():
                run=_reused_tracking_run(c,run,strategy,prepared_inputs);rid=run['run_id']
        if cross_version and not stock_daily_once.selected_result_is_current(
                c,strategy,run,prepared_inputs=prepared_inputs):
            fail('所选结果的补充输入在入池期间已变化，本次未保存混合来源跟踪；请重新运行策略。',409)
        reuse=obj(run['universe_definition_json'],{}).get('result_reuse')
        result={'items':added,'added_count':len(added),'skipped':skipped,
                'tracking_run_id':rid,'source_run_id':reuse['source_run_id'] if reuse else rid,
                'result_reused':bool(reuse)}
        if on_commit: on_commit(c,result)
    return result

def _policy_at(c,r,day):
    application=c.execute('SELECT policy_version FROM tracking_policy_application WHERE round_id=? AND effective_business_date<=? ORDER BY effective_business_date DESC,recorded_at_ms DESC,rowid DESC LIMIT 1',(r['round_id'],day)).fetchone()
    version=application[0] if application else r['entry_policy_version']
    return policy_view(one(c,'SELECT * FROM tracking_policy_version WHERE strategy_id=? AND policy_version=?',(r['strategy_id'],version)))


def _browse_inputs(connection, selected, day, *, with_events=False):
    """Fresh request-local policy/event projection, never a page cache.

    Lists seek the last event, last review and valuation-day review per
    round, plus every alert on the observation day. Details still read all
    events for the selected round. Neither path caches evidence across reads.
    """
    result={row['round_id']:{'latest':None,'latest_review':None,'saved_review':None,'alerts':[],
                             'events':[] if with_events else None} for row in selected}
    policies={};payloads={}
    for offset in range(0,len(selected),128):
        batch=selected[offset:offset+128]
        args=[value for row in batch for value in (row['round_id'],row['strategy_id'],
              row['end_business_date'] if row['status']!='tracking' else day,row['entry_policy_version'])]
        wanted=','.join('(?,?,?,?)' for _ in batch)
        sql=f'''WITH wanted(round_id,strategy_id,valuation_date,entry_policy_version) AS (VALUES {wanted}),
          ranked AS (SELECT a.round_id,a.policy_version,
            row_number() OVER(PARTITION BY a.round_id ORDER BY a.effective_business_date DESC,a.recorded_at_ms DESC,a.rowid DESC) AS ordinal
            FROM tracking_policy_application a JOIN wanted w ON w.round_id=a.round_id
            WHERE a.effective_business_date<=w.valuation_date)
          SELECT w.round_id AS _browse_round,p.* FROM wanted w
          LEFT JOIN ranked a ON a.round_id=w.round_id AND a.ordinal=1
          JOIN tracking_policy_version p ON p.strategy_id=w.strategy_id
            AND p.policy_version=coalesce(a.policy_version,w.entry_policy_version)'''
        for raw in rows(connection,sql,args):
            rid=raw.pop('_browse_round');key=(raw['strategy_id'],raw['policy_version'])
            if key not in policies:policies[key]=policy_view(raw)
            result[rid]['policy']=policies[key]
        required_ids={row['round_id'] for row in batch}
        if any('policy' not in result[rid] for rid in required_ids):fail('记录不存在',404)
    if not result:
        return result
    valuations = {r['round_id']: r['end_business_date'] if r['status'] != 'tracking' else day
                  for r in selected}
    # Bind all round IDs through one JSON parameter, independently of policy chunks.
    if with_events:
        events = connection.execute('''SELECT * FROM tracking_event
            WHERE round_id IN (SELECT key FROM json_each(?))
            ORDER BY business_date,recorded_at_ms,rowid''', (js(valuations),))
    else:
        # Seek by round and date. The same index covers the review predicate.
        # The outer IN removes duplicate hits and ignores missing (NULL) probes
        # before reading JSON. Restore detail order, including same-ms ties.
        events = connection.execute('''WITH wanted(round_id,valuation_date) AS MATERIALIZED
              (SELECT key,value FROM json_each(?)),
          selected(event_rowid) AS (
            SELECT (SELECT e.rowid FROM tracking_event e WHERE e.round_id=w.round_id
                    ORDER BY e.business_date DESC,e.recorded_at_ms DESC,e.rowid DESC LIMIT 1) FROM wanted w
            UNION ALL
            SELECT (SELECT e.rowid FROM tracking_event e WHERE e.round_id=w.round_id AND e.event_type='review'
                    ORDER BY e.business_date DESC,e.recorded_at_ms DESC,e.rowid DESC LIMIT 1) FROM wanted w
            UNION ALL
            SELECT (SELECT e.rowid FROM tracking_event e WHERE e.round_id=w.round_id AND e.event_type='review'
                      AND e.business_date=w.valuation_date
                    ORDER BY e.recorded_at_ms DESC,e.rowid DESC LIMIT 1) FROM wanted w
            UNION ALL
            SELECT e.rowid FROM tracking_event e WHERE e.event_type='alert' AND e.business_date=?
              AND e.round_id IN (SELECT round_id FROM wanted))
          SELECT e.* FROM tracking_event e WHERE e.rowid IN (SELECT event_rowid FROM selected)
          ORDER BY e.business_date,e.recorded_at_ms,e.rowid''', (js(valuations), day))
    for raw in events:
        event = dict(raw)
        item = result[event['round_id']]
        item['latest'] = event
        if with_events:
            item['events'].append(event)
        if event['event_type'] == 'review':
            item['latest_review'] = event
            if event['business_date'] == valuations[event['round_id']]:
                item['saved_review'] = event
        if event['event_type'] == 'alert' and event['business_date'] == day:
            item['alerts'].append(event)
    for item in result.values():
        # Tied alerts keep ascending rowid while recorded_at is descending.
        item['alerts'].sort(key=lambda event: event['recorded_at_ms'], reverse=True)
        item['payloads'] = payloads
    return result


def _browse_payload(event, memo=None):
    if memo is None:return obj(event['evidence_json'],{})
    key=event['event_id']
    if key not in memo:memo[key]=obj(event['evidence_json'],{})
    return memo[key]

def _age(calendar,entry,day):
    return trading_age(calendar,entry,day)

def _entry_comparison(r,day,price,market=None,price_context=None,entry_basis=None,*,action_days=None):
    basis=obj(r['entry_basis_json'],{}) if entry_basis is None else entry_basis
    if price is None:return None,'unknown','缺少当日收盘价'
    if basis.get('price_basis')!='none':return None,'unknown','当前实现没有经过验收的跨复权锚转换'
    if _signal_price_basis(r,basis)=='forward':
        if day==r['entry_business_date']:return price,'verified',None
        if price_context is None:return None,'unknown','本轮使用本地前复权价格比较，需手动核对当前观察日；未借用其它日期的调整基准'
        quotes=[row for row in price_context.get('raw_rows',[]) if row.get('date')==day]
        if len(quotes)!=1 or finite(quotes[0].get('volume')) is None or quotes[0]['volume']<=0:
            return None,'unknown','观察日没有唯一有效的正成交量报价，前复权入池比较保持待核验'
        from app.domain.strategy_prices import project_reference_price
        reference,proof=project_reference_price(money(r['entry_price_e8']),r['entry_business_date'],price_context)
        if reference is None:return None,'unknown',proof.get('reason') or '本轮入池参考价未通过当前观察日前复权核验'
        # Preserve the legacy normalization interface while its percentage is
        # exactly current-T-price / entry-reference-adjusted-to-T minus one.
        return price*money(r['entry_price_e8'])/reference,'verified',None
    market=market or get_market()
    if day==r['entry_business_date']:return price,'not_required',None
    if action_days is not None:
        actions=any(r['entry_business_date']<=date<=day for date in action_days)
    elif hasattr(market,'corporate_actions_between'):
        actions=market.corporate_actions_between(r['instrument_id'],r['entry_business_date'],day)
    else:
        return None,'unknown','未验证期间公司行动，不能直接跨日比较入池基准'
    if actions is None:return None,'unknown','期间公司行动覆盖未知'
    if actions:return None,'unknown','期间存在公司行动，未经验证的复权转换不触发结束'
    return price,'not_required',None

def _event_view(r, payloads=None, *, summary=False):
    if summary:return {k:v for k,v in r.items() if k!='evidence_json'}
    evidence=obj(r.get('evidence_json'),{}) if payloads is None else _browse_payload(r,payloads)
    return {k:v for k,v in r.items() if k!='evidence_json'}|{'evidence':evidence}

def _round_view(c,r,master,calendar,bars,day,with_events=False,current_memberships=None,entry_high=None,entry_low=None,quote=None,market=None,browse=None,entry_basis=None,market_status=None,summary=False,lightweight=False):
    valuation_date=r['end_business_date'] if r['status']!='tracking' else day
    basis=obj(r['entry_basis_json'],{}) if entry_basis is None else entry_basis
    payloads=browse['payloads'] if browse is not None else {}
    ms=quote if quote is not None else metrics_for(bars,valuation_date,calendar)
    age=browse['trading_age'] if browse is not None and 'trading_age' in browse else _age(calendar,r['entry_business_date'],valuation_date)
    p=browse['policy'] if browse is not None else _policy_at(c,r,valuation_date)
    saved_review=browse['saved_review'] if browse is not None else c.execute("SELECT * FROM tracking_event WHERE round_id=? AND event_type='review' AND business_date=? ORDER BY recorded_at_ms DESC,rowid DESC LIMIT 1",(r['round_id'],valuation_date)).fetchone()
    forward=_signal_price_basis(r,basis)=='forward'
    saved=_browse_payload(saved_review,payloads) if saved_review and (not lightweight or forward or r['status']!='tracking') else None
    if r['status']!='tracking' and saved_review:ms=saved.get('metrics',ms)
    price=ms.get('close')
    normalized,state,reason=_entry_comparison(r,valuation_date,price,market,entry_basis=basis,
        action_days=browse.get('action_days') if browse is not None else None)
    frozen_comparison=None
    if forward and saved_review:
        frozen=obj(saved.get('metrics'),{}) if isinstance(saved.get('metrics'),str) else saved.get('metrics',{})
        status=market_status if market_status is not None else market.status() if market is not None and callable(getattr(market,'status',None)) else {}
        if (isinstance(frozen,dict) and frozen.get('tracking_comparison_anchor')==valuation_date
                # An ended round displays its immutable ending review, including
                # its close. Only an active round compares a freshly read quote
                # and must match the current market generation as well.
                and (r['status']!='tracking' or frozen.get('tracking_comparison_market_snapshot_id')==status.get('snapshot_id'))
                and price is not None and finite(frozen.get('close')) is not None and e8(frozen['close'])==e8(price)
                and frozen.get('tracking_reference_price_basis')=='forward_event_affine'):
            frozen_comparison=frozen
            state=saved.get('comparison_state','unknown');reason=saved.get('comparison_reason')
    latest=browse['latest'] if browse is not None else c.execute('SELECT * FROM tracking_event WHERE round_id=? ORDER BY business_date DESC,recorded_at_ms DESC,rowid DESC LIMIT 1',(r['round_id'],)).fetchone()
    alerts=browse['alerts'] if browse is not None else rows(c,"SELECT * FROM tracking_event WHERE round_id=? AND event_type='alert' AND business_date=? ORDER BY recorded_at_ms DESC,rowid",(r['round_id'],day))
    latest_review=browse['latest_review'] if browse is not None else c.execute("SELECT * FROM tracking_event WHERE round_id=? AND event_type='review' ORDER BY business_date DESC,recorded_at_ms DESC,rowid DESC LIMIT 1",(r['round_id'],)).fetchone()
    review_payload=(_browse_payload(latest_review,payloads) if latest_review
                    and (not lightweight or latest_review['business_date']==valuation_date) else None)
    topics=(review_payload or {}).get('topics') if not lightweight else None
    if topics is None:topics=basis.get('entry_topics',[])
    item={**{k:v for k,v in r.items() if k not in ('entry_basis_json','entry_price_e8','level_prune_state_json','level_prune_silent')},**code_info(r['instrument_id'],master),'valuation_date':valuation_date,'entry_price':money(r['entry_price_e8']),'entry_basis':basis,'latest_price':price,'today_change_pct':ms.get('change_pct'),'tracking_change_pct':(normalized/money(r['entry_price_e8'])-1)*100 if normalized is not None else None,'comparison_state':state,'comparison_reason':reason,'trading_age':age,'remaining_sessions':max(0,p['duration_sessions']-age) if age is not None else None,'policy':p,'topics':topics,'latest_event':_event_view(dict(latest),payloads,summary=summary) if latest else None,'alerts':[_event_view(a,payloads,summary=summary) for a in alerts]}
    if frozen_comparison is not None:
        item.update(tracking_change_pct=frozen_comparison.get('tracking_change_pct'),
                    tracking_reference_price=frozen_comparison.get('tracking_reference_price'),
                    tracking_reference_price_basis='forward_event_affine',
                    tracking_comparison_anchor=valuation_date,
                    tracking_reference_evidence=frozen_comparison.get('tracking_reference_evidence'),
                    tracking_comparison_scope=frozen_comparison.get('tracking_comparison_scope'))
    if entry_high is not None:item.update(entry_high=entry_high.get('raw_high'),entry_high_date=entry_high.get('date'),entry_high_state=entry_high.get('state'),entry_high_reason=entry_high.get('reason'),entry_high_basis=entry_high)
    if entry_low is not None:item.update(entry_low=entry_low.get('raw_low'),entry_low_date=entry_low.get('date'),entry_low_state=entry_low.get('state'),entry_low_reason=entry_low.get('reason'),entry_low_basis=entry_low)
    # Current membership is a browsing filter only; frozen entry/review evidence
    # continues to drive historical decisions and is never overwritten by this map.
    if not lightweight:
        if current_memberships is None:current_memberships=topic_map(c,day)
        item.update(current_topics=current_memberships.get(r['instrument_id'],[]),current_topics_observed_date=day)
    item.update(topics_snapshot=basis.get('entry_topics',[]),topics_snapshot_date=r['entry_business_date'],reviewed_topics_snapshot_date=latest_review['business_date'] if latest_review else r['entry_business_date'])
    reviewed_policy=review_payload.get('policy_version') if latest_review and latest_review['business_date']==valuation_date else None
    item['policy_review_pending']=r['status']=='tracking' and reviewed_policy!=p['policy_version']
    item.update(review_evidence(saved_review or latest_review,valuation_date,item['policy_review_pending']))
    item['duration_reached']=r['status']=='tracking' and age is not None and age>0 and age>=p['duration_sessions']
    level_state=obj(r.get('level_prune_state_json'),{})
    watch=level_state.get('watch') if r['status']=='tracking' else None
    item['tracking_substate']=watch['kind'] if watch else 'normal' if r['status']=='tracking' else None
    if watch:
        zone=watch['zone']
        item['silent_watch']={'trigger_date':watch['trigger_date'],'trigger_close':watch['trigger_close'],
                             'zone':{key:zone[key] for key in ('lower','upper','basis','anchor_date','algorithm')},
                             'remaining_sessions':item['remaining_sessions']}
    else:
        item['silent_watch']=None
    item.update(level_unknown_date=level_state.get('last_unknown_date'),
                level_unknown_reason=level_state.get('last_unknown_reason'),
                ended_in_tracking_substate=level_state.get('ended_in_watch'))
    if summary:
        # Keep full checks for chart navigation and policy for direct editing.
        # Duplicated provenance belongs to the explicit round-detail response.
        item['entry_basis']={key:value for key,value in basis.items() if key not in ('source_lineage','entry_topics','entry_high','entry_low')}
        for key in ('topics','topics_snapshot','entry_high_basis','entry_low_basis'):item.pop(key,None)
    if lightweight:
        proof=item.get('tracking_reference_evidence')
        if isinstance(proof,dict):
            item['tracking_reference_evidence']={key:proof[key] for key in ('state','reason') if key in proof}
    if with_events:item['events']=[_event_view(x,payloads) for x in (browse['events'] if browse is not None else rows(c,'SELECT * FROM tracking_event WHERE round_id=? ORDER BY business_date,recorded_at_ms,rowid',(r['round_id'],)))]
    return item

def list_tracking(strategy_id=None,status='tracking',triggered_only=False,view='full'):
    if view not in ('full','summary','browse'):fail('不支持的跟踪列表视图')
    lightweight=view=='browse'
    projection=','.join('r.'+key for key in _ROUND_COLUMNS)+','+_BROWSE_ENTRY_COLUMNS if lightweight else 'r.*'
    with connect() as c:
        day=current(c);calendar=get_market().calendar();master=identities(day);sql='SELECT '+projection+',s.name strategy_name FROM tracking_round r JOIN strategy s USING(strategy_id) WHERE 1=1';params=[]
        if strategy_id:sql+=' AND r.strategy_id=?';params.append(strategy_id)
        counts=_counts(c,strategy_id,alerts=view!='full')
        if lightweight and status=='history':
            sql+=" AND r.status<>'tracking'"
        elif status and status!='all':
            if status not in ('tracking','expired','condition_ended','manual_removed'):fail('不支持的跟踪状态')
            sql+=' AND r.status=?';params.append(status)
        sql+=' ORDER BY r.created_at_ms DESC';data=rows(c,sql,params);market=get_market();items=[]
        from app.services.hot_browse import browse_scope, require_scope
        hot_scope=browse_scope(c,market,expected_day=day);current_memberships=topic_map(c,day)
    bases={id(row):obj(row['entry_basis_json'],{}) for row in data}
    entry_highs=load_entry_highs(data,bases=bases)
    entry_lows=load_entry_lows(data,bases=bases)
    # The quote and entry comparison only need the action dates. Read them
    # once for this list, never cache them as part of the quote or policy.
    dates_reader=getattr(market,'action_dates_for_instruments',None)
    action_days=dates_reader(r['instrument_id'] for r in data) if lightweight and data and callable(dates_reader) else None
    quotes=tracking_quotes(market,data,calendar,day,action_days=action_days)
    # The final require_scope rejects publication changes during this request.
    status_reader=getattr(market,'status',None)
    market_status=status_reader() if callable(status_reader) else {}
    with connect() as c:
        prepared=_browse_inputs(c,data,day)
        # Re-entry is controlled by the strategy / instrument pair, not by
        # the last round's end reason. Read once, outside any quote cache.
        ignores = set()
        if lightweight and any(r['status'] != 'tracking' for r in data):
            ignores = {(s, i) for s, i in c.execute(
                'SELECT strategy_id, instrument_id FROM tracking_ignore WHERE active=1' +
                (' AND strategy_id=?' if strategy_id else ''), [strategy_id] if strategy_id else [])}
        ages={}
        for r in data:
            valuation_date=r['end_business_date'] if r['status']!='tracking' else day
            window=(r['entry_business_date'],valuation_date)
            if window not in ages:
                ages[window]=_age(calendar,*window)
            projection=prepared[r['round_id']]
            projection['trading_age']=ages[window]
            if action_days is not None:
                projection['action_days']=action_days.get(r['instrument_id'])
            item=_round_view(c,r,master,calendar,[],day,current_memberships=current_memberships,entry_high=entry_high_for(r,entry_highs),entry_low=entry_low_for(r,entry_lows),quote=quotes[(r['instrument_id'],valuation_date)],market=market,browse=prepared[r['round_id']],entry_basis=bases[id(r)],market_status=market_status,summary=view!='full',lightweight=lightweight)
            if lightweight and r['status'] != 'tracking':
                item['reentry_ignored'] = (r['strategy_id'], r['instrument_id']) in ignores
            if not triggered_only or item['alerts']:items.append(item)
    require_scope(hot_scope,market)
    result={'items':items,'total':len(items),'counts':counts,'business_date':day,'hot_filter_scope':hot_scope,'current_topics_scope':CURRENT_TOPICS_SCOPE}
    if lightweight:return result|_browse_topics(day,current_memberships,items)
    return result|({'view':'summary'} if view=='summary' else {})

def get_tracking(tid):
    with connect() as c:
        day=current(c);r=one(c,'SELECT r.*,s.name strategy_name FROM tracking_round r JOIN strategy s USING(strategy_id) WHERE round_id=?',(tid,),'跟踪轮次不存在')
    entry_highs=load_entry_highs([r]);entry_lows=load_entry_lows([r]);market=get_market();master=identities(day);calendar=market.calendar();quotes=tracking_quotes(market,[r],calendar,day)
    valuation_date=r['end_business_date'] if r['status']!='tracking' else day
    with connect() as c:
        prepared=_browse_inputs(c,[r],day,with_events=True)
        result=_round_view(c,r,master,calendar,[],day,True,entry_high=entry_high_for(r,entry_highs),entry_low=entry_low_for(r,entry_lows),quote=quotes[(r['instrument_id'],valuation_date)],market=market,browse=prepared[r['round_id']])
        basis=result['entry_basis']
        checks=basis.get('entry_checks')
        if basis.get('price_basis')=='none' and zone_watch.has_touch_checks(checks):
            origin=c.execute('SELECT checks_json,metrics_json,topic_snapshot_json,packed_evidence FROM selection_candidate WHERE run_id=? AND instrument_id=? AND decision=?',
                             (r['origin_run_id'],r['instrument_id'],'matched')).fetchone()
            if origin:
                origin_checks,metrics,_=candidate_evidence(origin)
                if origin_checks==checks:
                    result['entry_zone_observations']=zone_watch.tracking_notes(
                        r['instrument_id'],checks,metrics,r['entry_business_date'])
        return result


def get_entry_evidence(round_id, as_of=None):
    if as_of is not None:
        try:
            if date.fromisoformat(as_of).isoformat()!=as_of:raise ValueError
        except (TypeError,ValueError):
            fail('观察日期应使用YYYY-MM-DD格式')
    with connect() as connection:
        current_day=current(connection)
        row=one(connection,'''SELECT round_id,instrument_id,entry_business_date,entry_price_e8,
            json_extract(entry_basis_json,'$.price_basis') AS price_basis,
            json_extract(entry_basis_json,'$.entry_checks') AS checks_json
            FROM tracking_round WHERE round_id=?''',(round_id,),'跟踪轮次不存在')
    observed=as_of or current_day
    checks=obj(row['checks_json'],None)
    reason=None
    if not observed or observed>current_day:reason='观察日期晚于已发布行情日'
    elif row['entry_business_date']>observed:reason='观察日期早于本轮入池日期'
    elif row['price_basis']!='none':reason='原入池基准未核验为未复权原价'
    elif not isinstance(checks,(list,dict)):reason='本轮未留存可核验的入池检查'
    return {'round_id':row['round_id'],'instrument_id':row['instrument_id'],'as_of':observed,
            'entry_business_date':row['entry_business_date'],'entry_price':money(row['entry_price_e8']),
            'price_basis':row['price_basis'],'source':'frozen_tracking_entry',
            'state':'unknown' if reason else 'ready','reason':reason,'entry_checks':None if reason else checks}


def change_tracking_policy(tid,payload):
    with connect() as c:
        c.execute("BEGIN IMMEDIATE")
        day=current(c);r=one(c,'SELECT * FROM tracking_round WHERE round_id=?',(tid,),'跟踪轮次不存在')
        if r['status']!='tracking':fail('历史轮次不能修改规则')
        if payload.get('policy') is not None:
            version=c.execute('SELECT coalesce(max(policy_version),0)+1 FROM tracking_policy_version WHERE strategy_id=?',(r['strategy_id'],)).fetchone()[0]
            save_policy(c,r['strategy_id'],version,policy_normalized(payload['policy']))
        else:
            version=payload.get('policy_version')
            if not isinstance(version,int):fail('需要policy或已有policy_version')
            one(c,'SELECT * FROM tracking_policy_version WHERE strategy_id=? AND policy_version=?',(r['strategy_id'],version),'规则版本不存在')
        if version!=r['current_policy_version']:apply_tracking_policy(c,r,version,day,get_market().calendar(),reason=str(payload.get('reason','用户将规则应用到本轮跟踪'))[:500])
    return get_tracking(tid)

def remove_tracking(tid,payload=None):
    payload=payload or {}
    with connect() as c:
        c.execute("BEGIN IMMEDIATE")
        day=current(c);r=one(c,'SELECT * FROM tracking_round WHERE round_id=?',(tid,),'跟踪轮次不存在')
        if r['status']!='tracking':return {'round_id':tid,'status':r['status'],'already_ended':True}
        reason=str(payload.get('reason') or '用户手动移出')[:500]
        insert(c,'tracking_event',dict(event_id=new_id('event'),event_key=tid+':'+day+':manual_remove',round_id=tid,event_type='manual_remove',business_date=day,data_snapshot_id=r['entry_snapshot_id'],data_state='not_applicable',outcome='not_applicable',trading_age=_age(get_market().calendar(),r['entry_business_date'],day) or 0,evidence_json=js({'reason':reason,'ignore_reentry':payload.get('ignore_reentry',True)}),recorded_at_ms=now_ms()))
        c.execute("UPDATE tracking_round SET status='manual_removed',end_business_date=?,end_reason=? WHERE round_id=?",(day,reason,tid))
        if payload.get('ignore_reentry',True):
            c.execute('INSERT INTO tracking_ignore(strategy_id,instrument_id,active,reason,changed_at_ms) VALUES(?,?,1,?,?) ON CONFLICT(strategy_id,instrument_id) DO UPDATE SET active=1,reason=excluded.reason,changed_at_ms=excluded.changed_at_ms',(r['strategy_id'],r['instrument_id'],reason,now_ms()))
    return get_tracking(tid)

def release_ignore(sid,ident):
    with connect() as c:
        c.execute('UPDATE tracking_ignore SET active=0,changed_at_ms=? WHERE strategy_id=? AND instrument_id=?',(now_ms(),sid,ident.upper()))
    return {'released':True}

def list_events(strategy_id=None,event_type=None,business_date=None,limit=100,view='full',*,offset=0):
    if type(offset) is not int or not 0 <= offset <= 2147483647: fail('事件偏移量无效')
    if view not in ('full','browse'):fail('不支持的跟踪事件视图')
    lightweight=view=='browse'
    market=get_market()
    with connect() as c:
        entry_projection=_BROWSE_EVENT_ENTRY_COLUMNS if lightweight else 'r.entry_basis_json'
        sql='SELECT e.*,r.instrument_id,r.strategy_id,r.entry_business_date,r.entry_price_e8,'+entry_projection+',s.name strategy_name FROM tracking_event e JOIN tracking_round r USING(round_id) JOIN strategy s USING(strategy_id) WHERE 1=1';args=[]
        for col,value in [('r.strategy_id',strategy_id),('e.event_code' if event_type in LEVEL_EVENT_TYPES else 'e.event_type',event_type),('e.business_date',business_date)]:
            if value:sql+=' AND '+col+'=?';args.append(value)
        total=c.execute('SELECT count(*) FROM ('+sql+')',args).fetchone()[0]
        sql+=' ORDER BY e.business_date DESC,e.recorded_at_ms DESC,e.event_id DESC LIMIT ? OFFSET ?';args.extend((min(max(limit,1),1000),offset));day=current(c);data=rows(c,sql,args)
        if lightweight:
            from app.services.hot_browse import browse_scope, require_scope
            hot_scope=browse_scope(c,market,expected_day=day)
            memberships=topic_map(c,day)
            counts=_counts(c,strategy_id,alerts=True)
    calendar=market.calendar();master=identities(day)
    # Events may span several business dates, including already ended rounds.
    # Reuse the bounded immutable quote cache in one batch, valuing each event
    # on its exact date rather than the latest price or the round's end date.
    quote_rows=[{'instrument_id':row['instrument_id'],'status':'event','end_business_date':row['business_date']} for row in data]
    quotes=tracking_quotes(market,quote_rows,calendar,day)
    items=[]
    for row in data:
        event=_event_view({key:value for key,value in row.items() if key not in ('entry_price_e8','entry_basis_json')},
                          summary=lightweight and bool(row.get('event_code')))
        quote=quotes[(row['instrument_id'],row['business_date'])]
        items.append({**event,**code_info(row['instrument_id'],master),'entry_price':money(row['entry_price_e8']),'entry_basis':obj(row['entry_basis_json'],{}),'valuation_date':row['business_date'],'observed_close':quote.get('close'),'today_change_pct':quote.get('change_pct')})
    result={'items':items,'total':total,'business_date':day,'quote_scope':'逐条提醒业务日与其前一市场交易日的可比涨幅；不使用最新报价回填。'}
    if lightweight:
        require_scope(hot_scope,market)
        result.update(_browse_topics(day,memberships,items),counts=counts,hot_filter_scope=hot_scope,current_topics_scope=CURRENT_TOPICS_SCOPE)
    return result

def _historical_topics(c,round_row,day,current_day,current_topics):
    if day==current_day:return current_topics.get(round_row['instrument_id'],[])
    if day==round_row['entry_business_date']:return obj(round_row['entry_basis_json'],{}).get('entry_topics',[])
    # No provider PIT archive is assumed. Saved past reviews are immutable and reused on reruns.
    return None


def _level_replay(round_, policy, date_, review_day, quotes, context, prior_context=None):
    raw = round_['level_prune_state_json']
    adopt = raw is None and date_ == review_day
    state = obj(raw,{})
    if raw is None and not adopt:
        return state, None, None, False
    if context is not None:
        quotes = level_prune.Quotes(context['price_rows'],quotes.calendar)
    prior_quotes = level_prune.Quotes(prior_context['price_rows'],quotes.calendar) if prior_context is not None else None
    age = _age(quotes.calendar,round_['entry_business_date'],date_)
    if age is not None and age < policy['duration_sessions']:
        state,event,evidence = level_prune.evaluate(state,policy['level_prune'],round_['entry_business_date'],
                                                  date_,quotes,prior_quotes=prior_quotes,context=context)
    else:
        event,evidence = None,None
    return state,event,evidence,adopt


def _record_level_replay(c, round_, policy, date_, age, primary, replay, *, ended=None):
    state,event,proof,adopt = replay
    policy_version = policy['policy_version']
    rid = round_['round_id']
    def append(code, evidence):
        transition=code!='level_prune_started'
        insert(c,'tracking_event',dict(event_id=new_id('event'),event_key=f'{rid}:{date_}:{code}:{policy_version}',
               round_id=rid,event_type='note',event_code=code,business_date=date_,data_snapshot_id=primary,
               data_state='ready' if transition else 'not_applicable',
               outcome='satisfied' if transition else 'not_applicable',trading_age=age,
               evidence_json=js({'contract':level_prune.VERSION,'policy_version':policy_version,**evidence}),recorded_at_ms=now_ms()))

    if adopt:
        append('level_prune_started',{'effective_business_date':date_,'parameters':policy['level_prune'],
                                      'unknown_reasons':(proof or {}).get('unknown_reasons',{})})
    if ended:
        state=obj(round_['level_prune_state_json'],{})
        watch=state.pop('watch',None)
        if watch:
            state['ended_in_watch']=watch['kind']
        state.pop('pending',None)
        if round_['level_prune_state_json'] is not None or adopt:
            c.execute('UPDATE tracking_round SET level_prune_state_json=? WHERE round_id=?',(js(state),rid))
        return None
    if event:
        append(event,proof)
    if proof is not None or adopt:
        c.execute('UPDATE tracking_round SET level_prune_state_json=? WHERE round_id=?',(js(state),rid))


def _review_tracking_impl(payload=None,job_id=None,expected_inputs=None,*,reuse_round_connection=False):
    payload=payload or {};stats={'reviewed':0,'alerts':0,'ended':0,'expired':0,'unknown':0,'skipped':0}
    from app.services import tracking_replay_cache as replay_cache
    market=get_market();calendar=market.calendar()
    with connect() as c:
        day=current(c);deps,primary=freeze_inputs(c);topics=topic_map(c,day)
        published=c.execute("""SELECT data_end,json_extract(lineage_json,'$.market_snapshot_id') AS generation
            FROM dataset_snapshot WHERE snapshot_id=? AND state='published' AND json_valid(lineage_json)""",
            (primary,)).fetchone() if reuse_round_connection else None
        if expected_inputs is not None and (day,deps,primary)!=expected_inputs:
            fail('行情或补充数据代际已更新，请重新核对跟踪池。',409)
        sql="SELECT * FROM tracking_round WHERE status='tracking'";args=[]
        if payload.get('strategy_id'):sql+=' AND strategy_id=?';args.append(payload['strategy_id'])
        active=rows(c,sql,args)
        policies_for_history=rows(c,'SELECT strategy_id,alerts_json,exits_json FROM tracking_policy_version') if active else []
        count_strategies={policy['strategy_id'] for policy in policies_for_history if any(names(node)&{COUNT_FIELD,'limit_up_1y'} for node in obj(policy['alerts_json'],[])+obj(policy['exits_json'],[]))}
        history_strategies={policy['strategy_id'] for policy in policies_for_history if any(history_nodes(node) for node in obj(policy['alerts_json'],[])+obj(policy['exits_json'],[]))}
    limit_evidence=LimitConditionEvidence(market) if active else None
    entry_highs=load_entry_highs(active)
    entry_lows=load_entry_lows(active)
    status_method=getattr(market,'status',None)
    generation=status_method().get('snapshot_id') if callable(status_method) else None
    forward_rounds=[round_ for round_ in active if _signal_price_basis(round_)=='forward']
    forward_actions={};forward_source=None;verified=None
    if forward_rounds:
        from app.domain.strategy_prices import compact_source_token
        verify=getattr(market,'verify_condition_sources',None)
        verified=verify() if callable(verify) else None
        forward_source=compact_source_token(verified)
        action_reader=getattr(market,'actions_for_instruments',None)
        symbols=sorted({round_['instrument_id'] for round_ in forward_rounds})
        if callable(action_reader):
            for offset in range(0,len(symbols),32):
                batch=action_reader(symbols[offset:offset+32])
                if isinstance(batch,dict):forward_actions.update(batch)
    action_inputs=load_action_evidence(deps.get('corporate_actions'),sorted({round_['instrument_id'] for round_ in active}),min((round_['entry_business_date'] for round_ in active),default=day),day,generation) if active else {}

    proofs=None
    matched=shortcuts=0
    if reuse_round_connection and active:
        if not forward_rounds:
            # Raw-only legacy adapters never required this optional optimization.
            verify=getattr(market,'verify_condition_sources',None)
            if callable(verify):
                try:verified=verify()
                except (OSError,ValueError,RuntimeError):verified=None
        proofs=replay_cache.start(day,calendar,published,generation,verified)

    def checked_target(c,original,prepared_round,prepared_policy,date_):
        c.execute("BEGIN IMMEDIATE")
        if job_id:check_api_task(job_id,c)
        if current(c)!=day or freeze_inputs(c)!=(deps,primary):
            fail('业务日、行情或补充数据代际已更新，本次未继续写入混合来源核对，请重新核对。',409)
        r=one(c,'SELECT * FROM tracking_round WHERE round_id=?',(original['round_id'],))
        if r['status']!='tracking':return None
        p=_policy_at(c,r,date_);age=_age(calendar,r['entry_business_date'],date_)
        if p['policy_version']!=prepared_policy['policy_version']:
            fail('跟踪政策在指标核验期间已变化，请重新核对；未使用旧参数保存结果。',409)
        if r['level_prune_state_json']!=prepared_round['level_prune_state_json']:
            fail('跟踪静默状态在核对期间已变化，请重新核对。',409)
        return r,p,age

    def review_round(original,phase):
        nonlocal matched,shortcuts
        bars=market.bars(original['instrument_id'],as_of=day)
        signal_basis=_signal_price_basis(original)
        action_reader=getattr(market,'corporate_actions_between',None)
        raw_actions=action_reader(original['instrument_id'],bars[0]['date'],day) if signal_basis=='none' and bars and callable(action_reader) else None
        action_dates=sorted({event['date'] for event in raw_actions}) if isinstance(raw_actions,list) and all(
            isinstance(event,dict) and valid_quote_date(event.get('date')) for event in raw_actions) else None
        level_quotes=level_prune.Quotes(bars,calendar,action_dates=action_dates)
        # Already-loaded bars carry the immutable generation's action flags.
        # Build outside BEGIN IMMEDIATE; never persist the full context.
        history_trees=[node for policy in policies_for_history if policy['strategy_id']==original['strategy_id'] for node in obj(policy['alerts_json'],[])+obj(policy['exits_json'],[])]
        historical_start=history_retain_start(history_trees,calendar,original['entry_business_date'])
        history_context=HistoryContext(bars,calendar,day,generation,retain_start=historical_start) if signal_basis=='none' and original['strategy_id'] in history_strategies else None
        if history_context:
            from app.services.history_events import attach_limit_events
            attach_limit_events(history_context,original['instrument_id'],history_trees,limit_evidence)
        limit_quotes=quote_index(bars)
        dates=[d for d in calendar if original['entry_business_date']<=d<=day]
        comparisons={observed:_entry_comparison(original,observed,finite(limit_quotes[observed].get('close')) if limit_quotes.get(observed) else None,market) for observed in dates} if signal_basis=='none' else {}
        count_values=limit_evidence.count_series(original['instrument_id'],dates,calendar,limit_quotes) if original['strategy_id'] in count_strategies else {}
        boll_series={}
        cutoff=proofs.match(original,bars,forward_actions.get(original['instrument_id'])
                            if signal_basis=='forward' else raw_actions) if proofs is not None else None
        if cutoff:matched+=1
        def unconfirmed_days():
            """Share phase setup across read-only days, never a write lock."""
            nonlocal shortcuts
            index=0
            while index<len(dates):
                pending=None
                with phase() as checked:
                    for observed in replay_cache.window(dates,index):
                        index+=1
                        prepared=one(checked,'SELECT * FROM tracking_round WHERE round_id=?',(original['round_id'],))
                        if prepared['status']!='tracking':return
                        policy=_policy_at(checked,prepared,observed)
                        if (cutoff and observed<day and observed<=cutoff and observed in limit_quotes
                                and replay_cache.inert(prepared,observed,proofs.sessions)):
                            target=checked_target(checked,original,prepared,policy,observed)
                            if target is None:return
                            live,effective,age=target
                            if replay_cache.confirmed(checked,live,observed,effective['policy_version'],age):
                                # Release BEGIN IMMEDIATE before the next policy read.
                                checked.commit()
                                shortcuts+=1
                                stats['skipped']+=1
                                continue
                        pending=(observed,prepared,policy)
                        break
                # A slow path must not hold either the file lease or a SQL
                # transaction while preparing indicators outside a phase.
                if pending is not None:
                    yield pending

        for date_,prepared_round,prepared_policy in unconfirmed_days():
            # Precompute a BOLL series once per policy/configuration outside
            # the SQLite write lock. A concurrent policy edit is checked again
            # below, so it cannot borrow a previous policy's indicator state.
            from app.analytics.boll_conditions import configs_for, config_key, states_for_bars
            from app.analytics.period_dates import latest_closed_date
            price_context=None
            prior_price_context=None
            prepared_history=history_context
            if signal_basis=='forward':
                from app.domain.strategy_prices import prepare_condition_prices
                # The wrapper verifies local source/action evidence before a
                # business write lock. Every replay date owns its own anchor.
                symbol=original['instrument_id'];actions=forward_actions.get(symbol)
                price_context=prepare_condition_prices(bars,actions,calendar,date_,'forward',instrument_id=symbol,
                    actions_coverage={'known':forward_source is not None and isinstance(actions,list),
                                      'source_token':forward_source,'snapshot_id':generation})
                index=level_quotes.positions[date_]
                if (index and date_>original['entry_business_date'] and
                        (prepared_round['level_prune_state_json'] is not None or date_==day)
                        and any(event['date']==date_ for event in price_context['adjustment']['events'])):
                    prior_price_context=prepare_condition_prices(bars,actions,calendar,calendar[index-1],'forward',
                        instrument_id=symbol,actions_coverage={'known':True,'source_token':forward_source,'snapshot_id':generation})
                if original['strategy_id'] in history_strategies:
                    prepared_history=HistoryContext(bars,calendar,date_,generation,retain_start=historical_start,price_context=price_context)
                    from app.services.history_events import attach_limit_events
                    attach_limit_events(prepared_history,original['instrument_id'],history_trees,limit_evidence)
                comparisons[date_]=_entry_comparison(original,date_,finite(limit_quotes[date_].get('close')) if limit_quotes.get(date_) else None,market,price_context)
            boll_by_period=configs_for(prepared_policy['alerts']+prepared_policy['exits'],'D')
            prepared_boll={}
            for selected,configs in boll_by_period.items():
                for config in configs:
                    cache_key=(selected,config_key(config),date_ if signal_basis=='forward' else None)
                    if cache_key not in boll_series:
                        if len(boll_series)>=32:boll_series.pop(next(iter(boll_series)))
                        computed=states_for_bars(price_context['price_rows'] if price_context is not None else bars,calendar,date_ if price_context is not None else day,selected,[config])
                        boll_series[cache_key]={observed:value.get(cache_key[1]) for observed,value in computed.items()}
                    observed=latest_closed_date(calendar,date_,selected)
                    state=boll_series[cache_key].get(observed)
                    if state is not None:prepared_boll.setdefault(selected,{})[cache_key[1]]=state
            prepared_metrics=None
            level_replay=_level_replay(prepared_round,prepared_policy,date_,day,level_quotes,price_context,prior_price_context)
            if price_context is not None:
                prepared_metrics=metrics_for(bars,date_,calendar,'D',
                    include_higher_lows=any('higher_lows' in names(node) for node in prepared_policy['alerts']+prepared_policy['exits']),
                    price_context=price_context)
                if boll_by_period.get('D'):prepared_metrics['boll_states']=prepared_boll.get('D',{})
                prepared_metrics=add_period_metrics(prepared_metrics,bars,date_,calendar,
                    prepared_policy['alerts']+prepared_policy['exits'],'D',
                    instrument_id=original['instrument_id'],generation=generation,price_context=price_context,
                    **({'boll_states_by_period':prepared_boll} if any(boll_by_period.values()) else {}))
            with phase() as c:
                target=checked_target(c,original,prepared_round,prepared_policy,date_)
                if target is None:break
                r,p,age=target
                previous_reviews=rows(c,"SELECT evidence_json FROM tracking_event WHERE round_id=? AND event_type='review' AND business_date=?",(r['round_id'],date_))
                saved_level_state=obj(r['level_prune_state_json'],{})
                old_watch=saved_level_state.get('watch')
                if any(obj(event['evidence_json'],{}).get('policy_version')==p['policy_version'] for event in previous_reviews):
                    if level_replay[3] and age is not None:
                        _record_level_replay(c,r,p,date_,age,primary,level_replay)
                        for snap in set(deps.values()):pin(c,snap,'tracking',r['round_id'])
                    stats['skipped']+=1;continue
                key=r['round_id']+':'+date_+':review'+(':policy:'+str(p['policy_version']) if previous_reviews else '')
                if age is None:stats['unknown']+=1;continue
                current_topics=_historical_topics(c,r,date_,day,topics)
                if prepared_metrics is not None:
                    ms=prepared_metrics
                    ms['topic_ids']=[x['topic_id'] for x in current_topics] if current_topics is not None else None
                else:
                    ms=metrics_for(bars,date_,calendar,'D',[x['topic_id'] for x in current_topics] if current_topics is not None else None,
                                   include_higher_lows=any('higher_lows' in names(node) for node in p['alerts']+p['exits']))
                    if boll_by_period.get('D'):ms['boll_states']=prepared_boll.get('D',{})
                    ms=add_period_metrics(ms,bars,date_,calendar,p['alerts']+p['exits'],'D',
                                          instrument_id=r['instrument_id'],generation=generation,
                                          **({'boll_states_by_period':prepared_boll} if any(boll_by_period.values()) else {}))
                if any(names(node) & DAILY_LIMIT_FIELDS for node in p['alerts']+p['exits']):
                    ms.update(limit_evidence.metrics(r['instrument_id'],date_,calendar,limit_quotes))
                if any(names(node)&{COUNT_FIELD,'limit_up_1y'} for node in p['alerts']+p['exits']):
                    # A user may append a policy while review is in flight.
                    # The fallback is pure local computation over frozen inputs;
                    # it never performs source I/O inside this transaction.
                    if date_ not in count_values:count_values=limit_evidence.count_series(r['instrument_id'],dates,calendar,limit_quotes)
                    ms.update(count_values[date_])
                    if any('limit_up_1y' in names(node) for node in p['alerts']+p['exits']):ms.update(past_limit_up_metrics(count_values[date_]))
                references=set().union(*(topic_dependencies(node) for node in p['alerts']+p['exits']))
                if references:
                    ms['_complete_topic_ids']=complete_topic_ids(c,references) if date_==day else obj(r['entry_basis_json'],{}).get('entry_complete_topic_ids',[]) if date_==r['entry_business_date'] else []
                normalized,nstate,nreason=comparisons[date_] if ms.get('close') is not None else (None,'unknown','缺少当日收盘价')
                ms['trading_age']=age;ms['tracking_change_pct']=(normalized/money(r['entry_price_e8'])-1)*100 if normalized is not None else None;ms['close_below_entry']=e8(normalized)<r['entry_price_e8'] if normalized is not None else None
                if price_context is not None:ms.update(_comparison_metrics(r,date_,ms.get('close'),price_context,generation))
                if any(ENTRY_HIGH_FIELD in names(node) for node in p['alerts']):
                    ms.update(entry_high_metrics(r,date_,limit_quotes.get(date_),entry_high_for(r,entry_highs),normalized,nstate,nreason,action_inputs.get(r['instrument_id'],{'state':'unknown'}),**({'price_context':price_context} if price_context is not None else {})))
                if any(ENTRY_LOW_FIELD in names(node) for node in p['alerts']+p['exits']):
                    ms.update(entry_low_metrics(r,date_,limit_quotes.get(date_),entry_low_for(r,entry_lows),normalized,nstate,nreason,action_inputs.get(r['instrument_id'],{'state':'unknown'}),**({'price_context':price_context} if price_context is not None else {})))
                alert,exit_=condition_decisions(p,ms,age,prepared_history.at(date_) if prepared_history else None)
                raw_state='ready' if ms.get('close') is not None else 'unknown'
                outcome='satisfied' if alert['result'] is True or exit_['result'] is True else 'unknown' if alert['result'] is None or exit_['result'] is None or raw_state!='ready' else 'not_satisfied'
                evidence={'policy_version':p['policy_version'],'alerts':alert,'exits':exit_,'metrics':ms,'topics':current_topics,'comparison_state':nstate,'comparison_reason':nreason,'source_snapshot_id':primary,'historical_replay':date_!=day}
                terminal=terminal_status(exit_['result'],age,p['duration_sessions'])
                level_proof=level_replay[2]
                if level_proof and not terminal:
                    reasons=level_proof['unknown_reasons']
                    evidence['level_prune']={'contract':level_prune.VERSION,'unknown_reasons':reasons,
                                            'state':'transition' if level_replay[1] else 'unknown' if reasons else 'unchanged',
                                            'quote':level_proof.get('quote')}
                if old_watch and terminal:
                    evidence.update(ended_in_tracking_substate=old_watch['kind'],silent_watch=old_watch)
                silent_today=old_watch or saved_level_state.get('last_silent_date')==date_ or (
                    not terminal and level_replay[1] in ('level_watch_started','resistance_watch_started'))
                if silent_today and alert['result'] is True:
                    evidence['tracking_alert_suppressed']='silent_watch'
                insert(c,'tracking_event',dict(event_id=new_id('event'),event_key=key,round_id=r['round_id'],event_type='review',business_date=date_,data_snapshot_id=primary,data_state=raw_state,outcome=outcome,trading_age=age,evidence_json=js(evidence),recorded_at_ms=now_ms()))
                for snap in set(deps.values()):pin(c,snap,'tracking',r['round_id'])
                stats['reviewed']+=1
                if outcome=='unknown':stats['unknown']+=1
                if alert['result'] is True and not silent_today:
                    insert(c,'tracking_event',dict(event_id=new_id('event'),event_key=r['round_id']+':'+date_+':alert:'+str(p['policy_version']),round_id=r['round_id'],event_type='alert',business_date=date_,data_snapshot_id=primary,data_state='ready',outcome='satisfied',trading_age=age,evidence_json=js(evidence),recorded_at_ms=now_ms()));stats['alerts']+=1
                ended=None;reason=None
                if terminal=='condition_ended':
                    exit_evidence=dict(evidence)
                    if any('close_below_entry' in names(x) for x in p['exits']) and ms['close_below_entry'] is True:
                        exit_evidence.update(condition_key='close_below_entry',provider_observed_close_e8=e8(ms['close']),normalized_observed_close_e8=e8(normalized),reference_entry_e8=r['entry_price_e8'],reference_entry_date=r['entry_business_date'],comparison_basis_id=obj(r['entry_basis_json'],{})['comparison_basis_id'],normalization_state=nstate,adjustment_snapshot_id=primary)
                    if any(ENTRY_LOW_FIELD in names(node) for node in p['exits']) and ms.get(ENTRY_LOW_FIELD) is True:
                        low=entry_low_for(r,entry_lows)
                        exit_evidence.update(condition_key=ENTRY_LOW_FIELD,provider_observed_close_e8=e8(ms['close']),normalized_observed_close_e8=e8(normalized),reference_entry_low_e8=low['raw_low_e8'],reference_entry_date=r['entry_business_date'],comparison_basis_id=obj(r['entry_basis_json'],{}).get('comparison_basis_id'),normalization_state=nstate,adjustment_snapshot_id=primary)
                    insert(c,'tracking_event',dict(event_id=new_id('event'),event_key=r['round_id']+':'+date_+':condition_end:'+str(p['policy_version']),round_id=r['round_id'],event_type='condition_end',business_date=date_,data_snapshot_id=primary,data_state='ready',outcome='satisfied',trading_age=age,evidence_json=js(exit_evidence),recorded_at_ms=now_ms()));ended='condition_ended';reason='触发用户配置的结束条件';stats['ended']+=1
                elif terminal=='expired':
                    insert(c,'tracking_event',dict(event_id=new_id('event'),event_key=r['round_id']+':'+date_+':expire',round_id=r['round_id'],event_type='expire',business_date=date_,data_snapshot_id=primary,data_state=raw_state,outcome='not_applicable',trading_age=age,evidence_json=js(evidence),recorded_at_ms=now_ms()));ended='expired';reason=f"达到{p['duration_sessions']}个市场交易日";stats['expired']+=1
                _record_level_replay(c,r,p,date_,age,primary,level_replay,ended=ended)
                if ended:c.execute('UPDATE tracking_round SET status=?,end_business_date=?,end_reason=? WHERE round_id=?',(ended,date_,reason,r['round_id']))

    for original in active:
        with (round_connections() if reuse_round_connection else nullcontext(connect)) as phase:
            review_round(original,phase)
    if reuse_round_connection:
        replay_cache.record(len(active),matched,shortcuts,proofs is not None and proofs.save())
    return {'business_date':day,**stats}


def review_tracking(payload=None):
    return _run_tracking_review(payload,_review_tracking_impl)


def review_tracking_after_sync(parent_job_id):
    """Only the worker follow-up opts in, independently of request parameters."""
    return _run_tracking_review({'request_key':parent_job_id+':tracking-review'},
                                partial(_review_tracking_impl,reuse_round_connection=True))


def _is_stock_review_target(payload):
    # Stock requests historically omit target_type. Sector reviews share the job kind.
    return isinstance(payload, dict) and payload.get('target_type') in (None, 'stock')


def _same_review_scope(job, payload):
    if job['kind'] != 'tracking_review':
        return False
    saved = obj(job['parameters_json'])
    if not _is_stock_review_target(saved):
        return False
    # Match the optional SQL filter without equating distinct bindings such as 1 and 1.0.
    original = saved.get('strategy_id') or None
    requested = payload.get('strategy_id') or None
    return type(original) is type(requested) and original == requested


def _run_tracking_review(payload,review):
    """Claim the local task slot so a sync cannot replace inputs halfway through review."""
    payload=payload or {}
    if not _is_stock_review_target(payload):
        fail('个股跟踪核对的 target_type 只能省略、传 null 或填写 stock。板块请使用板块跟踪核对入口。')
    job_id=new_id('job');owner=api_lease_owner();key=str(payload.get('request_key') or new_id('review-request'))
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        previous=c.execute('SELECT job_id,status,kind,parameters_json,target_date FROM job WHERE request_key=?',(key,)).fetchone()
        if previous:
            if previous['status']=='succeeded':
                require_review_day(payload, previous['target_date'])
                if not _same_review_scope(previous, payload):
                    fail('该请求标识已用于其他任务或不同的核对范围。请重新点击「核对至当前行情日」或使用新的请求标识。',409)
                saved=c.execute("SELECT details_json FROM job_event WHERE job_id=? AND stage='completed' ORDER BY seq DESC LIMIT 1",(previous['job_id'],)).fetchone()
                return obj(saved[0],{}) if saved else {}
            fail('这次核对请求已经提交，请等待完成或使用新请求重试。',409)
        day=current(c);require_review_day(payload,day)
        deps,primary=freeze_inputs(c)
        try:insert(c,'job',dict(job_id=job_id,request_key=key,logical_key=new_id('review'),kind='tracking_review',target_date=day,parameters_json=js(payload),parameters_hash=digest([payload,day,deps]),status='running',phase='reviewing',lease_owner=owner,lease_expires_at_ms=now_ms()+120000,created_at_ms=now_ms()))
        except sqlite3.IntegrityError:fail('已有任务运行中，请稍后核对。',409)
        for snap in set(deps.values()):pin(c,snap,'request',job_id)
        log(c,job_id,'info','reviewing','开始逐交易日核对跟踪轮次')
    stop_lease=start_api_heartbeat(job_id,owner)
    try:
        result=review(payload,job_id=job_id,expected_inputs=(day,deps,primary))
        with connect() as c:
            c.execute('BEGIN IMMEDIATE')
            check_api_task(job_id,c)
            if current(c)!=day or freeze_inputs(c)!=(deps,primary):fail('业务日、行情或补充数据代际已更新，请重新核对跟踪池。',409)
            c.execute("UPDATE job SET status='succeeded',phase='completed',finished_at_ms=? WHERE job_id=?",(now_ms(),job_id))
            log(c,job_id,'info','completed','跟踪核对完成',result)
        return result
    except BaseException as exc:
        with connect() as c:
            c.execute("UPDATE job SET status='failed',phase='failed',error_summary=?,finished_at_ms=? WHERE job_id=? AND status='running'",(str(getattr(exc,'detail',exc))[:500],now_ms(),job_id))
            if c.execute('SELECT status FROM job WHERE job_id=?',(job_id,)).fetchone()[0]=='failed':log(c,job_id,'error','failed','跟踪核对失败',{'message':str(getattr(exc,'detail',exc))[:500]})
        raise
    finally:
        stop_lease()
        with connect() as c:c.execute("DELETE FROM retention_pin WHERE owner_kind='request' AND owner_id=?",(job_id,))
