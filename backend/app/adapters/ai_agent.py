"""Bounded stateless Responses tool loop. IO thread never reads SQLite/files."""
from __future__ import annotations
import asyncio
from concurrent.futures import Future
import json
import os
import queue
import time
import uuid
import httpx
from app.adapters.ai_responses import BASE_URLS, ProviderError, error_code, limit_reason, usage_of
from app.services.ai_catalog import (MAX_RESPONSE_BYTES, MAX_AGENT_OUTPUT_TOKENS,
                                    DETAILED_MARKET_REVIEW_SECONDS, detailed_market_review,
                                    request_max_output)
from app.services import ai_web, ai_scope, ai_attachments as files, ai_input_budget, ai_facts
from app.services.ai_tool_budget import assess_tool, classify_tool, tool_budget
from app.services.ai_agent_protocol import FINALIZE_SYSTEM_PROMPT, planner_messages
from app.services.ai_scope_semantic import classify_frozen_read

BASE_STREAM_BYTES=4*MAX_RESPONSE_BYTES
# A short delta may carry IDs, indexes and sequence metadata many times
# larger than its text. Keep that wire allowance separate from useful content.
SSE_BYTES_PER_OUTPUT_TOKEN=1024
STREAM_FLUSH_SECONDS=.25
MAX_TEXT_BYTES=64*1024


class _SSEFrames:
    """Bound incomplete lines and whole events, not HTTP transport chunks."""
    def __init__(self):
        self.line=bytearray()
        self.data=[]
        self.data_bytes=0
        self.event=b''

    def feed(self,chunk):
        offset=0
        while offset<len(chunk):
            newline=chunk.find(b'\n',offset)
            end=len(chunk) if newline<0 else newline
            if len(self.line)+end-offset>MAX_RESPONSE_BYTES:
                raise ProviderError('response_too_large')
            self.line.extend(memoryview(chunk)[offset:end])
            if newline<0:return
            offset=newline+1
            line=bytes(self.line).removesuffix(b'\r')
            self.line.clear()
            if line.startswith(b'event:'):
                self.event=line[6:].removeprefix(b' ')
            elif line.startswith(b'data:'):
                part=line[5:].removeprefix(b' ')
                self.data_bytes+=len(part)+bool(self.data)
                if self.data_bytes>MAX_RESPONSE_BYTES:
                    raise ProviderError('response_too_large')
                self.data.append(part)
            elif not line:
                event,self.event=self.event,b''
                if not self.data:continue
                data=b'\n'.join(self.data)
                self.data.clear()
                self.data_bytes=0
                yield event,data


def _emit_delta(bridge,text):
    # A JSON-escaped character takes at most six bytes here. Keep every local
    # event under its 8 KiB envelope even if one provider delta is very large.
    for start in range(0,len(text),1024):
        bridge.emit('delta',{'text':text[start:start+1024]})


class AgentBridge:
    def __init__(self):
        self.queue=queue.Queue(maxsize=128)
    def emit(self,kind,data):
        try:self.queue.put_nowait((kind,data,None))
        except queue.Full:raise ProviderError('stream_limit') from None
    async def exchange(self,kind,data,cancel):
        response=Future()
        try:self.queue.put_nowait((kind,data,response))
        except queue.Full:raise ProviderError('stream_limit') from None
        while not response.done():
            if cancel.is_set():raise ProviderError('cancelled')
            await asyncio.sleep(.02)
        result=response.result()
        if isinstance(result,dict) and result.get('_error'):
            raise ProviderError(result['_error'])
        return result


