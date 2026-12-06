"""Real isolated SQLite/API boundaries; synthetic inputs remain tests only."""
from copy import deepcopy
import sqlite3
import pytest
from fastapi import HTTPException
from app import core
from app.routers.core_observation import router
from app.services import core_observation as service
from app.services import core_observation_worker as worker
from test_workspace import ws

BASE = '/api/v1/core-observation'

@pytest.fixture
def env(ws, monkeypatch):
    market, client = ws
    client.app.include_router(router)
    day = market.entry
    monkeypatch.setattr(service, 'today', lambda: day)
    head = {'primary_snapshot_id': 'raw', 'market_snapshot_id': 'raw', 'business_date': day}
    monkeypatch.setattr(market, 'status', lambda:{'snapshot_id':head['market_snapshot_id'],
        'data_end':head['business_date']}, raising=False)
    monkeypatch.setattr(worker, '_head', lambda _c: dict(head))
    from app.services import intraday_monitor
    monkeypatch.setattr(intraday_monitor, '_head', lambda _c: dict(head))
    monkeypatch.setattr(worker, '_source_sql', lambda *_: 'a'*64)
    from app.services import core_observation_discovery as discovery
    monkeypatch.setattr(discovery, 'prepare_discovery', lambda *_a,**_k:{'market':{'state':'unknown'},
        'discovery':{'state':'pending','suggestions':[]},'source_fingerprint':'f'*64,'discovery_id':'test-discovery'})
    return market, client, day, head


def research(day, symbol='003001.SZ', **changes):
    return {'instrument_id': symbol, 'name': '测试研究对象', 'observed_date': day,
            'direction': '设备方向研究', 'batch': '当日候选批次', 'paths': ['trend', 'emotion'],
            'lifecycle': 'trial', 'reason': '结构突破候选，关联样本需另证。',
            'evidence': [{'date': day, 'title': '指定日观察', 'detail': '仅研究该日已留存的真实来源。'}],
            'falsification': ['失守已核结构参照则取消相应观察假设'], **changes}


def add(env, symbol='003001.SZ'):
    return service.create_candidate(research(env[2],symbol))


def frozen(env):return worker._freeze(env[3])


def payload(env, freeze):
    return {'version': service.VERSION,'date': env[2],'market_snapshot_id':env[3]['market_snapshot_id'],
            'source_fingerprint':'b'*64,'candidates':[{**v,'quote':None,'facts':{},'reasoning':{'state':'unknown'}} for v in freeze['pool']],
            'sampling':{'state':'not_enabled'},'close_result':None,
            'next_session_plan':{'target_date':'2099-01-01','state':'unknown'}}


def test_empty_read_is_sqlite_only_and_does_not_seed_or_fetch(env, monkeypatch):
    _,client,day,_=env
    monkeypatch.setattr(core,'get_market',lambda:pytest.fail('HTTP must not open market'))
    with core.connect() as c:before=c.execute('SELECT count(*) FROM job').fetchone()[0]
    result=client.get(BASE).json()
    assert result['snapshot'] is None and result['candidates']==[] and result['date']==day
    assert result['sampling']['minute_signals_verified'] is False
    assert client.get(BASE,params={'date':'2026-02-30'}).status_code==422
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM job').fetchone()[0]==before
        assert c.execute('SELECT count(*) FROM core_observation_candidate').fetchone()[0]==0


@pytest.mark.parametrize('symbol,scope',[('003001.SZ','mainboard_core'),('605001.SH','mainboard_core'),('300001.SZ','growth_arbitrage'),('301001.SZ','growth_arbitrage')])
def test_board_scope_003_core_chinext_separate(env,symbol,scope):
    assert add(env,symbol)['scope']==scope
    assert env[1].get(BASE+'/pool').json()['items'][0]['scope']==scope


@pytest.mark.parametrize('symbol',['688001.SH','920001.BJ','600001.SZ','300001.SH','000001','abc'])
def test_reject_wrong_board_or_ambiguous_identity(env,symbol):
    with pytest.raises(HTTPException) as error:
        service.create_candidate(research(env[2],symbol))
    assert error.value.status_code == 422


