"""Equity follow-ups from a market review. Synthetic archive and provider only."""
from copy import deepcopy
from datetime import timedelta, date
import json

import httpx
import pytest

from app.services import (
    ai_answer_review as check, ai_facts, ai_full_market_review,
    ai_observation as obs, ai_read_tools as tools, ai_scope_focus, stock_summary,
)
from app.services.ai_runtime import AIRuntime
from test_ai_agent_round import actual_read_tool, complete, create, final, function, mock_network, modern_agent_client as client
from test_ai_service import drive, enable, fake
from test_ai_stock_trend import DAY, DAYS, IDENTITY, Market, STATUS, SYMBOL, local

NEXT = (date.fromisoformat(DAY) + timedelta(days=1)).isoformat()
OTHER = '000009.SZ'
PAGE = dict(as_of=DAY, kind='market', market_scope='full_review', observation=dict(through=DAY, comparison_days=[]))
REQUEST = {'page_anchor': PAGE, 'request_time': {'request_date_bj': NEXT},
           'round_protocol': {'version': 'ai-agent-round-v5', 'stock_policy': ai_facts.STOCK_POLICY}}
TABLE = f"""合成证券 {SYMBOL} {DAY}
|项目|数值|
|---|---|
|收盘价|10.30 元〔F01〕|
|当日涨跌幅|**-1.05%**〔F04〕|
|开盘 / 最高 / 最低|10.10 / 10.40 / 10.00 元〔F01〕|
|成交量|1234.57 万股〔F03〕|
|成交额|1.23 亿元〔F02〕|"""


@pytest.fixture
def market(local, monkeypatch):
    """Use the production identity resolution, daily tool and actual K projection."""
    directory = [dict(IDENTITY, kind='stock'), dict(instrument_id=OTHER, name='合成乙股', kind='stock')]
    source = Market()
    source.status = lambda: dict(STATUS, ready=True, data_begin=DAYS[0], data_end=NEXT)
    source.instruments = lambda *a, **kw: directory
    source.calendar = lambda: [*DAYS, NEXT]
    source.history_for_instruments = lambda instruments, **kw: {
        symbol: [dict(instrument_id=symbol, date=kw['end'], source='synthetic', price_basis='none',
                      close=10.3 if symbol == SYMBOL else 12.3, open=10.1, high=10.4 if symbol == SYMBOL else 13.0,
                      low=10., volume=12345678., amount=123456789.12345)] for symbol in instruments}
    monkeypatch.setattr(stock_summary, '_daily_change', lambda *a: (-1.045, None))
    for module in (tools, ai_scope_focus):
        monkeypatch.setattr(module, '_heads', lambda: {'daily_raw': {'market_snapshot_id': STATUS['snapshot_id']}})
        monkeypatch.setattr(module, '_market', lambda *args: source)
    monkeypatch.setattr(tools, '_supplement_head', lambda: 'test-supplement')
    return source


def quote(symbol=SYMBOL, day=DAY):
    return actual_read_tool('read_stock_quote', {'instrument_id': symbol, 'date': day}, page_context=PAGE)


def trend(period='D', count='30', symbol=SYMBOL[:6], day='latest'):
    return dict(instrument_id=symbol, date=day, period=period, count=count)


def archived():
    results = [obs.gap('read_stock_trend', PAGE['observation']), quote()]
    saved = check.review(TABLE, results, PAGE, include_stocks=False)
    assert saved['facts'] == [] and [r['code'] for r in saved['issues']] == ['reference']
    return {'page_anchor': deepcopy(PAGE), 'tool_results': results, 'answer_review': saved}


@pytest.mark.parametrize('symbol', [SYMBOL, SYMBOL[:6], IDENTITY['name']])
def test_old_unissued_ids_only_reconcile_all_cells_without_changing_history(market, symbol):
    context = archived()
    context['tool_results'][1] = quote(symbol)
    before = deepcopy(context)
    view = check.recheck_archived(TABLE, context)
    assert view['policy'] == 'stock-quote-recheck-v1' and view['state'] == 'limited'
    assert view['referenced_ids'] == ['F01', 'F02', 'F03', 'F04'] and context == before
    assert [r['field'] for r in view['facts']] == ['close', 'amount', 'volume', 'change_pct']
    assert all(row['date'] == DAY and row['symbol'] == SYMBOL for row in view['facts'])
    current = check.review(TABLE, [quote(symbol)], PAGE)
    assert current['state'] == 'linked' and current['facts'] == view['facts']
    assert ai_facts.model_rows([quote(symbol)], include_stocks=False) == []


