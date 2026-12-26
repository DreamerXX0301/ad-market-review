"""AI-control-thread side of streamed agent IO and read-tool handshakes."""
import json
import queue
import re
from app.core import connect, now_ms, new_id, dumps, digest
from app.adapters.ai_agent import AgentBridge, perform_agent, MAX_TEXT_BYTES
from app.services import ai_service as service, ai_web, ai_scope, ai_attachments as files, ai_observation, ai_receipts
from app.services.ai_catalog import detailed_market_review, estimated_nusd, request_max_output
from app.services.ai_tool_budget import assess_tool, tool_budget
from app.services.ai_scope_semantic import classify_frozen_read, safe_diagnostic

EVENT_TTL=15*60*1000
MAX_EVENTS=2048
MAX_ARCHIVE_BYTES=256*1024


def _archive(output, request):
    """Keep the actual text when a large audit envelope cannot be published."""
    history=request.get('history_window')
    if history:
        output.setdefault('source_context',{})['history_window']=history
    if request.get('materials'):
        output.setdefault('source_context',{})['materials']=request['materials']
    if len(dumps(output).encode())<=MAX_ARCHIVE_BYTES:
        return output,False
    context={'tool_results':[],'archive_reduced':True,'gaps':[service.MESSAGES['archive_limit']]}
    if history:context['history_window']=history
    for key in ('page_anchor','input_checks','answer_review','materials'):
        if key in output.get('source_context', {}):
            context[key] = output['source_context'][key]
    reduced={'response_type':'agent_answer','text':output['text'],'source_context':context,
             'tool_traces':[],'citations':[],'sources':[],'partial':True}
    # Control characters can expand sixfold in JSON. In that case the
    # canonical ai_message.text column is still available without duplicating it.
    if len(dumps(reduced).encode())>MAX_ARCHIVE_BYTES:
        reduced.pop('text')
    return reduced,True


def _covered_overview_read(read, result, request):
    """Skip only the same day's generic views already returned to the model."""
    args=read['arguments']
    day=args.get('date')
    if day=='today':day=request['request_time']['request_date_bj']
    if not result.get('ok') or not day or day!=result.get('date'):
        return False
    if read['name']=='read_market_data' and args.get('section')=='overview':
        module='overview'
    elif read['name']=='read_intraday_data' and args.get('slot')=='all' and not args.get('query','').strip():
        module='intraday'
    else:
        return False
    return (any(item['module']==module and item['state'] in ('available','partial')
                for item in result.get('summary',{}).get('modules',[]))
            and any(item['kind']==module and item['data'] for item in result.get('evidence',[])))


def append_event(db,task,kind,data):
    row=db.execute('SELECT result_json,session_id FROM ai_task WHERE task_id=?',(task['task_id'],)).fetchone()
    if row is None:return
    metadata=json.loads(row['result_json'] or '{}');seq=metadata.get('stream_last_seq',0)+1
    if seq>MAX_EVENTS:return
    if seq>MAX_EVENTS-2 and kind not in ('done','error'):raise ValueError('stream_limit')
    payload={**data,'task_id':task['task_id'],'session_id':row['session_id'],'seq':seq,'type':kind}
    if len(dumps(payload).encode())>8192:raise ValueError('stream_limit')
    db.execute('INSERT INTO ai_task_event VALUES(?,?,?,?,?)',(task['task_id'],seq,kind,dumps(payload),now_ms()))
    metadata['stream_last_seq']=seq
    db.execute('UPDATE ai_task SET result_json=? WHERE task_id=?',(dumps(metadata),task['task_id']))


def _usage_valid(usage):
    return (all(type(usage.get(k))is int and 0<=usage[k]<=10000000 for k in ('input_tokens','output_tokens'))
            and 0<=(usage.get('cached_tokens') or 0)+(usage.get('cache_write_tokens') or 0)<=usage['input_tokens']
            and 0<=(usage.get('reasoning_tokens') or 0)<=usage['output_tokens'])


def _auction_read_options(request, name, args):
    """Keep early intraday plans from receiving the auction tool's 10:00 follow-up."""
    if name != 'read_market_data' or args.get('section') != 'auction':
        return {}
    today = (request.get('request_time') or {}).get('request_date_bj')

    def day(arguments):
        value = arguments.get('date')
        return today if value == 'today' else value

    reads = (request.get('accepted_stock_plan') or {}).get('reads', ())
    same_day = [read for read in reads if day(read['arguments']) == day(args)]
    slots = {read['arguments'].get('slot') for read in same_day if read['name'] == 'read_intraday_data'}
    later_market = any(read['name'] == 'read_market_data'
                       and read['arguments'].get('section') in ('noon', 'close', 'overview') for read in same_day)
    return {'include_auction_opening': False} if slots and slots <= {'0935', '0945'} and not later_market else {}


