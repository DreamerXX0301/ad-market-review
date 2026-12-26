"""Synthetic end-to-end point-in-time tests. No live providers or market requests."""
from datetime import datetime
import json

import httpx
import pytest
from app import core
from app.services import ai_observation as obs, ai_read_tools as tools
from app.services.ai_runtime import AIRuntime

from test_ai_agent_round import modern_agent_client as client, create, complete, final, function, mock_network
from test_ai_semantic_round import fixture_result, market_read, planned
from test_ai_service import drive, enable, fake
from test_ai_intraday_evidence import close_read_source, source
from test_ai_market_brief import DAY, database
from test_ai_noon_context import stage, noon_source


def anchor(stage, day=DAY):
    return {'kind': 'market', 'as_of': day, 'market_stage': stage,
            'observation': {'through': day, 'stage': stage, 'comparison_days': []}}


def intraday(slot, day=DAY):
    return {'name': 'read_intraday_data', 'arguments': {'date': day, 'slot': slot, 'query': ''}}


def result_of(read, context):
    return tools.execute_read_tool(read['name'], read['arguments'], page_context=context)


def test_reject_inconsistent_dates_and_reports_before_any_charge_or_session(client):
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        with core.connect() as db:
            now = core.now_ms()
            db.executemany("""INSERT INTO research_report(report_id,instrument_id,data_cutoff,created_at_ms,report_json,
                snapshot_refs_json,expires_at_ms) VALUES (?,'600001.SH','2026-12-18',?,'{}','{}',?)""",
                [('valid', now, now+60000), ('expired', now, now-1)])
            before = db.execute('SELECT count(*) FROM ai_request_receipt').fetchone()[0]
        report = {'kind':'stock','instrument_id':'600001.SH','report_id':'valid','as_of':'2026-12-18'}
        for index, (payload, expected) in enumerate((
            ({'as_of':'2026-02-31'}, 'invalid_observation_date'),
            ({'as_of':'20261218'}, 'invalid_observation_date'),
            ({'as_of':None,'market_stage':'auction'}, 'invalid_market_stage'),
            ({'market_scope':'full_review','market_stage':'0935'}, 'invalid_market_stage'),
            ({'market_stage':'0935','news_context':{'kind':'day'}}, 'invalid_market_stage'),
            ({'market_stage':'0945','kind':'stock'}, 'invalid_market_stage'),
            ({'report_id':'valid'}, 'invalid_page_anchor'),
            ({**report,'instrument_id':'600002.SH'}, 'report_anchor_conflict'),
            ({**report,'as_of':'2026-12-14'}, 'report_anchor_conflict'),
            ({**report,'report_id':'expired'}, 'report_unavailable'),
            ({**report,'report_id':'missing'}, 'report_unavailable'),
        )):
            response = create(client,key='qa-observed-'+str(index),**payload)
            assert response.status_code == 422 and response.json()['detail']['reason_code'] == expected, response.text
        with core.connect() as db:
            assert db.execute('SELECT count(*) FROM ai_request_receipt').fetchone()[0] == before
            assert db.execute('SELECT count(*) FROM ai_session').fetchone()[0] == 0
        assert create(client, **report).status_code == 202
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('target', obs.STAGES)
def test_stage_priority_is_not_permission_and_forbids_cross_tool_bypass(target):
    page = anchor(target)
    request = {'page_anchor':page, 'initial_market_stage_read':True,
               'request_time':{'request_date_bj':'2099-01-01'}}
    scope = {'resources_allowed': True, 'semantic_purpose': 'market_review'}
    assert obs.planned_reads(request, [], {**scope, 'resources_allowed':False}) == []
    assert obs.planned_reads(request, [], {**scope, 'semantic_purpose':'stock_impact'}) == []
    requested = [market_read('overview',DAY), intraday('all')]
    reads = obs.planned_reads(request, requested, scope)
    first = reads[0]
    assert first == (intraday(target) if target in obs.SLOTS else market_read(target, DAY))
    assert not obs.excluded(request, first['name'], first['arguments'])
    for name, args in (
        ('read_limit_up_data', {'date':DAY}),
        ('read_stock_trend', {'date':'latest'}),
        ('read_node_replay', {'date': DAY, 'as_of':'2099-01-01'}),
        ('read_market_detail', {'date':DAY,'section':'mainline'}),
        ('read_market_data', {'date':'today','section':'overview'}),
        ('check_data_availability', {'date':DAY}),
        ('read_stock_research', {}), ('read_stock_quote', {'date':DAY}),
        ('read_market_overview', {}), ('read_news_events', {}),
    ):
        assert obs.excluded(request, name, args)
    for slot in obs.SLOTS:
        blocked = obs.excluded(request, 'read_intraday_data', intraday(slot)['arguments'])
        assert blocked == (target not in obs.SLOTS or obs.STAGES.index(slot) > obs.STAGES.index(target))