@pytest.mark.parametrize('a,b', [
    ('10.30 元', '10.31 元'), ('10.10 /', '10.12 /'), ('10.40 /', '10.50 /'), ('10.00 元', '10.05 元'),
    ('-1.05%', '+1.05%'), ('-1.05%', '-1.04%'), ('1234.57', '1234.56'), ('万股', '股'), ('万股', '万手'),
    ('1.23 亿元', '1.24 亿元'), ('亿元', '万元'), ('亿元', '亿股'), ('F03', 'F02'), ('F04', 'F68'),
    ('收盘价', '开盘价'), ('成交额', '成交量'), ('成交量', '收盘价'), ('F02', 'F01'),
])
def test_wrong_measure_sign_value_unit_or_id_keeps_real_conflict(market, a, b):
    changed = TABLE.replace(a, b)
    assert changed != TABLE
    assert check.recheck_archived(changed, archived()) is None
    reviewed = check.review(changed, [quote()], PAGE)
    assert reviewed['state'] == 'conflict'
    assert {r['code'] for r in reviewed['issues']} <= {'stock_quote', 'reference'}


@pytest.mark.parametrize('a,b', [
    (SYMBOL, OTHER), (SYMBOL, SYMBOL[:6] + '.BJ'), (DAY, NEXT), (DAY, DAYS[-2]),
    ('合成证券', '合成乙股'), ('当日涨跌幅', '上周涨跌幅'), ('|收盘价|10.30 元〔F01〕|', ''),
    ('成交量', '未知口径'), ('合成证券', '多一条〔F01〕引用\n合成证券'), ('F04', 'F04-F09'),
])
def test_cannot_rebind_ambiguous_or_incomplete_archive(market, a, b):
    assert check.recheck_archived(TABLE.replace(a, b), archived()) is None


@pytest.mark.parametrize('fault', [
    'stale', 'instrument', 'price_basis', 'date', 'proof', 'metric', 'wrong_units', 'metric_day', 'permission',
    'binding', 'metric_order', 'nonfinite', 'negative', 'bad_ohlc', 'other_issue', 'already_numbered',
    'partial', 'web', 'stage', 'cutoff', 'another_day', 'gaps', 'extra_read', 'extra_quote', 'other_stock',
])
def test_never_backfill_missing_or_ambiguous_proofs(market, fault):
    ctx = archived()
    old, results, anchor = ctx['answer_review'], ctx['tool_results'], ctx['page_anchor']
    q = results[1]
    data = q['evidence'][0]['data']
    if fault == 'stale':
        q['summary']['requested_date'] = NEXT
    elif fault == 'instrument':
        data['instrument_id'] = OTHER
    elif fault == 'price_basis':
        data['price_basis'] = 'qfq'
    elif fault == 'date':
        data['date'] = NEXT
    elif fault == 'proof':
        q['evidence'][0]['evidence_id'] += 'wrong'
    elif fault == 'metric':
        q['metrics'][0]['value'] = 12
    elif fault == 'wrong_units':
        data['units']['amount'] = '万元'
    elif fault == 'metric_day':
        q['summary']['metric_defaults']['as_of'] = NEXT
    elif fault == 'permission':
        q['ok'] = False
    elif fault == 'binding':
        q['source_bindings'] = {}
    elif fault == 'metric_order':
        q['metrics'].reverse()
    elif fault == 'nonfinite':
        data['amount'] = q['metrics'][1]['value'] = float('inf')
    elif fault == 'negative':
        data['volume'] = q['metrics'][2]['value'] = -100
    elif fault == 'bad_ohlc':
        data['high'] = 1
    elif fault == 'other_issue':
        old['issues'].append({'code': 'later_day'})
    elif fault == 'already_numbered':
        old['facts'] = ai_facts.ledger([q])
    elif fault == 'partial':
        q['state'] = 'partial'
    elif fault == 'web':
        ctx['web'] = {'used': True}
    elif fault == 'stage':
        anchor['observation']['stage'] = 'noon'
    elif fault == 'cutoff':
        anchor['observation']['cutoff_at'] = '10:30'
    elif fault == 'another_day':
        anchor['observation']['through'] = NEXT
    elif fault == 'gaps':
        old['gap_count'] += 1
    elif fault == 'extra_read':
        results.append(dict(q, tool_name='read_stock_research'))
    elif fault == 'extra_quote':
        results.append(quote())
    else:
        results[0]['summary']['requested_instrument'] = OTHER
    assert check.recheck_archived(TABLE, ctx) is None


