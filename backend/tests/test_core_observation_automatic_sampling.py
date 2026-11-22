"""Automatic membership uses synthetic SQLite pools and clocks only."""
import json

import pytest
from fastapi import HTTPException

from app import core
from app.services import core_observation as domain
from app.services import core_observation_automation as automation
from app.services import core_observation_sampling as sampling
from app.services import task_service as tasks
from test_core_observation_sampling import pilot, calendar, enqueue, research, settings, SYMBOL
from test_intraday_monitor import monitored, set_clock
from test_workspace import ws


def auto_settings(enabled=True, revision=0):
    return {'expected_revision':revision,'enabled':enabled,'mode':'validation_only',
            'instrument_ids':[],'selection_mode':'automatic_focus'}


def pool_state(env, symbol=SYMBOL, *, priority='focus', lifecycle='focus'):
    with core.connect() as c:
        item=next((r for r in domain.pool_at(c,env.day) if r['instrument_id']==symbol),None)
    if item is None:domain.create_candidate(research(env.day,symbol))
    with core.connect() as c:
        item=next(r for r in domain.pool_at(c,env.day) if r['instrument_id']==symbol)
        value={k:item[k] for k in domain.FIELDS}
        value.update(management='automatic',observation_priority=priority,lifecycle=lifecycle,
            automation={'version':automation.VERSION,'basis_date':env.head['business_date'],'priority':priority,'stage':lifecycle,
                'assessment':{'version':'core-observation-attention-v1','basis_date':env.head['business_date'],
                    'state':'focus' if priority=='focus' else 'candidate'}})
        automation._append(c,item,value,env.day)


def test_single_switch_follows_focus_replacements_without_changing_old_freeze(pilot):
    env=pilot;pool_state(env);calendar(env)
    saved=sampling.save_settings(auto_settings())
    assert saved['selection_mode']=='automatic_focus' and saved['instrument_ids']==[]
    assert saved['effective_instrument_ids']==[SYMBOL] and env.source.calls==[]
    first=enqueue(env);job=tasks.claim_next('auto-fixture');sampling.execute_capture(job)
    assert job['job_id']==first and env.source.calls[-1]['params']['thscodes']==SYMBOL
    assert sampling.read_status(env.day)['samples'][0]['state']['signal_status']=='not_evaluated'
    pool_state(env,priority='retained');pool_state(env,'600002.SH')
    second=enqueue(env,'09:31:05');job=tasks.claim_next('auto-fixture');sampling.execute_capture(job)
    assert job['job_id']==second and env.source.calls[-1]['params']['thscodes']=='600002.SH'
    with core.connect() as c:
        old=json.loads(c.execute('select parameters_json from job where job_id=?',(first,)).fetchone()[0])
        assert old['members'][0]['instrument_id']==SYMBOL and old['config']['instrument_ids']==[]
    assert sampling.read_settings()['revision']==saved['revision']


def test_empty_pool_waits_then_joins_without_another_save(pilot):
    env=pilot;calendar(env);saved=sampling.save_settings(auto_settings())
    assert saved['selection_state']=='waiting_pool' and saved['enabled']
    assert sampling.read_status(env.day)['state']=='waiting_pool'
    assert enqueue(env) is None and env.source.calls==[]
    pool_state(env)
    assert sampling.read_settings()['effective_instrument_ids']==[SYMBOL]
    assert enqueue(env,'09:31:05')


def test_focus_change_invalidates_queued_batch_without_replacing_its_freeze(pilot):
    env=pilot;calendar(env);pool_state(env);sampling.save_settings(auto_settings());identifier=enqueue(env)
    pool_state(env,priority='retained')
    assert tasks.claim_next('auto-fixture') is None and env.source.calls==[]
    with core.connect() as c:
        frozen=json.loads(c.execute('select parameters_json from job where job_id=?',(identifier,)).fetchone()[0])
        assert frozen['members'][0]['instrument_id']==SYMBOL
        assert c.execute('select status from core_observation_sample_batch where job_id=?',(identifier,)).fetchone()[0]=='skipped'
    assert enqueue(env,'09:31:05') is None


def test_only_automatic_mainboard_focus_is_selected_at_most_five(pilot):
    env=pilot
    for i in range(7):pool_state(env,f'60000{i}.SH')
    pool_state(env,'300001.SZ');pool_state(env,'600010.SH',lifecycle='negative_feedback')
    pool_state(env,'600011.SH',lifecycle='archived');pool_state(env,'600012.SH',priority='retained')
    result=sampling.save_settings(auto_settings(enabled=False))
    assert result['effective_instrument_ids']==[f'60000{i}.SH' for i in range(5)]
    assert all(r['scope']=='mainboard_core' for r in result['selection_members'])
    with core.connect() as c:assert sampling._members(c,sampling._config(c),'1900-01-01')==[]
    assert env.source.calls==[]


