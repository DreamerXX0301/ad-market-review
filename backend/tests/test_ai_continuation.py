"""No provider IO. Exercise the v5 worker, SQLite archive, SSE and subsequent requests."""
import json
from concurrent.futures import Future

import httpx
import pytest
from fastapi.testclient import TestClient

from app import core
from app.adapters.ai_agent import AgentBridge
from app.routers.ai_events import router as events_router
from app.services import ai_agent_protocol, ai_service, review_forecast
from app.services.ai_runtime import AIRuntime
from test_ai_agent_round import complete, create, final, frame, function, mock_network
from test_ai_agent_round import modern_agent_client as client
from test_ai_full_market_review import sources
from test_ai_semantic_round import no_ip_network, planned
from test_ai_service import drive, enable, fake
from test_ai_stream_limits import Chunks, delta
from test_review_forecast import ANSWER, MON, QUESTION, market

RESUME = '请从上轮未写完的小节继续，先补全断句，再核对剩余内容。'


def _send(client, path, key, question=RESUME, **extra):
    return client.post(path + '/messages', json={
        'text': question, 'consent': True, 'request_key': key, **extra,
    })


def _events(client, task_id, cursor=0):
    response = client.get(f'/api/v1/ai/tasks/{task_id}/events?after={cursor}')
    response.raise_for_status()
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]


def _cutoff(answer, model, output_tokens):
    return frame({'type': 'response.incomplete', 'response': {
        'model': model, 'status': 'incomplete', 'output': [final(answer)],
        'incomplete_details': {'reason': 'max_output_tokens'},
        'usage': {'input_tokens': 100, 'output_tokens': output_tokens},
    }})


