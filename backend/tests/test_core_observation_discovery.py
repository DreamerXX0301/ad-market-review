"""Offline complete-universe discovery, explicit acceptance, no monitor writes."""
from copy import deepcopy
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from app import core
from app.routers.core_observation import router
from app.services import core_observation as domain
from app.services import core_observation_discovery as discovery
from app.services import core_observation_worker as worker
from test_workspace import ws

DAY='2026-04-13'
BASE='/api/v1/core-observation'


def event(symbol, day=DAY, snapshot='raw', height=2):
    return {'instrument_id':symbol,'name':'已核测试公司','date':day,'snapshot_id':snapshot,
        'close':10,'volume':1000,'amount':10000,'board_count':height,'price_basis':'none','reason':'设备升级订单',
        'board_presentation':{'instrument_id':symbol,'date':day,'snapshot_id':snapshot,
            'height':{'state':'confirmed','value':height,'source_date':day}},
        'limit_up_state':True,'limit_up_evidence':{'state':True,'evidence':[{'state':True,'source':'fixture',
            'observed_prices':[10],'pattern_validation':{'source_identity_valid':True,'source_dates_valid':True,
            'instrument_id':symbol,'trade_date':day}}]}}


def inputs(n=40, day=DAY):
    emotional=[f'003{i:03d}.SZ' for i in range(n)]
    trending=[f'605{i:03d}.SH' for i in range(n)]
    all_ids=emotional+trending+['300001.SZ','688001.SH','920001.BJ','002999.SZ']
    master={s:{'instrument_id':s,'name':'ST异常' if s=='002999.SZ' else '实际留存公司','kind':'stock'} for s in all_ids}
    ladder={'date':day,'snapshot_id':'raw','items':[event(s,day) for s in emotional],
        'main_coverage':{'source_pool_complete':True,'complete':True,'candidate_count':n},
        'system_mainlines':{'date':day,'snapshot_id':'raw','groups':[{'name':'设备原因研究分组','state':'candidate','count':n,
            'members':[{'instrument_id':s,'source_ref':{'date':day},'source_reason':'设备订单'} for s in emotional]}]}}
    rank=[{'instrument_id':s,'change_30d_pct':100-i*.1,'return_30d_start':'2026-02-27',
           'return_30d_end':day,'return_30d_reason':None,'return_30d_price_basis':'none'} for i,s in enumerate(trending+all_ids[-4:])]
    quotes={s:{'date':day,'close':10,'volume':1000} for s in all_ids}
    return ladder,rank,master,quotes


def build(values=None,day=DAY):
    return discovery.build_suggestions(day,'raw',*(values or inputs(day=day)),
        trend_coverage={'state':'ready','retained_universe_count':84,'ranked_endpoint_count':44},source_fingerprint='a'*64)


def test_complete_sources_balanced_bounded_and_not_legacy_top_five():
    values=inputs();before=deepcopy(values);out=build(values)
    assert len(out['suggestions'])==30 and out['eligible_unique_count']==81 and out['truncated'] is True
    assert sum('emotion' in r['paths'] for r in out['suggestions'])==15
    assert sum('trend' in r['paths'] for r in out['suggestions'])==15
    assert len({r['instrument_id'] for r in out['suggestions'] if 'emotion' in r['paths']})>5
    assert all(r['selection_reason'] and r['evidence'] and r['falsification'] for r in out['suggestions'])
    assert all('a'*64 in r['evidence'][0]['detail'] for r in out['suggestions'])
    assert not {'688001.SH','920001.BJ','002999.SZ'} & {r['instrument_id'] for r in out['suggestions']}
    assert values==before


def test_partial_event_source_does_not_become_zero_and_trend_survives():
    values=list(inputs());values[0]['main_coverage']['complete']=False
    out=build(values)
    assert out['coverage']['emotion']['state']=='unknown' and out['coverage']['emotion']['eligible_count']==0
    assert all(r['paths']==['trend'] for r in out['suggestions']) and len(out['suggestions'])==30
    assert out['coverage']['emotion']['confirmed_source_count']==40


