"""Current research identities can use older real facts without rewriting history."""
from copy import deepcopy
import json

import pytest
from app import core
from app.services import core_observation as domain
from app.services import core_observation_worker as preparation
from test_core_observation import env, research, _local_sources
from test_workspace import ws


def background_env(env, monkeypatch):
    market, client, basis, head = env
    day = market.days[72]
    monkeypatch.setattr(domain, 'today', lambda: day)
    _local_sources(env, monkeypatch, with_actions=True)
    domain.create_candidate(research(day, '003001.SZ'))
    # Current background may read materialized discovery, never publish one.
    from app.services import core_observation_discovery as discovery
    monkeypatch.setattr(discovery, 'prepare_discovery', lambda *_a, **_k:{'market':{'date':basis,'state':'unknown'},
        'discovery':{'state':'pending','suggestions':[]},'source_fingerprint':'f'*64,'discovery_id':None})
    return market, client, day, basis, head


def test_current_background_has_dated_facts_levels_and_unknown_current_stage_without_daily_write(env, monkeypatch):
    market, client, day, basis, head = background_env(env, monkeypatch)
    with core.connect() as c:
        before = {table:c.execute('SELECT count(*) FROM '+table).fetchone()[0] for table in
            ('core_observation_snapshot','core_observation_session_plan','core_observation_discovery','core_observation_event')}
    before_revision = client.get('/api/v1/core-observation/revision').json()['revision']
    result = preparation.prepare_research_background(day, head, market=market, guard=lambda:None)
    assert result['state'] == 'ready'
    view = client.get('/api/v1/core-observation').json()
    assert view['kind'] == 'no_snapshot' and view['candidates'] == []
    background = view['research_background']
    assert background['date'] == day and background['basis_date'] == basis
    item = view['observation_summary'][0]
    assert item['background_only'] is True and item['summary_only'] is False
    assert item['quote']['date'] == basis and item['quote']['close'] == 11
    assert item['facts']['basis_date'] == basis and item['facts']['change_30d_pct'] == 0
    assert item['analysis']['stage']['code'] == 'unknown'
    assert item['basis_analysis']['basis_date'] == basis
    assert item['basis_analysis']['falsification']
    assert all(row['date'] <= basis for row in item['history'])
    assert view['briefing']['state'] == 'background_only'
    assert all(not item['current_evidence'] for section in view['briefing']['sections'].values() for item in section['items'])
    assert view['briefing']['sections']['next_session']['items'][0]['levels']
    assert all(basis in section['summary'] for section in view['briefing']['sections'].values())
    assert client.get('/api/v1/core-observation/revision').json()['revision'] != before_revision
    with core.connect() as c:
        assert domain.pool_at(c, basis) == []
        assert {table:c.execute('SELECT count(*) FROM '+table).fetchone()[0] for table in before} == before
    assert client.get('/api/v1/core-observation', params={'date':basis}).json()['research_background'] is None


def test_background_http_is_sqlite_only_and_rejects_pool_head_source_date_or_content_changes(env, monkeypatch):
    market, client, day, basis, head = background_env(env, monkeypatch)
    preparation.prepare_research_background(day, head, market=market, guard=lambda:None)
    monkeypatch.setattr(core, 'get_market', lambda:pytest.fail('HTTP must not open market'))
    assert client.get('/api/v1/core-observation').json()['research_background']
    with core.connect() as c:
        original = c.execute('SELECT value_json FROM platform_setting WHERE key=?', (domain.BACKGROUND_KEY,)).fetchone()[0]
    for change in ('date','basis','head','pool','quote','content','business_source'):
        value = json.loads(original)
        if change == 'date':value['date'] = market.days[73]
        elif change == 'basis':value['basis_date'] = market.days[71]
        elif change == 'head':value['source']['head']['market_snapshot_id'] = 'other'
        elif change == 'pool':value['source']['pool_sha256'] = '0'*64
        elif change == 'quote':value['candidates'][0]['quote']['date'] = day
        elif change == 'business_source':value['source']['business_source_sha256'] = '0'*64
        if change != 'content':value['content_sha256'] = core.digest({k:v for k,v in value.items() if k!='content_sha256'})
        else:value['content_sha256'] = '0'*64
        with core.connect() as c:c.execute('UPDATE platform_setting SET value_json=? WHERE key=?', (core.dumps(value),domain.BACKGROUND_KEY))
        assert client.get('/api/v1/core-observation').json()['research_background'] is None, change
    with core.connect() as c:c.execute('UPDATE platform_setting SET value_json=? WHERE key=?', (original,domain.BACKGROUND_KEY))
    monkeypatch.setattr(domain, 'today', lambda:market.days[73])
    assert client.get('/api/v1/core-observation', params={'date':day}).json()['research_background'] is None


