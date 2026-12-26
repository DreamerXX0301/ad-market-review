"""Real API/control/Responses-SSE path with mocked semantic route decisions.

The fixtures prove routing provenance, streaming and bounded IO.  They do not
claim that a mocked verdict measures any real provider model's classification.
"""
from copy import deepcopy
import json
import socket
import threading

import httpx
import pytest

from app import core
from app.services import ai_read_tools, ai_scope_semantic as semantic
from app.services.ai_runtime import AIRuntime
from test_ai_agent_round import modern_agent_client as agent_client, create, complete, function, final, mock_network
from test_ai_service import enable, fake, drive


@pytest.fixture(autouse=True)
def no_ip_network(monkeypatch):
    connect, connect_ex = socket.socket.connect, socket.socket.connect_ex
    def deny(sock, address):
        if sock.family in (socket.AF_INET, socket.AF_INET6):
            raise AssertionError('semantic integration must not reach an IP network')
        return connect(sock, address)
    def deny_ex(sock, address):
        if sock.family in (socket.AF_INET, socket.AF_INET6):
            raise AssertionError('semantic integration must not reach an IP network')
        return connect_ex(sock, address)
    monkeypatch.setattr(socket.socket, 'connect', deny)
    monkeypatch.setattr(socket.socket, 'connect_ex', deny_ex)
    for key in ('SHIXU_AI_SYSTEM_PROXY_ENABLED', 'SHIXU_AI_READ_SQLITE_PATH'):
        monkeypatch.delenv(key, raising=False)


def market_read(section='overview', date='today'):
    return {'name': 'read_market_data', 'arguments': {'date': date, 'section': section}}


def planned(question, *, purpose='market_review', context='', reads=(), query='', reason=''):
    return {'purpose': purpose, 'current_user_quote': question, 'context_user_quote': context,
            'goal': '核对实际股票资料后分析，未取得的内容保持未知',
            'reads': list(reads), 'web_query': query, 'web_reason': reason}


def assert_initial_plan_only(payload):
    assert [tool.get('name') for tool in payload['tools']] == ['plan_stock_task']
    assert payload.get('tool_choice') in ('required', {'type': 'function', 'name': 'plan_stock_task'})
    assert payload['stream'] is True and payload['store'] is False


def fixture_result(name, args):
    # Synthetic test fixtures must never be confused with product data.
    result = {'ok': True, 'state': 'available', 'tool_name': name,
              'date': '2026-11-02' if args.get('date', 'today') == 'today' else args['date'],
              'source': ['synthetic-semantic-fixture'],
              'summary': {'fixture': '仅合成测试资料', 'sample_count': 86, 'amount_yuan': 123000000},
              'evidence': [{'evidence_id': 'fixture-e1', 'data': {'fixture': True}}],
              'metrics': [], 'gaps': [], 'source_bindings': {'snapshot_id': 'synthetic-fixture'}}
    if name == 'read_stock_research':
        result['summary']['instrument'] = {'instrument_id': '600036.SH', 'name': '招商银行'}
    return result


def deltas(task_id):
    with core.connect() as db:
        return ''.join(json.loads(row[0]).get('text', '') for row in db.execute(
            "SELECT data_json FROM ai_task_event WHERE task_id=? AND kind='delta' ORDER BY seq", (task_id,)))


def task_request(task_id):
    with core.connect() as db:
        return json.loads(db.execute('SELECT request_json FROM ai_task WHERE task_id=?', (task_id,)).fetchone()[0])