def test_earlier_followup_does_not_resend_later_history_or_query_latest():
    page = {'as_of':'2026-12-18', 'kind':'stock'}
    for text in ('截至 2026-12-17 的走势', '改看12/17', '12月17日呢', '2026年12月17日'):
        limit = obs.selection(page, text, '2026-12-19')
        assert limit['through'] == '2026-12-17'
        assert obs.shifted_earlier(limit, page['as_of'], [])
        request = {'page_anchor':{**page,'observation':limit}, 'request_time':{'request_date_bj':'2026-12-19'}}
        assert obs.excluded(request,'read_stock_trend',{'date':'latest'})
        assert obs.excluded(request,'read_stock_quote',{'date':'2026-12-18'})
        assert not obs.excluded(request,'read_stock_trend',{'date':'2026-12-17'})
    assert obs.selection(page,'比较 12/16 与 12/18', '2026-12-19')['comparison_days'] == ['2026-12-16']
    assert not obs.selection(page,'今天呢', '2026-12-19')


def test_switch_day_once_then_follow_up_without_reopening_the_newer_window():
    page = {'as_of':'2026-12-26', 'kind':'market'}
    obs_day = '2026-12-24'
    today = page['as_of']
    prompt = '现在只看 2026-12-24，重新查当天的涨跌家数。'
    previous = obs.selection(page, prompt, today)
    follow = obs.selection(page, '接着上一个问题，还是 12 月 24 日。', today)
    assert previous == follow == {'through':obs_day, 'comparison_days':[]}
    assert obs.selection(page, '比较现在和 12 月 24 日', today)['through'] == today
    assert obs.selection(page, '现在只看 12 月 24 日和今天的差额', today)['through'] == today
    assert not obs.selection(page, '现在只看成交量', today)
    selected = {**page, 'observation':follow}
    prior = [{'role':'user', 'text':'复盘25日', 'observed_through':'2026-12-25'},
             {'role':'assistant', 'text':'昨晚收盘', 'observed_through':'2026-12-25'}]
    pair = [{'role':'user', 'text':prompt, 'observed_through':obs_day},
            {'role':'assistant', 'text':'当天的涨跌家数', 'observed_through':obs_day}]
    assert obs.history_for_observation(selected, prior) == []
    assert obs.history_for_observation(selected, prior + pair) == pair
    assert obs.history_for_observation(selected, prior + pair[:1]) == pair[:1]
    assert obs.history_for_observation(selected, pair + prior) == []
    assert obs.history_for_observation(selected, [pair[0], {**pair[1], 'text':'12 月 25 日走势'}]) == []
    assert obs.history_for_observation(selected, [{'role':'user','text':prompt}, pair[1]]) == []
    assert obs.selection(page, '沿用刚才那天，再查一项。', today, history=prior+pair) == previous
    chained = {**pair[0], 'text':'同一交易日的成交额呢？'}
    assert obs.selection(page, '还是那天', today, history=[chained]) == previous
    assert not obs.selection(page, '还是那天', today, history=[pair[1]])
    assert not obs.selection(page, '还是那天', today, history=[{**pair[0], 'observed_through':None}])
    assert not obs.selection(page, '还是那天', today, history=[{**pair[0],'text':'比较12/23和12/24'}])
    assert not obs.selection(page, '比较那天和今天', today, history=pair)
    assert not obs.selection(page, '那天的上一交易日呢', today, history=pair)
    assert obs.selection(page, '比较那天和 12 月 25 日', today, history=pair)['through'] == '2026-12-25'
    assert obs.selection({**page,'market_stage':'noon'}, '还是那天', today, history=pair)['through'] == today