def test_background_atomic_guard_rejects_midflight_research_change(env, monkeypatch):
    market, _, day, _, head = background_env(env, monkeypatch)
    with core.connect() as c:item = domain.pool_at(c, day)[0]
    original_context = preparation.prepare_core_observation
    def changed(*args, **kwargs):
        value = original_context(*args, **kwargs)
        payload = {k:item[k] for k in domain.FIELDS}
        payload.update(expected_revision=item['revision'],reason='期间新维护')
        domain.revise_candidate(item['candidate_id'], payload)
        return value
    monkeypatch.setattr(preparation, 'prepare_core_observation', changed)
    with pytest.raises(ValueError, match='来源或研究池已变化'):
        preparation.prepare_research_background(day, head, market=market, guard=lambda:None)
    with core.connect() as c:assert c.execute('SELECT 1 FROM platform_setting WHERE key=?',(domain.BACKGROUND_KEY,)).fetchone() is None


def test_future_basis_or_historical_date_is_not_prepared(env, monkeypatch):
    market, _, day, _, head = background_env(env, monkeypatch)
    assert preparation.prepare_research_background(market.days[71],head,market=market,guard=lambda:None)['state'] == 'not_applicable'
    assert preparation.prepare_research_background(day,{**head,'business_date':market.days[73]},market=market,guard=lambda:None)['state'] == 'not_applicable'


def test_background_does_not_publish_cas_or_request_any_provider(env, monkeypatch):
    from app.adapters.providers import ProviderClient
    market, _, day, _, head = background_env(env, monkeypatch)
    monkeypatch.setattr(preparation, '_file', lambda *_:pytest.fail('background must not publish any CAS'))
    monkeypatch.setattr(ProviderClient, 'request', lambda *_a, **_k:pytest.fail('background must not request a provider'))
    assert preparation.prepare_research_background(day, head, market=market, guard=lambda:None)['state'] == 'ready'


def test_background_evaluates_all_active_candidates_instead_of_five_display_seats(env, monkeypatch):
    market, client, day, _, head = background_env(env, monkeypatch)
    for i in range(8):domain.create_candidate(research(day, f'60500{i}.SH'))
    for i in range(4):domain.create_candidate(research(day, f'30100{i}.SZ'))
    for i in range(5):domain.create_candidate(research(day, f'00200{i}.SZ', lifecycle='negative_feedback'))
    result = preparation.prepare_research_background(day, head, market=market, guard=lambda:None)
    assert result['candidate_count'] == 18
    value = client.get('/api/v1/core-observation').json()['research_background']
    risk = [p for p in value['candidates'] if p.get('background_role') == 'retained_risk']
    focus = [p for p in value['candidates'] if p not in risk]
    assert len(risk) == 5
    assert sum(p['scope'] == 'mainboard_core' for p in focus) == 9
    assert sum(p['scope'] == 'growth_arbitrage' for p in focus) == 4
    assert len(value['briefing']['retained_risks']) == 3
    assert len({p['instrument_id'] for p in value['candidates']}) == 18
    assert all(p['attention_assessment']['core_status']=='unverified' for p in value['candidates'])


