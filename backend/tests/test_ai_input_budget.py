from copy import deepcopy
import json

import httpx
import pytest

from app.services import ai_attachments, ai_input_budget, ai_read_tools
from app.services.ai_runtime import AIRuntime
from test_ai_agent_round import modern_agent_client as agent_client, create, complete, final, function, mock_network
from test_ai_semantic_round import fixture_result, market_read, planned
from test_ai_service import drive, enable, fake


def wire(data):
    return {'input': [{'role': 'system', 'content': 'scope'}, {'role': 'user', 'content': '请复盘'},
                      {'type': 'function_call_output', 'call_id': 'qa', 'output': ai_input_budget.encode(data)}]}


@pytest.mark.parametrize('delta', [-1, 0, 1])
def test_wire_exact_utf8_boundaries_never_truncate_json(delta):
    payload = wire({'summary': '汉字和转义"'})
    payload['input'][1]['content'] += 'X' * (98304 + delta - ai_attachments.text_payload_bytes(payload))
    result, report = ai_input_budget.measure(payload, 98304, compact=True)
    assert report['input_bytes'] == report['original_bytes'] == 98304 + delta
    assert report['fits'] == (delta <= 0)
    assert result == payload


def test_compaction_keeps_raw_input_and_authority_and_accounts_for_omission():
    raw = fixture_result('read_market_data', {'date':'2026-12-18'})
    data = {'stocks': {'returned_count': 8, 'observed_count': 100,
                       'items': [{'name': str(i), 'amount': i, 'coverage': None} for i in range(8)]},
            'forecast_card': {'samples': list(range(8))}, 'story': '合成资料' * 1000}
    raw['evidence'][0]['data'] = data
    payload = wire(raw)
    pristine = deepcopy(payload)
    result, report = ai_input_budget.measure(payload, 4096, compact=True)
    assert report['fits'] and report['omitted_texts'] == 1 and report['omitted_rows'] == 3
    assert result['input'][:2] == pristine['input'][:2] and payload == pristine
    kept = json.loads(result['input'][2]['output'])
    assert kept['summary'] == raw['summary'] and kept['source_bindings'] == raw['source_bindings']
    assert kept['evidence'][0]['data']['forecast_card'] == data['forecast_card']
    assert kept['evidence'][0]['data']['stocks']['observed_count'] == 100
    assert kept['evidence'][0]['data']['stocks']['returned_count'] == 5
    assert kept['input_projection']['tables'] == 1
    assert ai_attachments.text_payload_bytes(result) == report['input_bytes']
    assert not ai_input_budget.measure(payload, 4096)[1]['fits']


def test_full_review_smaller_wire_without_losing_local_evidence(agent_client, monkeypatch):
    runtime = AIRuntime(fake)
    calls = []
    question = '合成测试，请完整复盘 2026-12-18 的 A 股市场，保留主要数字和时点。'
    def read(name, args, **kw):
        data = fixture_result(name, {'date':'2026-12-18'})
        data['evidence'][0]['data']['synthetic_text'] = '"' * 9200 + 'S' * 4400
        return data
    async def handler(req):
        payload = json.loads(req.content)
        assert len(req.content) <= 98304
        calls.append(payload)
        if len(calls) == 1:
            reads = [market_read(k,'2026-12-18') for k in ('auction','noon','close')]
            output = function('plan_stock_task',planned(question,reads=reads))
            return httpx.Response(200,content=complete([output]))
        return httpx.Response(200,content=complete([final('合成复盘完成。')],'合成复盘完成。'))
    monkeypatch.setattr(ai_read_tools,'execute_read_tool',read)
    mock_network(monkeypatch,handler)
    try:
        enable(agent_client,runtime,'openai')
        result = create(agent_client,as_of='2026-12-18',text=question,market_scope='full_review').json()
        task = drive(runtime,result['task_id'])
        assert task['state'] == 'completed', task.get('reason_code')
        assert len(calls)==2
        session=agent_client.get('/api/v1/ai/sessions/'+result['session_id']).json()
        source=session['messages'][-1]['source_context']
        assert source['input_checks'][0]['stage']=='planning'
        check=source['input_checks'][-1]
        assert check['original_bytes']>98304 >= check['input_bytes'] and check['fits']
        assert check['omitted_texts']==3
        assert len(source['tool_results'][0]['evidence'][0]['data']['synthetic_text'])==13600
        assert len(source['tool_results'])==4
    finally:
        runtime.shutdown()


