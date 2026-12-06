"""Core reminders run over isolated SQL and synthetic quotes only."""
import sqlite3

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
    monkeypatch.setattr(domain,'now_ms',lambda:int(env.clock[0].timestamp()*1000))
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


def freeze_plan(env, *, actions=None, legacy_holding=False):
    stamp = int(env.clock[0].timestamp() * 1000)
    basis = env.head['business_date']
    previous = env.market.bars(SYMBOL, env.market.entry)[-1]['close']
    key, defense = previous + 1, previous - 1
    with core.connect() as c:
        candidate = domain.pool_at(c, env.day)[0]
        quote = {'date': basis, 'open': previous, 'close': previous, 'high': key, 'low': defense, 'volume': 1000}
        action_check = {'basis_date': basis, 'trade_date': env.day, 'coverage_known': True, 'action_dates': actions or []}
        frozen = {**candidate, 'quote': quote, 'intraday_5m_action_check': action_check,
                  'primary_judgment': {'basis_date': basis, 'label': '等待修复'},
                  'analysis': {'basis_date': basis, 'falsification': [
                      {'scope': '修复', 'price': key, 'reference_date': basis},
                      {'scope': '结构', 'price': defense, 'reference_date': basis}]}}
        if legacy_holding:
            del frozen['intraday_5m_action_check'], frozen['primary_judgment']
            frozen['history'] = [quote]
            frozen['history_quality'] = {'comparable': True, 'anchor': basis, 'price_basis': 'forward_event_affine'}
            frozen['analysis'].update(stage={'state': 'observed', 'code': 'repair', 'basis_date': basis},
                falsification=[{'scope': '修复', 'price': defense, 'reference_date': basis}])
        projection = {'version': domain.VERSION, 'date': env.day, 'basis_date': basis, 'candidates': [frozen]}
        c.execute('''INSERT INTO core_observation_session_plan(snapshot_id,session_date,version,market_snapshot_id,
                  primary_snapshot_id,pool_sha256,input_sha256,source_fingerprint,file_json,projection_json,
                  published_at_ms,basis_date,created_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)''',
                  ('synthetic-plan', env.day, domain.VERSION, env.head['market_snapshot_id'],
                   env.head['primary_snapshot_id'], 'a'*64, 'b'*64, 'c'*64,
                   '{}', core.dumps(projection), stamp, basis, stamp))
    return key, defense


def freeze_close(env):
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as c:
        candidates = domain.attention_candidates(c, env.day)
        c.execute('INSERT INTO core_observation_snapshot VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                  ('synthetic-close-'+env.day, env.day, domain.VERSION, env.head['market_snapshot_id'],
                   env.head['primary_snapshot_id'], 'a'*64, 'b'*64, 'c'*64, '{}',
                   core.dumps({'candidates': candidates}), stamp))


def board(env):
    return env.client.get('/api/v1/core-observation').json()['intraday_5m']['items'][0]


def test_two_closed_windows_emit_one_watch_with_honest_proof_and_no_defense_event(alert_env):
    env = alert_env
    start_enabled(env)
    key, defense = freeze_plan(env)
    capture(env, '09:30', key + .1)
    assert board(env)['state'] == 'unverified'
    capture(env, '09:34', key + .2)
    assert board(env)['state'] == 'waiting' and board(env)['window_end'] == '09:35'
    assert read(env)['items'] == []
    capture(env, '09:36', key + .3)
    assert board(env)['close_5m'] == key + .2 and read(env)['items'] == []
    capture(env, '09:39', key + .4)
    assert board(env)['state'] == 'triggered'
    [event] = read(env)['items']
    assert event['type'] == 'core_5m_trigger' and event['severity'] == 'watch'
    assert event['evidence_strength'] == 'batch_time_only'
    evidence = event['evidence']
    assert evidence['basis_date'] == env.head['business_date']
    assert evidence['reference']['price'] == key and evidence['reference']['source'] == '修复'
    assert [w['window_end'] for w in evidence['windows']] == ['09:35', '09:40']
    for window in evidence['windows']:
        used = window['sample']
        assert used['sample_id'] and used['batch_id'] and used['source_time_ms'] and used['received_at_ms']
        assert used['quote_time_ms'] is None and used['clock_quality'] == 'batch_time_only'
    # Reprocessing the same closed pair remains idempotent at the ledger.
    with core.connect() as c:
        c.execute("DELETE FROM core_observation_alert_state WHERE key='evaluation-5m'")
    assert tick(env)['events_created'] == 0
    capture(env, '09:44', defense - .05)
    assert board(env)['state'] == 'invalidated_today'
    capture(env, '09:49', key + .1)
    capture(env, '09:54', key + .1)
    assert [item['event_id'] for item in read(env)['items']] == [event['event_id']]
    assert env.client.get(BASE+'/summary').json()['unread_count'] == 1


