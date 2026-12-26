"""Synthetic index projection and local-only UI origin tests."""
import json

import httpx
import pytest
from app import core
from app.services import ai_read_tools as tools, ai_stock_trend
from app.services.ai_runtime import AIRuntime

from test_ai_agent_round import modern_agent_client as client, create, complete, final, function, mock_network
from test_ai_semantic_round import planned
from test_ai_service import drive, enable, fake
from test_ai_stock_trend import Market, DAY, STATUS, SYMBOL

EXECUTE = tools.execute_read_tool
INDEX = {'kind':'index','name':'合成指数','instrument_id':'000001.SH'}
ANCHOR = {'kind':'market','index_id':INDEX['instrument_id'],'index_period':'W','as_of':DAY}
READ = {'scope':'selected_index'}
ORIGIN = {'page':'indices','surface':'profile','period':'W','date':DAY,'scroll':738216}


class IndexMarket(Market):
    def __init__(self):
        super().__init__()
        self.identity = INDEX
        self.calls = []

    def status(self):
        return {**STATUS,'ready':True}

    def instruments(self, query='', limit=50):
        return [self.identity]

    def chart(self, symbol, *args, **kwargs):
        self.calls.append(symbol)
        assert symbol == INDEX['instrument_id']
        result = super().chart(SYMBOL, *args, **kwargs)
        return {**result,'instrument':self.identity}


@pytest.fixture
def published(monkeypatch):
    market = IndexMarket()
    monkeypatch.setattr(tools,'_heads',lambda:{'daily_raw':{'market_snapshot_id':STATUS['snapshot_id']}})
    monkeypatch.setattr(tools,'_supplement_head',lambda:{})
    monkeypatch.setattr(tools,'_pinned_market',lambda *_:market)
    monkeypatch.setattr(tools,'_market',lambda *_:market)
    monkeypatch.setattr(ai_stock_trend,'load_supplement',lambda *_a,**_k:pytest.fail('指数不读取个股的涨跌停或板块证据'))
    return market


@pytest.mark.parametrize('period',['D','W','M'])
def test_index_read_is_pinned_and_does_not_return_company_or_limit_evidence(published,period):
    anchor = {**ANCHOR,'index_period':period}
    result = tools.execute_read_tool('read_index_trend',READ,page_context=anchor)
    assert result['state']=='available' and result['source_bindings']['published_detail']['projection_sha256']
    data = result['evidence'][0]['data']
    assert data['instrument_id']==INDEX['instrument_id'] and data['period']==period
    assert data['units']=={'price':'点','amount':'CNY'}
    assert 'volume' not in data['bar_columns'] and len(data['bar_columns'])==len(data['bars'][0])
    assert data['returned_bars']==(30 if period=='D' else 12)
    assert not {'classification','closing_limit_events'} & data.keys()
    assert published.calls==[INDEX['instrument_id']]


@pytest.mark.parametrize('bad',[
    {'kind':'stock'}, {'instrument_id':'000001.SZ'}, {'egress_allowed':False}, {'ai_processing_allowed':False}])
def test_index_identity_and_permissions_fail_closed(published,bad):
    published.identity = {**INDEX, **bad}
    result = tools.execute_read_tool('read_index_trend',READ,page_context=ANCHOR)
    assert not result['evidence'] and not published.calls
    assert result['gaps'][0]['capability']=='index_identity'
    assert not tools.execute_read_tool('read_index_trend',READ,page_context={})['ok']


def test_index_frozen_only_for_selected_context_origin_hidden_from_model(client,monkeypatch,published):
    runtime = AIRuntime(fake)
    calls=[]
    question=f'请用本地资料分析 {DAY} 的 000001.SH 指数周线走势。'
    async def handler(request):
        calls.append(json.loads(request.content))
        if len(calls)==1:
            return httpx.Response(200,content=complete([function('plan_stock_task',planned(question))]))
        return httpx.Response(200,content=complete([final('合成指数。')],'合成指数。'))
    monkeypatch.setattr(tools,'execute_read_tool',EXECUTE)
    mock_network(monkeypatch,handler)
    try:
        enable(client,runtime,'openai')
        session=create(client,text=question,**ANCHOR,origin=ORIGIN).raise_for_status().json()
        assert drive(runtime,session['task_id'])['state']=='completed'
        assert len(calls)==2 and published.calls==['000001.SH']
        assert '738216' not in str(calls) and 'read_index_trend' in str(calls[0])
        assert 'read_index_trend' not in [t['name'] for t in tools.tool_schemas()]
        detail = client.get('/api/v1/ai/sessions/'+session['session_id']).json()
        assert detail['session']['context']['origin']==ORIGIN
        context = detail['messages'][-1]['source_context']
        assert context['page_anchor']['index_period']=='W' and 'origin' not in context['page_anchor']
        assert context['tool_results'][0]['evidence'][0]['kind']=='index_trend'
    finally:
        runtime.shutdown()


def test_origin_and_selected_index_reject_mixed_or_untrusted_fields(client):
    runtime = AIRuntime(fake)
    try:
        enable(client,runtime,'openai')
        for i, changes in enumerate((
            {'index_period':None},{'index_id':None},{'kind':'stock'},{'market_scope':'full_review'},
            {'market_stage':'auction'},{'news_context':{'kind':'day'}},{'as_of':None},
            {'origin':{**ORIGIN,'url':'https://example.invalid'}},{'origin':{**ORIGIN,'date':'2026-02-31'}},
            {'origin':{**ORIGIN,'page':'arbitrary'}},{'origin':{**ORIGIN,'scroll':-1}},
            {'origin':{**ORIGIN,'slot':'0945'}},{'origin':{**ORIGIN,'panel':'ledger'}},
        )):
            assert create(client,key='bad-index-'+str(i),**{**ANCHOR,**changes}).status_code==422
        with core.connect() as db:
            assert db.execute('SELECT COUNT(*) FROM ai_session').fetchone()[0]==0
    finally:
        runtime.shutdown()

@pytest.mark.parametrize(('page','slot','panel','valid'), [
    ('intraday','noon',None,True), ('intraday','close','rotation',True),
    ('intraday','close','forecast',True), ('noon',None,'forecast',True),
    ('market',None,'compare',True), ('noon','close','forecast',False),
    ('intraday','0945','ledger',False), ('intraday','auction',None,False),
    ('intraday','close','coverage',False), ('watchlist',None,'rotation',False),
])
def test_close_return_allows_only_exact_route_and_panel_pairs(client,page,slot,panel,valid):
    runtime = AIRuntime(fake)
    try:
        enable(client, runtime, 'openai')
        origin = dict(page=page, surface='forecast' if panel == 'forecast' else 'page', date=DAY)
        if slot:
            origin['slot'] = slot
        if panel:
            origin['panel'] = panel
        created = create(client,as_of=DAY,origin=origin)
        assert created.status_code == (202 if valid else 422)
        if valid:
            session = client.get('/api/v1/ai/sessions/'+created.json()['session_id']).json()
            assert session['session']['context']['origin'] == origin
        with core.connect() as db:
            row = db.execute("SELECT request_json FROM ai_task WHERE session_id IS NOT NULL").fetchone()
            assert bool(row) == valid
            if valid:
                assert 'origin' not in json.loads(row['request_json'])['page_anchor']
    finally:
        runtime.shutdown()
