"""User-turn binding for new DeepSeek plans. All responses and data are fixtures."""
from copy import deepcopy
import json

import httpx
import pytest

from app import core
from app.services import ai_full_market_review, ai_read_tools, ai_receipts, ai_scope_semantic as semantic
from app.services.ai_agent_protocol import planner_messages
from app.services.ai_runtime import AIRuntime
from test_ai_agent_round import (
    actual_read_tool, complete, create, final, function, mock_network, modern_agent_client as client,
)
from test_ai_service import drive, enable, fake


DAY = '2026-11-09'
QUESTION = f'请完整复盘 {DAY} 的 A 股盘面。' + '盘前竞价、盘中观察、龙虎榜、30 日涨幅榜。\n' * 15 + '明确缺口。'


def _round(*history):
    source = {'current_text': QUESTION, 'recent_user_texts': list(history)}
    request = {
        'round_protocol': {'version': semantic.ROUND_VERSION, 'system_prompt': '测试',
                           'question_binding': semantic.question_binding(source)},
        'request_time': {}, 'scope_input': source, 'tool_schemas': ai_read_tools.tool_schemas(),
    }
    request['intent_plan_schema'] = semantic.schema(request)
    return request


def _plan(ref='current', **changes):
    return {'purpose': 'market_review', 'question_ref': ref, 'goal': '核对所选日',
            'reads': [], 'web_query': '', 'web_reason': '', **changes}


@pytest.mark.parametrize('ref', ['current', 'current_and_previous'])
def test_only_requested_user_turns_supply_verbatim_authority(ref):
    history = ['更早的话题', '只看本地资料，核对 30 日涨幅榜。']
    request = _round(*history)
    request['scope_input']['validated_stock_focus'] = {'instrument_id': '600000.SH', 'name': '样本股'}
    request['page_anchor'] = {'subject': '另一条话题'}
    request['attachment_bindings'] = [{}]
    request['attachment_planner_source'] = 'current'
    assert 'user_quote' not in str(planner_messages(request))
    plan = _plan(ref, web_query='例子', web_reason='测试')
    decision = semantic.validate_plan(request, plan)
    expected = [QUESTION, history[-1]] if ref == 'current_and_previous' else [QUESTION]
    assert decision['scope']['authorized_user_messages'] == expected
    assert decision['accepted_plan'] == plan
    assert decision['scope']['local_only'] == (len(expected) == 2)
    assert decision['web_blocked_by_local_only'] == (len(expected) == 2)
    if len(expected) == 1:
        assert decision['web_plan']['user_quote'] == QUESTION
    request.update(accepted_stock_plan=decision['accepted_plan'], semantic_scope=decision['scope'])
    assert semantic.accepted_scope(request) == decision['scope']
    # A post-acceptance change must close permission before subsequent reads.
    request['scope_input']['recent_user_texts'][-1] = history[0]
    assert semantic.accepted_scope(request)['resources_allowed'] is False


@pytest.mark.parametrize('fault', [
    'wrong_day', 'whitespace', 'history', 'stock_focus', 'older', 'no_history', 'assistant',
    'missing', 'mixed', 'text', 'unknown_policy', 'no_schema', 'extra_ref', 'old_schema',
    'undeclared_tool', 'invalid_date', 'outside_read',
])
def test_reject_invalid_references_and_disallowed_reads_before_io(fault):
    req = _round() if fault == 'no_history' else _round('问候', '上个问题')
    args = _plan('current_and_previous')
    if fault == 'wrong_day':
        req['scope_input']['current_text'] = QUESTION.replace(DAY, '2026-11-10')
    elif fault == 'whitespace':
        req['scope_input']['current_text'] = QUESTION.replace('30 日', '30日')
    elif fault == 'history':
        req['scope_input']['recent_user_texts'].reverse()
    elif fault == 'stock_focus':
        req['scope_input']['validated_stock_focus'] = {'instrument_id': '假代码'}
    elif fault in ('older', 'assistant'):
        args['question_ref'] = fault
    elif fault == 'missing':
        args.pop('question_ref')
    elif fault == 'mixed':
        args['context_user_quote'] = '上个问题'
    elif fault == 'text':
        args['question_ref'] = QUESTION
    elif fault == 'unknown_policy':
        req['round_protocol']['question_binding']['version'] = 'future'
    elif fault == 'no_schema':
        req.pop('intent_plan_schema')
    elif fault == 'extra_ref':
        req['intent_plan_schema']['parameters']['properties']['question_ref']['enum'].append('older')
    elif fault == 'old_schema':
        req['round_protocol'].pop('question_binding')
    elif fault == 'undeclared_tool':
        args['reads'] = [{'name': 'read_market_overview', 'arguments': {'scope': 'selected_day'}}]
    elif fault in ('invalid_date', 'outside_read'):
        args['reads'] = [{'name': 'read_market_data', 'arguments': {
            'date': 'tomorrow' if fault == 'invalid_date' else DAY, 'section': 'overview'}}]
        if fault == 'outside_read':
            args['purpose'] = 'outside'
    diagnostic = {}
    assert semantic.validate_plan(req, args, diagnostic=diagnostic) == {'_error': 'invalid_tool_arguments'}
    assert semantic.safe_diagnostic(diagnostic)


