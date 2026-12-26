"""Full review readback uses only the saved evidence; previous history authorization is immutable."""
from copy import deepcopy
import json

import httpx
import pytest

from app import core
from app.services import ai_full_market_review, ai_read_tools
from app.services.ai_runtime import AIRuntime
from test_ai_agent_round import (
    actual_read_tool, complete, create, final, function, mock_network, modern_agent_client as client,
)
from test_ai_service import drive, enable, fake

from app.services import ai_answer_review as check, ai_facts
from test_ai_full_review_checks import DAY, PAGE, data, codes


def _facts():
    rows = ai_facts.ledger([data()])
    refs = {r.get('measure'): r['id'] for r in rows}
    refs['noon'] = next(r['id'] for r in rows if r['stage'] == '午评')
    return refs


@pytest.mark.parametrize('line', [
    '留存时点11:35–11:36（partial）：涨21/跌17/平0，半日成交1467亿元〔{noon}〕，封板3家。',
    '午评采集时间 11:35 至 11:36，半日成交1467亿元〔{noon}〕。',
    '盘前冻结候选样本21只（非全市场），样本成交额23亿元〔{sample}〕。',
    '盘前样本，不代表全市场，样本成交额23亿元〔{sample}〕。',
    '盘前竞价，样本成交额23亿元〔{sample}〕。',
    '半日成交1467亿元〔{noon}〕（采集时段11:35–11:36）。',
    '无高标带动，不预设龙头。',
])
def test_collection_clock_and_sample_disclaimers_are_not_quote_scopes(line):
    assert not codes(line.format(**_facts()))


@pytest.mark.parametrize('line', [
    '09:35 成交1467亿元〔{noon}〕。',
    '留存时点09:35，成交1467亿元〔{noon}〕。',
    '留存时点09:35，半日成交1467亿元〔{noon}〕。',
    '留存时点11:35–11:36，09:35 成交1467亿元〔{noon}〕。',
    '留存时点11:35–11:36，收盘成交1467亿元〔{noon}〕。',
    '半日成交1467亿元〔{sample}〕。',
    '全市场成交额23亿元〔{sample}〕。',
    '当日由高标带动。',
    '无高标带动，合成甲直接带动合成乙。',
])
def test_collection_clock_does_not_override_an_explicit_conflict(line):
    assert codes(line.format(**_facts())).intersection({'amount_scope', 'causal'})


@pytest.mark.parametrize('line', [
    '留存观察日11-04，*合成乙（000002）标"严重异动"，观察起始11-05至2026-11-18，当日收平。',
    '- 异动记录为供应商监控口径：如*合成乙（000002）当日 -2%，收盘 4 元，被标“严重异动”，监控期 2026-11-05 至 2026-11-18，成交 1.00 亿元。',
    '12只监控样本，*合成乙（000002）当日-1%（成交1亿〔F01〕），被列入"严重异动"，监控期2026-11-05至2026-11-18（供应商口径，非官方监管期限）。',
    r'**\*合成乙（000002.SZ）：严重异动，监控期2026-11-05至2026-11-18（供应商口径，非官方监管期限）**。',
    '***合成乙（000002）：严重异动，监控期2026-11-05至2026-11-18（供应商口径，非官方监管期限）**。',
    '**十一、下一交易日（2026-11-05 周四）复核条件**',
    '**下一交易日（2026-11-05）观察清单：**',
    '## 下一交易日（11-05）验证条件',
])
def test_observation_windows_and_headings_are_not_future_outcomes(line):
    assert 'later_day' not in codes(line)


@pytest.mark.parametrize('line', [
    '*合成乙（000003）标"严重异动"，观察起始11-05至2026-11-18。',
    '**合成甲（000002.SZ）：严重异动，监控期2026-11-05至2026-11-18（供应商口径，非官方监管期限）**。',
    '**合成乙（000002.SH）：严重异动，监控期2026-11-05至2026-11-18（供应商口径，非官方监管期限）**。',
    '***合成乙（000002.SZ）：严重异动，监控期11-05至2026-11-18（供应商口径，非官方监管期限）**，11-18已收盘。',
    '*合成乙（000002）标"严重异动"，观察起始11-05至2026-11-19。',
    '*合成乙（000002）标"其他异动"，观察起始11-05至2026-11-18。',
    '*合成乙（000002）标"严重异动"，官方监管期11-05至2026-11-18。',
    '*合成乙（000002）标"严重异动"，监控期11-05至2026-11-18已收盘。',
    '*合成乙（000002）标"严重异动"，监控期11-05至2026-11-18，11-05已涨停。',
    '*合成乙（000002），另外一只合成甲被列入"严重异动"，监控期11-05至2026-11-18。',
    '下一交易日（2026-11-05）已经涨停。',
    '**下一交易日（2026-11-05）观察清单：**当日已收盘。',
    '**下一交易日（2026-11-05）观察清单：**\n11-05 收盘已披露。',
    '## 下一交易日（11-05）验证条件，11-05收盘涨5%。',
])
def test_wrong_code_or_dates_and_actual_future_claims_remain_flagged(line):
    assert 'later_day' in codes(line)


def archived():
    text = '**下一交易日（2026-11-05）观察清单：**'
    anchor = {**deepcopy(PAGE), 'as_of':DAY, 'kind':'market'}
    results = [data()]
    initial = check.review(text, results, anchor)
    initial.update(state='conflict', issues=[
        {'code':'later_day','level':'conflict','message':'合成日期警示','fact_ids':[]}])
    return text, {'page_anchor':anchor, 'answer_review':initial, 'tool_results':results}