def test_defense_only_does_not_create_an_alert(alert_env):
    env = alert_env
    start_enabled(env)
    _, defense = freeze_plan(env)
    capture(env, '09:34', defense - .1)
    assert board(env)['state'] == 'invalidated_today'
    assert read(env)['items'] == []
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM core_observation_alert_event').fetchone()[0] == 0


def test_known_ex_date_blocks_both_read_and_worker(alert_env):
    env = alert_env
    start_enabled(env)
    key, _ = freeze_plan(env, actions=[env.day])
    capture(env, '09:34', key + .2)
    capture(env, '09:39', key + .2)
    assert board(env)['reason'] == '除权或公司行动待核验'
    assert read(env)['items'] == []


def test_post_close_and_historical_replay_follow_the_sampled_roster(alert_env, monkeypatch):
    env = alert_env
    start_enabled(env)
    key, _ = freeze_plan(env, legacy_holding=True)
    capture(env, '09:34', key + .2)
    capture(env, '09:39', key + .3)
    live = board(env)
    assert live['name'] == research(env.day)['name']
    assert live['primary_judgment'] == '修复保持'
    assert live['mode'] == 'holding' and live['state'] == 'triggered'
    assert live['action_verification'] == 'previous_close_agreement'
    assert read(env)['items'][0]['evidence']['action_verification'] == 'previous_close_agreement'

    set_clock(env, '18:00:00')
    before_daily_publish = env.client.get('/api/v1/core-observation').json()
    assert before_daily_publish['kind'] == 'session_plan'
    assert before_daily_publish['intraday_5m']['replay'] is True
    assert before_daily_publish['intraday_5m']['items'] == [live]

    env.head.update(business_date=env.day, market_snapshot_id='closing-market', primary_snapshot_id='closing-primary')
    # Retire the sampled member and disable the live roster after sampling.
    revise(env, 'archived')
    sampling.save_settings(settings(enabled=False, revision=sampling.read_status(env.day)['settings']['revision']))
    freeze_close(env)
    # A plan published after the samples cannot become their daily reference.
    with core.connect() as c:
        c.execute('''INSERT INTO core_observation_session_plan(snapshot_id,session_date,version,market_snapshot_id,
            primary_snapshot_id,pool_sha256,input_sha256,source_fingerprint,file_json,projection_json,
            published_at_ms,basis_date,created_at_ms) SELECT 'later-plan',session_date,version,
            market_snapshot_id,primary_snapshot_id,pool_sha256,?,source_fingerprint,file_json,?,
            ?,basis_date,? FROM core_observation_session_plan WHERE snapshot_id='synthetic-plan' ''',
            ('d'*64, core.dumps({'candidates': []}), domain.now_ms(), domain.now_ms()))
    post_close = env.client.get('/api/v1/core-observation').json()
    assert post_close['kind'] == 'daily_close'
    recap = post_close['intraday_5m']
    assert recap['replay'] and recap['session_plan_id'] == 'synthetic-plan'
    assert recap['latest_window_end'] == '09:40'
    assert recap['items'] == [live]

    monkeypatch.setattr(domain, 'today', lambda: '2026-11-23')
    env.clock[0] = env.clock[0].replace(day=23)
    historical = env.client.get('/api/v1/core-observation', params={'date': env.day}).json()
    assert historical['intraday_5m'] == recap


def test_source_rotation_and_revocation_cannot_bridge_confirmations(alert_env):
    env = alert_env
    start_enabled(env)
    key, _ = freeze_plan(env)
    capture(env, '09:34', key + .2)
    with core.connect() as c:
        sampling.monitor._save(c, 'source-credential-revision:fuyao', 'rotated-synthetic-fixture')
    capture(env, '09:39', key + .2)
    assert board(env)['state'] == 'waiting'
    with core.connect() as c:
        c.execute("UPDATE provider_connection SET enabled=0 WHERE connection_id='fuyao'")
    tick(env, '09:45:05')
    assert board(env)['reason'] == '采样来源待就绪'
    assert env.client.get(BASE+'/summary').json()['health']['state'] == 'waiting_source'
    assert read(env)['items'] == []


def test_watch_toggle_gap_and_recovery_are_status_only(alert_env):
    env = alert_env
    start_enabled(env)
    tick(env, '09:33:25')
    assert env.client.get(BASE+'/summary').json()['health']['state'] == 'data_gap'
    capture(env, '09:35')
    capture(env, '09:36')
    tick(env, '09:36:25')
    assert env.client.get(BASE+'/summary').json()['health']['state'] == 'waiting_sample'
    sampling.save_settings(settings(enabled=False, revision=1))
    tick(env)
    assert env.client.get(BASE+'/summary').json()['health']['state'] == 'disabled'
    assert read(env)['items'] == [] and len(env.source.calls) == 2