@pytest.mark.parametrize('period,count', [('D', '5'), ('D', '30'), ('D', '60'), ('W', '12'), ('M', '12')])
def test_relative_request_is_pinned_before_read_with_newer_published_head(market, period, count):
    args = trend(period, count)
    effective = obs.read_arguments(REQUEST, 'read_stock_trend', args)
    assert args['date'] == 'latest' and effective == {**args, 'date': DAY}
    assert obs.excluded(REQUEST, 'read_stock_trend', args)
    assert not obs.excluded(REQUEST, 'read_stock_trend', effective)
    result = actual_read_tool('read_stock_trend', effective, page_context=PAGE)
    assert result['date'] == DAY and 'latest_completed_date' not in result['summary']
    values = result['evidence'][0]['data']
    assert len(values['bars']) == int(count) and values['bars'][-1][0] == DAY
    docs = ai_facts.model_rows([result])
    rows = ai_facts.ledger([result])
    assert rows and len(rows) == len(docs) and rows[0]['field'] == 'close'
    assert all(r['date'] <= DAY and r['symbol'] == SYMBOL for r in rows)
    assert sum(len(line.encode()) + 4 for line in docs) <= ai_facts.MAX_MODEL_BYTES
    assert ('完整性未确认' in docs[0]) == (period != 'D')
    assert rows == ai_facts.ledger([result, quote(OTHER)])[:len(rows)]


@pytest.mark.parametrize('slot', obs.STAGES)
@pytest.mark.parametrize('requested', ['latest', 'today', DAY, NEXT])
def test_no_binding_or_close_for_auction_noon_intraday_or_close(slot, requested):
    page = dict(PAGE, market_stage=slot, observation=dict(PAGE['observation'], stage=slot))
    request = dict(REQUEST, page_anchor=page)
    args = trend(day=requested)
    assert obs.read_arguments(request, 'read_stock_trend', args) is args
    assert obs.excluded(request, 'read_stock_trend', args)


@pytest.mark.parametrize('fault', ['legacy', 'future', 'earlier', 'comparison', 'timestamp', 'use_latest', 'unbound'])
def test_never_upgrade_a_frozen_contract_or_reassign_an_ambiguous_day(fault):
    req = deepcopy(REQUEST)
    page = req['page_anchor']
    boundary = page['observation']
    if fault == 'legacy':
        req['round_protocol'].pop('stock_policy')
    elif fault == 'future':
        req['request_time']['request_date_bj'] = DAYS[-2]
    elif fault == 'earlier':
        boundary['through'] = DAYS[-2]
    elif fault == 'comparison':
        boundary['comparison_days'] = [DAYS[-2]]
    elif fault == 'timestamp':
        boundary['cutoff_at'] = '11:30'
    elif fault == 'use_latest':
        page['use_latest'] = True
    else:
        page.pop('observation')
    args = trend()
    assert obs.read_arguments(req, 'read_stock_trend', args) is args


