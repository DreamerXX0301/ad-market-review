"""Automatic research stays bounded, as-known and source-audited."""
from copy import deepcopy
import json
import pytest
from app import core
from app.services import core_observation as domain
from app.services import core_observation_automation as automatic
from app.services import core_observation_discovery as discovery
from app.services import core_observation_worker as worker
from app.services.core_observation_engine import automatic_stage, build_observation_snapshot
from test_core_observation_discovery import prepared
from test_core_observation_engine import inputs
from test_workspace import ws

@pytest.fixture
def discovered(prepared, monkeypatch):
    market, client, day, head, context, calls = prepared
    monkeypatch.setattr(worker, '_source_sql', lambda *_: 'b'*64)
    found = discovery.prepare_discovery(market, head, guard=lambda: None, context=context)
    from pathlib import Path
    frozen = worker._freeze(head)
    worker.publish_observation_snapshot({'version':domain.VERSION, 'date':day,'market_snapshot_id':'raw',
        'source_fingerprint':'c'*64,'candidates':[], 'source':{'sql_inputs_sha256':'b'*64,
        'engine_source_sha256':core.hash_file(Path(worker.__file__).with_name('core_observation_engine.py')),
        'discovery_id':found['discovery_id'], 'discovery_source_fingerprint':found['source_fingerprint']}},frozen,guard=lambda:None)
    return market, client, day, head

def test_auto_adopts_all_bounded_candidates_without_treating_admission_as_focus(discovered):
    market, client, day, head = discovered
    with core.connect() as c: before_jobs = c.execute('SELECT count(*) FROM job').fetchone()[0]
    result = automatic.synchronize(head, guard=lambda: None)
    assert result['changed'] and result['created_count'] == 9
    with core.connect() as c:
        pool = domain.pool_at(c, day)
        assert domain.pool_at(c, market.days[69]) == []
        assert c.execute('SELECT count(*) FROM job').fetchone()[0] == before_jobs
    assert sum(p['scope'] == 'mainboard_core' for p in pool) == 8
    assert sum(p['scope'] == 'growth_arbitrage' for p in pool) == 1
    assert sum('trend' in p['paths'] for p in pool if p['scope'] == 'mainboard_core') >= 2
    assert sum('emotion' in p['paths'] for p in pool if p['scope'] == 'mainboard_core') >= 3
    assert all(p['management'] == 'automatic' and p['automation']['basis_date'] == day for p in pool)
    assert all(p['observation_priority']=='retained' and p['automation']['assessment']['state']=='insufficient' for p in pool)
    view = client.get('/api/v1/core-observation').json()
    assert view['candidates'] == [] and len(view['observation_summary']) == 9
    assert all(p['quote'] is None and p['analysis']['stage']['code'] == 'unknown' for p in view['observation_summary'])
    automatic.synchronize(head, guard=lambda: None)
    with core.connect() as c: count = c.execute('SELECT count(*) FROM core_observation_event').fetchone()[0]
    assert automatic.synchronize(head, guard=lambda: None)['changed'] is False
    with core.connect() as c: assert c.execute('SELECT count(*) FROM core_observation_event').fetchone()[0] == count

def test_stale_basis_has_today_knowledge_and_does_not_backfill_historical_pool(discovered, monkeypatch):
    market, client, basis, head = discovered
    day = market.days[71]
    monkeypatch.setattr(domain, 'today', lambda: day)
    assert automatic.synchronize(head, guard=lambda: None)['created_count'] == 9
    with core.connect() as c:
        assert domain.pool_at(c, basis) == []
        pool = domain.pool_at(c, day)
    assert all(p['knowledge_date'] == day and p['effective_date'] == day for p in pool)
    summary = client.get('/api/v1/core-observation').json()['observation_summary']
    assert all(p['analysis']['stage']['source_basis_date'] == basis and p['basis_date'] is None for p in summary)

def test_manual_correction_and_archive_are_not_undone_by_same_source(discovered):
    _, client, day, head = discovered
    automatic.synchronize(head, guard=lambda: None)
    with core.connect() as c: first = domain.pool_at(c, day)[0]
    correction = {k: first[k] for k in domain.FIELDS}
    correction.update(lifecycle='archived', expected_revision=first['revision'])
    domain.revise_candidate(first['candidate_id'], correction)
    automatic.synchronize(head, guard=lambda: None)
    with core.connect() as c: after = next(p for p in domain.pool_at(c, day) if p['candidate_id'] == first['candidate_id'])
    assert after['lifecycle'] == 'archived' and after['revision'] == first['revision'] + 1
    assert after['manual_override_date'] == day
    assert client.get('/api/v1/core-observation/pool/'+first['candidate_id']+'/history').json()['total'] == 2