def test_reasons_evidence_and_falsification_required(env):
    _,client,day,_=env
    for field,invalid in [('reason',''),('direction',''),('batch',''),('paths',[]),('falsification',[]),('evidence',[])]:
        with pytest.raises(HTTPException) as error:
            service.create_candidate(research(day,**{field:invalid}))
        assert error.value.status_code == 422
    request=research(day);request['evidence'][0]['date']='2099-01-01'
    for invalid in (request, research(day,expected_revision=1)):
        with pytest.raises(HTTPException) as error:
            service.create_candidate(invalid)
        assert error.value.status_code == 422


def test_past_note_has_knowledge_cutoff_and_archive_retained(env):
    market,client,day,_=env;old=market.days[69]
    added=service.create_candidate(research(old))
    assert client.get(BASE+'/pool',params={'date':old}).json()['items']==[]
    item=client.get(BASE+'/pool',params={'date':day}).json()['items'][0]
    assert item['retrospective'] is True and item['knowledge_date']==day
    archived=research(day,lifecycle='archived');archived.pop('instrument_id');archived['expected_revision']=1
    assert service.revise_candidate(added['candidate_id'], archived)['revision']==2
    with pytest.raises(HTTPException) as error:
        service.revise_candidate(added['candidate_id'], archived)
    assert error.value.status_code == 409
    assert client.get(BASE+'/pool').json()['items'][0]['lifecycle']=='archived'
    assert client.get(BASE+'/pool/'+added['candidate_id']+'/history').json()['total']==2
    with pytest.raises(HTTPException) as error:
        service.create_candidate(research(day))
    assert error.value.status_code == 409
    with core.connect() as c:
        with pytest.raises(sqlite3.IntegrityError):c.execute('DELETE FROM core_observation_event')
        with pytest.raises(sqlite3.IntegrityError):c.execute('DELETE FROM core_observation_candidate')
        with pytest.raises(sqlite3.IntegrityError):c.execute("UPDATE core_observation_candidate SET scope='growth_arbitrage'")


def test_frozen_publication_idempotent_and_survives_later_pool_change(env):
    _,client,day,_=env;added=add(env);freeze=frozen(env);prepared=payload(env,freeze)
    first=worker.publish_observation_snapshot(prepared,freeze,guard=lambda:None)
    assert worker.publish_observation_snapshot(prepared,freeze,guard=lambda:None)['snapshot_id']==first['snapshot_id']
    view=client.get(BASE,params={'date':day}).json()
    assert view['snapshot']['snapshot_id']==first['snapshot_id']
    assert view['mainboard_core']==['003001.SZ'] and view['growth_arbitrage']==[]
    update=research(day,lifecycle='archived');update.pop('instrument_id');update['expected_revision']=1
    service.revise_candidate(added['candidate_id'], update)
    after=client.get(BASE,params={'date':day}).json()
    assert after['candidates']==view['candidates']
    assert after['research_pool'][0]['lifecycle']=='archived'
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM core_observation_snapshot').fetchone()[0]==1
        assert c.execute('SELECT count(*) FROM retention_pin WHERE owner_id=?',(first['snapshot_id'],)).fetchone()[0]==1


def test_midflight_pool_or_source_change_blocks_publication(env,monkeypatch):
    added=add(env);freeze=frozen(env);prepared=payload(env,freeze)
    update=research(env[2],lifecycle='divergence');update.pop('instrument_id');update['expected_revision']=1
    service.revise_candidate(added['candidate_id'], update)
    with pytest.raises(ValueError,match='准备期间'):worker.publish_observation_snapshot(prepared,freeze,guard=lambda:None)
    freeze=frozen(env);prepared=payload(env,freeze)
    monkeypatch.setattr(worker,'_source_sql',lambda *_:'c'*64)
    with pytest.raises(ValueError,match='准备期间'):worker.publish_observation_snapshot(prepared,freeze,guard=lambda:None)
    with core.connect() as c:assert c.execute('SELECT count(*) FROM core_observation_snapshot').fetchone()[0]==0