@pytest.mark.parametrize('stamp', ['2026-12-27', '12 月 27 日', '2026 年 12 月 27 日'])
def test_same_day_event_omits_future_answer_without_dropping_the_users_subject(stamp):
    day = '2026-12-25'
    page = {'as_of': day, 'news_context': {'kind':'event'}, 'observation': {'through': day}}
    question = {'role':'user','text':'指定合成股份观察经营指标'}
    reply = {'role':'assistant','text':f'暂定于{stamp}发布'}
    followup = {'role':'user','text':'对这家公司有什么影响？'}
    safe = {'role':'assistant','text':'尚无已发布报告'}
    history = [question, reply, followup, safe]
    assert obs.history_for_observation(page, history) == [question, followup, safe]
    assert history[1] is reply
    assert obs.history_for_observation({**page, 'news_context':{'kind':'news'}}, history) == []
    assert obs.history_for_observation({**page, 'observation':{'through':'2026-12-24'}}, history) == []
    assert obs.history_for_observation(page, [question, {**reply, 'role':'user'}]) == []
    assert obs.history_for_observation(page, [question, safe]) == [question, safe]


def test_full_review_reuses_only_complete_lines_before_a_later_date():
    from app.services.ai_agent_protocol import history_items
    day = '2026-12-17'
    page = {'as_of': day, 'market_scope': 'full_review', 'observation': {'through': day}}
    first = {'role': 'user', 'text': '按观察日完整复盘', 'observed_through': day}
    reply = {'role': 'assistant', 'observed_through': day, 'text':
             '主线偏向合成方向。\n反证是同题材分歧。\n供应商监控期至12 月 29 日。\n后文也要省略。'}
    follow = {'role': 'user', 'text': '最有力的反证是什么？', 'observed_through': day}
    safe = {'role': 'assistant', 'text': '当日仍有炸板。', 'observed_through': day}
    original = [first, reply, follow, safe]
    retained = obs.history_for_observation(page, original)
    items, excerpted = history_items(retained)
    assert excerpted and [x['role'] for x in items] == ['user', 'assistant', 'user', 'assistant']
    assert items[1]['content'].startswith('主线偏向合成方向。\n反证是同题材分歧。')
    assert '29' not in str(items) and '后文也要省略' not in str(items)
    assert items[-1]['content'] == safe['text'] and '后文也要省略' in reply['text']
    assert obs.history_for_observation(page, [first, {**reply, 'text':'12/29 才能确认'}]) == [first]
    assert obs.history_for_observation(page, [{**first, 'text':'12/28 观察一下'}, reply]) == []
    for change in ({'observed_through': None}, {'observed_through': '2026-12-18'}, {'used_files': True}):
        assert obs.history_for_observation(page, [first, {**reply, **change}]) == []
    for change in ({'market_scope': 'other'}, {'observation': {'through': day, 'stage':'noon'}}):
        assert obs.history_for_observation({**page, **change}, original) == []