@pytest.mark.parametrize('provider,model,path,plan_limit,limit', [
    ('deepseek', 'deepseek-flash', '/responses', 3072, 3072),
    ('openai', 'gpt-6.1-sol', '/v1/responses', 6144, 12288),
])
def test_continue_only_after_explicit_consent_from_latest_stored_break_point(
        client, market, monkeypatch, provider, model, path, plan_limit, limit):
    client.app.include_router(events_router)
    calls = []
    partial = '合成首段，禁止作为新授权。' + '留存样本待核🧭。' * 410 + '\n## 11. 30 日涨幅榜\n- 统计区间202'
    assert len(partial.encode()) > ai_agent_protocol.MAX_HISTORY_BYTES
    tail = '统计区间对应的历史覆盖仍需核验。\n## 12. 异动与监管\n合成测试结尾。'
    async def handler(request):
        assert request.url.path == path
        payload = json.loads(request.content)
        calls.append(payload)
        assert payload['model'] == model and payload['stream'] and not payload['store']
        if len(calls) in (1, 3):
            assert payload['max_output_tokens'] == plan_limit
            plan = planned(QUESTION if len(calls) == 1 else RESUME,
                           context='' if len(calls) == 1 else QUESTION,
                           query='不得外发' if len(calls) == 3 else '',
                           reason='合成计划请求' if len(calls) == 3 else '')
            if provider == 'deepseek':
                refs = payload['tools'][0]['parameters']['properties']['question_ref']['enum']
                assert refs == (['current'] if len(calls) == 1 else ['current', 'current_and_previous'])
                plan.pop('current_user_quote')
                plan.pop('context_user_quote')
                plan['question_ref'] = refs[-1]
            body = complete([function('plan_stock_task', plan, 'plan')])
            return httpx.Response(200, content=body.replace(b'gpt-6.1-sol', model.encode()))
        assert payload['max_output_tokens'] == limit
        if provider == 'deepseek':
            assert f'上限为{limit}个输出令牌' in payload['input'][0]['content']
            assert '约1800个汉字' in payload['input'][0]['content']
        if len(calls) == 2:
            wire = delta(partial) + _cutoff(partial, model, limit)
            return httpx.Response(200, stream=Chunks(wire[i:i+17] for i in range(0, len(wire), 17)))
        assert len(calls) == 4
        return httpx.Response(200, content=complete([final(tail)], tail).replace(b'gpt-6.1-sol', model.encode()))

    mock_network(monkeypatch, handler)
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, provider)
        caps = next(p['capabilities'] for p in client.get('/api/v1/ai/providers').json()['items']
                    if p['provider_id'] == provider)
        assert (caps['answer_output_tokens'], caps['review_output_tokens']) == (plan_limit, limit)
        assert caps['images'] == (provider == 'openai') and caps['pdf_mode'] == 'text_only'
        ids = create(client, 'cutoff', provider_id=provider, text=QUESTION, as_of=MON,
                     market_scope='full_review', review_forecast=True).raise_for_status().json()
        task = drive(runtime, ids['task_id'])
        assert task['state'] == 'failed' and task['reason_code'] == 'output_truncated', task
        assert task['usage']['output_tokens'] == limit + 50 and task['cost']['state'] == 'estimated'
        session = '/api/v1/ai/sessions/' + ids['session_id']
        second = TestClient(client.app)
        detail = second.get(session).json()
        saved = detail['messages'][-1]
        assert saved['partial'] and saved['can_continue'] and saved['text'] == partial
        assert saved['reason_code'] == 'output_truncated'
        assert 'forecast_card' in str(saved['source_context']['tool_results'])
        summary = second.get('/api/v1/ai/sessions').json()['items'][0]
        assert summary['latest_state'] == 'failed' and summary['message_count'] == 2
        events = _events(second, ids['task_id'])
        assert ''.join(e['text'] for e in events if e['type'] == 'delta') == partial
        assert events[-1]['state'] == 'failed' and events[-2]['reason_code'] == 'output_truncated'
        with core.connect() as db:
            assert db.execute('SELECT count(*) FROM review_ai_forecast').fetchone()[0] == 0
            db.execute('DELETE FROM ai_task_event WHERE task_id=?', (ids['task_id'],))
        assert _events(second, ids['task_id'])[-1]['message_id'] == saved['message_id']
        assert second.get(session).json() == detail
        resume = {'continue_from_message_id': saved['message_id']}
        assert _send(second, session, 'consent', consent=False, **resume).status_code == 422
        assert _send(second, session, 'escalate', review_forecast=True, **resume).status_code == 422
        assert _send(second, session, 'wrong', continue_from_message_id='other').status_code == 409
        assert len(calls) == 2
        accepted = _send(second, session, 'continue', **resume).raise_for_status().json()
        assert _send(client, session, 'continue', **resume).json() == accepted
        assert _send(client, session, 'parallel', **resume).status_code == 409
        assert len(calls) == 2
        done = drive(runtime, accepted['task_id'])
        assert done['state'] == 'completed', done
        assert len(calls) == 4
        assert _send(client, session, 'continue', **resume).json() == accepted
        assert _send(client, session, 'stale', **resume).status_code == 409
        assert _send(client, session, 'continue', question='不同参数', **resume).status_code == 409
        planner, answer = calls[2:]
        assert '统计区间202' not in str(planner) and QUESTION in str(planner)
        assert review_forecast.PROMPT not in answer['input'][0]['content']
        assert not any(t.get('name') == 'request_web_search' for t in answer['tools'])
        history = answer['input'][2:4]
        assert history[0] == {'role': 'user', 'content': QUESTION}
        assert history[1]['role'] == 'assistant' and history[1]['content'].endswith('统计区间202')
        assert '未完成回答' in history[1]['content'] and '合成首段' not in history[1]['content']
        assert len(core.dumps(history).encode()) <= ai_agent_protocol.MAX_HISTORY_BYTES
        refreshed = client.get(session).json()['messages']
        assert [r['text'] for r in refreshed] == [QUESTION, partial, RESUME, tail]
        assert refreshed[1]['partial'] and not refreshed[1].get('can_continue')
        assert refreshed[2]['continue_from_message_id'] == saved['message_id']
        assert refreshed[3]['source_context']['history_window']['continued']
        assert refreshed[3]['source_context']['scope']['local_only'] is True
        assert 'forecast_card' not in str(refreshed[3]['source_context']['tool_results'])
        assert refreshed[3]['source_context']['tool_results'][0]['date'] == MON
        with core.connect() as db:
            assert db.execute('SELECT count(*) FROM review_ai_forecast').fetchone()[0] == 0
            assert db.execute('SELECT count(*) FROM ai_request_receipt').fetchone()[0] == 4
        assert len(calls) == 4
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('stop', ['eof', 'empty_final', 'incomplete', 'item_incomplete', 'network', 'filtered'])
def test_partial_even_with_parseable_forecast_never_scores(client, market, monkeypatch, stop):
    seen = []
    async def handler(request):
        seen.append(request.url.path)
        if len(seen) == 1:
            return httpx.Response(200, content=complete([function('plan_stock_task', planned(QUESTION))]))
        class Broken(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield delta(ANSWER)
                if stop == 'network':
                    raise httpx.ReadError('synthetic transport stopped')
                if stop == 'eof':
                    return
                if stop == 'incomplete':
                    yield _cutoff(ANSWER, 'gpt-6.1-sol', 12288)
                    return
                if stop == 'filtered':
                    yield frame({'type': 'response.incomplete', 'response': {
                        'status': 'incomplete', 'incomplete_details': {'reason': 'content_filter'},
                        'output': [final(ANSWER)]}})
                    return
                parts = [] if stop == 'empty_final' else [{**final(ANSWER), 'status': 'incomplete'}]
                yield complete(parts)
        return httpx.Response(200, stream=Broken())

    mock_network(monkeypatch, handler)
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        ids = create(client, text=QUESTION, as_of=MON, market_scope='full_review', review_forecast=True).json()
        task = drive(runtime, ids['task_id'])
        assert task['state'] == 'failed'
        assert task['reason_code'] == {'network': 'network_error', 'incomplete': 'output_truncated',
                                       'filtered': 'refusal', 'empty_final': 'invalid_response'}.get(stop, 'incomplete_response')
        if stop in ('network', 'eof'):
            assert task['cost']['state'] == 'pending'
        saved = client.get('/api/v1/ai/sessions/' + ids['session_id']).json()['messages'][-1]
        assert saved['partial'] and saved['text'] == ANSWER
        if stop == 'filtered':
            assert not saved.get('can_continue')
            denied = _send(client, '/api/v1/ai/sessions/' + ids['session_id'], 'filtered',
                           continue_from_message_id=saved['message_id'])
            assert denied.status_code == 409
        assert 'forecast_card' in str(saved['source_context']['tool_results'])
        with core.connect() as db:
            assert not db.execute('SELECT 1 FROM review_ai_forecast').fetchone()
        runtime.recover_interrupted()
        runtime.tick('test')
        assert len(seen) == 2
    finally:
        runtime.shutdown()


def test_twenty_rounds_with_long_replies_bound_context_without_mutating_history(client, monkeypatch):
    calls = []
    questions = [f'合成股票研究第 {i} 轮，继续解读第 {i} 项。' for i in range(1, 21)]
    answers = [f'合成开头{i}。' + '股🧭\n' * (1530 if i % 3 == 0 else 2) + f'合成结尾{i}。'
               for i in range(1, 21)]

    async def handler(request):
        payload = json.loads(request.content)
        i = len(calls) // 2
        calls.append(payload)
        if len(calls) % 2:
            assert '合成结尾' not in str(payload) and '合成开头' not in str(payload)
            current = questions[i]
            plan = planned(current, context=questions[i-1] if i else '', purpose='concept')
            return httpx.Response(200, content=complete([function('plan_stock_task', plan)]))
        history = payload['input'][2:next(n for n, row in enumerate(payload['input'])
                                           if row.get('content') == questions[i])]
        assert len(history) <= 4 and len(core.dumps(history).encode()) <= 8192
        planner = json.loads(calls[-2]['input'][1]['content'])['scope_input']
        assert planner['recent_user_texts'] == [item['content'] for item in history if item['role'] == 'user']
        if i:
            assert history[-2] == {'role': 'user', 'content': questions[i-1]}
            assert history[-1]['role'] == 'assistant'
            assert history[-1]['content'].startswith(f'合成开头{i}。')
            assert history[-1]['content'].endswith(f'合成结尾{i}。')
            if i % 3 == 0:
                assert '中间已节选' in history[-1]['content']
        return httpx.Response(200, content=complete([final(answers[i])], answers[i]))

    mock_network(monkeypatch, handler)
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        with core.connect() as db:
            db.execute('UPDATE ai_instance_limits SET daily_request_limit=60 WHERE singleton=1')
        for index, text in enumerate(questions):
            key = 'long-' + str(index)
            if not index:
                ids = create(client, key, text=text).raise_for_status().json()
                path = '/api/v1/ai/sessions/' + ids['session_id']
            else:
                ids = _send(client, path, key, text).raise_for_status().json()
            task = drive(runtime, ids['task_id'])
            assert task['state'] == 'completed', (index, task)
        assert len(calls) == 40
        rejected = _send(client, path, 'over')
        assert rejected.status_code == 409 and rejected.json()['detail']['reason_code'] == 'message_capacity'
        reopened = TestClient(client.app).get(path).json()
        assert reopened['message_limit'] == len(reopened['messages']) == 40
        assert [m['text'] for m in reopened['messages']] == [
            item for pair in zip(questions, answers) for item in pair]
        window = reopened['messages'][-1]['source_context']['history_window']
        assert window['included_messages'] + window['omitted_messages'] == 38
        assert window['excerpted'] and not window['continued']
        assert ai_service.providers()['usage']['requests'] == 41  # includes the fixture probe
        assert len(calls) == 40
    finally:
        runtime.shutdown()


def test_partial_is_not_normal_history_or_cross_session_authority(client, monkeypatch):
    partial = '不允许规划器或其他会话读取的合成片段'
    calls = []
    async def handler(request):
        payload = json.loads(request.content)
        calls.append(payload)
        assert partial not in str(payload)
        if len(calls) % 2:
            question = json.loads(payload['input'][1]['content'])['scope_input']['current_text']
            return httpx.Response(200, content=complete([function('plan_stock_task', planned(question))]))
        if len(calls) == 2:
            return httpx.Response(200, content=delta(partial))
        return httpx.Response(200, content=complete([final('已核验')], '已核验'))

    mock_network(monkeypatch, handler)
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        first = create(client, 'first').json()
        assert drive(runtime, first['task_id'])['state'] == 'failed'
        path = '/api/v1/ai/sessions/' + first['session_id']
        mid = client.get(path).json()['messages'][-1]['message_id']
        other = create(client, 'other').json()
        assert drive(runtime, other['task_id'])['state'] == 'completed'
        denied = _send(client, '/api/v1/ai/sessions/' + other['session_id'], 'foreign', continue_from_message_id=mid)
        assert denied.status_code == 409 and denied.json()['detail']['reason_code'] == 'continuation_unavailable'
        follow = _send(client, path, 'plain', '查一下午间数据').json()
        assert drive(runtime, follow['task_id'])['state'] == 'completed'
        assert _send(client, path, 'outdated', continue_from_message_id=mid).status_code == 409
        assert len(calls) == 6
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('overflow', [False, True])
def test_last_flush_before_finish_and_oversized_archive_preserve_whole_text(client, overflow):
    client.app.include_router(events_router)
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        ids = create(client).json()
        task_id = ids['task_id']
        task, request = runtime._claim('test')
        assert runtime._agent_authorize(task, {'ordinal': 1, 'input_bytes': 120})['request_id']
        text = '正文🧭' * 4300 + '末行必须保留。'
        bridge = runtime.agent_bridge = AgentBridge()
        runtime.agent_state = {'text': ''}
        for offset in range(0, len(text), 512):
            bridge.emit('delta', {'text': text[offset:offset+512]})
        finished = Future()
        finished.set_result({'output': {'response_type': 'agent_answer', 'text': text,
                                        'source_context': {'audit': '字' * (90000 if overflow else 1)}}})
        runtime._finish_agent(task_id, finished)
        detail = TestClient(client.app).get('/api/v1/ai/sessions/' + ids['session_id']).json()
        message = detail['messages'][-1]
        assert message['text'] == text and message['partial'] is overflow
        assert message['state'] == ('failed' if overflow else 'completed')
        if overflow:
            assert message['reason_code'] == 'archive_limit'
            assert message['source_context']['gaps']
        events = _events(client, task_id)
        assert ''.join(e['text'] for e in events if e['type'] == 'delta') == text
        assert events[-1]['state'] == message['state']
        with core.connect() as db:
            saved = db.execute("SELECT interpretation_json FROM ai_message WHERE task_id=? AND role='assistant'",
                               (task_id,)).fetchone()[0]
            assert len(saved.encode()) <= 256 * 1024
    finally:
        runtime.shutdown()


def test_restart_reads_escaped_partial_from_sqlite_without_resending_or_losing_the_tail(client):
    from app.services.ai_agent_runtime import append_event
    client.app.include_router(events_router)
    # Escaped JSON exceeds the archive budget even after removing all tools.
    text = '合成开头' + '\x01' * 46000 + '重启前的最后一行🧭'
    assert len(text.encode()) < 64 * 1024 < 256 * 1024 < len(core.dumps(text).encode())
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        ids = create(client).raise_for_status().json()
        task, _ = runtime._claim('before-restart')
        assert runtime._agent_authorize(task, {'ordinal': 1, 'input_bytes': 120})['request_id']
        with core.connect() as db:
            for pos in range(0, len(text), 1024):
                append_event(db, task, 'delta', {'text': text[pos:pos+1024]})
    finally:
        runtime.shutdown()

    recovered = AIRuntime(fake)
    try:
        recovered.recover_interrupted()
        recovered.recover_interrupted()
        assert recovered._claim('after-restart') is None
        with core.connect() as db:
            assert db.execute('SELECT count(*) FROM ai_request_receipt').fetchone()[0] == 1
            row = db.execute("SELECT text,interpretation_json FROM ai_message WHERE role='assistant'").fetchone()
            assert row['text'] == text and 'text' not in json.loads(row['interpretation_json'])
        reopened = TestClient(client.app)
        path = '/api/v1/ai/sessions/' + ids['session_id']
        question, answer = reopened.get(path).json()['messages']
        assert question['task_id'] == answer['task_id'] == ids['task_id']
        assert answer['text'] == text and answer['partial'] and answer['can_continue']
        assert answer['reason_code'] == 'interrupted_manual_retry' and answer['cost']['state'] == 'pending'
        assert answer['source_context']['archive_reduced'] and answer['source_context']['gaps']
        replay = _events(reopened, ids['task_id'])
        assert ''.join(item['text'] for item in replay if item['type'] == 'delta') == text
        assert replay[-1]['state'] == 'interrupted_manual_retry'
    finally:
        recovered.shutdown()


@pytest.mark.parametrize('claimed', [False, True])
def test_unsent_cancel_reopens_with_reason_without_fabricating_an_answer(client, claimed):
    from test_ai_attachments import file
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        question = '排队时放弃的合成提问'
        ids = create(client, text=question, attachments=[file('skipped.txt', b'UNSENT_UPLOAD')]).json()
        if claimed:
            task, _ = runtime._claim('before-cancel')
            assert task['task_id'] == ids['task_id']
        client.post('/api/v1/ai/tasks/' + ids['task_id'] + '/cancel').raise_for_status()
        if claimed:
            runtime.recover_interrupted()
            assert runtime._claim('after-cancel') is None
        data = client.get('/api/v1/ai/sessions/' + ids['session_id']).json()
        [message] = data['messages']
        assert data['active_task_id'] is None
        assert message['role'] == 'user' and message['task_state'] == 'cancelled'
        assert message['task_reason_code'] == 'cancelled' and message['cost']['state'] == 'not_sent'
        assert 'can_continue' not in message
        with core.connect() as db:
            row = db.execute('SELECT request_json,credential_ref,reservation_nusd FROM ai_task WHERE task_id=?',
                             (ids['task_id'],)).fetchone()
            assert tuple(row) == ('{}', '', 0)
        path = '/api/v1/ai/sessions/' + ids['session_id']
        follow = _send(client, path, 'follow-up', '这次只查询站内盘面').raise_for_status().json()
        with core.connect() as db:
            request = json.loads(db.execute('SELECT request_json FROM ai_task WHERE task_id=?',
                                            (follow['task_id'],)).fetchone()[0])
            assert question not in str(request) and 'UNSENT_UPLOAD' not in str(request)
            assert not request['attachment_bindings'] and request['history_window']['attachments_omitted']
            assert request['scope_input']['recent_user_texts'] == []
            assert request['history_window']['omitted_messages'] == 1
    finally:
        runtime.shutdown()


def test_repeated_cutoffs_keep_original_question_and_latest_tail_without_old_files(client, monkeypatch):
    from test_ai_attachments import file
    calls = []
    question = '请核对合成股票研究资料中三个未解决的问题。'
    refinements = [RESUME, '继续补全余下的问题，只核对观察日。']
    fragments = ['第一轮合成断点', '第二轮合成断点']
    upload = 'ATTACHMENT_ONLY_FOR_OPENING'
    async def handler(request):
        payload = json.loads(request.content)
        calls.append(payload)
        ordinal = (len(calls)-1)//2
        if ordinal:
            assert upload not in str(payload) and 'prior.txt' not in str(payload)
        if len(calls) % 2:
            assert all(fragment not in str(payload) for fragment in fragments)
            plan = planned([question, *refinements][ordinal],
                           context=['', question, refinements[0]][ordinal], purpose='stock_research')
            return httpx.Response(200, content=complete([function('plan_stock_task', plan)]))
        if ordinal:
            history = payload['input'][2:3+ordinal]
            assert history[0] == {'role': 'user', 'content': question}
            assert history[-1]['role'] == 'assistant'
            assert history[-1]['content'].endswith(fragments[ordinal-1])
            if ordinal == 2:
                assert history[1] == {'role': 'user', 'content': refinements[0]}
                assert fragments[0] not in str(payload)
        else:
            assert upload in str(payload)
        if ordinal == 2:
            return httpx.Response(200, content=complete([final('合成结尾')], '合成结尾'))
        fragment = '字' * 3000 + fragments[ordinal]
        return httpx.Response(200, content=delta(fragment) + _cutoff(fragment, 'gpt-6.1-sol', 6144))

    mock_network(monkeypatch, handler)
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        ids = create(client, text=question, attachments=[file('prior.txt', upload.encode())]).raise_for_status().json()
        path = '/api/v1/ai/sessions/' + ids['session_id']
        for index, text in enumerate(refinements):
            assert drive(runtime, ids['task_id'])['reason_code'] == 'output_truncated'
            previous = client.get(path).json()['messages'][-1]
            assert previous['can_continue'] and previous['text'].endswith(fragments[index])
            assert len(calls) == 2 * (index + 1)
            ids = _send(client, path, 'continue-' + str(index), text,
                        continue_from_message_id=previous['message_id']).raise_for_status().json()
        done = drive(runtime, ids['task_id'])
        assert done['state'] == 'completed', done
        saved = client.get(path).json()['messages']
        assert len(calls) == 6 and len(saved) == 6
        assert saved[0]['attachments'][0]['name'] == 'prior.txt'
        assert saved[-1]['text'] == '合成结尾'
        assert not any(item.get('can_continue') for item in saved)
        assert saved[-1]['source_context']['history_window'] == {
            'included_messages': 3, 'omitted_messages': 1, 'excerpted': True,
            'continued': True, 'attachments_omitted': True,
        }
    finally:
        runtime.shutdown()


def test_history_window_uses_serialized_byte_budget_for_multibyte_and_escaped_text():
    original = '问' * 2000
    tail = '🧭\t\n"\\' * 900 + '末端【核对】'
    for partial in (True, False):
        rows = [{'role': 'user', 'text': original}]
        if partial:
            rows.append({'role': 'user', 'text': '追' * 1800})
        rows.append({'role': 'assistant', 'text': tail, 'partial': partial})
        chosen, excerpted = ai_agent_protocol.history_items(rows)
        assert excerpted and len(chosen) == 2
        assert chosen[0]['content'] == original and chosen[-1]['content'].endswith('末端【核对】')
        assert len(core.dumps(chosen).encode()) <= ai_agent_protocol.MAX_HISTORY_BYTES


def test_no_visible_body_never_uses_system_reason_as_a_continuation(client, monkeypatch):
    calls = []
    async def handler(request):
        calls.append(request.url.path)
        return httpx.Response(200, content=_cutoff('', 'gpt-6.1-sol', 6144))

    mock_network(monkeypatch, handler)
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        ids = create(client).raise_for_status().json()
        assert drive(runtime, ids['task_id'])['reason_code'] == 'output_truncated'
        path = '/api/v1/ai/sessions/' + ids['session_id']
        saved = client.get(path).json()['messages'][-1]
        assert saved['partial'] and not saved['has_fragment'] and not saved.get('can_continue')
        assert _send(client, path, 'no-body', continue_from_message_id=saved['message_id']).status_code == 409
        assert len(calls) == 1
    finally:
        runtime.shutdown()


def test_visible_bytes_accumulate_across_tool_responses_and_match_sqlite_and_replay(client, monkeypatch):
    from app.services import ai_read_tools
    from app.adapters.ai_agent import MAX_TEXT_BYTES
    from test_ai_semantic_round import fixture_result
    client.app.include_router(events_router)
    question = '请用站内资料核对合成盘面。'
    before_tool = '合成' * 1800
    last = '文' * ((MAX_TEXT_BYTES - len(before_tool.encode())) // 3)
    assert len((before_tool + last).encode()) <= MAX_TEXT_BYTES < len((before_tool + last + '🧭').encode())
    calls = []
    async def handler(request):
        calls.append(request.url.path)
        if len(calls) == 1:
            output = complete([function('plan_stock_task', planned(question), 'plan')])
        elif len(calls) == 2:
            output = complete([final(before_tool), function()], before_tool)
        else:
            text = last + '🧭不可纳入的尾部'
            output = complete([final(text)], text)
        return httpx.Response(200, content=output)

    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', lambda name, args, **kwargs: fixture_result(name, args))
    mock_network(monkeypatch, handler)
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        ids = create(client, text=question).raise_for_status().json()
        task = drive(runtime, ids['task_id'])
        assert task['state'] == 'failed' and task['reason_code'] == 'stream_limit', task
        path = '/api/v1/ai/sessions/' + ids['session_id']
        message = TestClient(client.app).get(path).json()['messages'][-1]
        assert message['text'] == before_tool + last and message['has_fragment'] and message['can_continue']
        replay = _events(client, ids['task_id'])
        assert ''.join(event['text'] for event in replay if event['type'] == 'delta') == message['text']
        assert replay[-1]['state'] == 'failed' and len(calls) == 3
    finally:
        runtime.shutdown()