def test_future_facts_membership_swap_growth_reclassification_blocked(env):
    add(env,'300001.SZ');freeze=frozen(env);prepared=payload(env,freeze)
    swapped=deepcopy(prepared);swapped['candidates'][0]['instrument_id']='003001.SZ'
    with pytest.raises(ValueError,match='持续池'):worker.publish_observation_snapshot(swapped,freeze,guard=lambda:None)
    swapped=deepcopy(prepared);swapped['candidates'][0]['scope']='mainboard_core'
    with pytest.raises(ValueError,match='创业套利'):worker.publish_observation_snapshot(swapped,freeze,guard=lambda:None)
    future=deepcopy(prepared);future['candidates'][0]['facts']['source_date']='2099-01-01'
    with pytest.raises(ValueError,match='观察日后'):worker.publish_observation_snapshot(future,freeze,guard=lambda:None)
    accepted=worker.publish_observation_snapshot(prepared,freeze,guard=lambda:None)
    view=env[1].get(BASE).json()
    assert view['growth_arbitrage']==['300001.SZ'] and view['mainboard_core']==[]
    assert (core.published_dir()/accepted['file']['path']).is_file()


def test_full_worker_preparation_uses_bounded_local_facts_outside_write_transactions(env, monkeypatch):
    from app.services import intraday_monitor_metadata as metadata
    from app.services import intraday_monitor_close as closing
    from app.services import stock_summary
    market, client, day, head = env
    add(env, '003001.SZ')
    bars = [{'date':d,'open':10,'high':12,'low':9,'close':11,'volume':1000,'price_basis':'none'} for d in market.days if d<=day]
    calls=[]
    def no_write_lock(label):
        with core.connect() as c:c.execute('BEGIN IMMEDIATE')
        calls.append(label)
    def context(*_a, **_kw):
        no_write_lock('context')
        return head,[d for d in market.days if d<=day],{'prices_sha256':'d'*64},'a'*64,{},None
    def histories(_market,symbols,start,end,guard):
        no_write_lock('history');assert symbols==['003001.SZ'] and end==day
        return {'003001.SZ':bars+[dict(bars[-1],date='2099-01-01')]}
    def statistics(*_a, **_kw):
        no_write_lock('facts')
        return {'003001.SZ':{'change_30d_pct':0.0,'return_ytd_pct':None}}, {'003001.SZ':{'instrument_id':'003001.SZ','name':'实际测试名称','kind':'stock'}}, object(), {}
    monkeypatch.setattr(metadata,'_context',context)
    monkeypatch.setattr(metadata,'_histories',histories)
    monkeypatch.setattr(metadata,'_member_statistics',statistics)
    monkeypatch.setattr(metadata,'_thirty_limits',lambda *_a,**_kw:{'003001.SZ':{'limit_up_30d':None}})
    monkeypatch.setattr(stock_summary,'_daily_change',lambda *_a:(0.0,None))
    monkeypatch.setattr(closing,'read_monitor_close',lambda *_a:None)
    def reasoner(base,*,calendar):
        no_write_lock('reasoning')
        assert all(r['date']<=day for r in base['candidates'][0]['history'])
        return {**base,'next_session_plan':{'target_date':market.days[71],'state':'unverified'}}
    result=worker.prepare_core_observation(market,head,guard=lambda:None,reasoner=reasoner)
    view=client.get(BASE).json();candidate=view['candidates'][0]
    assert view['snapshot']['snapshot_id']==result['snapshot_id']
    assert candidate['quote']['change_pct']==0.0 and candidate['facts']['change_30d_pct']==0.0
    assert candidate['facts']['return_ytd_pct'] is None and candidate['board_status']['state'] is None
    assert calls==['context','history','facts','reasoning']


