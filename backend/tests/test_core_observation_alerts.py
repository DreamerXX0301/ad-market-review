"""Core reminders run over isolated SQL and synthetic quotes only."""
import json
import sqlite3
from datetime import datetime

import pytest
from app import core
from app.adapters.providers import ProviderClient
from app.routers.core_observation import router
from app.services import core_observation as domain
from app.services import core_observation_alerts as alerts
from app.services import core_observation_sampling as sampling
from app.services import task_service as tasks
from test_core_observation_sampling import pilot, research, settings, calendar, enqueue
from test_intraday_monitor import monitored, set_clock, SYMBOL
from test_workspace import ws

BASE='/api/v1/core-observation/alerts'


@pytest.fixture
def alert_env(pilot,monkeypatch):
    env=pilot;env.client.app.include_router(router)
    # Explicit synthetic worker assessment, separate from a manual pool label.
    env.assessed_focus=set()
    original=domain.attention_candidates
    def assessment(c,day,*,pool=None):
        values=original(c,day,pool=pool)
        for item in values:
            if item['instrument_id'] in env.assessed_focus:
                item['system_observation_priority']='focus'
                item['attention_assessment']={**item.get('attention_assessment',{}),'state':'focus',
                    'basis_date':env.head['business_date']}
        return values
    monkeypatch.setattr(domain,'attention_candidates',assessment)
    with core.connect() as c:c.execute("update provider_connection set credential_ref='encrypted:synthetic-fixture' where connection_id='fuyao'")
    monkeypatch.setattr(alerts,'now_china',lambda:env.clock[0])
    monkeypatch.setattr(alerts,'now_ms',lambda:int(env.clock[0].timestamp()*1000))
    return env


def tick(env,clock=None):
    if clock:set_clock(env,clock)
    return alerts.worker_tick(at=env.clock[0])


def read(env):return env.client.get(BASE).json()


def revise(env,lifecycle):
    with core.connect() as c:current=domain.pool_at(c,env.day)[0]
    value={k:current[k] for k in domain.FIELDS}
    value.update(lifecycle=lifecycle,expected_revision=current['revision'])
    return domain.revise_candidate(current['candidate_id'],value)


def capture(env,slot,price=20):
    env.source.price=price
    assert enqueue(env,slot+':05')
    job=tasks.claim_next('synthetic-core-alert-worker');assert job
    sampling.execute_capture(job)
    tick(env)


def start_enabled(env):
    set_clock(env,'09:29:05');calendar(env)
    tick(env)
    sampling.save_settings(settings())
    tick(env)


def test_http_reads_do_not_create_stream_fetch_data_or_acknowledge(alert_env,monkeypatch):
    env=alert_env
    monkeypatch.setattr(core,'get_market',lambda:pytest.fail('alert HTTP must not open market'))
    monkeypatch.setattr(ProviderClient,'request',lambda *_a,**_k:pytest.fail('alert HTTP must not fetch'))
    with core.connect() as c:before=c.total_changes
    result=read(env)
    assert result['stream_id'] is None and result['items']==[] and result['latest_sequence']==0
    assert result['health']['state']=='disabled'
    summary=env.client.get(BASE+'/summary').json()
    assert summary['items']==[] and summary['unread_count']==0
    assert env.client.get(BASE,params={'date':'2026-02-30'}).status_code==422
    with core.connect() as c:
        assert c.execute('select count(*) from core_observation_alert_state').fetchone()[0]==0
        assert c.execute('select count(*) from core_observation_alert_read').fetchone()[0]==0
    assert env.source.calls==[]


def test_first_baseline_never_reannounces_existing_members_or_restarts(alert_env):
    env=alert_env
    assert tick(env)['state']=='baselined'
    first=env.client.get(BASE+'/summary').json()
    assert first['total']==0 and first['stream_id']
    assert tick(env)['events_created']==0
    assert env.client.get(BASE+'/summary').json()['stream_id']==first['stream_id']
    assert read(env)['items']==[]