def payload_for(request,items,tools,*,planning=False):
    payload={'model':request['model'],'input':files.clean_input(items),'stream':True,'store':False,
             'reasoning':{'effort':'low' if request['provider_id']=='openai' else 'none'},
             'max_output_tokens':request_max_output(request['provider_id'],request,planning=planning),
             'tools':tools,'parallel_tool_calls':request['provider_id']=='openai' and bool(tools) and not any(tool.get('type')=='web_search' for tool in tools)}
    if request['provider_id']=='openai':
        payload['include']=['reasoning.encrypted_content']
        if not planning and (request.get('round_protocol') or {}).get('text_verbosity') == 'low':
            payload['text'] = {'verbosity': 'low'}
    if any(tool.get('type')=='web_search' for tool in tools):
        payload.update(max_tool_calls=1,tool_choice='required')
        payload.setdefault('include',[]).append('web_search_call.action.sources')
    if planning:
        payload.update(tool_choice='required',parallel_tool_calls=False)
    return payload


def _terminal_output(kind, body):
    """An event name, the response and its own messages must agree on completion."""
    usage = usage_of(body)
    limits = ('length', 'max_tokens', 'max_output_tokens')
    parts = []
    output = body.get('output', [])
    if not isinstance(output, list):
        raise ProviderError('invalid_response', usage=usage)
    signals = [body]
    has_call = False
    refused = False
    for item in output:
        if not isinstance(item, dict):
            raise ProviderError('invalid_response', usage=usage)
        if item.get('type') not in ('message', 'function_call'):
            # Hosted search attempts have their own stricter source checks.
            continue
        signals.append(item)
        if item.get('type') != 'message':
            has_call = True
            continue
        if item.get('role', 'assistant') != 'assistant' or not isinstance(item.get('content'), list):
            raise ProviderError('invalid_response', usage=usage)
        for part in item['content']:
            if not isinstance(part, dict):
                raise ProviderError('invalid_response', usage=usage)
            if part.get('type') == 'refusal':
                refused = True
            elif part.get('type') == 'output_text':
                if not isinstance(part.get('text'), str):
                    raise ProviderError('invalid_response', usage=usage)
                signals.append(part)
                parts.append(part['text'])
    incomplete = kind != 'response.completed' or body.get('status') != 'completed'
    truncated = False
    for signal in signals:
        finish = signal.get('finish_reason')
        details = signal.get('incomplete_details')
        cause = details.get('reason') if isinstance(details, dict) else None
        if 'content_filter' in (finish, cause):
            refused = True
        if finish in limits or cause in limits:
            truncated = True
        if (signal.get('status', 'completed') != 'completed' or signal.get('error') or details
                or (finish not in (None, 'stop') and not (has_call and finish in ('tool_calls', 'function_call')))):
            incomplete = True
    if refused:
        return '', 'refusal'
    reason = 'output_truncated' if truncated else 'incomplete_response' if incomplete else None
    return ''.join(parts), reason


