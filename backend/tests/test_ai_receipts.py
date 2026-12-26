"""Only isolated SQLite and an in-memory HTTP transport are used here."""
from decimal import Decimal
import json
import httpx
import pytest

from app import core
from app.services import ai_read_tools, ai_service, ai_receipts
from app.services.ai_runtime import AIRuntime
from test_ai_agent_round import modern_agent_client as client, create, complete, final, function, mock_network
from test_ai_semantic_round import fixture_result, market_read, planned
from test_ai_service import drive, enable, fake

PREFIX = '/api/v1/ai'


def test_lost_ack_recovery_status_and_unsent_cancellation_never_dispatch(client):
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime,'openai')
        payload = {'request_key':'qa-lost-acknowledgment-unique-key'}
        def lookup():
            return client.post(PREFIX+'/submissions/lookup',json=payload).raise_for_status().json()
        assert lookup()=={'found':False}
        a = create(client,key=payload['request_key'],text='合成标记甲').raise_for_status().json()
        b = create(client,key='second-key',text='合成标记乙').raise_for_status().json()
        assert lookup()=={'found':True,'state':'queued',**a}
        assert create(client,key=payload['request_key'],text='合成标记甲').json() == a
        assert create(client,key=payload['request_key'],text='不同问题').status_code==409
        assert set(a)=={'session_id','task_id'}
        assert client.post(PREFIX+'/tasks/'+b['task_id']+'/cancel').status_code==200
        statuses=client.get(PREFIX+'/sessions/status').raise_for_status().json()['items']
        assert {row['session_id']:(row['latest_task_id'],row['latest_state']) for row in statuses}=={
            a['session_id']:(a['task_id'],'queued'),b['session_id']:(b['task_id'],'cancelled')}
        assert '合成标记' not in str(statuses) and 'request_key' not in str(statuses)
        messages=client.get(PREFIX+'/sessions/'+b['session_id']).json()['messages']
        assert len(messages)==1 and messages[0]['receipt']['sent_count']==0
        assert messages[0]['receipt']['failed_stage']=='before_send'
        assert messages[0]['cost']['state']=='not_sent'
        with core.connect() as db:
            assert db.execute("SELECT count(*) FROM ai_task WHERE operation='message'").fetchone()[0]==2
            assert db.execute("SELECT count(*) FROM ai_request_receipt").fetchone()[0]==0
        client.delete(PREFIX+'/sessions/'+a['session_id']).raise_for_status()
        assert lookup()=={'found':False}
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('mode', ['normal','missing_usage','bad_plan','failed_second'])
def test_receipts_separate_usage_from_answer_and_queue_state(client,monkeypatch,mode):
    calls=[]
    runtime=AIRuntime(fake)
    text='合成测试，核对早盘情况。'
    def read(name,args,**kw):
        data=fixture_result(name,args)
        data['state']='partial'
        data['gaps']=[{'reason':'合成资料覆盖不全'}]
        return data
    async def handler(request):
        calls.append(1)
        if len(calls)==1:
            action=market_read('private_value' if mode=='bad_plan' else 'auction')
            return httpx.Response(200,content=complete([function('plan_stock_task',planned(text,reads=[action]))]))
        if mode=='failed_second':
            return httpx.Response(503)
        wire=complete([final('合成测试回答。')],'合成测试回答。')
        if mode=='missing_usage':
            wire=wire.replace(b'"usage":',b'"no_usage":')
        return httpx.Response(200,content=wire)
    mock_network(monkeypatch,handler)
    monkeypatch.setattr(ai_read_tools,'execute_read_tool',read)
    try:
        enable(client,runtime,'openai')
        created=create(client, text=text).raise_for_status().json()
        task=drive(runtime,created['task_id'])
        detail=client.get(PREFIX+'/sessions/'+created['session_id']).json()
        user,assistant=detail['messages']
        assert 'receipt' not in user and 'cost' not in user
        receipt = assistant['receipt']
        assert task['receipt']==receipt
        assert receipt['sent_count']==len(calls) and not receipt['provider_reconciled']
        assert receipt['requests'][0]['stage']=='planning'
        assert receipt['requests'][0]['cost_state']=='estimated'
        assert Decimal(receipt['requests'][0]['estimated_usd'])>0
        assert receipt['forecast']['state']=='not_requested'
        if mode=='bad_plan':
            assert receipt['materials']['queried']==0 and receipt['sent_count']==1
            assert receipt['failed_stage']=='validation' and '盘面栏目' in receipt['hint']
            assert 'private_value' not in str(receipt) and 'agent_diagnostic' not in str(detail)
        else:
            assert receipt['materials']['read']==1 and receipt['materials']['with_gaps']==1
            assert len(calls)==2
            assert assistant['source_context']['tool_results'][0]['proof']=={'section':'auction'}
            if mode=='normal':
                assert task['state']=='completed' and receipt['pending_count']==0
                assert Decimal(assistant['cost']['amount'])==sum(Decimal(v['estimated_usd']) for v in receipt['requests'])
            else:
                assert (task['state']=='completed')==(mode=='missing_usage')
                assert receipt['pending_count']==1 and receipt['requests'][-1]['estimated_usd'] is None
                assert assistant['cost']['amount'] is None and assistant['cost']['state']=='pending'
        assert detail['session']['latest_task_id']==created['task_id']
        assert ai_service.list_sessions()['items'][0]['latest_task_id']==created['task_id']
        client.delete(PREFIX+'/sessions/'+created['session_id']).raise_for_status()
        retained = ai_service.get_task(created['task_id'])
        assert retained['receipt']['materials'] is None and retained['receipt']['hint'] is None
        assert retained['receipt']['requests']==receipt['requests']
        assert retained['cost']==task['cost'] and retained['usage']==task['usage']
    finally:
        runtime.shutdown()