@pytest.mark.parametrize('question,purpose,read_item', [
    ('明天应该关注什么方向？', 'market_review', market_read()),
    ('后面重点盯什么？', 'market_review', market_read('close')),
    ('研究一下招商银行今年的存款增长情况', 'stock_research',
     {'name': 'read_stock_research', 'arguments': {'instrument_id': '600036.SH'}}),
    ('招商银行的存款增长对利润有什么影响？', 'stock_research',
     {'name': 'read_stock_research', 'arguments': {'instrument_id': '600036.SH'}}),
    ('长鑫科技今天成交额多少？', 'stock_research',
     {'name': 'read_stock_quote', 'arguments': {'date': 'today', 'instrument_id': '长鑫科技'}}),
])
def test_semantic_stock_plan_accepts_normal_questions_then_streams_real_tool_result(
        agent_client, monkeypatch, question, purpose, read_item):
    client = agent_client; runtime = AIRuntime(fake); calls = []; reads = []; task_ids = []
    control_thread = threading.get_ident()
    hidden = 'FIRST_PLAN_TEXT_MUST_NOT_LEAK：北京房价已经普涨。'
    answer = '已核对合成股票资料。明日应观察延续与分化；这是观察条件，不是确定上涨预测。'
    def local(name, args, **kwargs):
        assert threading.get_ident() == control_thread
        saved = task_request(task_ids[0])
        assert semantic.accepted_scope(saved)['resources_allowed'], 'control must persist acceptance before data IO'
        reads.append((name, deepcopy(args)))
        return fixture_result(name, args)
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', local)
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload)
        if len(calls) == 1:
            assert_initial_plan_only(payload)
            return httpx.Response(200, content=complete([
                function('plan_stock_task', planned(question, purpose=purpose, reads=[read_item]), 'semantic-plan')
            ], hidden))
        assert len(calls) == 2
        plan_result = next(json.loads(item['output']) for item in payload['input']
                           if item.get('type') == 'function_call_output' and item['call_id'] == 'semantic-plan')
        assert plan_result['ok'] and plan_result['tool_results'][0]['result']['summary']['sample_count'] == 86
        assert not any(tool.get('name') == 'plan_stock_task' for tool in payload['tools'])
        return httpx.Response(200, content=complete([final(answer)], answer))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai')
        created = create(client, text=question).json(); task_ids.append(created['task_id'])
        task = drive(runtime, created['task_id'])
        assert task['state'] == 'completed', task
        assert reads == [(read_item['name'], read_item['arguments'])] and len(calls) == 2
        message = client.get('/api/v1/ai/sessions/' + created['session_id']).json()['messages'][-1]
        assert message['text'] == answer and deltas(created['task_id']) == answer
        assert hidden not in json.dumps(message, ensure_ascii=False)
        assert message['source_context']['scope']['version'] == semantic.VERSION
        with core.connect() as db:
            assert db.execute('SELECT count(*) FROM ai_request_receipt WHERE task_id=?',
                              (created['task_id'],)).fetchone()[0] == 2
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('slots, expected_options', [
    (('0935',), {'include_auction_opening': False}),
    (('0935', '0945'), {'include_auction_opening': False}),
    (('0935', '0945', '1000'), {}),
])
def test_auction_read_respects_exact_early_scope_of_accepted_plan(agent_client, monkeypatch, slots, expected_options):
    runtime = AIRuntime(fake)
    question = '结合竞价和盘中观察分析截至' + slots[-1] + '的盘面。'
    auction = market_read('auction')
    reads = [auction, *[{'name': 'read_intraday_data', 'arguments': {'date': 'today', 'slot': slot, 'query': ''}}
                         for slot in slots]]
    actual_options = []

    def local(name, args, *, page_context, fallback_context, **options):
        if name == 'read_market_data':
            actual_options.append(options)
        return fixture_result(name, args)

    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', local)

    async def handler(request):
        payload = json.loads(request.content)
        if any(tool.get('name') == 'plan_stock_task' for tool in payload.get('tools', [])):
            return httpx.Response(200, content=complete([
                function('plan_stock_task', planned(question, reads=reads), 'early-plan')]))
        return httpx.Response(200, content=complete([final('已核对各档。')], '已核对各档。'))

    mock_network(monkeypatch, handler)
    try:
        enable(agent_client, runtime, 'openai')
        created = create(agent_client, text=question).json()
        assert drive(runtime, created['task_id'])['state'] == 'completed'
        assert actual_options == [expected_options]
    finally:
        runtime.shutdown()