async def stream_response(client,path,payload,cancel,bridge,*,emit_text=True,text_limit=MAX_TEXT_BYTES,
                          legacy_tool_progress=False):
    body=None;items={};wire=0;frames=_SSEFrames()
    token_limit=payload.get('max_output_tokens')
    allowed_tokens=max(0,min(MAX_AGENT_OUTPUT_TOKENS,token_limit)) if type(token_limit) is int else 0
    wire_limit=BASE_STREAM_BYTES+allowed_tokens*SSE_BYTES_PER_OUTPUT_TOKEN
    pending='';text='';text_bytes=0;last_flush=time.monotonic()
    def flush():
        nonlocal pending,last_flush
        if pending:
            if emit_text:_emit_delta(bridge,pending)
            pending=''
        last_flush=time.monotonic()
    def receive(delta, usage=None):
        nonlocal pending,text,text_bytes
        try:
            raw=delta.encode()
        except UnicodeError:
            raise ProviderError('invalid_response',usage=usage) from None
        room=text_limit-text_bytes
        if len(raw)>room:
            # A single event can contain the entire answer. Keep a valid UTF-8
            # prefix even when the next character would exceed the round limit.
            pending+=raw[:room].decode('utf-8',errors='ignore')
            flush()
            raise ProviderError('stream_limit',usage=usage)
        text_bytes+=len(raw)
        pending+=delta;text+=delta
        if time.monotonic()-last_flush>=STREAM_FLUSH_SECONDS or len(pending.encode())>=1024:flush()
    async def pulse():
        while True:
            await asyncio.sleep(STREAM_FLUSH_SECONDS)
            flush()
    flusher=asyncio.create_task(pulse())
    try:
        async with client.stream('POST',path,json=payload) as response:
            if response.status_code>=400:
                raw=bytearray()
                async for chunk in response.aiter_bytes():
                    if len(raw)+len(chunk)>MAX_RESPONSE_BYTES:raise ProviderError('response_too_large')
                    raw.extend(chunk)
                try:error=json.loads(raw)
                except ValueError:error={}
                raise ProviderError(error_code(response.status_code,error))
            if not 200<=response.status_code<300:raise ProviderError('provider_error')
            async for chunk in response.aiter_bytes():
                if cancel.is_set():raise ProviderError('cancelled')
                wire+=len(chunk)
                if wire>wire_limit:raise ProviderError('response_too_large')
                for event_name,data in frames.feed(chunk):
                    if data==b'[DONE]':raise ProviderError('incomplete_response')
                    try:event=json.loads(data.decode('utf-8'))
                    except ValueError:raise ProviderError('invalid_response') from None
                    if not isinstance(event,dict):raise ProviderError('invalid_response')
                    kind=event.get('type')
                    if event_name not in (b'',b'message') and event_name!=str(kind).encode():
                        raise ProviderError('invalid_response')
                    if kind=='response.output_text.delta':
                        delta=event.get('delta')
                        if not isinstance(delta,str):raise ProviderError('invalid_response')
                        receive(delta)
                    elif kind=='response.output_item.done':
                        item=event.get('item');index=event.get('output_index')
                        if isinstance(item,dict) and type(index)is int:items[index]=item
                    elif kind in ('response.completed','response.incomplete','response.failed','response.cancelled'):
                        body=event.get('response')
                        if not isinstance(body,dict):raise ProviderError('invalid_response')
                        break
                    elif kind=='error':
                        raise ProviderError(limit_reason(event.get('error')) or limit_reason(event) or 'provider_error')
                if body is not None:break
    finally:
        flusher.cancel()
        try:await flusher
        except (asyncio.CancelledError,Exception):pass
        flush()
    if body is None:raise ProviderError('incomplete_response')
    if kind == 'response.failed':
        reason = limit_reason(body.get('error'))
        if reason:
            raise ProviderError(reason, usage=usage_of(body))
    final,reason=_terminal_output(kind,body)
    # The completed response is authoritative, including ordering and statuses.
    # A prior output_item.done must not replace it by index. Supplement only a
    # missing encrypted reasoning field from the exact same stable item ID.
    reasoning={item.get('id'):item for item in items.values()
               if item.get('type')=='reasoning' and isinstance(item.get('id'),str)}
    for item in body.get('output',[]):
        if item.get('type')=='reasoning' and 'encrypted_content' not in item:
            encrypted=reasoning.get(item.get('id'),{}).get('encrypted_content')
            if isinstance(encrypted,str):item['encrypted_content']=encrypted
    if len(json.dumps(body,ensure_ascii=False,separators=(',',':')).encode())>MAX_RESPONSE_BYTES:
        raise ProviderError('response_too_large',usage=usage_of(body))
    if text and text!=final and not reason:
        # The private planner can stream discarded prose. Frozen pre-v5
        # tool-only responses also allowed a visible progress prefix. Neither
        # case can finish the round without a separate confirmed answer.
        types=[item.get('type') for item in body.get('output',[])]
        if not emit_text and not final:
            text=''
        elif not (legacy_tool_progress and 'function_call' in types and 'message' not in types):
            raise ProviderError('invalid_response',usage=usage_of(body))
    if reason=='output_truncated' and text and final.startswith(text):
        # The partial terminal body can contain more than the last flushed
        # delta. A verified extension is still a fragment, never a success.
        receive(final[len(text):],usage_of(body))
        flush()
    elif not text and final:
        receive(final,usage_of(body))
        flush()
    if reason:raise ProviderError(reason,usage=usage_of(body))
    return body,text