def test_prioritize_target_exclude_late_or_future_snapshots_and_close(noon_source, monkeypatch):
    monkeypatch.setattr(tools, 'local_now', lambda:datetime.fromisoformat(DAY + 'T17:00:00+08:00'))
    for key in obs.SLOTS:
        stage(noon_source, key, late=key=='0935')
    page = anchor('0945')
    target = result_of(intraday('0945'), page)
    assert [r['kind'] for r in target['evidence']] == ['intraday:0945']
    obs.remember_cutoff(page, target)
    assert page['observation']['cutoff_at'] == DAY+'T09:45:30+08:00'
    previous = result_of(intraday('all'), page)
    assert not previous['evidence']
    assert previous['summary']['phases']['0935']['phase_state'] == 'not_collected'
    for read in (market_read('close',DAY), intraday('1430'), market_read('noon',DAY)):
        assert result_of(read, page)['reason_code'] == 'observation_cutoff'
    morning = result_of(market_read('noon',DAY), anchor('noon'))
    assert 'intraday:1330' not in core.dumps(morning)
    assert not any(item['kind'] == 'intraday:0935' for item in morning['evidence'])
    assert morning['summary']['noon_context']['phases']['0935']['phase_state'] == 'not_collected'
    assert result_of(intraday('all'), anchor('noon'))['reason_code'] == 'observation_cutoff'
    late = result_of(intraday('1430'), anchor('1430'))
    assert late['evidence'][0]['kind'] == 'intraday:1430'


def test_archived_close_breadth_and_turnover_without_current_generation(close_read_source):
    db, _, _ = close_read_source
    source = json.loads(db.execute("SELECT body_json FROM market_intraday_brief").fetchone()[0])
    row = source['anchor']
    row['market_pulse'] = {'breadth':{'up':12,'down':20,'flat':2,'valid':34,'observed':39},
                           'turnover':{'amount':2_345_600_000,'valid':37}}
    db.execute('UPDATE market_intraday_brief SET body_json=?',(core.dumps(source),))
    db.commit()
    result = result_of(market_read('close',row['date']),anchor('close',row['date']))
    data = next(r for r in result['evidence'] if r['kind']=='closing_pools_brief')['data']
    assert data['breadth']['unknown'] == 5
    assert data['turnover'] == row['market_pulse']['turnover']
    assert data['pools']['limit_up']['count'] == 85


@pytest.mark.parametrize('question,verbosity', [
    ('请用本地资料回放指定档。', {'verbosity':'low'}),
    ('请用本地资料详细展开指定档。', None),
    ('请用本地资料逐项说明指定档。', None),
])
def test_plan_and_extra_rounds_share_the_same_cutoff_and_preserve_target(client,monkeypatch,question,verbosity):
    runtime = AIRuntime(fake)
    calls, executed = [], []
    day = '2026-12-18'
    def read(name,args,**kwargs):
        executed.append((name,args))
        assert kwargs['page_context']['market_stage'] == '1430'
        data = fixture_result(name,args)
        if args.get('slot') == '1430':
            data['evidence'][0].update(kind='intraday:1430',dates={'collected_end_at':day+'T14:30:34+08:00'})
        if name == 'read_limit_up_data':
            data['summary']['unsafe'] = '合成未来标记14:48'
        return data
    async def handler(req):
        payload = json.loads(req.content)
        calls.append(payload)
        assert '合成未来标记' not in core.dumps(payload)
        if len(calls)==1:
            assert json.loads(payload['input'][1]['content'])['observation']['stage']=='1430'
            return httpx.Response(200, content=complete([function('plan_stock_task',
                planned(question, reads=[intraday('all',day)]))]))
        if len(calls)==2:
            assert '14:30:34' in core.dumps(payload)
            return httpx.Response(200, content=complete([function('read_limit_up_data',{'date':day},'only-extra')]))
        assert 'observation_cutoff' in core.dumps(payload)
        return httpx.Response(200, content=complete([final('合成回放完成。')],'合成回放完成。'))
    monkeypatch.setattr(tools,'execute_read_tool',read)
    mock_network(monkeypatch,handler)
    try:
        enable(client,runtime,'openai')
        result=create(client,text=question,as_of=day,market_stage='1430').json()
        task=drive(runtime,result['task_id'])
        assert task['state']=='completed',(task.get('reason_code'),len(calls),executed)
        assert len(calls)==3 and len(executed)==3 and executed[0][1]['slot']=='1430'
        assert 'text' not in calls[0]
        assert all(call.get('text') == verbosity for call in calls[1:])
        source=client.get('/api/v1/ai/sessions/'+result['session_id']).json()['messages'][-1]['source_context']
        assert source['page_anchor']['observation']['cutoff_at']==day+'T14:30:34+08:00'
        assert '合成未来标记' not in core.dumps(source)
        assert source['tool_results'][-1]['state']=='not_read'
    finally:
        runtime.shutdown()

