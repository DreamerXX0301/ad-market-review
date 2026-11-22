"""Legacy rebuild noise is corrected by new facts, never by editing history."""
from datetime import timedelta
import json

import pytest

from app import core
from app.services import core_observation as domain
from app.services import core_observation_alerts as alerts
from test_core_observation_alerts import alert_env, tick, read
from test_core_observation_automatic_sampling import pool_state
from test_core_observation_sampling import pilot, research
from test_intraday_monitor import monitored, set_clock, SYMBOL
from test_workspace import ws


def raw(revision=2,lifecycle='trial',priority='focus'):
    return {'revision':revision,'lifecycle':lifecycle,'observation_priority':priority}


def event(env,candidate,kind,before,after,stamp,tag,*,basis=None,severity=None):
    value={'type':kind,'severity':severity or ('risk' if kind=='core_downgraded' else 'info'),
        'title':'合成旧提醒','detail':'仅用于隔离测试的旧格式来源证据','watch_next':[],
        'evidence':{'basis_date':basis,'observed_at_ms':stamp,'source_label':'核心观察档案修订',
                    'previous':before,'current':after},'dedupe_key':'synthetic-legacy:'+tag}
    with core.connect() as c:
        alerts._record(c,env.day,value,source_key='synthetic:'+tag,stamp=stamp,candidate=candidate)
        return c.execute('SELECT event_id FROM core_observation_alert_event WHERE dedupe_key=?',(value['dedupe_key'],)).fetchone()[0]


def legacy_ready(env):
    with core.connect() as c:
        items={p['candidate_id']:alerts._member(p) for p in domain.attention_candidates(c,env.day)}
        for item in items.values():
            item.pop('assessment_state',None);item.pop('attention_state',None)
        alerts._save(c,'membership',{'version':'synthetic-old-format','items':items},int(env.clock[0].timestamp()*1000))


def candidates(env):
    with core.connect() as c:return {p['instrument_id']:p for p in domain.pool_at(c,env.day)}


def test_missing_assessment_holds_existing_focus_without_rejoin_and_never_admits_a_new_manual(alert_env):
    env=alert_env;tick(env)
    env.assessed_focus.add(SYMBOL)
    assert tick(env)['events_created']==1
    env.assessed_focus.clear()
    domain.create_candidate(research(env.day,'002001.SZ'))
    assert tick(env)['events_created']==0
    with core.connect() as c:
        membership=alerts._load(c,'membership')
    held=next(p for p in membership['items'].values() if p['instrument_id']==SYMBOL)
    new=next(p for p in membership['items'].values() if p['instrument_id']=='002001.SZ')
    assert held['assessment_state']=='insufficient' and held['system_observation_priority']=='focus'
    assert held['priority_held'] is True and new['system_observation_priority']=='retained'
    env.assessed_focus.add(SYMBOL)
    assert tick(env)['events_created']==0
    assert [p['type'] for p in read(env)['items']]==['core_joined']
    # Genuine negative lifecycle evidence remains a downgrade, even while the
    # analytical source is pending. No read/refresh suppresses it.
    with core.connect() as c:item=next(p for p in domain.pool_at(c,env.day) if p['instrument_id']==SYMBOL)
    value={k:item[k] for k in domain.FIELDS}
    value.update(expected_revision=item['revision'],lifecycle='negative_feedback')
    domain.revise_candidate(item['candidate_id'],value)
    env.assessed_focus.clear()
    assert tick(env)['events_created']==1
    assert read(env)['items'][0]['type']=='core_downgraded'


def test_pre_system_legacy_membership_holds_its_focus_during_first_rebuild(alert_env,monkeypatch):
    env=alert_env;pool_state(env);tick(env)
    original=domain.attention_candidates
    with core.connect() as c:
        previous=alerts._load(c,'membership')
        for item in previous['items'].values():
            for field in ('system_observation_priority','assessment_state','attention_state'):
                item.pop(field,None)
        previous.pop('format',None)
        alerts._save(c,'membership',previous,int(env.clock[0].timestamp()*1000))
    def pending(c,day,*,pool=None):
        values=original(c,day,pool=pool)
        for item in values:
            item['attention_assessment']={**item.get('attention_assessment',{}),'state':'insufficient'}
            item['system_observation_priority']='retained'
        return values
    monkeypatch.setattr(domain,'attention_candidates',pending)
    assert tick(env)['events_created']==0
    with core.connect() as c:
        item=next(iter(alerts._load(c,'membership')['items'].values()))
    assert item['system_observation_priority']=='focus' and item['assessment_state']=='insufficient'
    assert item['priority_held'] is True