def test_old_quote_round_stays_exact_and_new_round_cannot_downgrade():
    req = _round()
    prior = deepcopy(req)
    prior['round_protocol'].pop('question_binding')
    prior['intent_plan_schema'] = semantic.schema(prior)
    raw = _plan(current_user_quote=QUESTION, context_user_quote='')
    raw.pop('question_ref')
    assert semantic.validate_plan(prior, raw)['ok']
    assert semantic.validate_plan(req, raw).get('_error')
    raw['current_user_quote'] = QUESTION.replace('30 日', '30日')
    assert semantic.validate_plan(prior, raw).get('_error')
    assert semantic.validate_plan(req, raw).get('_error')


@pytest.mark.parametrize('key', ['question_ref', 'current_user_quote', 'context_user_quote'])
def test_mismatched_questions_explain_model_failure_without_blaming_the_input(key):
    hint = ai_receipts._hint({'path': 'args.' + key})
    assert '模型' in hint and '无需改写' in hint and key not in hint


@pytest.mark.parametrize('mode', ['success', 'missing_history', 'outside', 'tampered', 'wrong_scope'])
def test_deepseek_opening_uses_a_bounded_reference_and_requires_semantic_acceptance(client, monkeypatch, mode):
    reads, payloads = [], []
    runtime = AIRuntime(fake)

    def fill(result, page):
        assert page['as_of'] == DAY
        reads.append(DAY)
        result.update(date=DAY, state='partial')
        result['summary']['coverage_test_marker'] = '测试所选日'

    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', actual_read_tool)
    monkeypatch.setattr(ai_full_market_review, 'fill_full_review', fill)

    async def handler(request):
        payload = json.loads(request.content)
        payloads.append(payload)
        if len(payloads) == 1:
            assert reads == []
            [tool] = payload['tools']
            assert tool['name'] == 'plan_stock_task' and tool['strict']
            assert 'question_ref' in tool['parameters']['required']
            assert tool['parameters']['properties']['question_ref']['enum'] == ['current']
            assert 'user_quote' not in json.dumps(payload, ensure_ascii=False)
            context = json.loads(payload['input'][1]['content'])
            assert context['scope_input']['current_text'] == QUESTION
            assert context['observation_date'] == DAY
            args = _plan()
            if mode == 'missing_history':
                args['question_ref'] = 'current_and_previous'
            if mode == 'outside':
                args['purpose'] = 'outside'
            if mode == 'wrong_scope':
                args['reads'] = [{'name': 'read_market_overview', 'arguments': {'scope': 'all'}}]
            wire = complete([function('plan_stock_task', args, 'turn')])
        else:
            assert mode == 'success' and len(payloads) == 2 and reads == [DAY]
            output = next(json.loads(i['output']) for i in payload['input'] if i.get('type') == 'function_call_output')
            assert output['tool_results'][0]['result']['date'] == DAY
            wire = complete([final('合成复盘。')], '合成复盘。')
        return httpx.Response(200, content=wire.replace(b'gpt-6.1-sol', b'deepseek-flash'))

    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, 'deepseek')
        response = create(client, 'test-turn-binding', text=QUESTION, as_of=DAY,
                          market_scope='full_review', provider_id='deepseek')
        assert response.status_code == 202
        task_id = response.json()['task_id']
        if mode == 'tampered':
            with core.connect() as db:
                saved = json.loads(db.execute('SELECT request_json FROM ai_task WHERE task_id=?', (task_id,)).fetchone()[0])
                saved['round_protocol']['question_binding']['turns_sha256'] = '0' * 64
                db.execute('UPDATE ai_task SET request_json=? WHERE task_id=?', (json.dumps(saved), task_id))
        result = drive(runtime, task_id)
        assert result['state'] == ('completed' if mode in ('success', 'outside') else 'failed')
        assert reads == ([DAY] if mode == 'success' else [])
        assert len(payloads) == {'success': 2, 'tampered': 0}.get(mode, 1)
        if result['state'] == 'failed':
            assert result['reason_code'] == 'invalid_tool_arguments'
        with core.connect() as db:
            if mode == 'tampered':
                row = db.execute('SELECT cost_state, sent_at_ms, reservation_nusd FROM ai_task WHERE task_id=?',
                                 (task_id,)).fetchone()
                assert tuple(row) == ('not_sent', None, 0)
            assert db.execute('SELECT count(*) FROM ai_request_receipt WHERE task_id=?',
                              (task_id,)).fetchone()[0] == len(payloads)
    finally:
        runtime.shutdown()