def settle_parent(db,task_id):
    rows=[dict(row) for row in db.execute('SELECT * FROM ai_request_receipt WHERE task_id=? ORDER BY ordinal',(task_id,))]
    sent=[row for row in rows if row['sent_at_ms'] is not None]
    known=bool(sent) and all(row['cost_state']=='estimated' and row['cost_nusd'] is not None for row in sent)
    held=sum(row['cost_nusd'] if row['cost_state']=='estimated' and row['cost_nusd'] is not None else row['reservation_nusd'] for row in sent)
    usage={}
    for key in ('input_tokens','cached_tokens','cache_write_tokens','output_tokens','reasoning_tokens'):
        values=[json.loads(row['usage_json']).get(key) for row in sent]
        usage[key]=sum(values) if values and all(type(value)is int for value in values) else None
    db.execute('UPDATE ai_task SET reservation_nusd=?,cost_nusd=?,cost_state=?,usage_json=? WHERE task_id=?',
               (held,held if known else None,'estimated' if known else 'pending' if sent else 'not_sent',dumps(usage),task_id))


def _bind_stock_anchor(db,session_id,result):
    """Establish an unbound new chat's subject from an actual permitted read.

    Historical evidence/protocol and this round's original anchor stay intact.
    Only future rounds use this current page anchor; model prose is never read.
    """
    if (not session_id or result.get('tool_name') not in ('read_stock_research', 'read_stock_trend') or result.get('ok') is not True
            or result.get('state') not in ('available','partial') or not result.get('evidence')
            or any(isinstance(gap,dict) and gap.get('capability')=='research_permission' for gap in result.get('gaps',[]))):return
    summary=result.get('summary') or {}
    if not isinstance(summary,dict):return
    instrument=summary.get('instrument') or {}
    if not isinstance(instrument,dict):return
    identifier=summary.get('instrument_id') or instrument.get('instrument_id')
    if (not isinstance(identifier,str) or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)',identifier)
            or (instrument.get('instrument_id') and instrument['instrument_id']!=identifier)):
        return
    row=db.execute('SELECT instrument_id,context_json,protocol_json FROM ai_session WHERE session_id=?',(session_id,)).fetchone()
    if row is None or row['instrument_id']:return
    context=json.loads(row['context_json']);protocol=json.loads(row['protocol_json'])
    if (protocol.get('version')!='ai-session-binding-v1' or not protocol.get('binding')
            or context.get('kind')!='page_anchor' or context.get('instrument_id')
            or context.get('news_context') or context.get('market_scope')):return
    subject=instrument.get('name')
    context={**context,'instrument_id':identifier,'subject':subject[:100] if isinstance(subject,str) and subject.strip() else identifier,'stock_focus_verified':True}
    db.execute("UPDATE ai_session SET kind='stock',instrument_id=?,context_json=?,context_digest=? WHERE session_id=? AND instrument_id IS NULL",
               (identifier,dumps(context),digest(context),session_id))