def _local_sources(env, monkeypatch, *, with_actions=False):
    from types import SimpleNamespace
    from app.services import intraday_monitor_metadata as metadata, intraday_monitor_close, stock_summary
    market, _, basis, head = env
    days = [d for d in market.days if d <= basis]
    rows = [{'date':d,'open':10,'high':12,'low':9,'close':11,'volume':1000,'price_basis':'none'} for d in days]
    symbols = ['003001.SZ','003002.SZ']
    actions = {s: [] for s in symbols} if with_actions else None
    if with_actions:
        actions['003002.SZ'] = [{'date':days[-3], 'dividend_per_share':1,'per_share_bonus':.4,
                                 'allotment_ratio':0,'allotment_price':0,'currency':'CNY'},
                               {'date':'2099-01-01','dividend_per_share':999999,'per_share_bonus':0,
                                 'allotment_ratio':0,'allotment_price':0,'currency':'CNY'}]
    monkeypatch.setattr(metadata,'_context',lambda *_a,**_k:(head,days,{'prices_sha256':'d'*64},'a'*64,{},None))
    monkeypatch.setattr(metadata,'_histories',lambda _m,ids,start,end,guard:{s:deepcopy(rows) for s in ids})
    monkeypatch.setattr(metadata,'_member_statistics',lambda _m,_d,ids,*_a:(
        {s:{'change_30d_pct':0.0,'return_ytd_pct':None} for s in ids},
        {s:{'instrument_id':s,'name':'已核测试名称','kind':'stock'} for s in ids}, SimpleNamespace(action_data=actions), {}))
    monkeypatch.setattr(metadata,'_thirty_limits',lambda _m,_d,ids,*_a:{s:{'limit_up_30d':None} for s in ids})
    monkeypatch.setattr(stock_summary,'_daily_change',lambda *_a:(0.0,None))
    monkeypatch.setattr(intraday_monitor_close,'read_monitor_close',lambda *_a:None)
    return rows


def test_today_pool_session_uses_previous_prices_and_never_rewrites_basis(env, monkeypatch):
    market,client,basis,head=env
    add(env,'003001.SZ');basis_freeze=frozen(env)
    original=worker.publish_observation_snapshot(payload(env,basis_freeze),basis_freeze,guard=lambda:None)
    session_day=market.days[71]
    monkeypatch.setattr(service,'today',lambda:session_day)
    added=service.create_candidate(research(session_day,'003002.SZ'))
    assert client.get(BASE,params={'date':basis}).json()['research_pool'][0]['instrument_id']=='003001.SZ'
    assert len(client.get(BASE,params={'date':basis}).json()['today_pool'])==2
    _local_sources(env,monkeypatch,with_actions=True)
    receipt={'date':session_day,'state':'ready','source_id':'fuyao','source_sha256':'e'*64,'days':market.days}
    def engine(base,*,calendar):
        assert base['date']==session_day and base['basis_date']==basis
        assert base['source']['kind']=='session_plan' and base['close_result'] is None
        assert all(c['quote']['date']==basis and c['history_quality']['anchor']==basis for c in base['candidates'])
        new=next(c for c in base['candidates'] if c['instrument_id']=='003002.SZ')
        assert new['history_quality']['comparable'] is True
        assert abs(new['history'][0]['close']-((11-1)/1.4))<1e-9
        assert all(r['date']<=basis for r in new['history'])
        assert new['history'][-1]['close']==new['quote']['close']==11
        return {**base,'next_session_plan':{'generated_date':session_day,'target_date':session_day,'state':'unverified'}}
    made=worker.prepare_core_session_plan(session_day,head,receipt,guard=lambda:None,market=market,reasoner=engine)
    view=client.get(BASE,params={'date':session_day}).json()
    assert view['snapshot']['kind']=='session_plan' and view['snapshot']['basis_date']==basis
    assert view['close_result'] is None and len(view['candidates'])==2
    assert view['basis_snapshot']['snapshot']['snapshot_id']==original['snapshot_id']
    assert view['next_session_plan']['target_date']==session_day
    assert client.get(BASE,params={'date':basis}).json()['snapshot']['snapshot_id']==original['snapshot_id']
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM core_observation_snapshot').fetchone()[0]==1
        assert c.execute('SELECT session_date,basis_date FROM core_observation_session_plan').fetchone()[:]==(session_day,basis)
    # The already-published same-day close supersedes old session conditions.
    head['business_date']=session_day
    assert worker.prepare_core_session_plan(session_day,head,receipt,guard=lambda:None,market=market)['state']=='not_applicable'
    assert client.get(BASE,params={'date':session_day}).json()['snapshot'] is None
    assert client.get(BASE,params={'date':session_day}).json()['session_plan']['snapshot_id']==made['snapshot_id']