def test_cross_security_dates_and_consecutive_quotes(market):
    pair = [quote(), quote(OTHER)]
    assert [r['symbol'] for r in ai_facts.ledger(pair)] == [SYMBOL]*4 + [OTHER]*4
    for prefix in [OTHER, DAYS[-2]]:
        assert check.review(prefix + ' 收盘价 10.30 元〔F01〕', pair, PAGE)['state'] == 'conflict'
    assert check.review('收盘价 12.30 元〔F05〕', pair, PAGE)['state'] == 'linked'
    assert check.review('如果收盘价 12.30 元〔F01〕，需重新判断。', pair, PAGE)['state'] == 'linked'
    assert obs.read_arguments(REQUEST,'read_stock_trend',trend(day='today'))['date'] == 'today'
    assert obs.excluded(REQUEST,'read_stock_trend',trend(day='today'))
    assert obs.excluded(REQUEST,'read_stock_trend',trend(day=NEXT))



@pytest.mark.parametrize('period,count', [('D', '30'), ('W', '12'), ('M', '12')])
def test_deepseek_market_to_stock_followup_then_switch_keeps_only_current_facts(client, market, monkeypatch, period, count):
    """Actual API, one worker, plan + streamed tool replies, no provider traffic."""
    runtime = AIRuntime(fake)
    payloads, outputs = [], []
    questions = [f'完整复盘 {DAY}', f'看看 {SYMBOL[:6]} 这家公司的行情', '再查这家公司的近期走势和研究资料',
                 f'改看 {OTHER[:6]} 的收盘价']
    answers = ['合成盘面。', '收盘价10.30元〔F01〕', '末根收盘价10.30元〔F01〕。研究资料缺失。', '收盘价12.30元〔F01〕']
    reads = [[], [('read_stock_quote', dict(instrument_id=SYMBOL, date=DAY))],
             [('read_stock_trend', trend(period, count)), ('read_stock_research', dict(instrument_id=SYMBOL))],
             [('read_stock_quote', dict(instrument_id=OTHER, date=DAY))]]

    async def handler(request):
        i = len(payloads) // 2
        body = json.loads(request.content)
        payloads.append(body)
        if len(payloads) % 2:
            args = dict(question_ref='current_and_previous' if i == 2 else 'current',
                        purpose='market_review' if i == 0 else 'stock_research', goal='核对合成资料',
                        reads=[{'name': name, 'arguments': values} for name, values in reads[i]],
                        web_query='', web_reason='')
            wire = complete([function('plan_stock_task', args, f'plan-{i}')])
        else:
            outputs.append(next(json.loads(v['output']) for v in body['input'] if v.get('type') == 'function_call_output'))
            wire = complete([final(answers[i])], answers[i])
        return httpx.Response(200, content=wire.replace(b'gpt-6.1-sol', b'deepseek-flash'))

    def fill(result, page):
        result.update(date=DAY, state='partial')
        result['summary']['fixture'] = True

    mock_network(monkeypatch, handler)
    monkeypatch.setattr(tools, 'execute_read_tool', actual_read_tool)
    monkeypatch.setattr(ai_full_market_review, 'fill_full_review', fill)
    try:
        enable(client, runtime, 'deepseek')
        for i, question in enumerate(questions):
            if i:
                response = client.post(url + '/messages', json={'request_key': f'change-symbol-{i}',
                                                               'consent': True, 'text': question})
            else:
                response = create(client, 'market-to-equity-test', text=question, market_scope='full_review',
                                  provider_id='deepseek', as_of=DAY)
                url = '/api/v1/ai/sessions/' + response.json()['session_id']
            assert response.status_code == 202, response.text
            assert drive(runtime, response.json()['task_id'])['state'] == 'completed'
        assert len(payloads) == 8
        planner = json.loads(payloads[4]['input'][1]['content'])
        assert questions[1] in planner['scope_input']['recent_user_texts']
        assert DAY in planner['observation_hint'] and 'read_stock_trend' in planner['observation_hint']
        assert outputs[0]['tool_results'][0]['name'] == 'read_market_overview'
        daily, research = (r['result'] for r in outputs[2]['tool_results'])
        assert daily['date'] == DAY and daily['summary']['date_binding'] == {'requested':'latest','selected_day':DAY}
        assert daily['evidence'][0]['data']['returned_bars'] == int(count)
        assert research['state'] == 'unknown' and not research['evidence']
        for i, symbol in enumerate([SYMBOL, SYMBOL, OTHER], 1):
            assert outputs[i]['local_facts'][0].startswith('F01 ')
            assert all(symbol in row for row in outputs[i]['local_facts'])
        messages = client.get(url).json()['messages']
        assert len(messages) == 8
        for i in range(1,4):
            answer = messages[i*2+1]
            source = answer['source_context']
            review = source['answer_review']
            assert review['referenced_ids'] == ['F01'] and review['issues'] == []
            assert review['state'] == ('limited' if i == 2 else 'linked')
            assert ai_facts.model_rows(source['tool_results']) == outputs[i]['local_facts']
            assert 'readback_review' not in source and source['page_anchor']['as_of'] == DAY
        assert [m['text'] for m in messages[1::2]] == answers
    finally:
        runtime.shutdown()