def test_membership_change_once_per_revision_preserves_archive_and_failure(alert_env):
    env=alert_env;tick(env)
    domain.create_candidate(research(env.day,'002001.SZ'))
    assert tick(env)['events_created']==0  # research creation is not focus qualification
    env.assessed_focus.add('002001.SZ')
    assert tick(env)['events_created']==1
    assert read(env)['items'][0]['type']=='core_joined'
    assert tick(env)['events_created']==0
    revise(env,'negative_feedback')
    tick(env)
    kinds=[e['type'] for e in read(env)['items']]
    assert kinds==['core_downgraded','core_joined']
    revise(env,'archived');tick(env)
    assert [e['type'] for e in read(env)['items']]==['core_exited','core_downgraded','core_joined']
    assert read(env)['unread_count']==3
    with core.connect() as c:
        assert c.execute('select count(*) from core_observation_candidate').fetchone()[0]==2
        assert c.execute('select count(*) from core_observation_event').fetchone()[0]==4


def test_explicit_ack_is_idempotent_and_does_not_change_immutable_event(alert_env):
    env=alert_env;tick(env);domain.create_candidate(research(env.day,'002001.SZ'));env.assessed_focus.add('002001.SZ');tick(env)
    event=read(env)['items'][0]
    assert event['unread'] and event['sequence']>0
    with core.connect() as c:
        before=tuple(c.execute('select * from core_observation_alert_event').fetchone())
    assert env.client.get(BASE+'/summary').json()['unread_count']==1
    response=env.client.post(BASE+'/read',json={'event_ids':[event['event_id'],event['event_id'],'missing']}).json()
    assert response=={'updated':1,'already_read':0,'missing':1}
    assert env.client.post(BASE+'/read',json={'event_ids':[event['event_id']]}).json()['already_read']==1
    assert read(env)['unread_count']==0 and not read(env)['items'][0]['unread']
    with core.connect() as c:
        assert tuple(c.execute('select * from core_observation_alert_event').fetchone())==before
        with pytest.raises(sqlite3.IntegrityError):c.execute('update core_observation_alert_event set detail=?',('changed',))
        with pytest.raises(sqlite3.IntegrityError):c.execute('delete from core_observation_alert_event')
    assert env.client.post(BASE+'/read',json={'event_ids':[]}).status_code==422
    assert env.client.post(BASE+'/read',json={'event_ids':[123]}).status_code==422
    assert env.client.post(BASE+'/read',json={'event_ids':[event['event_id']],'all':True}).status_code==422


def test_history_is_not_returned_as_today_and_restore_state_reset_baselines(alert_env):
    env=alert_env;tick(env);first_stream=read(env)['stream_id']
    domain.create_candidate(research(env.day,'002001.SZ'));env.assessed_focus.add('002001.SZ');tick(env)
    event=read(env)['items'][0]
    env.client.post(BASE+'/read',json={'event_ids':[event['event_id']]})
    with core.connect() as c:c.execute('delete from core_observation_alert_state')
    assert env.client.get(BASE+'/summary').json()['items']==[]
    tick(env)
    assert read(env)['stream_id']!=first_stream and read(env)['total']==1 and read(env)['unread_count']==0
    original=env.day
    env.day=env.market.days[72];set_clock(env,'09:30:05');tick(env)
    assert read(env)['date']==env.day and read(env)['items']==[]
    history=env.client.get(BASE,params={'date':original}).json()
    assert len(history['items'])==1 and history['items'][0]['trade_date']==original


def test_real_off_to_on_configuration_produces_one_factual_activation_notice(alert_env):
    env=alert_env;tick(env)
    sampling.save_settings(settings());tick(env)
    event=read(env)['items'][0]
    assert event['type']=='watch_enabled' and event['instrument_id'] is None
    assert '仅在已核交易日' in event['detail'] and event['evidence']['member_count']==1
    assert tick(env)['events_created']==0
    sampling.save_settings(settings(enabled=False,revision=1));tick(env)
    assert [e['type'] for e in read(env)['items']]==['watch_disabled','watch_enabled']