def test_session_requires_today_calendar_and_exact_previous_session(env, monkeypatch):
    market,_,basis,head=env;day=market.days[71]
    monkeypatch.setattr(service,'today',lambda:day)
    good={'date':day,'state':'ready','source_id':'fuyao','source_sha256':'a'*64,'days':market.days}
    assert worker.prepare_core_session_plan(basis,head,good,guard=lambda:None,market=market)['state']=='not_today'
    assert worker.prepare_core_session_plan(day,head,{**good,'source_sha256':'x'},guard=lambda:None,market=market)['state']=='calendar_unknown'
    stale={**head,'business_date':market.days[69]}
    assert worker.prepare_core_session_plan(day,stale,good,guard=lambda:None,market=market)['state']=='calendar_unknown'


def test_default_engine_daily_preserves_discovery_and_uses_verified_cache(env,monkeypatch):
    from app.services import core_observation_discovery as discovery
    from app.services import intraday_monitor_metadata as metadata
    market,client,day,head=env
    add(env,'003002.SZ');_local_sources(env,monkeypatch,with_actions=True)
    suggestion={'instrument_id':'003002.SZ','source_date':day,'selection_reason':'合成测试只在test内'}
    monkeypatch.setattr(discovery,'prepare_discovery',lambda *_a,**_k:{'market':{'state':'unknown','date':day},
        'discovery':{'state':'ready','suggestions':[suggestion]},'source_fingerprint':'f'*64,'discovery_id':'test-discovery'})
    first=worker.prepare_core_observation(market,head,guard=lambda:None)
    view=client.get(BASE,params={'date':day}).json();candidate=view['candidates'][0]
    assert candidate['analysis']['basis_date']==day and candidate['plan']['generated_date']==day
    assert candidate['plan']['target_date']==market.days[71]
    assert len(candidate['history'])==8 and candidate['quote']['date']==day
    assert view['discovery_snapshot']['suggestions']==[suggestion]
    assert view['source']['discovery_source_fingerprint']=='f'*64
    assert view['snapshot']['market_snapshot_id']=='raw' and view['source_fingerprint']
    monkeypatch.setattr(metadata,'_histories',lambda *_a,**_k:pytest.fail('cache hit must not read histories'))
    cached=worker.prepare_core_observation(market,head,guard=lambda:None)
    assert cached['state']=='cached' and cached['snapshot_id']==first['snapshot_id']
    # Missing derived output is not accepted as a valid cache hit; source data
    # remains untouched and the exact derived file can be recovered locally.
    (core.published_dir()/first['file']['path']).unlink()
    _local_sources(env,monkeypatch,with_actions=True)
    recovered=worker.prepare_core_observation(market,head,guard=lambda:None)
    assert recovered['snapshot_id']==first['snapshot_id']
    assert (core.published_dir()/recovered['file']['path']).is_file()