def _mixed_turn(stock_first):
    overview = {'tool_name':'read_market_overview','ok':True,'state':'available','date':DAY,
                'evidence':[
                    {'kind':'close','evidence_id':'fixture_close','dates':{'trade_date':DAY},
                     'data':{'closing_pools_brief':{'turnover':{'amount':330_000_000_000,'valid':4000}}}},
                    {'kind':'auction','evidence_id':'fixture_auction','dates':{'trade_date':DAY},
                     'data':{'auction_brief':{'summary':{'amount':2_000_000_000,'valid':20}}}}],
                'summary':{'modules':[{'module':k,'state':'available'} for k in ('auction','close')]}}
    items = [quote(), overview] if stock_first else [overview, quote()]
    rows = ai_facts.ledger(items)
    ids = {row.get('measure'): row['id'] for row in rows if row.get('kind') == 'amount'}
    ids['stock'] = next(row['id'] for row in rows if row.get('field') == 'amount')
    return items, ids


@pytest.mark.parametrize('stock_first', [True, False])
@pytest.mark.parametrize('label,ref,good', [
    ('合成证券成交额', 'stock', True), ('600001.SH成交额', 'stock', True),
    ('600001成交额', 'stock', True), ('| 成交额 |', 'stock', True), ('收盘成交额', 'stock', True),
    ('合成证券成交额', None, True), ('合成证券成交额', 'total', False), ('全市场成交额', 'stock', False),
    ('午评成交额', 'stock', False), ('竞价样本成交额', 'stock', False), ('合成证券成交额', 'sample', False),
])
def test_joint_market_and_stock_have_disjoint_amount_scopes(market, stock_first, label, ref, good):
    items, ids = _mixed_turn(stock_first)
    text = label + ' 1.23 亿元' + ('〔' + ids[ref] + '〕' if ref else '')
    issues = check.review(text, items, PAGE)['issues']
    assert (not issues) is good
    if not good:
        assert any(issue['level'] == 'conflict' for issue in issues)


@pytest.mark.parametrize('fault', ['wrong_day', 'stock', 'basis', 'values', 'units', 'order', 'repeat', 'future', 'period'])
def test_refuse_inconsistent_kline_receipt(market, fault):
    result = actual_read_tool('read_stock_trend', trend(day=DAY), page_context=PAGE)
    assert ai_facts.ledger([result])
    item = result['evidence'][0]['data']
    if fault == 'wrong_day':
        item['observation_date'] = NEXT
    elif fault == 'stock':
        item['instrument_id'] = OTHER
    elif fault == 'basis':
        item['price_basis'] = 'qfq'
    elif fault == 'values':
        item['bars'][0].pop()
    elif fault == 'units':
        item['units']['amount'] = '万元'
    elif fault == 'order':
        item['bars'].reverse()
    elif fault == 'repeat':
        item['bars'][8] = item['bars'][7]
    elif fault == 'future':
        item['bars'][-1][0] = item['last_bar_date'] = NEXT
    else:
        item['period'] = 'W'
    assert ai_facts.ledger([result]) == []


