"""Actual worker evidence drives attention, minute membership and reminders."""
from copy import deepcopy
from datetime import datetime
import json

import pytest

from app import core
from app.adapters.providers import ProviderClient
from app.services import core_observation as domain
from app.services import core_observation_alerts as alerts
from app.services import core_observation_sampling as sampling
from app.services import core_observation_worker as worker
from test_core_observation import env, research, _local_sources
from test_core_observation_automatic_sampling import auto_settings
from test_workspace import ws


def test_manual_research_qualifies_and_exits_by_real_structure_without_changing_its_reason(env,monkeypatch):
    from app.services import intraday_monitor_metadata as metadata, stock_summary
    market,_,day,head=env
    monkeypatch.setattr(ProviderClient,'request',lambda *_a,**_k:pytest.fail('local attention must not request provider data'))
    symbol='003001.SZ'
    created=domain.create_candidate(research(day,symbol,reason='用户说明保留，系统结构另外评估'))
    rows=_local_sources(env,monkeypatch,with_actions=True)
    source={'revision':1}
    days=[d for d in market.days if d<=day]
    monkeypatch.setattr(metadata,'_context',lambda *_a,**_k:(head,days,
        {'prices_sha256':core.digest(source)},'a'*64,{},None))
    monkeypatch.setattr(stock_summary,'_daily_change',lambda *_a:((rows[-1]['close']/rows[-2]['close']-1)*100,None))
    observed=datetime.fromisoformat(day+'T17:00:00').replace(tzinfo=domain.CHINA)
    monkeypatch.setattr(alerts,'now_china',lambda:observed)
    sampling.save_settings(auto_settings(enabled=False))
    assert alerts.worker_tick(at=observed)['state']=='baselined'
    assert sampling.read_settings()['effective_instrument_ids']==[]
    with core.connect() as c:
        original=domain.pool_at(c,day)[0]
        jobs_before=c.execute('SELECT count(*) FROM job').fetchone()[0]
    # The manual display default does not qualify it. A complete independently
    # comparable close over the actual prior-20-day highs does.
    rows[-1].update(open=12.5,high=13.2,low=12.2,close=13)
    worker.prepare_core_observation(market,head,guard=lambda:None)
    assert sampling.read_settings()['effective_instrument_ids']==[symbol]
    assert alerts.worker_tick(at=observed)['events_created']==1
    assert [p['type'] for p in alerts.read_events(day)['items']]==['core_joined']
    with core.connect() as c:
        item=domain.attention_candidates(c,day)[0]
        assert item['attention_assessment']['state']=='focus'
        assert item['system_observation_priority']=='focus'
        assert domain.pool_at(c,day)[0]==original
        old_decisions=domain.previous_attention(c,day,[original])
    assert set(old_decisions[symbol])=={'attention_assessment','system_observation_priority'}
    # A new source with incomplete history keeps only that dated attention.
    # It cannot attach the old close or create a fresh current-stage claim.
    source['revision']=2
    histories=metadata._histories
    monkeypatch.setattr(metadata,'_histories',lambda _m,ids,*_a:{s:[] for s in ids})
    worker.prepare_core_observation(market,head,guard=lambda:None)
    with core.connect() as c:
        held=domain.attention_candidates(c,day)[0]
    assert held['system_observation_priority']=='focus'
    assert held['attention_assessment']['state']=='insufficient'
    assert held['attention_assessment']['priority_held'] is True
    assert held['attention_assessment']['held_basis_date']==day
    assert sampling.read_settings()['effective_instrument_ids']==[symbol]
    assert alerts.worker_tick(at=observed)['events_created']==0
    monkeypatch.setattr(metadata,'_histories',histories)
    # New source facts break the fixed structure, while the user's research
    # record remains intact. Both consumers must use the new system decision.
    rows[-1].update(open=9,high=10,low=7,close=8)
    source['revision']=3
    worker.prepare_core_observation(market,head,guard=lambda:None)
    assert sampling.read_settings()['effective_instrument_ids']==[]
    assert alerts.worker_tick(at=observed)['events_created']==1
    assert [p['type'] for p in alerts.read_events(day)['items']]==['core_downgraded','core_joined']
    assert alerts.worker_tick(at=observed)['events_created']==0
    with core.connect() as c:
        item=domain.attention_candidates(c,day)[0]
        assert item['attention_assessment']['state']=='risk'
        assert item['system_observation_priority']=='retained'
        saved=domain.pool_at(c,day)[0]
        assert saved==original and saved['candidate_id']==created['candidate_id']
        assert c.execute('SELECT count(*) FROM job').fetchone()[0]==jobs_before