def test_changed_source_blocks_before_ledger_write(discovered, monkeypatch):
    _, _, _, head = discovered
    monkeypatch.setattr(discovery, '_override_sha', lambda *_: '9'*64)
    assert automatic.synchronize(head, guard=lambda: None)['state'] == 'discovery_pending'
    with core.connect() as c: assert c.execute('SELECT count(*) FROM core_observation_candidate').fetchone()[0] == 0


def test_manual_correction_does_not_promote_retained_automatic_candidate(discovered, monkeypatch):
    _, _, day, head = discovered
    automatic.synchronize(head, guard=lambda: None)
    # Candidate admission alone does not grant attention. A manual research
    # correction must keep the separately stored attention decision.
    with core.connect() as c: before = domain.pool_at(c, day)[0]
    assert before['observation_priority'] == 'retained'
    correction = {key: before[key] for key in domain.FIELDS}
    correction.update(lifecycle='divergence', expected_revision=before['revision'])
    domain.revise_candidate(before['candidate_id'], correction)
    with core.connect() as c:
        after = next(p for p in domain.pool_at(c, day) if p['candidate_id'] == before['candidate_id'])
    assert after['observation_priority'] == 'retained'
    assert after['management'] == 'automatic'
    assert after['manual_override_date'] == day
    assert after['lifecycle'] == 'divergence'

def test_stage_failure_needs_two_complete_new_closes_and_retains_failure():
    basis, candidates, market, days = inputs(); item = candidates[0]; failure_date = days[28]
    item['automation'] = {'basis_date': days[29], 'stage': 'negative_feedback',
                          'failure': {'date': failure_date, 'reference': 13.0, 'reference_date': days[27],
                                      'reference_anchor': days[28], 'reference_raw_high': 13.0, 'reason': '前轮失败'}}
    item['management'] = 'automatic'; item['lifecycle'] = 'negative_feedback'
    item['history'][27]['raw_high'] = 13.0
    item['history'][-2].update(open=12.9, high=13.2, low=12.8, close=12.9)
    assert automatic_stage(item, basis, days, market=market)['code'] == 'ebb'
    item['history'][27]['raw_high'] = 13.0
    item['history'][-2].update(open=13.6, high=14, low=13.5, close=13.8)
    stage = automatic_stage(item, basis, days, market=market)
    assert stage['code'] == 'repair' and stage['failure']['repaired_date'] == basis
    assert stage['failure']['date'] == failure_date
    result = build_observation_snapshot(basis, [item], market, days)
    assert result['candidates'][0]['analysis']['stage']['code'] == 'repair'
    assert result['candidates'][0]['analysis']['participation']['state'] == 'conditional_research'
    assert result['candidates'][0]['participation_eligible'] is False
    broken = deepcopy(item); broken['history'] = [r for r in broken['history'] if r['date'] != days[29]]
    assert automatic_stage(broken, basis, days)['code'] == 'unknown'

def test_confirmed_limit_down_is_negative_without_history_and_archive_never_revives():
    basis, candidates, _, days = inputs(); item = candidates[0]
    item['history'] = []; item['history_quality']['comparable'] = False; item['board_status'].update(state='limit_down')
    stage = automatic_stage(item, basis, days)
    assert stage['code'] == 'negative_feedback' and stage['failure']['reference'] is None
    item['lifecycle'] = 'archived'
    assert automatic_stage(item, basis, days)['code'] == 'archived'

def test_future_prices_cannot_change_stage_and_failure_ages_only_on_complete_sessions():
    basis, candidates, market, days = inputs(); item = candidates[0]
    before = automatic_stage(item, basis, days)
    item['history'].append({'date': days[31], 'open': 1000, 'high': 1000, 'low': 1000, 'close': 1000, 'volume': 1})
    assert automatic_stage(item, basis, days) == before
    item['automation'] = {'basis_date': days[29], 'stage': 'ebb',
                          'failure': {'date': days[20], 'reference': 999, 'reference_date': days[19],
                                      'reference_anchor': basis, 'failure_low':999, 'reason': '测试失败'}}
    assert automatic_stage(item, basis, days, market=market)['code'] == 'archived'
    item['history'] = [r for r in item['history'] if r['date'] != days[22]]
    assert automatic_stage(item, basis, days)['code'] != 'archived'