def test_only_displayed_state_is_rechecked_on_complete_local_reviews():
    text, ctx = archived()
    before = deepcopy(ctx)
    display = check.recheck_archived(text, ctx)
    assert ctx == before
    assert display == {'policy':'full-review-recheck-v1','state':'limited'}
    assert not check.recheck_archived(text+'\n11-05已收盘', ctx)
    assert not check.recheck_archived(text+'\n合成甲带动合成乙', ctx)


@pytest.mark.parametrize('broken', ['version','facts','day','stage','unknown','no_tools','no_issues','changed_ref',
                                    'malformed','gaps','web','not_market','issue','truncated','missing_last','changed_day','cutoff','web_call','wrong_scope','no_proof'])
def test_cannot_clear_unrelated_or_unverifiable_alerts(broken):
    text, ctx = archived()
    original = ctx['answer_review']
    if broken == 'version':
        original['version'] = 'unknown'
    elif broken == 'facts':
        original['facts'][0]['raw'] = '76'
    elif broken == 'day':
        ctx['page_anchor']['observation']['through'] = '2026-11-05'
    elif broken == 'stage':
        ctx['page_anchor']['observation']['stage'] = '1430'
    elif broken == 'unknown':
        ctx['tool_results'][0]['state'] = 'unknown'
    elif broken == 'no_tools':
        ctx['tool_results'] = []
    elif broken == 'no_issues':
        original['issues'] = []
    elif broken == 'changed_ref':
        original['referenced_ids'] = ['F99']
    elif broken == 'malformed':
        ctx['tool_results'] = ['truncated']
    elif broken == 'gaps':
        original['gap_count'] += 1
    elif broken == 'web':
        ctx['web'] = {'used': True}
    elif broken == 'not_market':
        ctx['page_anchor']['kind'] = 'stock'
    elif broken == 'issue':
        original['issues'][0]['code'] = 'cohort_total'
    elif broken == 'missing_last':
        original['facts'].pop()
    elif broken == 'web_call':
        ctx['web'] = {'used': False, 'search_call_count':1}
    elif broken == 'cutoff':
        ctx['page_anchor']['observation']['cutoff_at'] = DAY + 'T14:30:00+08:00'
    elif broken == 'wrong_scope':
        ctx['page_anchor']['market_scope'] = 'all'
    elif broken == 'no_proof':
        ctx['tool_results'][0]['evidence'] = []
    elif broken == 'truncated':
        original['facts'] = []
    else:
        ctx['tool_results'][0]['date'] = '2026-11-03'
    assert check.recheck_archived(text, ctx) is None


def test_legacy_ledger_requires_all_original_rows_and_references():
    text, ctx = archived()
    old = ctx['answer_review']
    legacy = ai_facts.ledger(ctx['tool_results'], include_overview_amounts=False)
    assert 0 < len(legacy) < len(old['facts'])
    old['facts'] = legacy
    assert check.recheck_archived(text, ctx)['state'] == 'limited'
    old['facts'][0]['label'] = 'changed'
    assert check.recheck_archived(text, ctx) is None


def test_readback_does_not_overwrite_receipt_history_or_retry_an_answer(client, monkeypatch):
    answer, archived_context = archived()
    reads, calls = [], []

    def fill(result, page):
        reads.append(page['as_of'])
        result.update(data())

    async def handler(request):
        calls.append(1)
        if len(calls) == 1:
            plan = {'purpose':'market_review', 'question_ref':'current', 'goal':'核对所选日',
                    'reads':[], 'web_query':'', 'web_reason':''}
            wire = complete([function('plan_stock_task', plan, 'qa')])
        else:
            wire = complete([final(answer)], answer)
        return httpx.Response(200, content=wire.replace(b'gpt-6.1-sol', b'deepseek-flash'))

    monkeypatch.setattr(ai_read_tools, 'execute_read_tool', actual_read_tool)
    monkeypatch.setattr(ai_full_market_review, 'fill_full_review', fill)
    mock_network(monkeypatch, handler)
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'deepseek')
        created = create(client, 'archive-check', text=f'请完整复盘 {DAY} 的 A 股盘面。', as_of=DAY,
                         market_scope='full_review', provider_id='deepseek').json()
        with monkeypatch.context() as patch:
            # Simulate only the earlier checker. All worker and storage code runs normally.
            current_check = check.review

            def legacy_review(*args, **kwargs):
                result = current_check(*args, **kwargs)
                result.update(state='conflict', issues=archived_context['answer_review']['issues'])
                return result
            patch.setattr(check, 'review', legacy_review)
            assert drive(runtime, created['task_id'])['state'] == 'completed'

        def saved():
            with core.connect() as db:
                return tuple(db.execute(
                    "SELECT m.text,m.interpretation_json,t.usage_json,t.cost_nusd FROM ai_message m "
                    "JOIN ai_task t USING(task_id) WHERE t.task_id=? AND m.role='assistant'",
                    (created['task_id'],)).fetchone())

        before = saved()
        for _ in range(2):
            response = client.get('/api/v1/ai/sessions/' + created['session_id']).json()
            result = response['messages'][-1]
            assert result['text'] == answer
            assert result['source_context']['answer_review']['state'] == 'conflict'
            assert result['source_context']['readback_review']['state'] == 'limited'
            assert response['material_options']['recent_messages'] == 1
        assert before == saved() and 'readback_review' not in json.loads(before[1])['source_context']
        assert reads == [DAY] and len(calls) == 2
    finally:
        runtime.shutdown()
