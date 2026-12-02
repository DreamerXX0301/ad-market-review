"""Small SQLite-only revision probes follow the selected-date view scope."""
from contextlib import contextmanager

import pytest
from app import core
from test_workspace import ws
from app.services import core_observation as service
from test_core_observation import env,research,frozen,payload,add
from app.services import core_observation_worker as worker

BASE='/api/v1/core-observation'


def revision(env, day=None):
    r=env[1].get(BASE+'/revision',params={'date':day or env[2]})
    assert r.status_code==200,r.text
    return r.json()['revision']


def test_small_probe_matches_full_view_and_has_no_large_source_reads(env,monkeypatch):
    commands=[]
    original=core.connect
    @contextmanager
    def read():
        with original() as c:
            c.set_trace_callback(commands.append)
            yield c
    monkeypatch.setattr(service,'connect',read)
    monkeypatch.setattr(core,'get_market',lambda:pytest.fail('revision never opens market'))
    result=env[1].get(BASE+'/revision').json()
    assert set(result)=={'date','today','revision'} and result['date']==result['today']==env[2]
    assert len(result['revision'])==64
    text=' '.join(commands).lower()
    assert not any(field in text for field in ('projection_json','payload_json','capture_json','quote_json','state_json'))
    assert not any(command.lstrip().upper().startswith(('INSERT','UPDATE','DELETE')) for command in commands)
    assert env[1].get(BASE).json()['revision']==result['revision']


@pytest.mark.parametrize('day',['2026-02-30','2026-2-03','2026-04-13T00:00:00','x'*1000])
def test_invalid_revision_date_is_422(env,day):
    assert env[1].get(BASE+'/revision',params={'date':day}).status_code==422


def _snapshot(env, day, identity, stamp=123456789):
    with core.connect() as c:
        c.execute('''INSERT INTO core_observation_snapshot VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
            (identity,day,service.VERSION,'raw','raw','a'*64,core.digest(identity),'b'*64,'{}','{}',stamp))


def _discovery(env, day, identity, stamp=123456789):
    with core.connect() as c:
        c.execute('INSERT INTO core_observation_discovery VALUES(?,?,?,?,?,?,?,?,?,?,?)',
            (identity,day,'core-observation-discovery-v1','raw','raw',core.digest(identity),'b'*64,'{}','{}','{}',stamp))


def test_same_millisecond_new_snapshot_and_relevant_discovery_change_hash(env):
    day=env[2];before=revision(env)
    _snapshot(env,day,'z-first');first=revision(env)
    _snapshot(env,day,'a-later');second=revision(env)
    assert before!=first!=second
    _discovery(env,day,'d-one');third=revision(env)
    _discovery(env,day,'d-two');assert revision(env)!=third
    # Future-date records never enter an older selected view.
    old=revision(env)
    _snapshot(env,'2099-01-01','future');_discovery(env,'2099-01-01','future-discovery')
    assert revision(env)==old


def test_today_pool_revisions_and_same_ms_config_runtime_updates_change_probe(env):
    before=revision(env);created=add(env);assert revision(env)!=before
    update=research(env[2],lifecycle='archived');update.pop('instrument_id');update['expected_revision']=1
    before=revision(env);env[1].post(BASE+'/pool/'+created['candidate_id']+'/events',json=update)
    assert revision(env)!=before
    with core.connect() as c:c.execute("INSERT INTO platform_setting VALUES('core-observation-runtime-v1','{\"state\":\"pending\"}',100)")
    old=revision(env)
    with core.connect() as c:c.execute("UPDATE platform_setting SET value_json='{\"state\":\"ready\"}' WHERE key='core-observation-runtime-v1'")
    assert revision(env)!=old


def _batch(env,day,identity,slot,completed=None):
    with core.connect() as c:
        job='job-'+identity
        c.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,parameters_json,parameters_hash,status,created_at_ms)
            VALUES(?,?,?,'source_check','{}',?,'succeeded',100)''',(job,job,job,'a'*64))
        c.execute('''INSERT INTO core_observation_sample_batch(batch_id,job_id,trade_date,slot_key,scheduled_at_ms,deadline_at_ms,config_revision,requested_count,status,completed_at_ms)
            VALUES(?,?,?,?,100000,120000,1,1,'queued',?)''',(identity,job,day,slot,completed))


def test_selected_sample_batch_registration_status_and_samples_are_date_scoped(env):
    day=env[2];old=revision(env)
    _batch(env,'2099-01-01','future-batch','09:30')
    assert revision(env)==old
    _batch(env,day,'batch-a','09:30');first=revision(env);assert first!=old
    with core.connect() as c:c.execute("UPDATE core_observation_sample_batch SET status='running' WHERE batch_id='batch-a'")
    assert revision(env)!=first
    first=revision(env)
    with core.connect() as c:
        c.execute("INSERT INTO core_observation_sample VALUES('sample-a','batch-a','003001.SZ',1,1,NULL,'{}','{}',100)")
    second=revision(env);assert second!=first
    with core.connect() as c:
        c.execute("INSERT INTO core_observation_sample VALUES('sample-b','batch-a','003002.SZ',1,1,NULL,'{}','{}',100)")
    assert revision(env)!=second
    old=revision(env)
    _batch(env,day,'batch-b','09:31')
    assert revision(env)!=old


def test_revision_liveness_is_semantic_not_every_heartbeat(env,monkeypatch):
    monkeypatch.setattr(service,'now_ms',lambda:100000)
    with core.connect() as c:
        c.execute("INSERT INTO platform_setting VALUES('core-observation-sampling-v1','{\"enabled\":true}',100)")
        c.execute("INSERT INTO platform_setting VALUES('worker_heartbeat','{\"at_ms\":100000}',100)")
    first=revision(env)
    with core.connect() as c:c.execute("UPDATE platform_setting SET value_json='{\"at_ms\":99999}',updated_at_ms=101 WHERE key='worker_heartbeat'")
    assert revision(env)==first
    monkeypatch.setattr(service,'now_ms',lambda:200000)
    assert revision(env)!=first


def test_basis_snapshot_change_refreshes_session_date_without_future_leak(env):
    basis=env[0].days[69];selected=env[2]
    before=revision(env,selected)
    _snapshot(env,basis,'basis-z');first=revision(env,selected)
    _snapshot(env,basis,'basis-a');second=revision(env,selected)
    assert before!=first!=second
    old=revision(env,basis)
    _snapshot(env,selected,'new-current')
    assert revision(env,basis)==old


def test_only_closed_windows_change_enabled_clock_without_a_new_batch(env,monkeypatch):
    from datetime import datetime
    moment=[datetime.fromisoformat(env[2]+'T09:30:05').replace(tzinfo=service.CHINA)]
    monkeypatch.setattr(service,'now_ms',lambda:int(moment[0].timestamp()*1000))
    with core.connect() as c:
        c.execute("INSERT INTO platform_setting VALUES('core-observation-sampling-v1','{\"enabled\":true}',100)")
    first=revision(env)
    historical=revision(env,env[0].days[69])
    moment[0]=moment[0].replace(second=55)
    assert revision(env)==first
    moment[0]=moment[0].replace(minute=31,second=0)
    assert revision(env)==first
    moment[0]=moment[0].replace(minute=35)
    assert revision(env)!=first
    assert revision(env,env[0].days[69])==historical
    with core.connect() as c:
        c.execute("UPDATE platform_setting SET value_json='{\"enabled\":false}' WHERE key='core-observation-sampling-v1'")
    disabled=revision(env)
    moment[0]=moment[0].replace(minute=40)
    assert revision(env)==disabled