def test_legacy_fixed_list_does_not_silently_follow_focus_or_accept_auto_ids(pilot):
    env=pilot;pool_state(env);pool_state(env,'600002.SH');legacy=sampling.save_settings(settings())
    assert legacy['selection_mode']=='fixed' and legacy['effective_instrument_ids']==[SYMBOL]
    pool_state(env,priority='retained')
    assert sampling.read_settings()['effective_instrument_ids']==[SYMBOL]
    with pytest.raises(HTTPException):sampling.save_settings({**auto_settings(revision=1),'instrument_ids':[SYMBOL]})
    assert sampling.read_settings()['selection_mode']=='fixed'


def test_global_switch_prepares_calendar_once_then_automatically_samples(pilot):
    env=pilot;pool_state(env);set_clock(env,'08:30:05');sampling.save_settings(auto_settings())
    assert env.source.calls==[]
    identifier=enqueue(env,'08:30:05');job=tasks.claim_next('auto-calendar-fixture')
    assert job['job_id']==identifier and job['requested_by']=='automatic'
    assert json.loads(job['parameters_json'])['version']==sampling.AUTO_CALENDAR_VERSION
    sampling.execute_calendar(job)
    assert len(env.source.calls)==1 and env.source.calls[0]['endpoint'].endswith('/calendar/trading-days')
    assert enqueue(env,'08:31:05') is None and sampling.read_settings()['enabled']
    assert enqueue(env,'09:30:05');sampling.execute_capture(tasks.claim_next('auto-calendar-fixture'))
    assert len(env.source.calls)==2


@pytest.mark.parametrize('action',['cancel','expire','fail'])
def test_stopped_or_expired_calendar_never_recreated_automatically_today(pilot,action):
    env=pilot;set_clock(env,'08:30:05');sampling.save_settings(auto_settings());identifier=enqueue(env,'08:30:05')
    if action=='cancel':tasks.change_task(identifier,'cancel')
    elif action=='expire':
        set_clock(env,'08:31:05');assert tasks.claim_next('auto-calendar-fixture') is None
    else:
        env.source.calendar_mode='failed';job=tasks.claim_next('auto-calendar-fixture')
        with pytest.raises(ValueError):sampling.execute_calendar(job)
        tasks.finish(identifier,'failed','synthetic failure',lease_owner=job['lease_owner'])
    assert enqueue(env,'08:32:05') is None and len(env.source.calls)==int(action=='fail')
    with core.connect() as c:
        assert c.execute("select count(*) from job where json_extract(parameters_json,'$.operation')=?",(sampling.CALENDAR_OPERATION,)).fetchone()[0]==1


def test_new_day_calendar_authorization_is_bounded_and_requires_global_switch(pilot,monkeypatch):
    env=pilot;sampling.save_settings(auto_settings())
    assert enqueue(env,'08:29:59') is None
    identifier=enqueue(env,'08:30:05');tasks.change_task(identifier,'cancel')
    env.day=env.market.days[72];monkeypatch.setattr(domain,'today',lambda:env.day)
    next_id=enqueue(env,'08:30:05')
    assert next_id and next_id!=identifier and env.source.calls==[]


def test_closed_day_calendar_never_schedules_stock_requests(pilot):
    env=pilot;pool_state(env);env.source.calendar_mode='closed';sampling.save_settings(auto_settings())
    enqueue(env,'08:30:05');sampling.execute_calendar(tasks.claim_next('auto-calendar-fixture'))
    assert sampling.read_status(env.day)['calendar_state']=='closed'
    assert enqueue(env,'09:30:05') is None and len(env.source.calls)==1


def test_legacy_calendar_frozen_absent_default_remains_valid_without_new_quote_permission(pilot):
    env=pilot
    identifier=sampling.prepare_calendar({'expected_revision':0})['job_id']
    with core.connect() as c:
        params=json.loads(c.execute('select parameters_json from job where job_id=?',(identifier,)).fetchone()[0])
        params['config'].pop('selection_mode')
        c.execute('update job set parameters_json=?,parameters_hash=? where job_id=?',(core.dumps(params),core.digest(params),identifier))
        auth=json.loads(c.execute('select value_json from platform_setting where key=?',(sampling.CALENDAR_AUTH_KEY,)).fetchone()[0])
        auth['parameters_hash']=core.digest(params)
        c.execute('update platform_setting set value_json=? where key=?',(core.dumps(auth),sampling.CALENDAR_AUTH_KEY))
    job=tasks.claim_next('legacy-calendar-fixture');assert job and job['job_id']==identifier
    sampling.execute_calendar(job)
    assert sampling.read_status(env.day)['calendar_ready']
    assert sampling.read_settings()['enabled'] is False and len(env.source.calls)==1