def test_overview_setup_reprepares_same_day_cache_without_rewriting_history(env, monkeypatch):
    from app.services import core_observation_overview as overview, core_observation_setups as setups
    from app.services import intraday_monitor_close

    market, _, day, head = env
    symbol = '003001.SZ'
    _local_sources(env, monkeypatch, with_actions=True)
    add(env, symbol)
    stamp = overview._stamp(day, 16)
    monkeypatch.setattr(worker, 'now_ms', lambda: stamp)
    closing = {'date': day, 'generation': head['market_snapshot_id'], 'published_at': day + 'T15:30:00+08:00',
               'quotes': {symbol: {'latest_price': 11, 'change_pct': 0}}, 'boards': {},
               'all_pools_complete': True, 'conflicts': set()}
    monkeypatch.setattr(intraday_monitor_close, 'read_monitor_close', lambda *_: closing)
    setup = {'kind': 'board_divergence', 'basis_date': day, 'normal_volume_ratio': 2}
    calls = []

    def prepare_setup(_proof, candidate, *_):
        assert candidate['instrument_id'] == symbol and candidate['close']['price'] == candidate['quote']['close']
        calls.append(candidate['basis_date'])
        return setup

    monkeypatch.setattr(setups, 'board_divergence', prepare_setup)
    closing['generation'] = 'wrong-generation'
    legacy = worker.prepare_core_observation(market, head, guard=lambda: None)
    assert calls == []
    assert worker.prepare_core_observation(market, head, guard=lambda: None)['snapshot_id'] == legacy['snapshot_id']
    closing['generation'] = head['market_snapshot_id']
    stamp += 60_000
    refreshed = worker.prepare_core_observation(market, head, guard=lambda: None)
    assert refreshed['snapshot_id'] != legacy['snapshot_id'] and calls == [day]
    assert worker.prepare_core_observation(market, head, guard=lambda: None)['state'] == 'cached'
    assert calls == [day]
    tomorrow = market.days[71]
    monkeypatch.setattr(service, 'today', lambda: tomorrow)
    stamp = overview._stamp(tomorrow, 10)
    assert worker.prepare_core_observation(market, head, guard=lambda: None)['snapshot_id'] == legacy['snapshot_id']
    assert calls == [day]
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM core_observation_snapshot').fetchone()[0] == 2
        row, before = overview._daily(c, day, overview._stamp(day, 16))
        assert row['snapshot_id'] == legacy['snapshot_id'] and 'overview_setup' not in before['candidates'][0]
        row, after = overview._daily(c, day, stamp)
        assert row['snapshot_id'] == refreshed['snapshot_id'] and after['candidates'][0]['overview_setup'] == setup
        assert after['source']['overview_setup_version'] == worker.OVERVIEW_SETUP_VERSION


def test_default_engine_session_binds_today_target_and_yesterday_facts(env,monkeypatch):
    market,client,basis,head=env;day=market.days[71]
    monkeypatch.setattr(service,'today',lambda:day)
    service.create_candidate(research(day,'003002.SZ'))
    _local_sources(env,monkeypatch,with_actions=True)
    receipt={'date':day,'state':'ready','source_id':'fuyao','source_sha256':'e'*64,'days':market.days}
    worker.prepare_core_session_plan(day,head,receipt,guard=lambda:None,market=market)
    view=client.get(BASE,params={'date':day}).json();candidate=view['candidates'][0]
    assert view['kind']=='session_plan' and view['date']==day and view['basis_date']==basis
    assert candidate['quote']['date']==candidate['facts']['basis_date']==candidate['analysis']['basis_date']==basis
    assert candidate['primary_judgment']['basis_date'] == basis
    assert candidate['intraday_5m_action_check'] == {
        'basis_date': basis, 'trade_date': day, 'coverage_known': True, 'action_dates': []}

    assert candidate['plan']['generated_date']==candidate['plan']['target_date']==day
    assert candidate['plan']['source_date']==basis and view['close_result'] is None
    assert all(row['date']<=basis for row in candidate['history'])