def test_current_sample_pairs_write_price_clues_once_with_batch_only_evidence(alert_env):
    env=alert_env;start_enabled(env)
    capture(env,'09:30',13)
    capture(env,'09:31',15.5)
    capture(env,'09:32',15.6)
    events=[e for e in read(env)['items'] if e['type'].startswith('price_')]
    assert [e['type'] for e in events]==['price_reclaim_clue']
    assert events[0]['evidence_strength']=='batch_time_only'
    assert events[0]['evidence']['quote_time_ms'] is None
    assert '待核验' in events[0]['title'] or '未知' in events[0]['detail']
    assert tick(env)['events_created']==0
    capture(env,'09:33',15.7)
    assert len([e for e in read(env)['items'] if e['type']=='price_reclaim_clue'])==1
    assert sampling.acceptance()['minute_signals_verified'] is False


def test_startup_cursor_does_not_discard_an_in_flight_first_batch(alert_env):
    env=alert_env;calendar(env);sampling.save_settings(settings())
    identifier=enqueue(env);assert identifier
    assert tick(env)['state']=='baselined'
    with core.connect() as c:assert json.loads(c.execute("select value_json from core_observation_alert_state where key='samples'").fetchone()[0])['scheduled_at_ms']==0
    sampling.execute_capture(tasks.claim_next('synthetic-core-alert-worker'));tick(env)
    with core.connect() as c:assert c.execute("select 1 from core_observation_alert_state where key like 'price:%'").fetchone()


def test_delayed_valid_batches_advance_cursor_without_replaying_old_prices(alert_env):
    env=alert_env;start_enabled(env)
    capture(env,'09:30',13)
    # Save two valid responses but let a long task delay reminder consumption.
    for slot,price in [('09:31',15.5),('09:32',15.6)]:
        env.source.price=price;assert enqueue(env,slot+':05');sampling.execute_capture(tasks.claim_next('synthetic-core-alert-worker'))
    tick(env,'10:00:05')
    assert not [e for e in read(env)['items'] if e['type'].startswith('price_')]
    with core.connect() as c:
        cursor=json.loads(c.execute("select value_json from core_observation_alert_state where key='samples'").fetchone()[0])
        assert cursor['scheduled_at_ms']==int(datetime.fromisoformat(env.day+'T09:32:00+08:00').timestamp()*1000)


def test_data_gap_and_recovery_are_episode_deduped_and_never_call_a_provider(alert_env):
    env=alert_env;start_enabled(env)
    tick(env,'09:30:05');tick(env,'09:33:25')
    assert [e['type'] for e in read(env)['items']]==['data_gap','watch_enabled']
    tick(env,'09:34:25')
    assert len([e for e in read(env)['items'] if e['type']=='data_gap'])==1
    capture(env,'09:35');capture(env,'09:36');tick(env,'09:36:25')
    assert [e['type'] for e in read(env)['items']][:2]==['data_recovered','data_gap']
    assert len(env.source.calls)==2


def test_health_reports_worker_loss_without_writing_a_fake_event_or_warning_at_lunch(alert_env):
    env=alert_env;start_enabled(env);set_clock(env,'09:30:05')
    with core.connect() as c:c.execute("delete from platform_setting where key='worker_heartbeat'")
    health=env.client.get(BASE+'/summary').json()['health']
    assert health['attention'] and health['state']=='worker_offline'
    assert [e['type'] for e in read(env)['items']]==['watch_enabled']
    set_clock(env,'12:00:05')
    with core.connect() as c:c.execute("delete from platform_setting where key='worker_heartbeat'")
    health=env.client.get(BASE+'/summary').json()['health']
    assert health['state']=='standby' and not health['attention'] and not health['worker_alive']
    assert [e['type'] for e in read(env)['items']]==['watch_enabled']