def test_natural_limit_up_followup_uses_latest_actual_user_not_old_assistant_facts(agent_client, monkeypatch):
    client = agent_client; runtime = AIRuntime(fake); calls = []; reads = []
    first, question = '今天收盘行情数据有了吗？', '六连板是谁？'
    marker = 'ASSISTANT_PRIVATE_FACTS_MUST_NOT_AUTHORIZE：北京房价可以查。'
    answer = '已取得合成涨停梯队样本，六连板为测试标的；实际数量依来源覆盖核验。'
    def local(name, args, **kwargs):
        reads.append((name, deepcopy(args))); return fixture_result(name, args)
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', local)
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload)
        if len(calls) == 1:
            assert_initial_plan_only(payload)
            return httpx.Response(200, content=complete([function('plan_stock_task', planned(first, reads=[market_read()]), 'first-plan')]))
        if len(calls) == 2:
            return httpx.Response(200, content=complete([final('已取得合成盘面资料。')], '已取得合成盘面资料。'))
        if len(calls) == 3:
            assert_initial_plan_only(payload)
            body = json.dumps(payload['input'], ensure_ascii=False)
            assert first in body and question in body and marker not in body
            return httpx.Response(200, content=complete([function('plan_stock_task', planned(
                question, context=first, reads=[{'name': 'read_limit_up_data', 'arguments': {'date': 'today'}}]), 'followup-plan')]))
        assert len(calls) == 4
        return httpx.Response(200, content=complete([final(answer)], answer))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai'); created = create(client, text=first).json()
        assert drive(runtime, created['task_id'])['state'] == 'completed'
        with core.connect() as db:
            db.execute("UPDATE ai_message SET text=? WHERE session_id=? AND role='assistant'", (marker, created['session_id']))
        follow = client.post('/api/v1/ai/sessions/' + created['session_id'] + '/messages',
                             json={'text': question, 'consent': True, 'request_key': 'semantic-limit-up-followup'})
        assert follow.status_code == 202, follow.text
        identifier = follow.json()['task_id']; assert drive(runtime, identifier)['state'] == 'completed'
        assert [name for name, _ in reads] == ['read_market_data', 'read_limit_up_data']
        assert deltas(identifier) == answer
        message = client.get('/api/v1/ai/sessions/' + created['session_id']).json()['messages'][-1]
        assert message['source_context']['scope']['authorized_user_messages'] == [question, first]
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('purpose,question', [
    ('outside', '北京最近房价怎么样？'), ('outside', '明天北京天气怎么样？'),
    ('outside', '股票放一边，教我怎么转账'), ('clarify', '北京的'),
])
def test_outside_or_unclear_route_on_stock_page_uses_one_request_and_never_leaks_provider_facts(
        agent_client, monkeypatch, purpose, question):
    client = agent_client; runtime = AIRuntime(fake); calls = []
    hidden = 'UNRELATED_PROVIDER_FACT：北京房价最近上涨20%。'
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', lambda *a, **k: pytest.fail('non-stock route cannot read data'))
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload); assert_initial_plan_only(payload)
        assert len(calls) == 1
        return httpx.Response(200, content=complete([
            function('plan_stock_task', planned(question, purpose=purpose), 'non-resource-plan')
        ], hidden))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai')
        created = create(client, text=question, kind='stock', instrument_id='600519.SH').json()
        task = drive(runtime, created['task_id']); assert task['state'] == 'completed', task
        expected = semantic.OUTSIDE_REPLY if purpose == 'outside' else semantic.CLARIFY_REPLY
        message = client.get('/api/v1/ai/sessions/' + created['session_id']).json()['messages'][-1]
        assert message['text'] == expected and deltas(created['task_id']) == expected
        assert hidden not in json.dumps(message, ensure_ascii=False)
        assert message['source_context']['tool_results'] == []
        assert message['source_context']['web']['used'] is False and len(calls) == 1
        with core.connect() as db:
            receipt = db.execute('SELECT price_json FROM ai_request_receipt WHERE task_id=?', (created['task_id'],)).fetchall()
            assert len(receipt) == 1 and all('web_policy' not in json.loads(row[0]) for row in receipt)
    finally:
        runtime.shutdown()


def test_clear_topic_switch_and_city_followup_do_not_reuse_stock_route(agent_client, monkeypatch):
    client = agent_client; runtime = AIRuntime(fake); calls = []; reads = []
    stock, other, city = '今天A股盘面如何？', '股票先放一边，最近房价跌了吗？', '北京的'
    def local(name, args, **kwargs):
        reads.append(name); return fixture_result(name, args)
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', local)
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload)
        if len(calls) == 1:
            assert_initial_plan_only(payload)
            return httpx.Response(200, content=complete([function('plan_stock_task', planned(stock, reads=[market_read()]), 'stock')]))
        if len(calls) == 2:
            return httpx.Response(200, content=complete([final('已读取合成盘面。')], '已读取合成盘面。'))
        assert_initial_plan_only(payload)
        question, context = (other, stock) if len(calls) == 3 else (city, other)
        return httpx.Response(200, content=complete([function('plan_stock_task', planned(
            question, purpose='outside', context=context), 'outside-' + str(len(calls)))]))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai'); created = create(client, text=stock).json()
        assert drive(runtime, created['task_id'])['state'] == 'completed'
        for index, text in enumerate((other, city)):
            response = client.post('/api/v1/ai/sessions/' + created['session_id'] + '/messages',
                                   json={'text': text, 'consent': True, 'request_key': 'semantic-switch-' + str(index)})
            assert response.status_code == 202, response.text
            assert drive(runtime, response.json()['task_id'])['state'] == 'completed'
            assert deltas(response.json()['task_id']) == semantic.OUTSIDE_REPLY
        assert reads == ['read_market_data'] and len(calls) == 4
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('fault', ['resource_only', 'plan_plus_resource', 'multiple_plans',
                                  'wrong_quote', 'old_context', 'outside_with_read', 'late_invalid_read',
                                  'malformed_json', 'plain_answer'])