def test_missing_individual_metric_does_not_turn_into_zero(market):
    result = quote()
    result['state'] = 'partial'
    result['evidence'][0]['data']['volume'] = result['metrics'][2]['value'] = None
    result['gaps'].append({'capability':'volume','state':'unknown'})
    rows = ai_facts.ledger([result])
    assert [row['field'] for row in rows] == ['close', 'amount', 'change_pct']
    assert check.review('资料有缺口。', [result], PAGE)['state'] == 'limited'
    assert check.review('成交量0股〔F03〕', [result], PAGE)['state'] == 'conflict'
    assert check.review('合成乙股收盘价10.30元〔F01〕', [result,quote(OTHER)], PAGE)['state'] == 'conflict'


@pytest.mark.parametrize('text', [
    f'{SYMBOL[:6]} {DAY}', f'{DAY} {SYMBOL[:6]}', f'{DAY} {SYMBOL}',
    f'{SYMBOL} {DAY.replace("-", "/")}', f'{SYMBOL[:6]} 2026年3月11日', f'{SYMBOL[:6]} 3月11日',
    f'|{SYMBOL[:6]}|{DAY}|', f'**{SYMBOL[:6]}**  **{DAY}**', f'{SYMBOL}（合成证券）',
])
@pytest.mark.parametrize('wrong', [None, 'date', 'code'])
def test_stock_claim_preserves_adjacent_date_and_code_boundaries(market, text, wrong):
    changed = text
    if wrong == 'date':
        changed = text.replace(DAY, DAYS[-2]).replace('2026/03/11', '2026/03/10').replace('3月11日', '3月10日')
    elif wrong == 'code':
        changed = text.replace('600001', '600002')
    review = check.review(changed + ' 收盘价 10.30 元〔F01〕', [quote()], PAGE)
    assert (review['state'] == 'conflict') == (changed != text), changed
    assert review['referenced_ids'] == ['F01']


@pytest.mark.parametrize('field,value,identifier', [
    ('成交量', '12,345,678 股', 'F03'), ('成交量', '1,234.57 万股', 'F03'),
    ('成交额', '123,456,789.12 元', 'F02'), ('成交额', '12,345.68 万元', 'F02'),
    ('成交额', '123，456，789.12元', 'F02'), ('成交量', '1，234.57万股', 'F03'),
])
@pytest.mark.parametrize('wrong', [False,True])
def test_stock_grouped_numbers_still_check_exact_units_and_value(market, field, value, identifier, wrong):
    if wrong:
        value = value.replace('1','2',1)
    text = f'| {field} | **{value}**〔{identifier}〕 |'
    result = check.review(text,[quote()],PAGE)
    assert result['referenced_ids'] == [identifier]
    assert result['state'] == ('conflict' if wrong else 'linked')


@pytest.mark.parametrize('token', ['〔F01–F04〕', '【 F01  至 F04 】', '[F01-F04]', '〔F01～F04〕', '〔F01—F04〕', '〔F01~F04〕'])
@pytest.mark.parametrize('claim,valid', [
    ('收盘价10.30元', True),('收盘价10.31元', False),('成交量1234.57万股', True),
    ('涨跌幅+1.05%',False),('成交额1.23亿元',True),('成交额1.23万元',False),
])
def test_stock_ranges_resolve_all_and_only_the_referenced_figures(market, token, claim, valid):
    result = check.review(claim+token,[quote()],PAGE)
    assert result['referenced_ids']==['F01','F02','F03','F04']
    assert result['state']==('linked' if valid else 'conflict')


@pytest.mark.parametrize('token', ['〔F01–F05〕','【F03至F02】','[F01-F99999]','〔F01-F4〕','〔F001〕','[F05]',
                                   '〔F01、F05〕','[F01, F01]'])
def test_invalid_range_never_uses_a_partial_match(market, token):
    result = check.review('收盘价10.30元'+token,[quote()],PAGE)
    assert result['state']=='conflict' and result['referenced_ids']==[]
    assert [i['code'] for i in result['issues']]==['reference']


@pytest.mark.parametrize('token', ['[F01〕','【F01]','[F01-F03】'])
def test_broken_brackets_are_not_numbered_and_cannot_repair_an_old_table(market, token):
    result = check.review('收盘价10.30元'+token,[quote()],PAGE)
    assert result['state']=='review' and result['referenced_ids']==[]
    assert check.recheck_archived(TABLE.replace('〔F01〕',token),archived()) is None