def test_full_two_hundred_structural_assessments_fit_background_projection_budget(env, monkeypatch):
    from types import SimpleNamespace
    from app.services import intraday_monitor_metadata as metadata
    from app.services import core_observation_automation as automatic, core_observation_topics as topics
    from app.services.core_observation_policy import assess
    market, _, day, basis, head = background_env(env, monkeypatch)
    for i in range(199):domain.create_candidate(research(day, f'605{i:03}.SH'))
    with core.connect() as c:
        pool=domain.pool_at(c,day)
        for item in pool:
            priority,assessment,_=assess({**item,'management':'automatic','observation_priority':'retained'},None,basis)
            value={k:item[k] for k in domain.FIELDS}
            value.update(management='automatic',observation_priority=priority,automation={
                'version':automatic.VERSION,'basis_date':basis,'source_fingerprint':'a'*64,
                'stage':'unknown','state':'pending','priority':priority,'assessment':assessment,
                'previous':None,'reasons':assessment['reasons'],'evidence':[],'failure':None,'failure_reference':None})
            automatic._append(c,item,value,day)
    symbols=[p['instrument_id'] for p in pool]
    tags=[{'topic_id':f'fuyao-88100{i}.TI','topic_code':f'88100{i}.TI','source':'fuyao',
        'name':'合成行业分类' if i==0 else f'合成概念{i}','kind':'industry' if i==0 else 'concept',
        'observed_date':basis,'instrument_ids':symbols,'members_complete':True,'historical_membership':False}
        for i in range(6)]
    monkeypatch.setattr(topics,'_selected_reference',lambda *_a:(deepcopy(tags),{
        'source_snapshot_id':'raw','source_snapshot_day':basis,'source_descriptor_sha256':'a'*64},None))
    monkeypatch.setattr(domain,'MAX_BACKGROUND_BYTES',4*1024*1024)
    monkeypatch.setattr(metadata,'_member_statistics',lambda _m,_d,ids,*_a:(
        {s:{'change_30d_pct':0.0,'return_ytd_pct':None} for s in ids},
        {s:{'instrument_id':s,'name':'容量验证合成公司','kind':'stock'} for s in ids},
        SimpleNamespace(action_data={s:[] for s in ids}), {}))
    result=preparation.prepare_research_background(day,head,market=market,guard=lambda:None)
    assert result['candidate_count']==200
    with core.connect() as c:
        encoded=c.execute('SELECT value_json FROM platform_setting WHERE key=?',(domain.BACKGROUND_KEY,)).fetchone()[0]
    value=json.loads(encoded)
    size=len(encoded.encode())
    component_sizes={key:len(core.dumps([p.get(key) for p in value['candidates']]).encode()) for key in value['candidates'][0]}
    assert size<=4*1024*1024, (size,sorted(component_sizes.items(),key=lambda p:-p[1])[:8])
    assert len(value['candidates'])==200 and len({p['instrument_id'] for p in value['candidates']})==200
    assert all(p['basis_analysis']['stage']['state']=='observed' for p in value['candidates'])
    assert all(len(p['history'])==8 for p in value['candidates'])
    assert all(p['classification']['total_count']==6 and p['automation']['assessment'] for p in value['candidates'])
    assert len(core.dumps(value).encode()) <= domain.MAX_BACKGROUND_BYTES


def test_topic_override_immediately_invalidates_current_background_and_revision(env, monkeypatch):
    market, client, day, basis, head = background_env(env, monkeypatch)
    preparation.prepare_research_background(day, head, market=market, guard=lambda:None)
    before = client.get('/api/v1/core-observation/revision').json()['revision']
    historical = client.get('/api/v1/core-observation/revision', params={'date':basis}).json()['revision']
    assert client.get('/api/v1/core-observation').json()['research_background']
    with core.connect() as c:
        c.execute('INSERT INTO market_node_topic_override VALUES(?,?,?,?,?,?,?)',
                  (basis, '003001.SZ', 'new-topic', '新的研究方向', 'concept', 'a'*32, core.now_ms()))
    monkeypatch.setattr(core, 'get_market', lambda:pytest.fail('HTTP override check must remain SQLite-only'))
    assert client.get('/api/v1/core-observation').json()['research_background'] is None
    assert client.get('/api/v1/core-observation/revision').json()['revision'] != before
    assert client.get('/api/v1/core-observation/revision', params={'date':basis}).json()['revision'] == historical