def test_invalid_initial_response_cannot_execute_even_the_valid_prefix_before_whole_plan_acceptance(
        agent_client, monkeypatch, fault):
    client = agent_client; runtime = AIRuntime(fake); calls = []
    question = '明天应该关注什么方向？'; hidden = 'BAD_FIRST_RESPONSE_FACT：北京房价上涨。'
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', lambda *a, **k: pytest.fail('reject complete first response before any local read'))
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload); assert_initial_plan_only(payload)
        assert len(calls) == 1
        args = planned(question, reads=[market_read()])
        output = [function('plan_stock_task', args, 'good-prefix')]
        if fault == 'resource_only': output = [function('read_market_data')]
        elif fault == 'plan_plus_resource': output.append(function('read_market_data'))
        elif fault == 'multiple_plans': output.append(function('plan_stock_task', args, 'second-plan'))
        elif fault == 'wrong_quote': args['current_user_quote'] = '分析A股'; output = [function('plan_stock_task', args)]
        elif fault == 'old_context': args['context_user_quote'] = '今天A股盘面如何？'; output = [function('plan_stock_task', args)]
        elif fault == 'outside_with_read': args['purpose'] = 'outside'; output = [function('plan_stock_task', args)]
        elif fault == 'late_invalid_read':
            args['reads'].append({'name': 'execute_sql', 'arguments': {'sql': 'SELECT 1'}})
            output = [function('plan_stock_task', args)]
        elif fault == 'malformed_json': output[0]['arguments'] = '{"purpose":'
        else: output = [final(hidden)]
        return httpx.Response(200, content=complete(output, hidden))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai'); created = create(client, text=question).json()
        if fault == 'old_context':
            with core.connect() as db:
                saved = json.loads(db.execute('SELECT request_json FROM ai_task WHERE task_id=?', (created['task_id'],)).fetchone()[0])
                saved['scope_input']['recent_user_texts'] = ['今天A股盘面如何？', '股票先放一边，看北京房价']
                db.execute('UPDATE ai_task SET request_json=? WHERE task_id=?', (core.dumps(saved), created['task_id']))
        task = drive(runtime, created['task_id'])
        assert task['state'] == 'failed', task
        assert task['reason_code'] in ('invalid_response', 'invalid_tool_arguments', 'invalid_output', 'stock_scope_required')
        assert len(calls) == 1 and hidden not in deltas(created['task_id'])
        saved = task_request(created['task_id']); assert not semantic.accepted_scope(saved)['resources_allowed']
        with core.connect() as db:
            receipt = db.execute('SELECT price_json FROM ai_request_receipt WHERE task_id=?', (created['task_id'],)).fetchall()
            assert len(receipt) == 1 and all('web_policy' not in json.loads(row[0]) for row in receipt)
            metadata = json.loads(db.execute('SELECT result_json FROM ai_task WHERE task_id=?',
                                             (created['task_id'],)).fetchone()[0])
            codes = {'resource_only': 'first_call_name', 'plan_plus_resource': 'first_call_count',
                     'multiple_plans': 'first_call_count', 'wrong_quote': 'current_quote',
                     'old_context': 'context_quote', 'outside_with_read': 'nonresource_reads',
                     'late_invalid_read': 'read_shape', 'malformed_json': 'arguments_json',
                     'plain_answer': 'first_call_count'}
            audit = metadata['agent_diagnostic']
            assert audit['code'] == codes[fault] and audit['version'] == semantic.DIAGNOSTIC_VERSION
            assert set(audit) == {'version', 'stage', 'code', 'path'}
            assert hidden not in json.dumps(audit, ensure_ascii=False)
        # Private codes stay in local audit, not the visible chat or public API.
        assert 'agent_diagnostic' not in client.get('/api/v1/ai/tasks/' + created['task_id']).text
        assert 'agent_diagnostic' not in client.get('/api/v1/ai/sessions/' + created['session_id']).text
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('failure', ['tomorrow', 'unpaired_web'])
def test_private_plan_diagnostic_identifies_known_argument_path_without_saving_values(
        agent_client, monkeypatch, failure):
    client = agent_client; runtime = AIRuntime(fake); calls = []
    question = '明天应该关注什么方向？'
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool',
                        lambda *a, **k: pytest.fail('invalid plan must not execute a data read'))
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload)
        assert_initial_plan_only(payload)
        fields = payload['tools'][0]['parameters']['properties']
        assert fields['current_user_quote']['enum'] == [question]
        assert fields['context_user_quote']['enum'] == ['']
        args = planned(question, reads=[market_read(date='tomorrow')]) if failure == 'tomorrow' else planned(
            question, reason='无需联网')
        return httpx.Response(200, content=complete([function('plan_stock_task', args, 'bad-fields')]))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai'); created = create(client, text=question).json()
        task = drive(runtime, created['task_id'])
        assert task['state'] == 'failed' and task['reason_code'] == 'invalid_tool_arguments'
        assert len(calls) == 1 and deltas(created['task_id']) == ''
        with core.connect() as db:
            row = db.execute('SELECT result_json,request_json FROM ai_task WHERE task_id=?',
                             (created['task_id'],)).fetchone()
            audit = json.loads(row['result_json'])['agent_diagnostic']
            assert row['request_json'] == '{}'
            assert audit == {'version': semantic.DIAGNOSTIC_VERSION, 'stage': 'plan_validation',
                             'code': 'read_date' if failure == 'tomorrow' else 'web_pair',
                             'path': 'args.reads[0].arguments.date' if failure == 'tomorrow' else 'args.web_query'}
    finally:
        runtime.shutdown()