def test_stock_references_do_not_join_unrelated_numbers_or_ranges(market):
    results=[quote(),quote(OTHER)]
    current=check.review('合成证券收盘10.3元〔F01–F04〕，合成乙股收盘12.3元【F05 至 F08】',results,PAGE)
    assert current['state']=='linked' and len(current['referenced_ids'])==8
    for s in ('合成证券收盘12.3元〔F01–F04〕','合成乙股收盘12.3元〔F01–F04〕','合成证券收盘10.3元〔F02–F04〕'):
        assert check.review(s,results,PAGE)['state']=='conflict'
    # A new numbered range must not be used to reconstruct an old, unnumbered table.
    assert check.recheck_archived(TABLE.replace('〔F01〕','〔F01-F01〕'),archived()) is None
    assert check.review('如果收盘价10.99元〔F01–F02〕',[quote()],PAGE)['issues']==[]
    assert check.review('MA5 10.3元〔F01〕',[quote()],PAGE)['state']=='conflict'


def test_grouped_stock_citations_resolve_adjacent_readings_without_crossing_prose(market):
    line = '收盘价10.30元，涨跌幅-1.05%，成交额1.23亿元〔F01〕 [F04]【F02】'
    result = check.review(line, [quote()], PAGE)
    assert result['referenced_ids'] == ['F01', 'F02', 'F04'] and result['state'] == 'linked'
    for token in ('〔F01、F04、F02〕', '[F01, F04，F02]'):
        combined = line.replace('〔F01〕 [F04]【F02】', token)
        assert check.review(combined, [quote()], PAGE)['referenced_ids'] == ['F01', 'F02', 'F04']
        assert check.review(combined.replace('10.30', '99.90'), [quote()], PAGE)['state'] == 'conflict'
    for original, replacement in [('10.30','10.31'), ('-1.05','1.05'), ('亿元','万元'),
                                  ('F04','F03'), ('F02','F05'), ('【F02】','另外【F02】'),
                                  ('【F02】','\n【F02】')]:
        assert check.review(line.replace(original,replacement), [quote()], PAGE)['state'] == 'conflict'


@pytest.mark.parametrize('stock_first', [True,False])
@pytest.mark.parametrize('template,valid', [
    ('成交额1.23亿元〔{stock}〕，全市场成交额另见〔{total}〕',True),
    ('全市场成交额见〔{total}〕，个股成交额1.23亿元〔{stock}〕',True),
    ('午评见上一条，收盘后合成证券成交额1.23亿元〔{stock}〕',True),
    ('全市场成交3,300亿元〔{total}〕，合成证券走势看日线',True),
    ('全市场成交3,300亿元〔{total}〕，合成证券收盘10.30元〔{close}〕',True),
    ('合成证券收盘10.30元〔{close}〕，全市场成交3,300亿元〔{total}〕',True),
    ('合成证券收盘10.30元〔{total}〕',False),
    ('合成证券涨跌幅-1.05%〔{sample}〕',False),
    ('600001成交量1,234.57万股〔{total}〕',False),
    ('合成证券成交额1.23亿元〔{total}〕，全市场数据单列',False),
    ('全市场成交额1.23亿元〔{stock}〕，合成证券走势见下文',False),
    ('午评，成交额1.23亿元〔{stock}〕',False),
    ('午评，全市场成交额3,300亿元〔{total}〕',False),
    ('个股涨跌幅-1.05%〔{total}〕',False),
    ('全市场成交额3,300亿元〔{total}〕，成交量见下文', True),
    ('仅按样本统计，合成证券成交额1.23亿元〔{stock}〕',True),
])
def test_adjacent_claims_keep_their_own_scope(market,stock_first,template,valid):
    items, ids = _mixed_turn(stock_first)
    rows = ai_facts.ledger(items)
    ids['close'] = next(row['id'] for row in rows if row.get('field') == 'close')
    current = check.review(template.format(**ids),items,PAGE)
    assert (not current['issues']) == valid
