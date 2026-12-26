"""Forecasting requires opt-in, an issued local card and an on-time complete answer."""
import json
import sqlite3
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

from app.core import connect
from app.services import ai_agent_runtime, ai_full_market_review, ai_read_tools, ai_service
from app.services import review_forecast as forecast, review_ledger as ledger
from app.services.ai_runtime import AIRuntime
from test_ai_agent_round import actual_read_tool, complete, create, final, function, mock_network
from test_ai_agent_round import modern_agent_client as client
from test_ai_full_market_review import sources
from test_ai_service import drive, enable, fake
from test_review_ledger import A, B, C, FRI, MON, TUE, frame_at, point, stamp, store

QUESTION = '请用本地资料综合复盘 2026-11-09 的 A 股盘面。'
ANSWER = '已分开核对原股留存与同轮延续。\n次日同轮 2026-11-09 1=80 2=20 3=待核'
SNAPSHOT = point(MON)['snapshot_id']


@pytest.fixture
def market(client, sources, monkeypatch):
    # Install the ledger before these artificial closes. No production clock or data is touched.
    with connect() as db:
        db.execute("UPDATE _schema_migration SET applied_at_ms=? WHERE name='057_review_ledger.sql'", (stamp(FRI)-1,))
    monkeypatch.setattr(ledger, 'now_ms', lambda: stamp(MON) + 1000)
    monkeypatch.setattr(ai_agent_runtime, 'now_ms', lambda: stamp(MON) + 4*3600000)
    monkeypatch.setattr(ai_service, 'now_ms', lambda: stamp(MON) + 4*3600000)
    monkeypatch.setattr('app.services.ai_runtime.now_ms', ai_service.now_ms)
    monkeypatch.setattr(forecast, 'now_ms', lambda: stamp(MON) + 4*3600000)
    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', actual_read_tool)
    monkeypatch.setattr(ai_read_tools, '_market', lambda _: SimpleNamespace(status=lambda: {'snapshot_id': SNAPSHOT}))
    store(connect, FRI, {A: 'abc', B: 'de', C: 'fg'})
    assert ledger.step()
    store(connect, MON, {A: 'abc', B: 'de', C: 'fg'}, FRI)
    assert ledger.step()
    with connect() as db:
        frame = frame_at(db, MON)
        assert forecast.card(db, MON, SNAPSHOT, ('openai', 'sample'), forecast.now_ms(), frame_sha256=frame_at(db, MON)['content_sha256'])
        cycle = {'frame_sha256': frame['content_sha256'], 'archive_replay': False}
    sources[0]['ladder']['evidence'][0]['data']['review_details']['cycle_review'] = cycle
    return cycle


def run_round(client, monkeypatch, opt_in=True, answer=ANSWER, provider='openai'):
    runtime = AIRuntime(fake)
    requests = []

    async def handler(request):
        assert request.url.path == ('/responses' if provider == 'deepseek' else '/v1/responses')
        requests.append(json.loads(request.content))
        def event(items, message=None):
            reply = complete(items, message)
            if provider == 'deepseek':
                reply = reply.replace(b'gpt-6.1-sol', b'deepseek-flash')
            return httpx.Response(200, content=reply)
        if len(requests) == 1:
            plan = {'purpose': 'market_review', 'goal': '复盘所选日', 'reads': [],
                    'web_query': '', 'web_reason': ''}
            if provider == 'deepseek':
                assert requests[0]['tools'][0]['parameters']['properties']['question_ref']['enum'] == ['current']
                plan.update(question_ref='current')
            else:
                plan.update(current_user_quote=QUESTION, context_user_quote='')
            return event([function('plan_stock_task', plan, 'plan')])
        return event([final(answer)], answer)

    mock_network(monkeypatch, handler)
    try:
        enable(client, runtime, provider)
        assert create(client, 'misplaced', text=QUESTION, review_forecast=True).status_code == 422
        wrong = create(client, 'history', as_of=FRI, market_scope='full_review', review_forecast=True, provider_id=provider)
        assert wrong.status_code == 409 and 'forecast_unavailable' in wrong.text
        assert create(client, 'non-bool', as_of=MON, market_scope='full_review', review_forecast=1).status_code == 422
        assert not requests
        options = {'review_forecast': True} if opt_in else {}
        accepted = create(client, 'review', text=QUESTION, as_of=MON, market_scope='full_review', provider_id=provider, **options)
        assert accepted.status_code == 202, accepted.text
        saved = accepted.json()
        result = drive(runtime, saved['task_id'])
        assert result['state'] == 'completed' and len(requests) == 2, (result, len(requests))
        payload = requests[-1]['input']
        system = next(row['content'] for row in payload if row.get('role') == 'system')
        assert ai_full_market_review.PROMPT in system
        for term in ('先复核昨日', '最强反证', '可留空', '低位补涨', '滞后补跌', '否定条件', '待核',
                     '分档首次可见不等于首封', '固定昨日后排', '首板前三个交易日已封过的再起单列', '同支与跨支',
                     '固定分歧日名单', '追平不算突破', '双向扣重', '两个相邻收盘', '不判新周期',
                     '固定昨收封板名单', '原股再封与同支晋级', '昨日未跌今转跌', '不能据此预测退潮',
                     '同批晋二、晋三', '两日查重不能替代补涨核验', '只核到原股就不推断题材延续',
                     '首见先后不能证明带动', '分歧日下跌组', '前收不可比就留空', '上涨未收复', '守住与再失'):
            assert term in system
        assert (forecast.PROMPT in system) == opt_in
        output = next(json.loads(row['output']) for row in payload if row.get('type') == 'function_call_output')
        [read] = output['tool_results']
        ladder = next(row['data'] for row in read['result']['evidence'] if row['kind'] == 'ladder')
        return saved['session_id'], ladder.get('forecast_card')
    finally:
        runtime.executor.shutdown(wait=True)