async def _run(request,key,cancel,bridge):
    frozen=request['round_protocol'];items=list(request['seed_messages']);local_calls=[];web_planned=False;web_used=False
    local_limits=tool_budget(frozen);force_summary=False;summary_prompt_added=False
    scope=ai_scope.scope_for(request);scope_denied=False
    all_text='';sources=[];citations=[];traces=[];results=[];usages=[];tool_calls=[];web_request=None;query_target=None;web_source_counts={}
    timeout=request['timeout_seconds']
    semantic=frozen.get('version')=='ai-agent-round-v5'
    plan_accepted=not semantic
    async def plan_error(code,path,reason='invalid_tool_arguments'):
        await bridge.exchange('plan_diagnostic',{'stage':'provider_plan','code':code,'path':path},cancel)
        raise ProviderError(reason)
    def answer(body):
        return {'output':{'response_type':'agent_answer','text':all_text,'citations':citations,'sources':sources,
            'source_context':{'page_anchor':request['page_anchor'],'request_time':request['request_time'],
                'submitted_request_time':request.get('submitted_request_time'),'tool_results':results,'scope':scope,
                'web':{'allowed':scope['resources_allowed'] and not scope['local_only'] and ai_web.supported(request['provider_id'],request['model']),
                       'used':web_used,'search_call_count':int(web_used),'queried_at_ms':time.time_ns()//1000000,
                       'requested_as_of':query_target,'page_as_of':request['page_anchor'].get('as_of'),
                       'validation':'native_citations_only',**web_source_counts}},
            'tool_traces':traces,'round_protocol':frozen,
            'used_context':{'seed_messages':files.redact_input(request['seed_messages']),'planner_messages':files.redact_input(request.get('planner_messages') or []),
                            'attachment_bindings':request.get('attachment_bindings',[]),
                            'tool_schemas':request['tool_schemas'],
                            'tool_calls':tool_calls,'web_request':web_request}},'response_model':body.get('model')}
    configured=os.environ.get('SHIXU_AI_AGENT_TIMEOUT_SECONDS')
    if configured in ('60','120'):timeout=int(configured)
    deadline=max(timeout,DETAILED_MARKET_REVIEW_SECONDS) if detailed_market_review(request) else timeout
    async with asyncio.timeout(deadline):
        async with httpx.AsyncClient(base_url=BASE_URLS[request['provider_id']],headers={'Authorization':'Bearer '+key},
            timeout=httpx.Timeout(timeout),trust_env=os.environ.get('SHIXU_AI_SYSTEM_PROXY_ENABLED')=='1',follow_redirects=False) as client:
            for ordinal in range(1,frozen['max_model_requests']+1):
                if cancel.is_set():raise ProviderError('cancelled')
                last=ordinal==frozen['max_model_requests']
                summary_only=force_summary
                tools=[]
                planning=semantic and not plan_accepted
                hosted=not planning and not force_summary and web_planned and not web_used and ai_web.supported(request['provider_id'],request['model'])
                restricted=not planning and ((scope_denied and not scope['local_only']) or scope['state'] in ('outside','unknown'))
                if planning:
                    tools=[request['intent_plan_schema']]
                elif hosted:
                    policy=frozen['web_policy']
                    tools=[{'type':'web_search','filters':{'allowed_domains':policy['allowed_domains']},
                            'search_context_size':'low','return_token_budget':'default'}]
                elif not force_summary and not last and scope['resources_allowed'] and not scope_denied:
                    if len(local_calls)<local_limits['max_reads']:tools=list(request['tool_schemas'])
                    if (ai_web.supported(request['provider_id'],request['model']) and not web_planned
                            and not request.get('continue_from_message_id') and not request.get('local_sources_only')
                            and not request['page_anchor'].get('market_stage')):
                        tools.append(request['web_plan_schema'])
                if force_summary and not summary_prompt_added:
                    items.append({'role':'system','content':frozen.get('finalize_system_prompt') or FINALIZE_SYSTEM_PROMPT})
                    summary_prompt_added=True
                outbound=items
                if planning:
                    # The router receives actual users and verified identity
                    # metadata, not previous assistant prose or local reports.
                    outbound=request.get('planner_messages') or planner_messages(request)
                payload=payload_for(request,outbound,tools,planning=planning)
                if restricted:payload['max_output_tokens']=min(payload['max_output_tokens'],256)
                stage = 'planning' if planning else 'search' if hosted else 'intermediate' if tools else 'final'
                can_compact = not planning and frozen.get('input_policy') == ai_input_budget.POLICY
                payload, measurement = ai_input_budget.measure(
                    payload, frozen['max_input_bytes'], compact=can_compact, allow_omission=not tools or hosted)
                if not measurement['fits'] and can_compact and tools and not hosted:
                    # Reserve the answer before optional further exploration.
                    # The original evidence and each tool-call pair remain intact.
                    final = [*items, {'role':'system','content':frozen.get('finalize_system_prompt') or FINALIZE_SYSTEM_PROMPT}]
                    candidate = payload_for(request,final,[])
                    candidate, reduced = ai_input_budget.measure(candidate, frozen['max_input_bytes'], compact=True)
                    if reduced['fits']:
                        force_summary=summary_only=True
                        payload,measurement=candidate,{**reduced,'closed_reads':True,'original_bytes':measurement['original_bytes']}
                        stage='final'
                bridge.emit('input_measurement', {**measurement, 'ordinal':ordinal, 'stage':stage})
                if not measurement['fits']:raise ProviderError('input_too_large')
                size=measurement['input_bytes']
                await bridge.exchange('authorize',{'ordinal':ordinal,'input_bytes':size,'hosted_web':hosted,'attachment_input_tokens':request.get('attachment_input_tokens',0)},cancel)
                bridge.emit('status',{'state':'running','message':'正在准备回答' if restricted else '正在查询并组织回答'})
                try:
                    body,text=await stream_response(client,'/v1/responses' if request['provider_id']=='openai' else '/responses',
                        payload,cancel,bridge,emit_text=not restricted and not planning,
                        legacy_tool_progress=not semantic,
                        text_limit=MAX_TEXT_BYTES-len(all_text.encode()))
                except ProviderError as error:
                    await bridge.exchange('receipt',{'ordinal':ordinal,'usage':error.usage,'reason_code':error.reason_code},cancel)
                    raise
                usage=usage_of(body);usages.append(usage)
                if restricted and text:
                    # A model ignoring the refusal-only instruction must not
                    # stream unrelated factual content before the guard acts.
                    if (len(text)>220 or not ai_scope._TARGET.search(text) or not any(word in text for word in ('只能','仅','范围','专注'))
                            or ai_scope._OTHER.search(text) or '?' in text or '？' in text):text=ai_scope.DENIED_MESSAGE
                    bridge.emit('delta',{'text':text})
                web_accounting=None
                if hosted:
                    native_request={'web_policy':frozen['web_policy'],'requested_as_of':query_target}
                    try:native=ai_web.native_answer(body,native_request)
                    except ValueError as error:
                        await bridge.exchange('receipt',{'ordinal':ordinal,'usage':usage,'reason_code':str(error)},cancel)
                        raise ProviderError(str(error),usage=usage) from None
                    web_source_counts={key:native['web'][key] for key in ('consulted_source_count','retained_source_count','omitted_unreferenced_source_count','invalid_unreferenced_source_count','duplicate_source_count','ignored_attempt_count','annotation_only_source_count')}
                    base=len(all_text)
                    citations.extend({**cite,'start_index':cite['start_index']+base,'end_index':cite['end_index']+base} for cite in native['citations'])
                    sources.extend(native['sources']);web_used=web_used or native['web']['used']
                    web_accounting={'used':native['web']['used'],'search_call_count':native['web']['search_call_count'],
                                    'complete':True,'search_content_in_input':None}
                await bridge.exchange('receipt',{'ordinal':ordinal,'usage':usage,'web_accounting':web_accounting},cancel)
                function_calls=[item for item in body.get('output',[]) if item.get('type')=='function_call']
                if planning:
                    # Reject the whole response before executing anything if
                    # the provider bypasses or duplicates the semantic plan.
                    if len(function_calls)!=1:await plan_error('first_call_count','response.output')
                    if function_calls[0].get('name')!='plan_stock_task':
                        await plan_error('first_call_name','response.output[].name')
                    call=function_calls[0];call_id=call.get('call_id')
                    if not isinstance(call_id,str) or not 1<=len(call_id)<=200:
                        await plan_error('call_id','response.function_call.call_id','invalid_response')
                    try:args=json.loads(call.get('arguments','{}'))
                    except (ValueError,TypeError):
                        await plan_error('arguments_json','response.function_call.arguments')
                    if not isinstance(args,dict):await plan_error('arguments_object','response.function_call.arguments')
                    result=await bridge.exchange('plan_stock',{'call_id':call_id,'args':args},cancel)
                    if result.get('ok') is not True:
                        await plan_error('runtime_plan_rejected','ipc.plan_stock')
                    scope=result['scope'];plan_accepted=True
                    accepted_plan=result.pop('accepted_plan')
                    request['accepted_stock_plan']=accepted_plan;request['semantic_scope']=scope
                    tool_calls.append({'name':'plan_stock_task','call_id':call_id,'args':accepted_plan})
                    for nested in result.get('tool_results',[]):
                        name,nargs,nid,value=nested['name'],nested['args'],nested['call_id'],nested['result']
                        classify_tool(name,nargs)
                        if nested['executed']:local_calls.append({'name':name,'args':nargs})
                        results.append(value);tool_calls.append({'name':name,'call_id':nid,'args':nargs})
                        traces.append({'name':name,'call_id':nid,'state':value.get('state'),
                                       'date':value.get('date'),'summary':value.get('summary')})
                        if isinstance(value.get('date'),str):query_target=value['date']
                    if result.get('web_gap'):results.append(result['web_gap'])
                    if result.get('web_plan'):
                        web_planned=True;web_request=result['web_plan'];request['accepted_web_plan']=web_request
                    force_summary=bool(result.get('force_summary'))
                    if result.get('reply'):
                        all_text=result['reply'];bridge.emit('delta',{'text':all_text});return answer(body)
                    # Restore normal conversation context only after domain
                    # routing, then provide the paired data/plan output.
                    items.extend(item for item in body.get('output',[])
                                 if item.get('type') in ('function_call','reasoning'))
                    if frozen.get('fact_policy') == ai_facts.VERSION and (facts := ai_facts.model_rows(results, include_stocks=frozen.get('stock_policy') == ai_facts.STOCK_POLICY)):
                        result = {**result, 'local_facts': facts}
                    model_scope = scope
                    if frozen.get('scope_projection') == 'control-flags-v1':
                        model_scope = {k: scope[k] for k in ('state','resources_allowed','local_only','purposes') if k in scope}
                        result = {**result, 'scope':model_scope}
                    items.append({'type':'function_call_output','call_id':call_id,
                                  'output':json.dumps(result,ensure_ascii=False,separators=(',',':'))})
                    items.append({'role':'system','content':'领域计划已经由控制层接受，当前状态：'+json.dumps(model_scope,ensure_ascii=False)+'。请按工具的真实结果继续回答；资料缺口不是领域拒绝。概念和招呼直接自然回答，仍不读取资料。'})
                    continue
                all_text+=text
                if not function_calls:
                    if not text.strip():raise ProviderError('invalid_output')
                    return answer(body)
                if last or summary_only:raise ProviderError('agent_tool_limit')
                items.extend(body.get('output',[]))
                for call in function_calls:
                    name=call.get('name');call_id=call.get('call_id')
                    if not isinstance(call_id,str) or len(call_id)>200:raise ProviderError('invalid_response')
                    try:args=json.loads(call.get('arguments','{}'))
                    except ValueError:raise ProviderError('invalid_tool_arguments') from None
                    if not isinstance(args,dict):raise ProviderError('invalid_tool_arguments')
                    tool_calls.append({'name':name,'call_id':call_id,'args':args})
                    if name=='request_web_search':
                        if web_planned or not ai_web.supported(request['provider_id'],request['model']):raise ProviderError('agent_tool_limit')
                        result=await bridge.exchange('plan_web',{'call_id':call_id,**args},cancel)
                        if result.get('ok') is True:
                            if force_summary:raise ProviderError('invalid_response')
                            web_planned=True;web_request=args
                            bridge.emit('tool',{'name':name,'call_id':call_id,'state':'completed','label':'准备查询网络资料'})
                        elif result.get('state')=='not_read' and result.get('reason_code')=='tool_budget_exhausted':
                            force_summary=True
                            results.append(result)
                        else:scope_denied=True
                    else:
                        try:
                            classify_frozen_read(request,name,args)
                            expected_gap=assess_tool(frozen,local_calls,name,args)
                        except ValueError:
                            raise ProviderError('invalid_tool_arguments') from None
                        result=await bridge.exchange('read_tool',{'name':name,'args':args,'call_id':call_id},cancel)
                        if result.get('state')=='scope_denied':scope_denied=True
                        elif result.get('state') == 'reused':
                            force_summary = True
                        elif result.get('state')=='not_read' and result.get('reason_code') in ('tool_budget_exhausted','observation_cutoff'):
                            # Finish every call in this response, then request only
                            # the answer. A skipped read is not missing source data.
                            force_summary=True
                        elif expected_gap is not None:
                            # Both lanes must use the same execution budget. A
                            # mismatched control response is not publishable data.
                            raise ProviderError('invalid_response')
                        else:
                            local_calls.append({'name':name,'args':args})
                            if len(local_calls)>=local_limits['max_reads']:force_summary=True
                        results.append(result)
                        if name in ('read_market_data','check_data_availability') and isinstance(result.get('date'),str):query_target=result['date']
                    trace={'name':name,'call_id':call_id,'state':result.get('state'),'date':result.get('date'),'summary':result.get('summary')}
                    traces.append(trace)
                    if frozen.get('fact_policy') == ai_facts.VERSION and (facts := ai_facts.model_rows(results, include_stocks=frozen.get('stock_policy') == ai_facts.STOCK_POLICY)):
                        result = {**result, 'local_facts': facts}
                    items.append({'type':'function_call_output','call_id':call_id,'output':json.dumps(result,ensure_ascii=False,separators=(',',':'))})
    raise ProviderError('incomplete_response')


async def _supervise(request,key,cancel,bridge):
    task=asyncio.create_task(_run(request,key,cancel,bridge))
    try:
        while not task.done():
            if cancel.is_set():raise ProviderError('cancelled')
            await asyncio.wait({task},timeout=.1)
        return task.result()
    finally:
        if not task.done():
            task.cancel()
            try:await task
            except (asyncio.CancelledError,Exception):pass


def perform_agent(request,key,cancel,bridge):
    try:return asyncio.run(_supervise(request,key,cancel,bridge))
    except ProviderError:raise
    except (TimeoutError,httpx.TimeoutException):raise ProviderError('timeout') from None
    except (httpx.HTTPError,OSError):raise ProviderError('network_error') from None
    except Exception:raise ProviderError('invalid_response') from None