def test_repair_stage_is_stable_after_same_basis_metadata_publication():
    basis, candidates, market, days = inputs(); item = candidates[0]
    item['automation'] = {'basis_date': days[29], 'stage': 'divergence'}
    first = automatic_stage(item, basis, days)
    assert first['code'] == 'repair'
    item['automation'] = {'basis_date': basis, 'stage': first['code'], 'previous': first['previous'], 'failure': first['failure']}
    assert automatic_stage(item, basis, days) == first
    item['automation'] = {'basis_date': days[29], 'stage': 'negative_feedback',
                          'failure': {'date': days[28], 'reference': 13.0, 'reference_date': days[27],
                                      'reference_anchor': days[28], 'reference_raw_high': 13.0, 'reason': '前轮失败'}}
    item['history'][27]['raw_high'] = 13.0
    item['history'][-2].update(open=13.6, high=14, low=13.5, close=13.8)
    first = automatic_stage(item, basis, days)
    assert first['code'] == 'repair'
    item['automation'] = {'basis_date': basis, 'stage': first['code'], 'previous': first['previous'], 'failure': first['failure']}
    assert automatic_stage(item, basis, days) == first


def test_runtime_adopts_rebuilds_and_unchanged_source_appends_no_more_events(discovered, monkeypatch):
    from datetime import datetime
    from pathlib import Path
    from app.services import core_observation_runtime as runtime
    from app.services import core_observation_sampling as sampling
    market, _, day, head = discovered
    monkeypatch.setattr(core, 'get_market', lambda: market)
    monkeypatch.setattr(sampling, '_calendar', lambda *_a,**_k: None)
    calls = []
    def prepare(_market, _head, *, guard, **options):
        frozen = worker._freeze(head)
        values = []
        days = [d for d in market.days if d <= day]
        for member in frozen['pool']:
            bars = [{'date':d, 'open':10, 'high':10.1, 'low':9.9, 'close':10, 'volume':1000,
                     'change_pct':0} for d in days]
            values.append({**member, 'quote':bars[-1], 'history':bars,
                'facts':{'change_pct':0}, 'history_quality':{'comparable':True,'anchor':day,'price_basis':'forward_event_affine'}})
        with core.connect() as c:
            row = c.execute('SELECT source_fingerprint,discovery_id FROM core_observation_discovery ORDER BY created_at_ms DESC LIMIT 1').fetchone()
        source = {'basis_date':day,'sql_inputs_sha256':'b'*64,
                  'engine_source_sha256':core.hash_file(Path(worker.__file__).with_name('core_observation_engine.py')),
                  'discovery_source_fingerprint':row[0], 'discovery_id':row[1]}
        payload = build_observation_snapshot(day, values, {}, days, source=source)
        payload.update(market_snapshot_id='raw', source_fingerprint='a'*64)
        calls.append(len(values))
        return worker.publish_observation_snapshot(payload, frozen, guard=guard)
    monkeypatch.setattr(worker, 'prepare_core_observation', prepare)
    runtime._completed.clear(); runtime._next_checks.clear()
    observed = datetime.fromisoformat(day+'T08:00:00').replace(tzinfo=domain.CHINA)
    first = runtime.idle_maintenance(at=observed, monotonic=0)
    assert first['state'] == 'ready', first
    assert calls[0] == 0 and calls[-1] == 9 and all(n in (0,9) for n in calls)
    with core.connect() as c:
        pool = domain.pool_at(c,day)
        assert all(p['automation']['stage'] == 'trial' for p in pool)
        count = c.execute('SELECT count(*) FROM core_observation_event').fetchone()[0]
    assert runtime.idle_maintenance(at=observed, monotonic=61)['state'] == 'unchanged'
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM core_observation_event').fetchone()[0] == count
    assert calls[0] == 0 and calls[-1] == 9 and all(n in (0,9) for n in calls)


