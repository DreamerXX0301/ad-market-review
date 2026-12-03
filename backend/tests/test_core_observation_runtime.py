"""Idle-only local preparation has no scheduler/provider side effects."""
from datetime import datetime
import json

import pytest
from app import core
from app.services import core_observation as domain
from app.services import core_observation_runtime as runtime
from app.services import core_observation_worker as preparation
from app.services import core_observation_sampling as sampling
from test_workspace import ws


@pytest.fixture
def local(ws,monkeypatch):
    market,client=ws;day=market.days[71];basis=market.days[70]
    head={'primary_snapshot_id':'raw','market_snapshot_id':'raw','business_date':basis}
    receipt={'date':day,'state':'ready','source_id':'fuyao','source_sha256':'a'*64,'days':market.days}
    monkeypatch.setattr(domain,'today',lambda:day)
    monkeypatch.setattr(preparation,'_head',lambda _:dict(head))
    monkeypatch.setattr(preparation,'_source_sql',lambda *_:'b'*64)
    monkeypatch.setattr(sampling,'_calendar',lambda *_a,**_k:dict(receipt))
    monkeypatch.setattr(core,'get_market',lambda:market)
    runtime._next_checks.clear();runtime._completed.clear()
    calls=[]
    def daily(_market,_head,*,guard,**options):
        guard();calls.append(('daily',options));return {'snapshot_id':'test-daily'}
    def session(target,_head,calendar,*,market,guard,**options):
        guard();assert target==day;calls.append(('session',options));return {'snapshot_id':'test-session'}
    monkeypatch.setattr(preparation,'prepare_core_observation',daily)
    monkeypatch.setattr(preparation,'prepare_core_session_plan',session)
    monkeypatch.setattr(preparation,'prepare_research_background',lambda *_a, **_k:{'state':'fixture_background'})
    return market,day,basis,head,receipt,calls


def at(local,clock):
    return datetime.fromisoformat(local[1]+'T'+clock).replace(tzinfo=domain.CHINA)


def test_idle_throttles_and_same_generation_empty_pool_does_not_repeat_scan(local):
    first=runtime.idle_maintenance(at=at(local,'08:00'),monotonic=0)
    assert first['state']=='ready' and len(local[-1])==2
    assert runtime.idle_maintenance(at=at(local,'08:00'),monotonic=1)['state']=='throttled'
    assert runtime.idle_maintenance(at=at(local,'08:01'),monotonic=61)['state']=='unchanged'
    assert len(local[-1])==2
    assert local[-1][0][1]['allow_discovery_scan'] is True
    assert local[-1][0][1]['bounded_session'] is False
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM job').fetchone()[0]==1  # Fixture only, no new task.


def test_protected_window_uses_only_cached_discovery_and_bounded_pool(local):
    result=runtime.idle_maintenance(at=at(local,'09:25'),monotonic=0)
    assert result['protected_window'] is True
    assert len(local[-1])==2
    for _,options in local[-1]:
        assert options['allow_discovery_scan'] is False and options['bounded_session'] is True
    closed=runtime.idle_maintenance(at=at(local,'15:04'),monotonic=61)
    assert closed['session']['state']=='session_elapsed'
    runtime.idle_maintenance(at=at(local,'15:05'),monotonic=122)
    assert local[-1][-1][1]['allow_discovery_scan'] is True


@pytest.mark.parametrize('status',['queued','running'])
def test_busy_returns_before_market_or_source_preparation(local,monkeypatch,status):
    with core.connect() as c:c.execute('UPDATE job SET status=? WHERE job_id=\'fixture-job\'',(status,))
    monkeypatch.setattr(core,'get_market',lambda:pytest.fail('busy must not open market'))
    assert runtime.idle_maintenance(at=at(local,'10:00'),monotonic=0)['state']=='worker_busy'
    assert local[-1]==[]


def test_business_lock_blocks_and_new_task_interrupts_long_step(local,monkeypatch):
    from app.services.sync_progress import LOCK_SETTING
    with core.connect() as c:c.execute('INSERT INTO platform_setting VALUES(?,?,?)',(LOCK_SETTING,'{}',core.now_ms()))
    assert runtime.idle_maintenance(at=at(local,'10:00'),monotonic=0)['state']=='workbench_locked'
    with core.connect() as c:c.execute('DELETE FROM platform_setting WHERE key=?',(LOCK_SETTING,))
    def interrupted(_market,_head,*,guard,**options):
        with core.connect() as c:c.execute("UPDATE job SET status='queued' WHERE job_id='fixture-job'")
        guard()
    monkeypatch.setattr(preparation,'prepare_core_observation',interrupted)
    assert runtime.idle_maintenance(at=at(local,'10:01'),monotonic=61)['state']=='pending'
    assert local[-1]==[]


def test_pool_and_source_revision_change_trigger_new_small_plan(local):
    runtime.idle_maintenance(at=at(local,'10:00'),monotonic=0)
    request={'instrument_id':'003001.SZ','name':'测试候选','observed_date':local[1],
        'direction':'设备','batch':'新观察','paths':['trend'],'lifecycle':'trial','reason':'当前研究结构',
        'evidence':[{'date':local[1],'title':'观察','detail':'仅测试'}],'falsification':['结构失效需复核']}
    domain.create_candidate(request)
    runtime.idle_maintenance(at=at(local,'10:01'),monotonic=61)
    assert len(local[-1])==4
    local[3]['market_snapshot_id']='another-generation'
    runtime.idle_maintenance(at=at(local,'10:02'),monotonic=122)
    assert len(local[-1])==6