def test_runtime_plan_receipt_diagnostic_is_private_without_sending_a_model_request(agent_client, monkeypatch):
    client = agent_client; runtime = AIRuntime(fake)
    question = '分析A股盘面。'
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', lambda *a, **k: pytest.fail('no receipt, no local IO'))
    try:
        enable(client, runtime, 'openai'); created = create(client, text=question).json()
        result = runtime._agent_stock_plan({'task_id': created['task_id']},
                                          {'call_id': 'no-receipt', 'args': planned(question)})
        assert result == {'_error': 'invalid_tool_arguments'}
        with core.connect() as db:
            metadata = json.loads(db.execute('SELECT result_json FROM ai_task WHERE task_id=?',
                                             (created['task_id'],)).fetchone()[0])
            assert metadata['agent_diagnostic'] == {
                'version': semantic.DIAGNOSTIC_VERSION, 'stage': 'runtime_plan',
                'code': 'receipt_not_completed', 'path': 'request.receipt'}
            assert not db.execute('SELECT 1 FROM ai_request_receipt WHERE task_id=?', (created['task_id'],)).fetchone()
        assert not runtime._agent_diagnostic({'task_id': created['task_id']}, {
            'stage': 'provider_plan', 'code': 'first_call_count', 'path': 'response.output',
            'raw_arguments': 'do-not-preserve-secret'})['ok']
    finally:
        runtime.shutdown()


def test_plan_ipc_exception_records_only_a_program_code_without_exception_text(agent_client, monkeypatch):
    from concurrent.futures import Future
    from app.adapters.ai_agent import AgentBridge
    client = agent_client; runtime = AIRuntime(fake); private = 'UNTRUSTED_EXCEPTION_PRIVATE_TEXT'
    def fail_handshake(*args):raise RuntimeError(private)
    monkeypatch.setattr(runtime, '_agent_stock_plan', fail_handshake)
    try:
        enable(client, runtime, 'openai'); created = create(client, text='分析A股盘面。').json()
        runtime.agent_bridge = AgentBridge(); reply = Future()
        runtime.agent_bridge.queue.put_nowait(('plan_stock', {}, reply))
        runtime._drain_agent(created['task_id'])
        assert reply.result() == {'_error': 'internal_error'}
        with core.connect() as db:
            row = db.execute('SELECT result_json FROM ai_task WHERE task_id=?', (created['task_id'],)).fetchone()
            audit = json.loads(row[0])['agent_diagnostic']
            assert audit == {'version': semantic.DIAGNOSTIC_VERSION, 'stage': 'ipc',
                             'code': 'ipc_rejected', 'path': 'ipc.plan_stock'}
            assert private not in row[0]
    finally:
        runtime.shutdown()