def test_auction_never_exposes_opening_or_later_metadata(noon_source):
    result = result_of(market_read('auction', DAY), anchor('auction'))
    assert result['ok']
    assert result['evidence'][0]['kind'] == 'auction_brief'
    assert list(result['summary']['phases']) == ['auction']
    bindings = result['source_bindings']['intraday']
    assert all(set(fields) <= {'auction','auction_discovery'} for fields in bindings.values())
    assert 'noon_close' not in core.dumps(result)
    assert 'auction_opening' not in core.dumps(result)


def test_dense_prior_frames_keep_last_stage_and_total_and_proof():
    result = tools._result('read_intraday_data', DAY)
    result['summary'] = {'phases': {k:{'phase_state':'available'} for k in obs.SLOTS}}
    for i, key in enumerate(obs.SLOTS, 1):
        result['source_bindings'][key] = {'snapshot_id': 'test-' + key, 'content_sha256': str(i)*64,
            'finished_at_ms': i, 'member_reference': {'source':'test-' + key, 'long_metadata':'S' * 3300}}
        result['evidence'].append({'kind':'intraday:'+key,'evidence_id':'fixture:'+key,'dates':{'trade_date':DAY},
            'data':{'breadth':{'up':i, 'down':7, 'flat':1}, 'turnover':{'amount':1000000*i}, 'notes':'a'*2048}})
    projected = tools._bounded(result)
    assert projected['ok'] and len(core.dumps(projected).encode()) <= 24576
    assert len(projected['evidence']) == len(obs.SLOTS)
    assert projected['evidence'][-1]['kind'] == 'intraday:1430'
    assert projected['evidence'][-1]['data']['turnover']['amount'] == 8000000
    assert projected['source_bindings']['1430']['content_sha256'] == '8'*64
    assert projected['summary']['optional_rows_omitted'] and projected['summary']['full_binding_sha256']

LATEST_READS = [
    {'name':'read_stock_trend','arguments':{'date':'latest', 'instrument_id':'000001.SZ','period':'D','count':'5'}},
    *[{'name':'read_market_detail','arguments':{'date':'latest','section':section,'query':'合成题材'}}
      for section in ('gainers_topic','gainers_related')],
]


@pytest.mark.parametrize('requested', [DAY, '2026-10-31'])
@pytest.mark.parametrize('slot', obs.STAGES)
@pytest.mark.parametrize('read', LATEST_READS)
def test_latest_never_opens_daily_head_inside_frozen_stage(slot,requested,read,monkeypatch):
    from app.services.ai_tool_budget import classify_tool
    page = anchor(slot)
    req = {'page_anchor':page, 'request_time':{'request_date_bj':requested}}
    monkeypatch.setattr(tools,'local_now',lambda:datetime.fromisoformat(requested+'T17:30:00+08:00'))
    monkeypatch.setattr(tools,'_completed_market',lambda *args,**kwargs:pytest.fail('daily head should not open'))
    for value in ('latest','today',DAY):
        args = {**read['arguments'],'date':value}
        assert classify_tool(read['name'],args) == 'data'
        assert obs.excluded(req,read['name'],args)
        result = tools.execute_read_tool(read['name'],args,page_context=page)
        assert result.get('reason_code')=='observation_cutoff' and not result['evidence']
    assert obs.projected_result(fixture_result(read['name'],{'date':DAY}),page)['reason_code']=='observation_cutoff'
    ordinary = {'page_anchor':{'kind':'stock','as_of':DAY},'request_time':req['request_time']}
    assert not obs.excluded(ordinary,read['name'],read['arguments'])