class AgentRuntimeMixin:
    def _agent_diagnostic(self,task,data):
        """Keep a bounded code/path in private task audit, never model values."""
        record=safe_diagnostic(data)
        if record is None:return {'ok':False}
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row=db.execute('SELECT result_json FROM ai_task WHERE task_id=?',(task['task_id'],)).fetchone()
            if row is None:return {'ok':False}
            metadata=json.loads(row['result_json']);metadata['agent_diagnostic']=record
            db.execute('UPDATE ai_task SET result_json=? WHERE task_id=?',(dumps(metadata),task['task_id']))
        return {'ok':True}

    def _start_agent(self,task,request,key):
        import threading
        from app.services.ai_agent_protocol import model_page_anchor, request_time, planner_messages
        from app.services.ai_scope_focus import resolve_scope_focus
        from app.services.ai_scope_semantic import question_binding_error
        if error := question_binding_error(request):
            code, path = error
            self._agent_diagnostic(task, {'stage':'plan_validation', 'code':code, 'path':path})
            self._fail_unsent(task, 'invalid_tool_arguments')
            return
        trusted=request.get('scope_input') or {}
        if trusted and ai_scope.scope_for(request)['state'] in ('unknown','planning'):
            anchor = request['page_anchor']
            question = trusted.get('current_text', '')
            if request['round_protocol'].get('version') == 'ai-agent-round-v5':
                from app.services.ai_scope_focus import resolve_page_focus, latest_completed
                focus = resolve_page_focus(question, anchor, trusted)
                if anchor.get('use_latest') and (actual := latest_completed()):
                    anchor['as_of'] = actual
            else:
                focus = resolve_scope_focus(question)
            trusted['validated_stock_focus'] = (focus if request['round_protocol'].get('version') == 'ai-agent-round-v5'
                                                else focus or trusted.get('validated_stock_focus')) or {}
            if focus:
                if focus['instrument_id'] != anchor.get('instrument_id'):
                    anchor.pop('report_id', None)
                anchor.update(instrument_id=focus['instrument_id'], subject=focus['name'])
        ai_scope.apply_to_request(request)
        request['submitted_request_time']=request['request_time']
        request['request_time']=request_time(now_ms())
        request['seed_messages'][1]={'role':'user','content':'页面锚点与本次执行时间（仅查询上下文）：\n'+dumps({'page_anchor':model_page_anchor(request['page_anchor']),'request_time':request['request_time']})}
        if request['round_protocol'].get('version')=='ai-agent-round-v5':
            request['planner_messages']=planner_messages(request)
        with connect() as db:db.execute('UPDATE ai_task SET request_json=? WHERE task_id=?',(dumps(request),task['task_id']))
        try:
            files.materialize(request,task['session_id'])
        except Exception as error:
            code=getattr(error,'detail',{}).get('reason_code') if isinstance(getattr(error,'detail',None),dict) else 'attachment_invalid'
            self._fail_unsent(task,code if code in files.ERRORS else 'attachment_invalid')
            return
        bridge=AgentBridge();cancel=threading.Event()
        self.agent_bridge=bridge
        self.agent_state={'text':'','tool_results':[],'tool_traces':[],'page_anchor':request['page_anchor'],
                          'request_time':request['request_time'],'round_protocol':request['round_protocol'],
                          'seed_messages':files.redact_input(request['seed_messages']),'tool_schemas':request['tool_schemas'],'tool_calls':[],
                          'local_tool_calls':[]}
        with connect() as db:append_event(db,task,'status',{'state':'running','message':'正在读取问题并准备查询资料'})
        future=self.executor.submit(self.agent_transport,request,key,cancel,bridge)
        self.active=task['task_id'],future,cancel

    def _agent_authorize(self,task,data):
        ordinal=data.get('ordinal');size=data.get('input_bytes');hosted=data.get('hosted_web') is True
        image_tokens=data.get('attachment_input_tokens',0)
        if type(ordinal)is not int or not 1<=ordinal<=3 or type(size)is not int or not 0<size<=96*1024:
            return {'_error':'input_too_large'}
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            current=dict(db.execute('SELECT * FROM ai_task WHERE task_id=?',(task['task_id'],)).fetchone())
            row,limits=service._provider(db,current['provider_id']),service._limits(db)
            if current['cancel_requested']:return {'_error':'cancelled'}
            if not row['enabled'] or service.config_signature(row,limits)!=current['config_signature']:return {'_error':'configuration_changed'}
            if db.execute('SELECT 1 FROM ai_request_receipt WHERE task_id=? AND ordinal=?',(task['task_id'],ordinal)).fetchone():
                return {'_error':'agent_tool_limit'}
            metadata=json.loads(current['result_json']);rates=metadata['price_rates']
            trusted=json.loads(current['request_json'])
            expected=trusted.get('attachment_input_tokens',0)
            if type(image_tokens)is not int or image_tokens!=expected or not 0<=image_tokens<=3*32768:return {'_error':'attachment_invalid'}
            if hosted and (trusted.get('agent_state') or {}).get('force_summary'):
                return {'_error':'agent_tool_limit'}
            if hosted and (trusted.get('scope_denied') or not ai_scope.authorize_plan(trusted,trusted.get('accepted_web_plan'))):
                return {'_error':'stock_scope_required'}
            planning=(ordinal==1 and (trusted.get('round_protocol') or {}).get('version')=='ai-agent-round-v5')
            output_tokens=request_max_output(current['provider_id'],trusted,planning=planning)
            reservation=files.estimated_reservation(current['provider_id'],current['model'],size,output_tokens,image_tokens,rates=rates)
            price={'price_rates':rates,'price_version':metadata['price_version']}
            checks = (self.agent_state or {}).get('input_checks') or []
            if checks and checks[-1].get('ordinal') == ordinal:
                price['request_stage'] = checks[-1]['stage']
            if image_tokens:price['attachment_pricing']=json.loads(current['request_json'])['attachment_pricing']
            if hosted:
                if not ai_web.supported(current['provider_id'],current['model']):return {'_error':'web_search_unavailable'}
                previous=[json.loads(row[0]) for row in db.execute('SELECT price_json FROM ai_request_receipt WHERE task_id=?',(task['task_id'],))]
                if any(value.get('web_policy') for value in previous):return {'_error':'agent_tool_limit'}
                policy=json.loads(current['request_json'])['round_protocol']['web_policy']
                reservation+=ai_web.extra_reservation_nusd(rates,policy);price['web_policy']=policy
            day=service.day_key();budget=service.budget_state(db,day,exclude_pending_parent=task['task_id'])
            if budget['requests']+1>limits['daily_request_limit'] or budget['amount']+reservation>limits['daily_budget_nusd']:
                return {'_error':'budget_exceeded'}
            stamp=now_ms();request_id=new_id('ai-request')
            db.execute('INSERT INTO ai_request_receipt(request_id,task_id,ordinal,day,provider_id,model,state,reservation_nusd,cost_state,price_json,created_at_ms,sent_at_ms) VALUES(?,?,?,?,?,?,\'sent\',?,\'pending\',?,?,?)',
                       (request_id,task['task_id'],ordinal,day,current['provider_id'],current['model'],reservation,dumps(price),stamp,stamp))
            db.execute("UPDATE ai_task SET sent_at_ms=COALESCE(sent_at_ms,?),cost_state='pending' WHERE task_id=?",(stamp,task['task_id']))
            settle_parent(db,task['task_id'])
        return {'request_id':request_id}

    def _agent_receipt(self,task,data):
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row=db.execute('SELECT * FROM ai_request_receipt WHERE task_id=? AND ordinal=?',(task['task_id'],data.get('ordinal'))).fetchone()
            if row is None:return {'_error':'internal_error'}
            price=json.loads(row['price_json']);usage=data.get('usage') or {};amount=None;state='pending'
            if _usage_valid(usage):
                amount=estimated_nusd(row['provider_id'],row['model'],usage['input_tokens'],usage['output_tokens'],usage.get('cached_tokens') or 0,usage.get('cache_write_tokens') or 0,rates=price['price_rates'])
                state='estimated'
            if price.get('web_policy'):
                accounting=data.get('web_accounting') or {};price['web_accounting']=accounting
                if amount is not None:
                    price['known_base_cost_nusd']=amount
                    count=accounting.get('search_call_count')
                    if (accounting.get('complete') is True and type(count)is int and 0<=count<=1
                            and (accounting.get('used') is False or accounting.get('search_content_in_input') is True)):
                        amount+=count*price['web_policy']['tool_nusd']
                    else:amount,state=None,'pending'
            db.execute('UPDATE ai_request_receipt SET state=?,cost_nusd=?,cost_state=?,usage_json=?,price_json=?,finished_at_ms=?,reason_code=? WHERE request_id=?',
                       ('failed' if data.get('reason_code') else 'completed',amount,state,dumps(usage),dumps(price),now_ms(),data.get('reason_code'),row['request_id']))
            settle_parent(db,task['task_id'])
        return {'ok':True}

    def _agent_tool(self,task,data):
        name=data.get('name');args=data.get('args');call_id=data.get('call_id')
        if not isinstance(name,str) or not isinstance(args,dict):
            return {'_error':'invalid_tool_arguments'}
        with connect() as db:
            raw=db.execute('SELECT request_json FROM ai_task WHERE task_id=?',(task['task_id'],)).fetchone()
        request=json.loads(raw['request_json']) if raw else {}
        diagnostic={}
        try:classify_frozen_read(request,name,args,diagnostic=diagnostic)
        except ValueError:
            self._agent_diagnostic(task,{'stage':'tool_validation','code':diagnostic.get('code','read_executor_arguments'),
                'path':'tool.'+diagnostic.get('path','arguments')})
            return {'_error':'invalid_tool_arguments'}
        if request.get('scope_denied') or not ai_scope.scope_for(request)['resources_allowed']:return ai_scope.denial()
        original_args = args
        args = ai_observation.read_arguments(request, name, args)
        executed=self.agent_state.setdefault('local_tool_calls',[])
        try:gap=assess_tool(request['round_protocol'],executed,name,args)
        except ValueError:return {'_error':'invalid_tool_arguments'}
        self.agent_state['tool_calls'].append({'name':name,'args':original_args,'call_id':call_id})
        # A second identical call can refer to this turn's verified result.
        # No cross-turn cache, extra evidence, quota use or second data read.
        identity = digest([name, args])
        prior = self.agent_state.get('read_references', {}).get(identity)
        if ai_observation.excluded(request, name, args):
            gap = ai_observation.gap(name, request['page_anchor']['observation'])
        elif prior is not None:
            gap = {'ok': True, 'state': 'reused', 'tool_name': name, 'date': prior['date'],
                   'source_call_id': prior['call_id'], 'summary': '本轮同一条件已查，沿用对应读取及其缺口，勿重复计算。',
                   'evidence': [], 'metrics': [], 'gaps': [], 'source_bindings': {}}
        if gap is not None:
            result=gap
            if result.get('state') != 'reused':
                self.agent_state['force_summary']=True
        else:
            with connect() as db:append_event(db,task,'tool',{'name':name,'call_id':call_id,'state':'running','label':'正在查询本地资料'})
            from app.services.ai_read_tools import execute_read_tool
            anchor=request['page_anchor']
            if (name=='read_market_overview' and request.get('review_forecast') is True
                    and request.get('initial_market_overview_read') is True
                    and (request.get('semantic_scope') or {}).get('semantic_purpose')=='market_review'):
                anchor={**anchor,'forecast_model':(task['provider_id'], task['model'])}
            result=execute_read_tool(name,args,page_context=anchor,fallback_context=request.get('fallback_context'),
                                     **_auction_read_options(request,name,args))
            if args is not original_args and isinstance(result.get('summary'), dict):
                result['summary']['date_binding'] = {'requested': 'latest', 'selected_day': args['date']}
            ai_observation.remember_cutoff(anchor, result)
            if anchor.get('observation'):
                self.agent_state['page_anchor']['observation'] = anchor['observation']
            if (result.get('ok') and request['round_protocol'].get('version')=='ai-agent-round-v5'
                    and request['round_protocol'].get('input_policy')=='evidence-input-v1'):
                self.agent_state.setdefault('read_references', {})[identity] = {'date':result.get('date'), 'call_id':call_id}
            executed.append({'name':name,'args':args})
            if len(executed)>=tool_budget(request['round_protocol'])['max_reads']:
                self.agent_state['force_summary']=True
        tool_bytes=len(dumps(result).encode())
        if tool_bytes > 24576 and args is not original_args and isinstance(result.get('summary'), dict):
            # Original intent is also in tool_calls. Do not trade a bar for this optional hint.
            result['summary'].pop('date_binding', None)
            tool_bytes = len(dumps(result).encode())
        if tool_bytes>24576:
            self.agent_state.setdefault('input_checks', []).append({
                'stage':'tool', 'input_bytes':tool_bytes, 'original_bytes':tool_bytes,
                'limit_bytes':24576, 'fits':False})
            return {'_error':'stream_limit'}
        self.agent_state['tool_results'].append(result)
        state=result.get('state','unknown');date=result.get('date')
        label='本轮该项未读取，正在整理已取得资料' if gap is not None else '已读取本地资料' if result.get('ok') else '本地查询已返回缺口'
        if state == 'reused':
            label = '同一条件已查，沿用本轮资料'
        elif result.get('reason_code') == 'observation_cutoff':
            label = '超出回放截止，已排除此项'
        trace={'name':name,'call_id':call_id,'state':state,'date':date,'summary':label}
        self.agent_state['tool_traces'].append(trace)
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            current=db.execute('SELECT cancel_requested,session_id FROM ai_task WHERE task_id=?',(task['task_id'],)).fetchone()
            if current is None or current['cancel_requested']:return {'_error':'cancelled'}
            if name in ('read_stock_research', 'read_stock_trend'):
                _bind_stock_anchor(db, current['session_id'], result)
            append_event(db,task,'tool',{**trace,'label':label})
            request['agent_state']=self.agent_state
            db.execute('UPDATE ai_task SET request_json=? WHERE task_id=?',(dumps(request),task['task_id']))
        return result

    def _agent_stock_plan(self,task,data):
        """Accept the model's domain route before any proposed data is read.

        Routing shares the ordinary first planning request. It is not another
        classifier request and it cannot change concrete tool/cost permissions.
        """
        from app.services import ai_scope_semantic as semantic
        with connect() as db:
            row=db.execute('SELECT request_json,cancel_requested FROM ai_task WHERE task_id=?',(task['task_id'],)).fetchone()
            first=db.execute('SELECT state FROM ai_request_receipt WHERE task_id=? AND ordinal=1',(task['task_id'],)).fetchone()
        if row is None or row['cancel_requested']:return {'_error':'cancelled'}
        request=json.loads(row['request_json'])
        if (request.get('round_protocol') or {}).get('version')!=semantic.ROUND_VERSION:
            self._agent_diagnostic(task,{'stage':'runtime_plan','code':'protocol','path':'round_protocol'})
            return {'_error':'invalid_tool_arguments'}
        if request.get('accepted_stock_plan') is not None:
            self._agent_diagnostic(task,{'stage':'runtime_plan','code':'plan_already_accepted','path':'request.accepted_stock_plan'})
            return {'_error':'invalid_tool_arguments'}
        if first is None or first['state']!='completed':
            self._agent_diagnostic(task,{'stage':'runtime_plan','code':'receipt_not_completed','path':'request.receipt'})
            return {'_error':'invalid_tool_arguments'}
        diagnostic={};accepted=semantic.validate_plan(request,data.get('args'),diagnostic=diagnostic)
        if accepted.get('ok') is not True:
            self._agent_diagnostic(task,diagnostic)
            return accepted
        call_id=data.get('call_id')
        if not isinstance(call_id,str) or not 1<=len(call_id)<=200:
            self._agent_diagnostic(task,{'stage':'runtime_plan','code':'call_id','path':'response.function_call.call_id'})
            return {'_error':'invalid_tool_arguments'}
        request['accepted_stock_plan']=accepted['accepted_plan'];request['semantic_scope']=accepted['scope']
        request['scope']=accepted['scope'];request['agent_state']=self.agent_state
        self.agent_state['tool_calls'].append({'name':'plan_stock_task','args':accepted['accepted_plan'],'call_id':call_id})
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            current=db.execute('SELECT request_json,cancel_requested FROM ai_task WHERE task_id=?',(task['task_id'],)).fetchone()
            if current is None or current['cancel_requested']:return {'_error':'cancelled'}
            if json.loads(current['request_json']).get('accepted_stock_plan') is not None:return {'_error':'invalid_tool_arguments'}
            db.execute('UPDATE ai_task SET request_json=? WHERE task_id=?',(dumps(request),task['task_id']))
        outputs=[]
        reads=ai_observation.planned_reads(request, accepted['reads'], accepted['scope'])
        overview=None
        if request.get('initial_news_read') is True and accepted['scope']['resources_allowed']:
            from app.services.ai_news_context import TOOL_ARGS, TOOL_NAME
            reads=[{'name':TOOL_NAME,'arguments':TOOL_ARGS},*[read for read in reads if read['name']!=TOOL_NAME]]
        elif (request.get('initial_index_read') is True and accepted['scope'].get('semantic_purpose')=='market_review'
              and not accepted['scope'].get('validated_stock_focus')
              and request['page_anchor']['index_id'] in accepted['scope']['current_text'].upper()):
            reads=[{'name':'read_index_trend','arguments':{'scope':'selected_index'}},
                   *[read for read in reads if read['name']!='read_index_trend']]
        elif (request.get('initial_market_overview_read') is True
              and accepted['scope'].get('semantic_purpose')=='market_review'):
            from app.services.ai_full_market_review import TOOL_ARGS, TOOL_NAME
            reads=[{'name':TOOL_NAME,'arguments':TOOL_ARGS},*[read for read in reads if read['name']!=TOOL_NAME]]
        elif detailed_market_review(request):
            from app.services.ai_full_market_review import TOOL_NAME
            reads=sorted(reads,key=lambda read: read['name']!=TOOL_NAME)
        for index,read in enumerate(reads):
            if overview and _covered_overview_read(read,overview,request):
                continue
            nested_id=call_id[:160]+':read:'+str(index+1)
            prior=len(self.agent_state.get('local_tool_calls',[]))
            result=self._agent_tool(task,{'name':read['name'],'args':read['arguments'],'call_id':nested_id})
            if result.get('_error'):return result
            if detailed_market_review(request) and read['name']=='read_market_overview':
                overview=result
            outputs.append({'name':read['name'],'args':read['arguments'],'call_id':nested_id,'result':result,
                            'executed':len(self.agent_state.get('local_tool_calls',[]))>prior})
        web_plan=accepted['web_plan'];web_gap=None
        if accepted.get('web_blocked_by_local_only'):
            web_gap={'ok':False, 'state':'not_read', 'tool_name':'web_search',
                     'reason_code':'local_data_only','summary':'按本轮资料范围只读取站内资料，没有进行网络检索。'}
        if web_plan:
            if self.agent_state.get('force_summary'):
                web_gap={'ok':False,'state':'not_read','reason_code':'tool_budget_exhausted',
                         'summary':'本轮未进行网络查询，请依据已取得资料回答。'}
                web_plan=None
            elif not ai_web.supported(task['provider_id'],task['model']):
                web_gap={'ok':False,'state':'not_read','reason_code':'web_search_unavailable',
                         'summary':'当前模型尚未接通原生联网查询，不能据此说本地数据不存在。'}
                web_plan=None
            else:
                request['accepted_web_plan']=web_plan;self.agent_state['web_request']=web_plan
        if web_gap:
            web_gap['tool_name']='web_search'
            self.agent_state['tool_results'].append(web_gap)
        # _agent_tool persists its counters/results. Re-read it so the domain
        # plan handshake never overwrites a completed read's state or anchor.
        with connect() as db:
            raw=db.execute('SELECT request_json,cancel_requested FROM ai_task WHERE task_id=?',(task['task_id'],)).fetchone()
            if raw is None or raw['cancel_requested']:return {'_error':'cancelled'}
            updated=json.loads(raw['request_json']);updated['agent_state']=self.agent_state
            if web_plan:updated['accepted_web_plan']=web_plan
            db.execute('UPDATE ai_task SET request_json=? WHERE task_id=?',(dumps(updated),task['task_id']))
        return {'ok':True,'scope':accepted['scope'],'tool_results':outputs,'web_plan':web_plan,
                'web_gap':web_gap,'reply':accepted['reply'],'force_summary':bool(self.agent_state.get('force_summary')),
                'accepted_plan':accepted['accepted_plan']}

    def _drain_agent(self,task_id):
        if self.agent_bridge is None:return
        with connect() as db:
            raw=db.execute('SELECT * FROM ai_task WHERE task_id=?',(task_id,)).fetchone()
        if raw is None:return
        task=dict(raw)
        for _ in range(128):
            try:kind,data,reply=self.agent_bridge.queue.get_nowait()
            except queue.Empty:break
            try:
                if self.active and self.active[2].is_set() and kind in ('authorize','read_tool','plan_stock'):
                    result={'_error':'cancelled'}
                elif kind=='input_measurement':
                    self.agent_state.setdefault('input_checks', []).append(data)
                    result={'ok':True}
                elif kind=='authorize':result=self._agent_authorize(task,data)
                elif kind=='receipt':result=self._agent_receipt(task,data)
                elif kind=='read_tool':result=self._agent_tool(task,data)
                elif kind=='plan_stock':result=self._agent_stock_plan(task,data)
                elif kind=='plan_diagnostic':result=self._agent_diagnostic(task,data)
                elif kind=='plan_web':
                    with connect() as db:
                        raw=db.execute('SELECT request_json FROM ai_task WHERE task_id=?',(task_id,)).fetchone()
                        request=json.loads(raw['request_json']);plan={key:data.get(key) for key in ('query','reason','purpose','user_quote')}
                        permitted=not request.get('scope_denied') and ai_scope.authorize_plan(request,plan)
                        accepted=permitted and not self.agent_state.get('force_summary')
                        if accepted:
                            request['accepted_web_plan']=plan;self.agent_state['web_request']=plan
                            result={'ok':True,'state':'planned'}
                        elif not permitted:
                            request['scope_denied']=True
                            result=ai_scope.denial(local_only=ai_scope.scope_for(request)['local_only'])
                        else:
                            summary='本轮未进行网络查询。请依据已经取得的资料直接回答，并说明仍未取得的具体资料；不要再申请查询。'
                            label='本轮未进行网络查询，正在整理已取得资料'
                            result={'ok':False,'state':'not_read','reason_code':'tool_budget_exhausted',
                                    'tool_name':'request_web_search','date':None,'summary':summary,
                                    'source':[],'evidence':[],'metrics':[],
                                    'gaps':[{'capability':'web_search','state':'not_read','reason':summary}]}
                            trace={'name':'request_web_search','call_id':data.get('call_id'),
                                   'state':'not_read','date':None,'summary':label}
                            self.agent_state['tool_results'].append(result)
                            self.agent_state['tool_traces'].append(trace)
                            append_event(db,task,'tool',{**trace,'label':label})
                        self.agent_state['tool_calls'].append({'name':'request_web_search','call_id':data.get('call_id'),'args':plan,'accepted':accepted})
                        request['agent_state']=self.agent_state
                        db.execute('UPDATE ai_task SET request_json=? WHERE task_id=?',(dumps(request),task_id))
                elif kind in ('delta','status','tool'):
                    if kind=='delta':
                        text=self.agent_state['text']+data.get('text','')
                        if len(text.encode())>MAX_TEXT_BYTES:raise ValueError('stream_limit')
                    with connect() as db:append_event(db,task,kind,data)
                    if kind=='delta':self.agent_state['text']=text
                    result={'ok':True}
                else:result={'_error':'internal_error'}
            except Exception as error:
                if kind=='plan_stock':
                    self._agent_diagnostic(task,{'stage':'ipc','code':'ipc_rejected','path':'ipc.plan_stock'})
                code=str(error) if str(error) in service.MESSAGES else 'internal_error'
                result={'_error':code}
                with connect() as db:db.execute('UPDATE ai_task SET cancel_requested=1,reason_code=? WHERE task_id=?',(code,task_id))
                if self.active:self.active[2].set()
            if reply is not None and not reply.done():reply.set_result(result)

    def _finish_agent(self,identifier,future):
        from app.adapters.ai_responses import ProviderError
        # The producer can finish (including its finally/flush) between the
        # preceding drain and future.done(). No more events can follow it now.
        if self.agent_bridge is not None and not self.agent_bridge.queue.empty():
            self._drain_agent(identifier)
        reason=None;response={}
        try:response=future.result()
        except ProviderError as error:reason=error.reason_code
        except Exception:reason='internal_error'
        if not isinstance(response,dict):
            response={};reason='invalid_response'
        # Verify bounded local observations before entering the ledger write
        # transaction. Never reinterpret source prose, touch a provider or
        # shift a citation's offsets in the stored original answer.
        from app.services import ai_answer_review, ai_facts
        source = self.agent_state or {}
        review = None
        if (source.get('round_protocol') or {}).get('fact_policy') == ai_facts.VERSION and source.get('text'):
            context = (response.get('output') or {}).get('source_context') or {}
            try:
                review = ai_answer_review.review(source['text'], source.get('tool_results', []),
                                                 source.get('page_anchor') or {}, (context.get('web') or {}).get('used'),
                                                 request_date=(source.get('request_time') or {}).get('request_date_bj'),
                                                 include_stocks=source['round_protocol'].get('stock_policy') == ai_facts.STOCK_POLICY)
            except (ValueError, TypeError, AttributeError, KeyError, ArithmeticError, IndexError):
                review = {'version':ai_facts.VERSION, 'state':'review', 'facts':[], 'gap_count':0,
                          'referenced_ids':[], 'issues':[{'code':'unavailable','level':'review','fact_ids':[],
                                                        'message':'本轮未能完成数据核对，请查阅原始资料。'}]}
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            raw=db.execute('SELECT * FROM ai_task WHERE task_id=?',(identifier,)).fetchone()
            if raw is None:return
            task=dict(raw)
            if task['state']!='running':return
            row,limits=service._provider(db,task['provider_id']),service._limits(db)
            if task['cancel_requested']:reason=task['reason_code'] or 'cancelled'
            elif not row['enabled'] or service.config_signature(row,limits)!=task['config_signature']:reason='configuration_changed'
            output=response.get('output')
            source=self.agent_state or {}
            if (not isinstance(output,dict) or output.get('response_type')!='agent_answer'
                    or output.get('partial') or not isinstance(output.get('text'),str)
                    or not output['text'].strip() or output['text']!=source.get('text')):
                reason=reason or 'invalid_output'
            if reason:
                output={'response_type':'agent_answer','text':source.get('text') or service.MESSAGES.get(reason,'本次回答未完成'),
                        'citations':[],'sources':[],'tool_traces':source.get('tool_traces',[]),
                        'source_context':{'page_anchor':source.get('page_anchor',{}),'request_time':source.get('request_time',{}),
                            'tool_results':source.get('tool_results',[]),'web':{'allowed':False,'used':False,'validation':'native_citations_only'}},
                        'round_protocol':source.get('round_protocol',{}),
                        'used_context':{key:source.get(key) for key in ('seed_messages','tool_schemas','tool_calls','web_request')}}
            output['partial']=reason is not None
            text=output['text']
            request=json.loads(task['request_json'])
            if (source.get('page_anchor') or {}).get('observation'):
                output.setdefault('source_context', {})['page_anchor'] = source['page_anchor']
            if source.get('input_checks'):
                output.setdefault('source_context',{})['input_checks']=source['input_checks']
            if review:
                output.setdefault('source_context', {})['answer_review'] = review
            output,reduced=_archive(output,request)
            if reduced:reason=reason or 'archive_limit'
            state='completed' if reason is None else 'cancelled' if reason=='cancelled' else 'failed'
            stamp=now_ms();message_id=new_id('ai-message')
            forecast = 'not_completed' if request.get('review_forecast') is True else 'not_requested'
            if task['session_id']:
                db.execute('INSERT INTO ai_message VALUES(?,?,?,?,?,?,?,?)',(message_id,task['session_id'],identifier,'assistant',text,dumps(output),state,stamp))
                if (state=='completed' and not output['partial'] and request.get('review_forecast') is True
                        and (review or {}).get('state') not in ('conflict','review')):
                    from app.services.review_forecast import remember
                    forecast = remember(db, task, message_id, text, stamp, self.agent_state, response.get('response_model'))
                elif state=='completed' and request.get('review_forecast') is True:
                    forecast = 'answer_review'
                db.execute('UPDATE ai_session SET updated_at_ms=?,expires_at_ms=? WHERE session_id=?',(stamp,stamp+service.SESSION_TTL,task['session_id']))
            if reason:
                db.execute("UPDATE ai_request_receipt SET state='failed',finished_at_ms=?,reason_code=? WHERE task_id=? AND state='sent'",(stamp,reason,identifier))
            metadata=json.loads(task['result_json']);metadata['message_id']=message_id
            metadata['execution_request_time']=(self.agent_state or {}).get('request_time')
            metadata['forecast_status'] = forecast
            metadata['source_summary'] = ai_receipts.source_summary(source)
            metadata['failed_stage'] = ai_receipts.failed_stage(source, reason, task['sent_at_ms'])
            db.execute("UPDATE ai_task SET state=?,reason_code=?,finished_at_ms=?,result_json=?,response_model=?,request_json='{}',credential_ref='' WHERE task_id=?",(state,reason,stamp,dumps(metadata),response.get('response_model'),identifier))
            settle_parent(db,identifier)
            if reason:append_event(db,task,'error',{'reason_code':reason,'message':service.MESSAGES.get(reason,'本次回答未完成')})
            append_event(db,task,'done',{'state':state,'message_id':message_id})
        self.agent_bridge=None;self.agent_state=None

    def _recover_agents(self,db):
        for raw in db.execute("SELECT * FROM ai_task WHERE state='running' AND json_extract(result_json,'$.agent')=1").fetchall():
            task=dict(raw);sent=db.execute('SELECT 1 FROM ai_request_receipt WHERE task_id=? AND sent_at_ms IS NOT NULL',(task['task_id'],)).fetchone()
            if not sent:
                if task['cancel_requested']:
                    db.execute("""UPDATE ai_task SET state='cancelled',owner=NULL,finished_at_ms=?,
                        reason_code=COALESCE(reason_code,'cancelled'),request_json='{}',credential_ref='',
                        cost_state='not_sent',reservation_nusd=0 WHERE task_id=?""",(now_ms(),task['task_id']))
                else:
                    db.execute("UPDATE ai_task SET state='queued',owner=NULL,started_at_ms=NULL WHERE task_id=?",(task['task_id'],))
                continue
            request=json.loads(task['request_json']);source=request.get('agent_state') or {}
            text=''.join(json.loads(row[0]).get('text','') for row in db.execute("SELECT data_json FROM ai_task_event WHERE task_id=? AND kind='delta' ORDER BY seq",(task['task_id'],)))
            output={'response_type':'agent_answer','text':text or service.MESSAGES['interrupted_manual_retry'],'partial':True,
                    'source_context':{'page_anchor':request.get('page_anchor',{}),'request_time':request.get('request_time',{}),'tool_results':source.get('tool_results',[])},
                    'tool_traces':source.get('tool_traces',[]),'citations':[],'sources':[],'round_protocol':request.get('round_protocol',{}),
                    'used_context':{key:source.get(key,request.get(key)) for key in ('seed_messages','tool_schemas','tool_calls','web_request')}}
            if source.get('input_checks'):
                output['source_context']['input_checks'] = source['input_checks']
            message_id=new_id('ai-message');stamp=now_ms()
            text=output['text']
            output,_=_archive(output,request)
            if task['session_id']:db.execute('INSERT INTO ai_message VALUES(?,?,?,?,?,?,?,?)',(message_id,task['session_id'],task['task_id'],'assistant',text,dumps(output),'interrupted_manual_retry',stamp))
            db.execute("UPDATE ai_request_receipt SET state='interrupted',finished_at_ms=?,reason_code='interrupted_manual_retry' WHERE task_id=? AND state='sent'",(stamp,task['task_id']))
            meta=json.loads(task['result_json']);meta['message_id']=message_id
            meta['forecast_status']='not_completed' if request.get('review_forecast') else 'not_requested'
            meta['source_summary']=ai_receipts.source_summary(source)
            meta['failed_stage']=ai_receipts.failed_stage(source,'interrupted_manual_retry',task['sent_at_ms'])
            db.execute("UPDATE ai_task SET state='interrupted_manual_retry',reason_code='interrupted_manual_retry',finished_at_ms=?,result_json=?,request_json='{}',credential_ref='' WHERE task_id=?",(stamp,dumps(meta),task['task_id']))
            settle_parent(db,task['task_id'])
            append_event(db,task,'done',{'state':'interrupted_manual_retry','message_id':message_id})

    def _cleanup_agent_events(self,db):
        db.execute("DELETE FROM ai_task_event WHERE task_id IN (SELECT task_id FROM ai_task t WHERE finished_at_ms<? AND state NOT IN ('queued','running') AND EXISTS(SELECT 1 FROM ai_task_event e WHERE e.task_id=t.task_id) ORDER BY finished_at_ms LIMIT 50)",(now_ms()-EVENT_TTL,))