def test_bounded_session_reads_same_basis_pools_without_long_metrics(env,monkeypatch):
    from app.services import intraday_monitor_metadata as metadata,intraday_monitor_close
    market,client,basis,head=env;day=market.days[71]
    monkeypatch.setattr(service,'today',lambda:day)
    service.create_candidate(research(day,'003002.SZ'))
    rows=_local_sources(env,monkeypatch,with_actions=True)
    days=[d for d in market.days if d<=basis]
    def context(*_a,**options):
        assert options['with_supplement'] is True
        return head,days,{'prices_sha256':'d'*64},'a'*64,{},None
    monkeypatch.setattr(metadata,'_context',context)
    monkeypatch.setattr(metadata,'_member_statistics',lambda *_a,**_k:pytest.fail('no long metrics preheat'))
    def closing(on,generations):
        assert on==basis and generations==(head['market_snapshot_id'],)
        return {'date':basis,'generation':generations[0],'published_at':basis+'T15:30:00+08:00',
                'quotes':{'003002.SZ':{'latest_price':11,'change_pct':0},
                          '003003.SZ':{'latest_price':12,'change_pct':3}},
                'boards':{'003002.SZ':('sealed',2),'003003.SZ':('broken',None)},
                'all_pools_complete':True,'conflicts':set()}
    monkeypatch.setattr(intraday_monitor_close,'read_monitor_close',closing)
    monkeypatch.setattr(metadata,'_master',lambda *_:{'003002.SZ':{'instrument_id':'003002.SZ','name':'小池新候选','kind':'stock'}})
    monkeypatch.setattr(market,'actions_for_instruments',lambda ids:{symbol:[] for symbol in ids},raising=False)
    calls=[]
    def histories(source,ids,start,end,guard,*,closes=False):
        if closes:
            return source.closing_prices_for_instruments(ids,start=start,end=end)
        assert ids==['003002.SZ'] and start==days[-65] and end==basis
        calls.append(ids);return {symbol:[r for r in rows if start<=r['date']<=end] for symbol in ids}
    monkeypatch.setattr(metadata,'_histories',histories)
    receipt={'date':day,'state':'ready','source_id':'fuyao','source_sha256':'e'*64,'days':market.days}
    preparation=worker.prepare_core_session_plan(day,head,receipt,guard=lambda:None,market=market,
        allow_discovery_scan=False,bounded_session=True,priority_symbols=['003002.SZ'])
    view=client.get(BASE,params={'date':day}).json();candidate=view['candidates'][0]
    assert calls==[['003002.SZ']] and candidate['quote']['date']==basis
    assert candidate['board_status']['source_text']['state']=='unknown'
    assert candidate['board_status']['source_text']['label'] is None
    assert candidate['facts']['return_ytd_pct'] is None
    assert candidate['facts']['preparation_state']=='pending_full_metrics'
    assert candidate['facts']['change_30d_pct']==0
    assert candidate['board_status']['state']=='sealed' and candidate['board_status']['consecutive']==2
    assert view['source']['preparation_mode']=='bounded_session'
    assert view['source']['evaluation_version']=='core-candidate-evaluation-v3'
    assert view['market']['event_counts']['up']['confirmed_count']==1
    assert view['market']['event_counts']['down']['confirmed_count']==0
    assert view['market']['seal_rate']['value_pct']==50
    assert candidate['plan']['generated_date']==candidate['plan']['target_date']==day


def test_bounded_metric_cache_requires_matching_full_source_fingerprint(env,monkeypatch):
    from app.services import core_observation_discovery as discovery,intraday_monitor_metadata as metadata
    market,client,basis,head=env;day=market.days[71];symbol='003002.SZ'
    monkeypatch.setattr(service,'today',lambda:day)
    service.create_candidate(research(day,symbol));_local_sources(env,monkeypatch,with_actions=True)
    monkeypatch.setattr(metadata,'_master',lambda *_:{symbol:{'instrument_id':symbol,'name':'已核候选','kind':'stock'}})
    monkeypatch.setattr(market,'actions_for_instruments',lambda ids:{s:[] for s in ids},raising=False)
    full_inputs={'head':head,'prices_sha256':'d'*64,'closing_pool_sources_sha256':'e'*64}
    days=[d for d in market.days if d<=basis]
    monkeypatch.setattr(metadata,'_context',lambda *_a,**_k:(head,days,full_inputs,'a'*64,{},None))
    monkeypatch.setattr(discovery,'prepare_discovery',lambda *_a,**_k:{'market':{'state':'unknown'},
        'discovery':{'state':'ready','suggestions':[]},'source_fingerprint':'f'*64,'discovery_id':'cache-fixture',
        'source_inputs':full_inputs})
    cache={'items':{symbol:{'return_ytd_pct':1.2,'change_30d_pct':0.0}},
           'input_sha256':core.digest({**full_inputs,'symbols':[symbol]}),'content_sha256':'c'*64}
    monkeypatch.setattr(metadata,'_read',lambda *_:cache)
    receipt={'date':day,'state':'ready','source_id':'fuyao','source_sha256':'e'*64,'days':market.days}
    options={'market':market,'guard':lambda:None,'allow_discovery_scan':False,'bounded_session':True}
    worker.prepare_core_session_plan(day,head,receipt,**options)
    first=client.get(BASE,params={'date':day}).json()['candidates'][0]['facts']
    assert first['return_ytd_pct']==1.2 and first['change_30d_pct']==0.0
    cache['input_sha256']='0'*64
    worker.prepare_core_session_plan(day,head,receipt,**options)
    second=client.get(BASE,params={'date':day}).json()['candidates'][0]['facts']
    assert second['return_ytd_pct'] is None and second['preparation_state']=='pending_full_metrics'