def test_explicit_local_selection_blocks_search_even_after_plan_and_is_not_a_persistent_grant(client,monkeypatch):
    runtime=AIRuntime(fake)
    calls=[]
    question='请核对合成公司的最新经营风险。'
    async def handler(request):
        payload=json.loads(request.content)
        calls.append(payload)
        if len(calls)==1:
            return httpx.Response(200,content=complete([function('plan_stock_task',planned(
                question,purpose='stock_research',query='合成公司',reason='验证合成资料'))]))
        assert not any(t.get('type')=='web_search' or t.get('name')=='request_web_search' for t in payload['tools'])
        text='仅用站内资料。'
        return httpx.Response(200,content=complete([final(text)],text))
    mock_network(monkeypatch,handler)
    try:
        enable(client,runtime,'openai')
        args={'text':question,'provider_id':'openai','kind':'market','local_sources_only':True}
        preview=client.post(PREFIX+'/materials',json=args).raise_for_status().json()
        assert preview['local_sources_only'] and not preview['native_search'] and not calls
        opened=create(client,**args).raise_for_status().json()
        assert drive(runtime,opened['task_id'])['state']=='completed'
        assert len(calls)==2
        path=PREFIX+'/sessions/'+opened['session_id']
        item=client.get(path).json()['messages'][-1]['source_context']
        assert item['materials']['local_sources_only'] and not item['web']['allowed']
        assert item['tool_results'][-1]['reason_code']=='local_data_only'
        assert client.post(path+'/materials',json={'text':question}).json()['native_search']
    finally:
        runtime.shutdown()

@pytest.mark.parametrize("malformed", ["missing", "reordered", "unknown", "none"])
def test_evidence_page_requires_an_exact_correspondence_and_never_forwards_queries(malformed):
    calls = [
        {"name": "plan_stock_task", "args": {"purpose": "合成测试"}},
        {"name": "read_intraday_data", "args": {"slot": "0945", "query": "excluded"}},
        {"name": "read_market_detail", "args": {"section": "dragon_tiger", "query": "excluded"}},
        {"name": "request_web_search", "args": {"query": "excluded"}},
        {"name": "read_stock_trend", "args": {"period": "M", "instrument_id": "excluded"}},
    ]
    results = [{"tool_name": c["name"], "state": "available"} for c in calls[1:]]
    results.append({"tool_name": "web_search"})
    if malformed == "missing":
        calls.pop()
    if malformed == "reordered":
        calls.reverse()
    if malformed == "unknown":
        calls[1]["args"]["slot"] = "user text"
        calls[2]["args"]["section"] = ["unexpected"]
        results[3]["state"] = "not_read"
    source = ai_receipts.with_evidence_locations({
        "source_context": {"tool_results": results}, "used_context": {"tool_calls": calls}
    })
    assert [item.get("proof") for item in source["tool_results"]] == (
        [{"slot": "0945"}, {"section": "dragon_tiger"}, None, {"period": "M"}, None]
        if malformed == "none" else [None] * 5
    )
    assert "excluded" not in str(source)