@pytest.mark.parametrize('slot', ['noon','1430'])
@pytest.mark.parametrize('requested', [DAY, '2026-10-31'])
@pytest.mark.parametrize('initial', [True,False])
def test_blocked_latest_in_plan_and_followup_never_executes_or_uses_read_budget(client,monkeypatch,slot,requested,initial):
    from app.services import ai_agent_protocol
    monkeypatch.setattr(ai_agent_protocol,'request_time',lambda _: {
        'request_date_bj':requested, 'request_time_bj':requested+'T17:30:00+08:00'})
    runtime = AIRuntime(fake)
    calls, executed = [], []
    question = '合成回放，请核对盘面变化。'
    def read(name,args,**kwargs):
        assert args.get('date') != 'latest'
        executed.append(name)
        return fixture_result(name,args)
    async def handler(req):
        payload = json.loads(req.content)
        calls.append(payload)
        if len(calls)==1:
            plan = planned(question,reads=LATEST_READS if initial else [])
            return httpx.Response(200, content=complete([function('plan_stock_task',plan)]))
        if not initial and len(calls)==2:
            return httpx.Response(200, content=complete([function(r['name'],r['arguments'],'qa-'+str(i))
                for i,r in enumerate(LATEST_READS)]))
        values = [json.loads(item['output']) for item in payload['input'] if item.get('type')=='function_call_output']
        if initial:
            denied = [r for r in values[0]['tool_results'] if r['args'].get('date')=='latest']
            assert len(denied)==3 and all(not item['executed'] for item in denied)
            values = [item['result'] for item in denied]
        else:
            values = values[-3:]
        assert len(values)==3 and all(v.get('reason_code')=='observation_cutoff' for v in values)
        return httpx.Response(200, content=complete([final('未使用后续行情。')],'未使用后续行情。'))
    monkeypatch.setattr(tools,'execute_read_tool',read)
    mock_network(monkeypatch,handler)
    try:
        enable(client,runtime,'openai')
        created=create(client,text=question,as_of=DAY,market_stage=slot).json()
        task=drive(runtime,created['task_id'])
        assert task['state']=='completed', (task['reason_code'],len(calls))
        assert len(calls) == (2 if initial else 3)
        assert len(executed) == (1 if slot=='noon' else 3)
        assert not set(executed).intersection({'read_market_detail','read_stock_trend'})
    finally:
        runtime.shutdown()

def test_first_material_preview_marks_query_cutoff_without_inventing_excluded_history(client,monkeypatch):
    runtime = AIRuntime(fake)
    question = '合成样本，请复盘 2026-10-30 的本地盘面。'
    def unexpected(*args,**kwargs):
        pytest.fail('材料核对不得发出模型请求')
    try:
        enable(client,runtime,'openai')
        mock_network(monkeypatch,unexpected)
        data = client.post('/api/v1/ai/materials',json={
            'kind':'market', 'provider_id':'openai', 'as_of':'2026-11-02', 'text':question
        }).raise_for_status().json()
        assert data['as_of']=='2026-11-02' and data['through']=='2026-10-30'
        assert data['history_excluded_by_date'] is False and data['included_messages']==0
        with core.connect() as db:
            assert not db.execute("SELECT 1 FROM ai_session").fetchone()
    finally:
        runtime.shutdown()