def prepared_manual_attention(env,monkeypatch):
    market,_,day,head=env
    domain.create_candidate(research(day,'003001.SZ'))
    rows=_local_sources(env,monkeypatch,with_actions=True)
    rows[-1].update(open=12.5,high=13.2,low=12.2,close=13)
    worker.prepare_core_observation(market,head,guard=lambda:None)
    with core.connect() as c:
        return domain.pool_at(c,day),dict(c.execute('SELECT * FROM core_observation_snapshot').fetchone())


@pytest.mark.parametrize('change',['sha','algorithm','candidate_id','revision','knowledge_date','payload_date'])
def test_prior_attention_rejects_corrupt_wrong_identity_or_future_decisions(env,monkeypatch,change):
    market,_,day,_=env
    pool,row=prepared_manual_attention(env,monkeypatch)
    with core.connect() as c:
        assert domain.previous_attention(c,day,pool)['003001.SZ']['system_observation_priority']=='focus'
    value=json.loads(row['projection_json']); file=json.loads(row['file_json'])
    if change=='algorithm':value['source']['attention_policy_sha256']='0'*64
    elif change=='candidate_id':value['candidates'][0]['candidate_id']='other-candidate'
    elif change=='revision':value['candidates'][0]['revision']+=1
    elif change=='knowledge_date':value['candidates'][0]['knowledge_date']=market.days[71]
    elif change=='payload_date':value['date']=market.days[71]
    else:value['untrusted_edit']=True
    encoded=core.dumps(value); sha=core.digest(value)
    file.update(bytes=len(encoded.encode()))
    if change!='sha':file.update(sha256=sha,path=f'core-observation/{day}/{sha}.json')
    # The helper is deliberately SQLite-only. A tampered latest row must not
    # turn into an excuse to open CAS files or reuse an older decision.
    values={**row,'snapshot_id':'untrusted-prior','input_sha256':'0'*64,
        'source_fingerprint':'0'*64,'file_json':core.dumps(file),'projection_json':encoded,
        'published_at_ms':row['published_at_ms']+1}
    with core.connect() as c:
        columns=list(values)
        c.execute('INSERT INTO core_observation_snapshot ('+','.join(columns)+') VALUES ('+','.join('?' for _ in columns)+')',
                  [values[k] for k in columns])
        assert domain.previous_attention(c,day,pool)=={}


def test_prior_attention_can_hold_across_new_head_without_backfilling_an_earlier_day(env,monkeypatch):
    market,_,day,head=env
    pool,_=prepared_manual_attention(env,monkeypatch)
    later=market.days[71]
    monkeypatch.setattr(domain,'today',lambda:later)
    head['business_date']=later
    with core.connect() as c:
        assert domain.previous_attention(c,market.days[69],pool)=={}
        result=domain.attention_candidates(c,later)
    assessment=result[0]['attention_assessment']
    assert result[0]['system_observation_priority']=='focus' and assessment['state']=='insufficient'
    assert assessment['basis_date']==later and assessment['held_basis_date']==day
    assert assessment['priority_held'] is True and assessment['evidence']==[]
    assert not {'quote','history'} & set(result[0])


def test_future_background_cannot_fill_an_earlier_manual_attention_request(env,monkeypatch):
    market,_,day,_=env
    pool,row=prepared_manual_attention(env,monkeypatch)
    value=json.loads(row['projection_json'])
    value.update(version=domain.BACKGROUND_VERSION,kind='research_background',date=market.days[71])
    value['content_sha256']=core.digest(value)
    with core.connect() as c:
        c.execute('INSERT INTO platform_setting VALUES(?,?,?)',(domain.BACKGROUND_KEY,core.dumps(value),core.now_ms()))
        assert domain.previous_attention(c,market.days[69],pool)=={}