def test_planned_batch_retains_real_read_budget_and_returns_a_gap_before_summary(agent_client, monkeypatch):
    client = agent_client; runtime = AIRuntime(fake); calls = []; reads = []
    question = '对比今天各个时段的盘面资料，已有的先告诉我。'
    actions = [market_read(section) for section in ('overview', 'auction', 'noon', 'close')]
    actions += [{'name': 'check_data_availability', 'arguments': {'date': value}}
                for value in ('today', '2026-10-30', 'today')]
    answer = '已取得合成概览、竞价和午间资料；收盘这一项本轮尚未取得，不代表收盘资料不存在。'
    def local(name, args, **kwargs):
        reads.append((name, deepcopy(args))); return fixture_result(name, args)
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', local)
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload)
        if len(calls) == 1:
            assert_initial_plan_only(payload)
            return httpx.Response(200, content=complete([function('plan_stock_task', planned(
                question, reads=actions), 'batch-plan')]))
        assert len(calls) == 2 and payload['tools'] == []
        result = next(json.loads(item['output']) for item in payload['input']
                      if item.get('type') == 'function_call_output' and item['call_id'] == 'batch-plan')
        results = result['tool_results']
        assert len(results) == 7 and sum(item['executed'] for item in results) == 5
        assert results[6]['result']['state'] == 'reused' and not results[6]['executed']
        assert results[6]['result']['source_call_id'] == results[4]['call_id']
        assert results[3]['result']['state'] == 'not_read' and results[3]['result']['reason_code'] == 'tool_budget_exhausted'
        assert results[3]['executed'] is False and result['force_summary']
        return httpx.Response(200, content=complete([final(answer)], answer))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai'); created = create(client, text=question).json()
        task = drive(runtime, created['task_id']); assert task['state'] == 'completed', task
        assert len(reads) == 5 and len(calls) == 2 and deltas(created['task_id']) == answer
        assert [name for name, _ in reads].count('read_market_data') == 3
        assert [name for name, _ in reads].count('check_data_availability') == 2
    finally:
        runtime.shutdown()


def test_semantic_bank_research_can_plan_one_bounded_native_search_without_a_new_scope_veto(agent_client, monkeypatch):
    client = agent_client; runtime = AIRuntime(fake); calls = []
    question = '核对招商银行最新年报的存款增长及其盈利影响。'
    answer = '合成公告样本显示，应分开核对存款结构与付息成本；结论依据引用公告。'
    url = 'https://www.sse.com.cn/disclosure/semantic-fixture.pdf'
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', lambda *a, **k: pytest.fail('this plan requests only approved search'))
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload)
        if len(calls) == 1:
            assert_initial_plan_only(payload)
            return httpx.Response(200, content=complete([function('plan_stock_task', planned(
                question, purpose='stock_research', query='招商银行 年报 存款增长 付息成本', reason='核对股票经营资料'), 'bank-web-plan')]))
        assert len(calls) == 2 and payload['tools'][0]['type'] == 'web_search' and payload['max_tool_calls'] == 1
        message = final(answer)
        message['content'][0]['annotations'] = [{'type': 'url_citation', 'start_index': 0,
                                               'end_index': len(answer), 'url': url}]
        search = {'type': 'web_search_call', 'id': 'semantic-web', 'status': 'completed',
                  'action': {'type': 'search', 'sources': [{'url': url}]}}
        return httpx.Response(200, content=complete([search, message], answer))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai'); created = create(client, text=question).json()
        task = drive(runtime, created['task_id']); assert task['state'] == 'completed', task
        message = client.get('/api/v1/ai/sessions/' + created['session_id']).json()['messages'][-1]
        assert message['text'] == answer and message['source_context']['web']['used']
        assert len(calls) == 2
        with core.connect() as db:
            prices = [json.loads(row[0]) for row in db.execute('SELECT price_json FROM ai_request_receipt WHERE task_id=?', (created['task_id'],))]
            assert len(prices) == 2 and sum('web_policy' in item for item in prices) == 1
    finally:
        runtime.shutdown()