def test_future_wrong_price_duplicates_unknown_and_growth_stay_separate():
    values=list(inputs(n=1));ladder,rank,master,quotes=values
    ladder['items'][0]['limit_up_evidence']['evidence'][0]['observed_prices']=[11]
    rank[0]['return_30d_end']='2099-01-01'
    out=build(values)
    assert [r['instrument_id'] for r in out['suggestions']]==['300001.SZ']
    assert out['suggestions'][0]['scope']=='growth_arbitrage'
    changed=deepcopy(values);changed[0]['items'].append(event('003999.SZ','2099-01-01'));changed[2]['003999.SZ']={'name':'未来公司','kind':'stock'}
    assert build(changed)['suggestions']==out['suggestions']


@pytest.fixture
def prepared(ws,monkeypatch):
    market,client=ws;client.app.include_router(router);day=market.entry
    monkeypatch.setattr(domain,'today',lambda:day)
    head={'business_date':day,'primary_snapshot_id':'raw','market_snapshot_id':'raw'}
    monkeypatch.setattr(discovery,'_head',lambda _:dict(head));monkeypatch.setattr(worker,'_head',lambda _:dict(head))
    monkeypatch.setattr(discovery,'_sql',lambda *_:'b'*64)
    from app.services import market_service,market_rank_cache,intraday_monitor_metadata as metadata
    ladder,rank,master,quotes=inputs(n=4,day=day)
    for row in rank:row['return_30d_start']=market.days[40]
    calls=[]
    background={'date':day,'snapshot_id':'raw','stage':{'code':'repair','status':'observation'},
        'entry_gate':{'status':'blocked','reasons':['未解除原门槛']},
        'provenance':{'input_fingerprint':'c'*64},'next_session':{'date':market.days[71]}}
    def page(kind,*_a,**_k):
        with core.connect() as c:c.execute('BEGIN IMMEDIATE')
        calls.append(kind)
        return {'market_outlook':deepcopy(background)} if kind=='emotion' else deepcopy(ladder)
    monkeypatch.setattr(market_service,'market_page',page)
    monkeypatch.setattr(metadata,'_master',lambda *_:deepcopy(master))
    monkeypatch.setattr(metadata,'_histories',lambda *_a,**_k:{s:[dict(v)] for s,v in quotes.items()})
    monkeypatch.setattr(market_rank_cache,'read_rank_block',lambda *_a,**_k:(deepcopy(rank),len(rank)))
    context=(head,[d for d in market.days if d<=day],{'price_sources_sha256':'d'*64,'suspensions_sha256':'e'*64},'b'*64,{},None)
    return market,client,day,head,context,calls


def test_worker_publishes_once_and_reads_accepts_without_market(prepared,monkeypatch):
    market,client,day,head,context,calls=prepared
    first=discovery.prepare_discovery(market,head,guard=lambda:None,context=context)
    second=discovery.prepare_discovery(market,head,guard=lambda:None,context=context)
    assert first['discovery_id']==second['discovery_id'] and calls==['emotion','ladder']
    assert first['market']['entry_gate']['status']=='blocked'
    assert first['market']['provenance']['input_fingerprint']=='c'*64
    monkeypatch.setattr(core,'get_market',lambda:pytest.fail('read/accept must not open market'))
    view=client.get(BASE+'/discovery').json();suggestion=view['suggestions'][0]
    assert view['basis_date']==day and view['created_at_ms']>0
    assert client.get(BASE,params={'date':day}).json()['discovery']['discovery_id']==first['discovery_id']
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM core_observation_candidate').fetchone()[0]==0
        assert c.execute("SELECT count(*) FROM platform_setting WHERE key='intraday-monitor-gainers-v1'").fetchone()[0]==0
    identifier=first['discovery_id']
    body={'instrument_id':suggestion['instrument_id'],'source_fingerprint':view['source_fingerprint']}
    with pytest.raises(HTTPException) as error:
        discovery.accept(identifier, {**body,'source_fingerprint':'x'})
    assert error.value.status_code == 409
    accepted=discovery.accept(identifier, body);assert accepted['state']=='accepted'
    assert accepted['research']['lifecycle']=='trial' and accepted['research']['reason']==suggestion['selection_reason']
    archived={key:accepted['research'][key] for key in domain.FIELDS}
    archived.update(lifecycle='archived',expected_revision=1)
    assert domain.revise_candidate(accepted['candidate_id'], archived)['revision'] == 2
    assert discovery.accept(identifier, body)['state']=='already_maintained'
    assert client.get(BASE+'/pool').json()['items'][0]['lifecycle']=='archived'
    assert client.get(BASE+'/pool/'+accepted['candidate_id']+'/history').json()['total']==2
    assert client.get(BASE+'/discovery',params={'date':market.days[69]}).json()['suggestions']==[]