def test_common_fields_keep_metric_bindings_nulls_date_lists_and_distinct_shapes():
    evidence = [{'evidence_id': f'quote-{i}', 'data': {'name':str(i), 'missing_dates':['2026-11-08'] * 10,
        'observed':None, 'value':i, 'sample_count':5}} for i in range(10)]
    metrics = [{'metric_id':f'quote-0:change{i}', 'value':None, 'unit':'%', 'evidence_ids':['quote-0'],
                'reason':'观察区间存在缺失资料，无法比较涨幅'} for i in range(9)]
    metrics.append({'metric_id':'quote-1:change','value':0,'evidence_ids':['quote-1'],'unit':'%'})
    raw={'metrics':metrics,'evidence':evidence,'gaps':[],'state':'partial'}
    payload=wire(raw)
    actual,report=ai_input_budget.measure(payload,ai_attachments.text_payload_bytes(payload)-1500,compact=True)
    assert report['fits'] and report['tables']==2
    assert not report['omitted_rows'] and not report['omitted_texts']
    packed=json.loads(actual['input'][-1]['output'])
    def unpack(groups):
        for g in groups:
            if 'rows' not in g:
                yield g
                continue
            for values in g['rows']:
                record={**g['common'],**dict(zip(g['columns'],values,strict=True))}
                if 'metric_id_prefix' in g:
                    record['metric_id']=g['metric_id_prefix']+record.pop('metric_id_suffix')
                if 'data_columns' in g:
                    record['data']={**g['data_common'],**dict(zip(g['data_columns'],record['data'],strict=True))}
                yield record
    assert list(unpack(packed['evidence']))==evidence
    assert list(unpack(packed['metrics']))==metrics
    assert ai_input_budget._tables([{'value':False},{'value':0}])[0]==[{'value':False},{'value':0}]


def test_v5_keeps_user_prose_out_of_system_roles_without_weakening_plan_validation(agent_client, monkeypatch):
    runtime=AIRuntime(fake)
    question='合成问题仅可作为用户文字。请核对股票市场资料。'+'甲'*1650
    goal='合成计划的研究目的'
    calls=[]
    async def handler(req):
        payload=json.loads(req.content)
        calls.append(payload)
        for item in payload['input']:
            if item.get('role')=='system':
                assert question not in item['content'] and goal not in item['content']
        if len(calls)==1:
            plan={**planned(question,reads=[market_read()]),'goal':goal}
            return httpx.Response(200,content=complete([function('plan_stock_task',plan)]))
        assert any(item.get('content')==question and item.get('role')=='user' for item in payload['input'])
        tool=next(i for i in payload['input'] if i.get('type')=='function_call_output')
        assert set(json.loads(tool['output'])['scope'])=={'state','resources_allowed','local_only','purposes'}
        return httpx.Response(200,content=complete([final('合成核验。')],'合成核验。'))
    monkeypatch.setattr(ai_read_tools,'execute_read_tool',lambda name,args,**kw: fixture_result(name,args))
    mock_network(monkeypatch,handler)
    try:
        enable(agent_client,runtime,'openai')
        result=create(agent_client,text=question).json()
        assert drive(runtime,result['task_id'])['state']=='completed'
        assert len(calls)==2
        session=agent_client.get('/api/v1/ai/sessions/'+result['session_id']).json()
        scope=session['messages'][-1]['source_context']['scope']
        assert scope['authorized_user_messages']==[question] and scope['goal']==goal
    finally:
        runtime.shutdown()