def test_initial_planner_message_is_not_reused_as_answer_context_after_data_authorization(agent_client, monkeypatch):
    client = agent_client; runtime = AIRuntime(fake); calls = []
    question = '明天应该关注什么方向？'
    hidden = 'UNVERIFIED_PLAN_MESSAGE：北京房价明天确定上涨。'
    answer = '应依据已读取的合成盘面观察延续和分化，不能把未来表现当成已发生事实。'
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', lambda name, args, **kw: fixture_result(name, args))
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload)
        if len(calls) == 1:
            assert_initial_plan_only(payload)
            return httpx.Response(200, content=complete([
                final(hidden), function('plan_stock_task', planned(question, reads=[market_read()]), 'route')
            ], hidden))
        assert len(calls) == 2
        assert hidden not in json.dumps(payload['input'], ensure_ascii=False)
        return httpx.Response(200, content=complete([final(answer)], answer))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai'); created = create(client, text=question).json()
        task = drive(runtime, created['task_id']); assert task['state'] == 'completed', task
        assert deltas(created['task_id']) == answer and len(calls) == 2
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('guard', ['adapter', 'control'])
def test_second_request_cannot_expand_frozen_argument_enum_even_if_adapter_is_bypassed(
        agent_client, monkeypatch, guard):
    from app.adapters import ai_agent
    client = agent_client; runtime = AIRuntime(fake); calls = []; control_calls = []
    question = '分析A股盘面，按本轮允许的已保存资料回答。'
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool',
                        lambda *a, **k: pytest.fail('frozen argument rejection must precede local IO'))
    actual_control = runtime._agent_tool
    def control(task, data):
        control_calls.append(data)
        return actual_control(task, data)
    monkeypatch.setattr(runtime, '_agent_tool', control)
    if guard == 'control':
        # The control thread must enforce the saved contract independently of
        # the IO thread's early rejection, including a compromised handshake.
        monkeypatch.setattr(ai_agent, 'classify_frozen_read', lambda *a: 'data')
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload)
        if len(calls) == 1:
            assert_initial_plan_only(payload)
            return httpx.Response(200, content=complete([
                function('plan_stock_task', planned(question), 'narrow-plan')]))
        assert len(calls) == 2
        frozen = next(tool for tool in payload['tools'] if tool.get('name') == 'read_market_data')
        assert frozen['parameters']['properties']['section']['enum'] == ['overview']
        return httpx.Response(200, content=complete([
            function('read_market_data', {'date': 'today', 'section': 'close'}, 'beyond-frozen')]))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai'); created = create(client, text=question).json()
        with core.connect() as db:
            saved = json.loads(db.execute('SELECT request_json FROM ai_task WHERE task_id=?',
                                         (created['task_id'],)).fetchone()[0])
            frozen = next(tool for tool in saved['tool_schemas'] if tool['name'] == 'read_market_data')
            frozen['parameters']['properties']['section']['enum'] = ['overview']
            db.execute('UPDATE ai_task SET request_json=? WHERE task_id=?',
                       (core.dumps(saved), created['task_id']))
        task = drive(runtime, created['task_id'])
        assert task['state'] == 'failed' and task['reason_code'] == 'invalid_tool_arguments', task
        assert len(calls) == 2 and deltas(created['task_id']) == ''
        assert len(control_calls) == int(guard == 'control')
        with core.connect() as db:
            receipts = db.execute('SELECT state FROM ai_request_receipt WHERE task_id=? ORDER BY ordinal',
                                  (created['task_id'],)).fetchall()
            assert len(receipts) == 2 and all(row[0] == 'completed' for row in receipts)
    finally:
        runtime.shutdown()


def test_pre_v5_frozen_request_keeps_its_original_scope_gate(agent_client, monkeypatch):
    client = agent_client; runtime = AIRuntime(fake); calls = []; question = '明天应该关注什么方向？'
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', lambda *a, **k: pytest.fail('old unknown scope must not gain new authority'))
    async def handler(request):
        payload = json.loads(request.content); calls.append(payload)
        assert payload['tools'] == [] and payload['max_output_tokens'] <= 256
        answer = '我只能协助A股行情复盘和股票研究。'
        return httpx.Response(200, content=complete([final(answer)], answer))
    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai'); created = create(client, text=question).json()
        with core.connect() as db:
            saved = json.loads(db.execute('SELECT request_json FROM ai_task WHERE task_id=?', (created['task_id'],)).fetchone()[0])
            saved['round_protocol']['version'] = 'ai-agent-round-v4'
            saved['round_protocol'].pop('scope_policy', None)
            saved.pop('intent_plan_schema', None)
            saved['tool_schemas'] = [tool for tool in saved['tool_schemas'] if tool['name'] in
                                      ('read_market_data', 'read_stock_research', 'check_data_availability')]
            db.execute('UPDATE ai_task SET request_json=? WHERE task_id=?', (core.dumps(saved), created['task_id']))
        task = drive(runtime, created['task_id']); assert task['state'] == 'completed', task
        message = client.get('/api/v1/ai/sessions/' + created['session_id']).json()['messages'][-1]
        assert message['source_context']['scope']['version'] == 'ai-stock-scope-v3' and len(calls) == 1
        assert not message['source_context']['scope']['resources_allowed']
    finally:
        runtime.shutdown()