def test_worker_loss_and_lunch_are_status_without_events(alert_env):
    env = alert_env
    start_enabled(env)
    set_clock(env, '09:30:05')
    with core.connect() as c:
        c.execute("DELETE FROM platform_setting WHERE key='worker_heartbeat'")
    assert env.client.get(BASE+'/summary').json()['health']['state'] == 'worker_offline'
    tick(env, '12:00:05')
    assert env.client.get(BASE+'/summary').json()['health']['state'] == 'standby'
    tick(env, '13:00:25')
    assert not env.client.get(BASE+'/summary').json()['health']['attention']
    assert read(env)['items'] == []


def test_membership_changes_wait_for_daily_close_and_stay_out_of_summary(alert_env):
    env = alert_env
    tick(env)
    env.assessed_focus.add(SYMBOL)
    assert tick(env)['events_created'] == 0
    set_clock(env, '17:00:00')
    freeze_close(env)
    assert tick(env)['events_created'] == 1
    assert tick(env)['events_created'] == 0
    assert [event['type'] for event in read(env)['items']] == ['core_joined']
    assert env.client.get(BASE+'/summary').json()['unread_count'] == 0
    day = env.day
    env.day = env.market.days[72]
    set_clock(env, '10:00:00')
    revise(env, 'negative_feedback')
    assert tick(env)['events_created'] == 0
    set_clock(env, '17:00:00')
    freeze_close(env)
    assert tick(env)['events_created'] == 1
    assert read(env)['items'][0]['type'] == 'core_downgraded'
    assert env.client.get(BASE, params={'date': day}).json()['items'][0]['type'] == 'core_joined'


def test_summary_counts_only_opportunities_and_ack_is_idempotent(alert_env):
    env = alert_env
    tick(env)
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as c:
        for kind, severity, state in [
            ('core_5m_trigger', 'watch', None), ('auction_comparison','watch','above_reference'),
            ('auction_comparison','watch','within_reference'), ('price_reclaim_clue','watch',None),
            ('core_joined','info',None), ('data_gap','data',None),
        ]:
            alerts._record(c, env.day, {'type':kind, 'severity':severity, 'title':kind, 'detail':kind,
                'dedupe_key':kind+str(state),'evidence':{'state':state}}, source_key='synthetic', stamp=stamp)
    summary = env.client.get(BASE+'/summary').json()
    assert summary['total'] == summary['unread_count'] == 2
    assert [item['type'] for item in summary['items']] == ['auction_comparison','core_5m_trigger']
    assert read(env)['total'] == 6
    event_id = summary['items'][0]['event_id']
    ack = env.client.post(BASE+'/read', json={'event_ids':[event_id,event_id,'missing']}).json()
    assert ack == {'updated':1,'already_read':0,'missing':1}
    assert env.client.post(BASE+'/read', json={'event_ids':[event_id]}).json()['already_read'] == 1
    assert env.client.get(BASE+'/summary').json()['unread_count'] == 1
    with core.connect() as c:
        with pytest.raises(sqlite3.IntegrityError):
            c.execute('DELETE FROM core_observation_alert_event')
        c.execute('DELETE FROM core_observation_alert_state')
    assert env.client.get(BASE+'/summary').json()['items'] == []
    assert tick(env)['state'] == 'baselined'
    assert env.client.get(BASE+'/summary').json()['unread_count'] == 1


def test_history_filters_find_exact_original_event_outside_recent_list(alert_env):
    env = alert_env
    event = {'type': 'price_low_risk_clue', 'severity': 'risk', 'title': '原风险线索',
             'detail': '当时的采样证据', 'evidence': {'source_label': '合成测试留样'}}
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as c:
        for i in range(201):
            alerts._record(c, env.day, {**event, 'dedupe_key': f'exact-test-{i}'},
                           source_key='exact-test', stamp=stamp,
                           candidate={'instrument_id': SYMBOL if i == 0 else '600999.SH'})
        original = c.execute('SELECT event_id FROM core_observation_alert_event ORDER BY sequence LIMIT 1').fetchone()[0]
    newest = env.client.get(BASE, params={'date': env.day, 'limit': 200}).json()
    assert newest['total'] == 201 and all(row['event_id'] != original for row in newest['items'])
    exact = env.client.get(BASE, params={'date': env.day, 'event_id': original, 'limit': 1}).json()
    assert exact['total'] == exact['unread_count'] == 1
    assert exact['items'][0]['evidence'] == event['evidence']
    assert exact['items'][0]['event_id'] == original
    stock = env.client.get(BASE, params={'date': env.day, 'instrument_id': SYMBOL}).json()
    assert stock['items'] == exact['items']
    assert env.client.get(BASE, params={'date': '2020-01-01', 'event_id': original}).json()['total'] == 0
    assert env.client.get(BASE, params={'instrument_id': '600999'}).status_code == 422
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM core_observation_alert_read').fetchone()[0] == 0