def test_protected_preparation_reads_every_candidate_in_bounded_batches(env,monkeypatch,tmp_path):
    import pyarrow as pa
    import pyarrow.parquet as pq
    from app.services import intraday_monitor_metadata as metadata, stock_summary
    daily_change=stock_summary._daily_change
    read_histories=metadata._histories
    market,client,basis,head=env;day=market.days[71]
    monkeypatch.setattr(service,'today',lambda:day)
    symbols=[f'003{i:03}.SZ' for i in range(service.MAX_CANDIDATES)]
    for symbol in symbols:service.create_candidate(research(day,symbol))
    rows=_local_sources(env,monkeypatch,with_actions=True)
    days=[d for d in market.days if d<=basis]
    path=tmp_path/'protected-daily.parquet'
    pq.write_table(pa.Table.from_pylist([
        {**row,'instrument_id':code}
        for code in symbols for row in rows
        if code!=symbols[-2] or row['date']!=basis
    ]), path)
    monkeypatch.setattr(stock_summary,'_daily_change',daily_change)
    history_calls=[];action_calls=[];guards=[]
    def history(ids,*,start,end):
        history_calls.append((list(ids),len(guards)))
        assert start==days[-65] and end==basis
        records={code:[] for code in ids}
        for row in pq.read_table(path, filters=[('instrument_id','in',ids),('date','>=',start),('date','<=',end)]).to_pylist():
            records[row['instrument_id']].append(row)
        return records
    def actions(ids):
        action_calls.append(ids)
        return {s:[] for s in ids}
    monkeypatch.setattr(metadata,'_histories',read_histories)
    monkeypatch.setattr(market,'history_for_instruments',history,raising=False)
    monkeypatch.setattr(metadata,'_member_statistics',lambda *_a:pytest.fail('protected preparation must defer long metrics'))
    monkeypatch.setattr(metadata,'_master',lambda *_:{s:{'instrument_id':s,'name':'候选测试公司','kind':'stock'} for s in symbols})
    monkeypatch.setattr(market,'actions_for_instruments',actions,raising=False)
    receipt={'date':day,'state':'ready','source_id':'fuyao','source_sha256':'e'*64,'days':market.days}
    worker.prepare_core_session_plan(day,head,receipt,guard=lambda:guards.append(True),market=market,
        allow_discovery_scan=False,bounded_session=True,priority_symbols=[symbols[-1]])
    value=client.get(BASE,params={'date':day}).json()
    assert len(value['candidates'])==service.MAX_CANDIDATES and len(action_calls)==1
    assert set(action_calls[0])==set(symbols)
    assert [len(ids) for ids,_ in history_calls]==[25]*8 and history_calls[0][0][0]==symbols[-1]
    assert {code for ids,_ in history_calls for code in ids}==set(symbols)
    assert all(before[1]<after[1] for before,after in zip(history_calls,history_calls[1:]))
    missing=[p for p in value['candidates'] if p['quote'] is None]
    assert [p['instrument_id'] for p in missing]==[symbols[-2]]
    assert all(p['facts']['change_30d_pct']==0 and p['quote']['change_pct']==0
               for p in value['candidates'] if p['quote'])
    assert value['market'].get('event_counts') is None