def test_frozen_failure_reference_rebases_only_with_same_original_quote():
    basis, candidates, _, days = inputs(); item = candidates[0]
    item['automation'] = {'basis_date': days[29], 'stage':'ebb', 'failure': {
        'date': days[28], 'reference': 26.0, 'reference_date':days[27],
        'reference_anchor':days[28], 'reference_raw_high':26.0, 'reason':'测试除权前冻结参照'}}
    # Original 26 reference is now 13 in the current verified event-affine anchor.
    item['history'][27]['raw_high'] = 26.0
    item['history'][-2].update(open=13.6, high=14, low=13.5, close=13.8)
    stage = automatic_stage(item, basis, days)
    assert stage['code'] == 'repair' and stage['failure_reference']['price'] == 13.0
    assert stage['failure']['reference'] == 26.0
    item['history'][27]['raw_high'] = 27.0
    assert automatic_stage(item, basis, days)['code'] == 'unknown'
    assert automatic_stage(item, basis, days)['failure_reference']['state'] == 'unknown'


def test_automatic_archival_is_stable_in_same_basis_and_missing_reference_never_archives():
    basis, candidates, _, days = inputs(); item = candidates[0]
    item['management'] = 'automatic'
    item['automation'] = {'basis_date':days[29], 'stage':'ebb', 'failure':{
        'date':days[20], 'reference':999, 'reference_anchor':basis,'reference_date':days[19], 'failure_low':999}}
    stage = automatic_stage(item,basis,days)
    assert stage['code'] == 'archived'
    item['lifecycle'] = 'archived'
    item['automation'] = {'basis_date':basis, 'stage':stage['code'], 'previous':stage['previous'],
                          'failure':stage['failure'], 'failure_reference':stage['failure_reference'], 'reasons':stage['reasons']}
    assert automatic_stage(item,basis,days) == stage
    item['lifecycle'] = 'ebb'
    item['automation']['failure']['reference_anchor'] = days[20]
    item['automation']['failure'].pop('reference_raw_high',None)
    assert automatic_stage(item,basis,days)['code'] == 'unknown'


def test_five_elapsed_sessions_without_continued_breakdown_do_not_archive():
    basis,candidates,_,days=inputs();item=candidates[0]
    item['automation']={'basis_date':days[29],'stage':'ebb','failure':{
        'date':days[20],'reference':999,'reference_anchor':basis,'failure_low':1}}
    assert automatic_stage(item,basis,days)['code']=='ebb'
    item['automation']['failure'].pop('failure_low')
    assert automatic_stage(item,basis,days)['code']=='ebb'


def test_capacity_block_is_reported_and_never_deletes_archives(discovered,monkeypatch):
    _,_,_,head=discovered
    monkeypatch.setattr(domain,'MAX_CANDIDATES',0)
    result=automatic.synchronize(head,guard=lambda:None)
    assert result['state']=='capacity_blocked' and result['skipped_capacity_count']==9
    assert result['capacity_state']=='blocked' and result['reason']
    with core.connect() as c: assert c.execute('SELECT count(*) FROM core_observation_candidate').fetchone()[0]==0


def test_old_engine_projection_never_controls_auto_adoption(discovered):
    from pathlib import Path
    _,_,day,head=discovered
    frozen=worker._freeze(head)
    with core.connect() as c:
        row=c.execute('SELECT discovery_id,source_fingerprint FROM core_observation_discovery').fetchone()
    payload={'version':domain.VERSION,'date':day,'market_snapshot_id':'raw','source_fingerprint':'a'*64,'candidates':[],
        'source':{'sql_inputs_sha256':'b'*64,'engine_source_sha256':'0'*64,'discovery_id':row[0],
                  'discovery_source_fingerprint':row[1]}}
    worker.publish_observation_snapshot(payload,frozen,guard=lambda:None)
    assert automatic.synchronize(head,guard=lambda:None)['state']=='projection_pending'
    with core.connect() as c: assert c.execute('SELECT count(*) FROM core_observation_candidate').fetchone()[0]==0


def test_optional_manual_correction_is_visible_and_keeps_system_assessment():
    basis,candidates,market,days=inputs();item=candidates[0]
    item.update(management='automatic', manual_override_date=basis, lifecycle='divergence')
    result=build_observation_snapshot(basis,[item],market,days)['candidates'][0]
    assert result['analysis']['stage']['code']=='divergence'
    assert result['analysis']['stage']['state']=='manual_override'
    assert result['analysis']['stage']['automatic_assessment']['code']=='focus'
    assert '人工纠正' in result['analysis']['stage']['label']
    assert '人工纠正' in result['analysis']['stage']['reasons'][0]
    assert result['analysis']['stage']['evidence']==[]
    assert result['analysis']['stage']['manual_evidence']==item['evidence']
    item['manual_override_date']=days[29]
    assert build_observation_snapshot(basis,[item],market,days)['candidates'][0]['analysis']['stage']['state']=='observed'