def test_missing_calendar_is_unknown_not_guessed_or_requested(local,monkeypatch):
    monkeypatch.setattr(sampling,'_calendar',lambda *_a,**_k:None)
    result=runtime.idle_maintenance(at=at(local,'10:00'),monotonic=0)
    assert result['session']['state']=='calendar_unknown' and len(local[-1])==1


def test_crossing_protected_boundary_stops_full_preheat(local,monkeypatch):
    moments=[at(local,'09:24')]
    monkeypatch.setattr(runtime,'now_china',lambda:moments[0])
    def crosses(_market,_head,*,guard,**options):
        assert options['allow_discovery_scan'] is True
        moments[0]=at(local,'09:25');guard()
    monkeypatch.setattr(preparation,'prepare_core_observation',crosses)
    assert runtime.idle_maintenance(monotonic=0)['state']=='pending'
    assert local[-1]==[]


from test_core_observation import env, research, _local_sources


def test_runtime_protected_today_pool_real_worker_engine_and_api(env,monkeypatch):
    from app.services import intraday_monitor_metadata as metadata
    market,client,basis,head=env;day=market.days[71]
    monkeypatch.setattr(domain,'today',lambda:day)
    client.post('/api/v1/core-observation/pool',json=research(day,'003002.SZ'))
    _local_sources(env,monkeypatch,with_actions=True)
    monkeypatch.setattr(metadata,'_member_statistics',lambda *_a,**_k:pytest.fail('runtime protected may not warm full metrics'))
    monkeypatch.setattr(metadata,'_master',lambda *_:{'003002.SZ':{'instrument_id':'003002.SZ','name':'新核心研究','kind':'stock'}})
    monkeypatch.setattr(market,'actions_for_instruments',lambda ids:{s:[] for s in ids},raising=False)
    receipt={'date':day,'state':'ready','source_id':'fuyao','source_sha256':'a'*64,'days':market.days}
    monkeypatch.setattr(sampling,'_calendar',lambda *_a,**_k:receipt)
    runtime._next_checks.clear();runtime._completed.clear()
    observed=datetime.fromisoformat(day+'T10:00:00').replace(tzinfo=domain.CHINA)
    result=runtime.idle_maintenance(at=observed,monotonic=0)
    assert result['state']=='ready' and result['network_requests']==0
    view=client.get('/api/v1/core-observation',params={'date':day}).json()
    assert view['kind']=='session_plan' and view['close_result'] is None
    candidate=view['candidates'][0]
    assert candidate['quote']['date']==basis and candidate['plan']['target_date']==day
    assert candidate['facts']['return_ytd_pct'] is None and view['source']['preparation_mode']=='bounded_session'
    assert view['preparation']['protected_window'] is True
    assert view['source']['evaluation_version']==preparation.EVALUATION_VERSION
    with core.connect() as c:assert c.execute('SELECT count(*) FROM job').fetchone()[0]==1


def test_enabled_pilot_reserves_capture_window_before_idle_preparation(local,monkeypatch):
    monkeypatch.setattr(sampling,'_config',lambda _:{'enabled':True,'instrument_ids':['003001.SZ'],
        'mode':'validation_only','revision':1,'interval_seconds':60})
    assert runtime.idle_maintenance(at=at(local,'10:00:00'),monotonic=0)['state']=='sampling_window_reserved'
    assert local[-1]==[]
    assert runtime.idle_maintenance(at=at(local,'10:00:20'),monotonic=20)['state']=='ready'
    assert len(local[-1])==2


def test_change_after_final_guard_is_not_marked_as_completed(local,monkeypatch):
    actual=runtime._state;calls=[0]
    def changes(c,day):
        calls[0]+=1
        if calls[0]==7:
            domain.create_candidate({'instrument_id':'003099.SZ','name':'新录入测试','observed_date':day,
                'direction':'研究','batch':'新增','paths':['trend'],'lifecycle':'trial','reason':'测试并发维护',
                'evidence':[{'date':day,'title':'当前资料','detail':'不让最终检查吞掉新修订'}],
                'falsification':['结构需独立复核']})
        return actual(c,day)
    monkeypatch.setattr(runtime,'_state',changes)
    result=runtime.idle_maintenance(at=at(local,'10:00'),monotonic=0)
    assert result['state']=='pending' and not runtime._completed
    assert runtime.idle_maintenance(at=at(local,'10:01'),monotonic=61)['state']=='ready'


def test_existing_projection_invalidates_changed_source_text_semantics(env,monkeypatch):
    market,client,day,head=env
    _local_sources(env,monkeypatch,with_actions=True)
    preparation.prepare_core_observation(market,head,guard=lambda:None)
    view=client.get('/api/v1/core-observation',params={'date':day}).json()
    source=view['source']
    state={'head':head,'guard_input':{'pool_basis':view['snapshot']['pool_sha256'],
        'source_sql':source['sql_inputs_sha256'],'classification_sql':source['classification']['catalog_sha256']},'cache':{
        'code_sha256':{'core_observation_engine.py':source['engine_source_sha256'],
            'core_observation_policy.py':source['attention_policy_sha256'],
            'core_observation_topics.py':source['classification']['algorithm_sha256'],
            'core_observation_auction.py':source['auction_summary_sha256']},
        'suspensions_sha256':source.get('suspensions_sha256'),
        'discovery_fingerprint':source.get('discovery_source_fingerprint')}}
    assert runtime._existing(state,day) is True
    with monkeypatch.context() as change:
        change.setattr(preparation,'EVALUATION_VERSION','core-candidate-evaluation-v2')
        assert runtime._existing(state,day) is False
    monkeypatch.setattr(preparation,'BOARD_SOURCE_TEXT_VERSION','future-display-version')
    assert runtime._existing(state,day) is False