def test_lunch_break_is_not_two_continuous_missing_slots(alert_env):
    env=alert_env;start_enabled(env)
    tick(env,'11:28:05')
    tick(env,'13:00:25')
    assert not [e for e in read(env)['items'] if e['type']=='data_gap']
    health=env.client.get(BASE+'/summary').json()['health']
    assert not health['attention']
    tick(env,'13:01:25')
    assert [e['type'] for e in read(env)['items']][0]=='data_gap'


def test_same_count_research_revision_invalidates_prior_batch_context_and_health(alert_env):
    env=alert_env;start_enabled(env)
    capture(env,'09:30',13);capture(env,'09:31',15.5)
    with core.connect() as c:
        batch=c.execute('''select b.*,j.parameters_json,j.parameters_hash from core_observation_sample_batch b
            join job j using(job_id) where slot_key='09:31' ''').fetchone()
        config=sampling._config(c);pool=domain.pool_at(c,env.day)
        assert alerts._batch_context(c,batch,config,env.day,pool)
    revise(env,'divergence')  # Same stock count and config revision, different research freeze.
    health=env.client.get(BASE+'/summary').json()['health']
    assert health['state']=='waiting_context' and not health['attention']
    with core.connect() as c:
        assert not alerts._batch_context(c,batch,config,env.day,domain.pool_at(c,env.day))
    tick(env,'09:31:25')
    assert env.client.get(BASE+'/summary').json()['health']['state']=='waiting_sample'
    tick(env,'09:34:25')
    assert env.client.get(BASE+'/summary').json()['health']['state']=='data_gap'


def test_source_revocation_rejects_new_price_clues_and_exposes_status(alert_env):
    env=alert_env;start_enabled(env)
    capture(env,'09:30',13);capture(env,'09:31',15.5)
    env.source.price=15.6;assert enqueue(env,'09:32:05');sampling.execute_capture(tasks.claim_next('synthetic-core-alert-worker'))
    with core.connect() as c:c.execute("update provider_connection set enabled=0 where connection_id='fuyao'")
    tick(env)
    assert not [e for e in read(env)['items'] if e['type'].startswith('price_')]
    health=env.client.get(BASE+'/summary').json()['health']
    assert health['state']=='waiting_source' and not health['attention']


def test_new_day_discards_only_replaceable_price_state_and_keeps_event_history(alert_env):
    env=alert_env;start_enabled(env);capture(env,'09:30',13)
    with core.connect() as c:
        assert c.execute("select count(*) from core_observation_alert_state where key like 'price:%'").fetchone()[0]==1
        before=c.execute('select count(*) from core_observation_alert_event').fetchone()[0]
    old=env.day;env.day=env.market.days[72];tick(env,'09:30:05')
    with core.connect() as c:
        assert c.execute("select count(*) from core_observation_alert_state where key like 'price:%'").fetchone()[0]==0
        assert c.execute('select count(*) from core_observation_alert_event').fetchone()[0]==before
    assert env.client.get(BASE,params={'date':old}).json()['total']==before


def test_source_rotation_cannot_bridge_two_price_readings_across_capture_contexts(alert_env):
    env=alert_env;start_enabled(env)
    capture(env,'09:30',13);capture(env,'09:31',15.5)
    with core.connect() as c:
        old=json.loads(c.execute("select value_json from core_observation_alert_state where key like 'price:%'").fetchone()[0])
        sampling.monitor._save(c,'source-credential-revision:fuyao','rotated-synthetic-fixture')
    capture(env,'09:32',15.6)
    assert not [e for e in read(env)['items'] if e['type'].startswith('price_')]
    with core.connect() as c:
        current=json.loads(c.execute("select value_json from core_observation_alert_state where key like 'price:%'").fetchone()[0])
        assert current['capture_context']!=old['capture_context']
        assert current['above_run']<=1
    capture(env,'09:33',14);capture(env,'09:34',15.7);capture(env,'09:35',15.8)
    clues=[e for e in read(env)['items'] if e['type']=='price_reclaim_clue']
    assert len(clues)==1 and clues[0]['evidence']['capture_context']==current['capture_context']