@pytest.mark.parametrize('next_day',[False,True])
def test_legacy_null_basis_downgrades_and_duplicate_automatic_rejoins_get_append_only_corrections(alert_env,next_day):
    env=alert_env;tick(env)
    pool_state(env,lifecycle='trial');pool_state(env,lifecycle='focus')
    pool_state(env,'600002.SH',lifecycle='trial');pool_state(env,'600002.SH',priority='retained',lifecycle='divergence')
    domain.create_candidate(research(env.day,'002001.SZ'));env.assessed_focus.add('002001.SZ')
    pool_state(env,'600003.SH')
    pool=candidates(env);start=int(env.clock[0].timestamp()*1000);basis=env.head['business_date']
    old=raw();manual=raw(1,'trial',None)
    event(env,pool[SYMBOL],'core_joined',None,old,start+1000,'auto-prior',basis=basis)
    event(env,pool['002001.SZ'],'core_joined',None,manual,start+2000,'manual-prior')
    down=event(env,pool[SYMBOL],'core_downgraded',old,old,start+10000,'auto-down')
    down_without_rejoin=event(env,pool['600002.SH'],'core_downgraded',old,old,start+10000,'candidate-down')
    manual_down=event(env,pool['002001.SZ'],'core_downgraded',manual,manual,start+10000,'manual-down')
    rejoin=event(env,pool[SYMBOL],'core_joined',old,raw(3,'focus'),start+37900,'auto-rejoin',basis=basis)
    genuine_manual=event(env,pool['002001.SZ'],'core_joined',manual,manual,start+37900,'first-manual-system',basis=basis)
    genuine_new=event(env,pool['600003.SH'],'core_joined',None,raw(2,'focus'),start+37900,'new-system',basis=basis)
    legacy_ready(env)
    original_day=env.day
    if next_day:
        env.day=env.market.days[env.market.days.index(env.day)+1]
        set_clock(env,'00:01:05')
    else:set_clock(env,'09:31:05')
    alerts.mark_read({'event_ids':[down]})
    with core.connect() as c:
        old_events=[tuple(p) for p in c.execute('SELECT * FROM core_observation_alert_event ORDER BY sequence')]
        old_reads=[tuple(p) for p in c.execute('SELECT * FROM core_observation_alert_read ORDER BY event_id')]
    assert tick(env)['events_created']==1
    assert tick(env)['events_created']==0
    with core.connect() as c:
        assert [tuple(p) for p in c.execute('SELECT * FROM core_observation_alert_event ORDER BY sequence LIMIT ?',(len(old_events),))]==old_events
        assert [tuple(p) for p in c.execute('SELECT * FROM core_observation_alert_read ORDER BY event_id')]==old_reads
        correction=c.execute("SELECT * FROM core_observation_alert_event WHERE type='membership_reconciled'").fetchone()
        assert correction['trade_date']==env.day
        proof=json.loads(correction['evidence_json'])
        assert set(proof['supersedes_event_ids'])=={down,down_without_rejoin,manual_down,rejoin}
        assert set(proof['supersedes_event_dates'].values())=={original_day}
        assert alerts._load(c,'membership')['format']==alerts.MEMBERSHIP_FORMAT
    saved=alerts.read_events(original_day)
    by_id={p['event_id']:p for p in saved['items']}
    assert by_id[down]['unread'] is False and by_id[rejoin]['unread'] is True
    for identifier in (down,down_without_rejoin,manual_down,rejoin):
        annotation=by_id[identifier]['superseded_by']
        assert annotation['event_id']==correction['event_id'] and annotation['date']==env.day
        assert annotation['observed_at_ms']==int(env.clock[0].timestamp()*1000)
    assert 'superseded_by' not in by_id[genuine_manual]
    assert 'superseded_by' not in by_id[genuine_new]
    if next_day:
        assert alerts.read_summary()['items'][0]['type']=='membership_reconciled'
        assert saved['total']==len(old_events)  # no backdated correction row


@pytest.mark.parametrize('case',['known_basis','changed_revision','real_risk','late_rejoin','intervening_risk','older_stream'])
def test_reconciliation_never_erases_real_downgrades_or_unproven_rejoins(alert_env,case):
    env=alert_env;tick(env);pool_state(env)
    pool=candidates(env);start=int(env.clock[0].timestamp()*1000);basis=env.head['business_date']
    before=raw();after=dict(before)
    prior_stamp=start-1000 if case=='older_stream' else start+1000
    event(env,pool[SYMBOL],'core_joined',None,before,prior_stamp,'prior',basis=basis)
    if case=='changed_revision':after['revision']=3
    if case=='real_risk':before=after=raw(2,'negative_feedback')
    down=event(env,pool[SYMBOL],'core_downgraded',before,after,start+10000,'down',basis=basis if case=='known_basis' else None)
    if case=='intervening_risk':
        event(env,pool[SYMBOL],'price_condition_invalidated',None,{},start+15000,'price-risk',basis=basis,severity='risk')
    rejoin_stamp=start+10000+(alerts.RECONCILE_WINDOW_MS+1 if case=='late_rejoin' else 20000)
    rejoin=event(env,pool[SYMBOL],'core_joined',after,raw(3,'focus'),rejoin_stamp,'rejoin',basis=basis)
    legacy_ready(env)
    env.clock[0]+=timedelta(minutes=10)
    result=tick(env)
    expected_down=case in ('late_rejoin','intervening_risk','older_stream')
    assert result['events_created']==int(expected_down)
    by_id={p['event_id']:p for p in read(env)['items']}
    assert ('superseded_by' in by_id[down]) is expected_down
    assert 'superseded_by' not in by_id[rejoin]