def test_failure_stage_without_frozen_episode_cannot_recover_on_one_rebound():
    basis,candidates,_,days=inputs();item=candidates[0]
    item['automation']={'basis_date':days[29],'stage':'negative_feedback','failure':None}
    assert automatic_stage(item,basis,days)['code']=='unknown'


def test_old_close_background_qualifies_all_candidates_and_assesses_manual_without_rewriting(discovered, monkeypatch):
    from types import SimpleNamespace
    from app.services import intraday_monitor_metadata as metadata, intraday_monitor_close
    from test_core_observation import research
    market, _, basis, head = discovered
    day = market.days[72]
    monkeypatch.setattr(domain, 'today', lambda:day)
    assert automatic.synchronize(head, guard=lambda:None)['created_count'] == 9
    manual = domain.create_candidate(research(day, '600777.SH', reason='用户研究说明保持原文'))
    days = [d for d in market.days if d <= basis]
    rows = [{'date':d, 'open':10, 'high':10.1, 'low':9.9, 'close':10, 'volume':1000,
             'price_basis':'none'} for d in days]
    rows[-1].update(open=11, high=11.2, low=10.8, close=11)
    monkeypatch.setattr(market, 'status', lambda:{'snapshot_id':'raw','data_end':basis}, raising=False)
    monkeypatch.setattr(metadata, '_context', lambda *_a,**_k:(head,days,{'prices_sha256':'d'*64},'b'*64,{},None))
    monkeypatch.setattr(metadata, '_histories', lambda _m,ids,*_a:{s:deepcopy(rows) for s in ids})
    monkeypatch.setattr(metadata, '_member_statistics', lambda _m,_d,ids,*_a:(
        {s:{} for s in ids}, {s:{'instrument_id':s,'name':'已核测试公司','kind':'stock'} for s in ids},
        SimpleNamespace(action_data={s:[] for s in ids}), {}))
    monkeypatch.setattr(metadata, '_thirty_limits', lambda *_a:{})
    monkeypatch.setattr(intraday_monitor_close, 'read_monitor_close', lambda *_a:None)
    # Reuse the actual materialized discovery. The worker may not rescan here.
    with core.connect() as c:
        row = c.execute('SELECT * FROM core_observation_discovery').fetchone()
        retained = {'discovery_id':row['discovery_id'],'source_fingerprint':row['source_fingerprint'],
                    'market':json.loads(row['market_json']),'discovery':json.loads(row['payload_json'])}
    monkeypatch.setattr(discovery, 'prepare_discovery', lambda *_a,**_k:deepcopy(retained))
    worker.prepare_research_background(day, head, market=market, guard=lambda:None)
    with core.connect() as c:
        before = domain.pool_at(c, day)
        background = domain._read_research_background(c, day, day, before, head)
    assert background is not None and len(background['candidates']) == 10
    manual_projection = next(p for p in background['candidates'] if p['instrument_id']=='600777.SH')
    assert manual_projection['attention_assessment']['state']=='focus'
    assert manual_projection['analysis']['stage']['code']=='unknown'
    assert manual_projection['basis_analysis']['stage']['code']=='focus'
    result = automatic.synchronize(head, guard=lambda:None, adopt=False)
    assert result['revised_count']==9
    with core.connect() as c:
        after = domain.pool_at(c, day)
        assert domain.pool_at(c,basis)==[]
    automatic_pool = [p for p in after if p['management']=='automatic']
    assert len(automatic_pool)==9 and all(p['observation_priority']=='focus' for p in automatic_pool)
    assert all(p['automation']['assessment']['basis_date']==basis and p['knowledge_date']==day for p in automatic_pool)
    manual_after = next(p for p in after if p['candidate_id']==manual['candidate_id'])
    assert manual_after['revision']==1 and manual_after['lifecycle']=='trial'
    assert manual_after['reason']=='用户研究说明保持原文' and manual_after['management']=='manual'