def summary(db, day):
    return forecast.build(db, frame_at(db, day), {}, {})


def test_deepseek_transport_receives_frozen_prompt_and_binds_response_model(client, market, monkeypatch):
    session, card = run_round(client, monkeypatch, provider='deepseek')
    assert card['history']['scored'] == 0
    receipt = client.get('/api/v1/ai/sessions/'+session).json()['messages'][-1]['receipt']
    assert receipt['forecast']['state']=='registered' and receipt['sent_count']==2
    with connect() as db:
        [row] = db.execute('SELECT * FROM review_ai_forecast').fetchall()
        assert row['provider_id'] == 'deepseek' and row['model'] == 'deepseek-flash'
        assert json.loads(row['payload_json'])['response_model'] == row['model']


def test_opt_in_worker_then_daily_check_and_no_future_leakage(client, market, monkeypatch):
    session, card = run_round(client, monkeypatch)
    duplicate = create(client, 'retry', as_of=MON, market_scope='full_review', review_forecast=True)
    assert duplicate.status_code == 409 and 'forecast_unavailable' in duplicate.text
    assert '该模型今天已有预测记录' in duplicate.text and '取消预测' not in duplicate.text
    assert card and card['template'] == '次日同轮 2026-11-09 1=? 2=? 3=?'
    assert [r['independent'] for r in card['targets']] == [3, 2, 2]
    assert card['history']['scored'] == 0
    with connect() as db:
        [row] = db.execute('SELECT * FROM review_ai_forecast').fetchall()
        who = (row['provider_id'], row['model'])
        assert json.loads(row['payload_json'])['probabilities'] == [80, 20, None]
        assert forecast.card(db, MON, SNAPSHOT, who, forecast.now_ms(), frame_sha256=frame_at(db, MON)['content_sha256']) is None
        before = summary(db, MON)
        [model] = before['models']
        assert model['pending'] == 2 and model['abstained'] == 1 and model['scored'] == 0
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("UPDATE review_ai_forecast SET provider_id='another'")
    monkeypatch.setattr(ledger, 'now_ms', lambda: stamp(TUE) + 1000)
    monkeypatch.setattr(forecast, 'now_ms', lambda: stamp(TUE) + 2000)
    store(connect, TUE, {A: 'ah', B: 'x', C: 'ij'}, MON)
    assert ledger.step()
    with connect() as db:
        assert summary(db, MON) == before
        [group] = summary(db, TUE)['models']
        assert group['correct'] == group['scored'] == 2
        assert group['found'] == group['met'] == 1 and group['missed'] == group['false_positive'] == 0
        assert group['abstained_known'] == 1 and group['abstained_met'] == 0
        assert group['brier'] == .04 and group['base_brier'] == .25
        assert [v['outcome'] for v in group['cases']] == ['met', 'not_met', 'not_met']
        for model, expected in ((who, 2), (('other', who[1]), 0), ((who[0], 'other'), 0)):
            card = forecast.card(db, TUE, point(TUE)['snapshot_id'], model, forecast.now_ms(), frame_sha256=frame_at(db, TUE)['content_sha256'])
            assert card['history']['scored'] == expected
            assert 'probabilities' not in card and 'message' not in str(card)
        db.execute('UPDATE ai_session SET expires_at_ms=1 WHERE session_id=?', (session,))
        assert summary(db, TUE)['state'] == 'empty'
        db.execute('DELETE FROM ai_session WHERE session_id=?', (session,))
        assert db.execute('SELECT COUNT(*) FROM review_ai_forecast').fetchone()[0] == 0