def test_source_change_invalidates_discovery_and_midflight_change_rejects(prepared,monkeypatch):
    market,client,day,head,context,calls=prepared
    first=discovery.prepare_discovery(market,head,guard=lambda:None,context=context)
    changed=list(context);changed[2]={**context[2],'price_sources_sha256':'f'*64}
    second=discovery.prepare_discovery(market,head,guard=lambda:None,context=tuple(changed))
    assert first['discovery_id']!=second['discovery_id'] and len(calls)==4
    count=0
    def guard():
        nonlocal count
        count+=1
        if count==3:monkeypatch.setattr(discovery,'_sql',lambda *_:'z'*64)
    changed[2]['price_sources_sha256']='9'*64
    with pytest.raises(ValueError,match='准备期间'):
        discovery.prepare_discovery(market,head,guard=guard,context=tuple(changed))
    with core.connect() as c:assert c.execute('SELECT count(*) FROM core_observation_discovery').fetchone()[0]==2
    assert len(list(core.published_dir().glob('core-observation/*/*.json')))==2


def test_protected_cached_only_reuses_materialization_without_full_calls(prepared,monkeypatch):
    market,_,day,head,context,calls=prepared
    from app.services import market_service,market_rank_cache
    pending=discovery.prepare_discovery(market,head,guard=lambda:None,context=context,allow_scan=False)
    assert pending['discovery']['state']=='pending' and pending['market']['state']=='unknown' and calls==[]
    full=discovery.prepare_discovery(market,head,guard=lambda:None,context=context)
    monkeypatch.setattr(market_service,'market_page',lambda *_a,**_k:pytest.fail('protected may not scan emotion or ladder'))
    monkeypatch.setattr(market_rank_cache,'read_rank_block',lambda *_a,**_k:pytest.fail('protected may not rank'))
    cached=discovery.prepare_discovery(market,head,guard=lambda:None,context=context,allow_scan=False)
    assert cached['cache_mode']=='materialized_only' and cached['source_fingerprint']==full['source_fingerprint']
    assert cached['market']['entry_gate']['status']=='blocked'
    # A current SQL source or classification change cannot reuse old materialization.
    monkeypatch.setattr(discovery,'_override_sha',lambda *_:'9'*64)
    changed=discovery.prepare_discovery(market,head,guard=lambda:None,context=context,allow_scan=False)
    assert changed['cache_mode']=='pending' and changed['discovery']['suggestions']==[]


def test_closing_market_requires_consistent_same_generation_coverage():
    counts={'date':DAY,'complete':True,'up':{'confirmed_count':8},'down':{'confirmed_count':0}}
    background={'date':DAY,'event_counts':counts}
    closing={'date':DAY,'generation':'fixture-head','all_pools_complete':True,'conflicts':set(),
             'boards':{'003002.SZ':('sealed',2),'003003.SZ':('broken',None)}}
    assert discovery.closing_market_events(background,closing,DAY,'fixture-head',proof=None)==background
    assert discovery.closing_market_events({},closing,DAY,'other-head',proof=None)=={}
    verified=discovery.closing_market_events({},closing,DAY,'fixture-head',proof=None)
    assert verified['event_counts']['up']['confirmed_count']==1
    assert verified['seal_rate']['value_pct']==50