def test_stock_name_then_recent_trend_keeps_real_user_subject_and_reads_once(agent_client, monkeypatch):
    client = agent_client
    runtime = AIRuntime(fake)
    subject, followup = '宏昌电子', '近期走势'
    invitation = '你想看宏昌电子的近期走势、基本面还是估值？'
    answer = '已按合成测试资料核对宏昌电子近期日线走势。'
    arguments = {'instrument_id': subject, 'date': 'latest', 'period': 'D', 'count': '30'}
    calls, reads = [], []
    follow_task_ids = []

    def read_tool(name, args, **kwargs):
        assert follow_task_ids, 'name-only turn must not read local market data'
        saved = task_request(follow_task_ids[0])
        scope = semantic.accepted_scope(saved)
        assert scope['authorized_user_messages'] == [followup, subject]
        reads.append((name, deepcopy(args)))
        return {**fixture_result(name, args), 'date': '2026-11-02'}

    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', read_tool)

    async def handler(request):
        payload = json.loads(request.content)
        calls.append(payload)
        if len(calls) == 1:
            assert_initial_plan_only(payload)
            return httpx.Response(200, content=complete([function('plan_stock_task',
                planned(subject, purpose='concept'), 'choose-stock-topic')]))
        if len(calls) == 2:
            assert not payload.get('tools')
            return httpx.Response(200, content=complete([final(invitation)], invitation))
        if len(calls) == 3:
            assert_initial_plan_only(payload)
            parameters = payload['tools'][0]['parameters']['properties']
            assert parameters['current_user_quote']['enum'] == [followup]
            assert parameters['context_user_quote']['enum'] == ['', subject]
            assert invitation not in json.dumps(payload['input'], ensure_ascii=False)
            reads_schema = parameters['reads']['items']['anyOf']
            branch = next(item for item in reads_schema
                          if item['properties']['name']['enum'] == ['read_stock_trend'])
            assert set(branch['properties']['arguments']['required']) == set(arguments)
            return httpx.Response(200, content=complete([function('plan_stock_task',
                planned(followup, purpose='stock_research', context=subject,
                        reads=[{'name': 'read_stock_trend', 'arguments': arguments}]), 'read-recent-trend')]))
        assert len(calls) == 4
        output = next(json.loads(item['output']) for item in payload['input']
                      if item.get('type') == 'function_call_output' and item['call_id'] == 'read-recent-trend')
        assert output['ok'] and len(output['tool_results']) == 1
        result = output['tool_results'][0]['result']
        assert result['tool_name'] == 'read_stock_trend' and result['date'] == '2026-11-02'
        return httpx.Response(200, content=complete([final(answer)], answer))

    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'openai')
        created = create(client, text=subject).json()
        assert drive(runtime, created['task_id'])['state'] == 'completed'
        assert deltas(created['task_id']) == invitation
        assert len(calls) == 2 and reads == []

        session_path = '/api/v1/ai/sessions/' + created['session_id']
        response = client.post(session_path + '/messages',
                               json={'text': followup, 'consent': True, 'request_key': 'stock-trend-followup'})
        assert response.status_code == 202, response.text
        task_id = response.json()['task_id']
        follow_task_ids.append(task_id)
        assert drive(runtime, task_id)['state'] == 'completed'
        assert reads == [('read_stock_trend', arguments)] and len(calls) == 4
        assert deltas(task_id) == answer
        messages = client.get(session_path).json()['messages']
        assert [row['text'] for row in messages] == [subject, invitation, followup, answer]
        assert messages[-1]['source_context']['scope']['authorized_user_messages'] == [followup, subject]
        assert messages[-1]['source_context']['web']['used'] is False
    finally:
        runtime.shutdown()