@pytest.mark.parametrize('choice', ['default', 'replay', 'malformed', 'mismatched_frame'])
def test_no_receipt_without_permission_exact_source_and_valid_output(client, market, monkeypatch, choice):
    market['archive_replay'] = choice == 'replay'
    if choice == 'mismatched_frame':
        market['frame_sha256'] = '0' * 64
    session, card = run_round(client, monkeypatch, choice != 'default', '缺档待核' if choice == 'malformed' else ANSWER)
    assert bool(card) == (choice == 'malformed')
    receipt = client.get('/api/v1/ai/sessions/'+session).json()['messages'][-1]['receipt']
    expected = {'default':'not_requested', 'malformed':'invalid_format'}.get(choice,'no_card')
    assert receipt['forecast']['state']==expected and receipt['sent_count']==2
    with connect() as db:
        assert summary(db, MON)['state'] == 'empty'
        assert forecast.card(db, MON, SNAPSHOT, ('openai', 'test'), stamp(TUE), frame_sha256=frame_at(db, MON)['content_sha256']) is None
        with pytest.raises(HTTPException) as conflict:
            forecast.card(db, MON, 'wrong', ('openai', 'test'), forecast.now_ms(), frame_sha256=frame_at(db, MON)['content_sha256'])
        assert conflict.value.status_code == 409


def test_exact_terminal_line_only():
    day = {'date': MON, 'items': [{'rank': i} for i in range(1, 4)]}
    assert forecast._parse(ANSWER.replace('80', '100').replace('=20', '=0'), day) == [100, 0, None]
    for wrong in (ANSWER + '\n注', ANSWER + '\n' + ANSWER, ANSWER.replace(MON, TUE), ANSWER[:-2],
                  ANSWER.replace('80', '101'), ANSWER.replace('2=', '1='), ANSWER.replace('80', '80%')):
        assert forecast._parse(wrong, day) is None


def test_skipped_outcomes_are_visible_and_not_used_as_correct_negatives():
    rows = [({'probability': p, 'outcome': value}, .25)
            for p, value in [(50, 'met'), (None, 'pending'), (0, 'met'), (100, 'not_met'), (20, 'unknown')]]
    group = forecast._score(rows, ('example', 'model'))
    assert group['abstained'] == 2 and group['abstained_known'] == group['abstained_met'] == 1
    assert group['unknown'] == 1 and group['pending'] == 0
    assert group['scored'] == 2 and group['brier'] == 1 and group['correct'] == 0
    assert group['missed'] == group['false_positive'] == 1


def test_reconstructed_next_day_never_counts_as_live(client, market, monkeypatch):
    run_round(client, monkeypatch)
    monkeypatch.setattr(ledger, 'now_ms', lambda: stamp(TUE) + 86400000)
    monkeypatch.setattr(forecast, 'now_ms', ledger.now_ms)
    store(connect, TUE, {A: 'ah', B: 'x', C: 'ij'}, MON)
    assert ledger.step()
    with connect() as db:
        [g] = summary(db, TUE)['models']
        assert g['scored'] == 0 and g['unknown'] == 2 and g['brier'] is None
        assert all(c['next_date'] is c['risk'] is c['retained'] is None for c in g['cases'])


def test_gap_is_disclosed_even_if_no_receipts_survive(client, market, monkeypatch):
    monkeypatch.setattr(ledger, 'now_ms', lambda: stamp(TUE) + 4000)
    store(connect, TUE, {A: 'ah', B: 'x', C: 'ij'}, FRI)
    assert ledger.step()
    with connect() as db:
        result = summary(db, TUE)
        assert result['state'] == 'unknown' and result['days'] == 1 and '不连续' in result['reason']


def test_modified_card_does_not_affect_frozen_base(client, market, monkeypatch):
    original = forecast.remember

    def corrupt(db, task, message_id, text, issued, runtime, response_model):
        for tool in runtime['tool_results']:
            for row in tool['evidence']:
                if row['kind'] == 'ladder':
                    row['data']['forecast_card']['history']['scored'] = 10
        original(db, task, message_id, text, issued, runtime, response_model)

    monkeypatch.setattr(forecast, 'remember', corrupt)
    _, card = run_round(client, monkeypatch)
    assert card['history']['scored'] == 0
    with connect() as db:
        assert summary(db, MON)['state'] == 'empty'
