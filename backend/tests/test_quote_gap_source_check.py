"""Source absence, durable receipts and task fencing remain explicit facts."""
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from test_local_coverage_check import local_market, isolated, A, DAYS
from app import core, worker
from app.services import local_coverage_check as local, quote_gap_source_check as source, task_service as tasks


@pytest.fixture
def gap_plan(local_market,monkeypatch):
    market,_=local_market
    monkeypatch.setattr(source,'get_market',lambda:market)
    report=local.verify(market)
    artifact=local._root()/'reports'/'fixture.json';core.atomic_json(artifact,report)
    core.atomic_json(local._root()/'latest.json',{'artifact':'reports/fixture.json','sha256':core.hash_file(artifact)})
    calls=[]
    adapter=SimpleNamespace(key='fixture-key',request=lambda path,params:(calls.append(params) or {'data':{'item':[],'thscode':A,'interval':'1d','adjust':'none'}}))
    monkeypatch.setattr(source.source_service,'client',lambda *args:adapter)
    return market,report,adapter,calls


def enqueue():
    return source.create_check({'plan_id':source.read_view()['plan_id'],'request_key':'gap-source-fixture'})


def test_no_remote_on_get_and_empty_source_response_never_proves_suspension(gap_plan,monkeypatch):
    _,report,_,calls=gap_plan
    assert source.read_view()['evidence'] is None and calls==[]
    task=enqueue();worker.dispatch(tasks.claim_next('source-worker'))
    assert tasks.task_view(task['job_id'])['status']=='succeeded'
    view=source.read_view(full=True);proof=view['evidence']
    assert proof['checked_sessions']==1 and proof['source_absent_sessions']==1
    assert proof['fillable_sessions']==0 and proof['publication_changed'] is False
    item=next(iter(proof['gaps'].values()))
    assert item['status']=='source_no_quote' and item['confirmed_suspension'] is None
    assert len(calls)==1 and calls[0]['thscode']==A
    assert tasks.task_activity()['items'][0]['title']=='报价缺口来源核验'
    original=local._read_report(local._context(gap_plan[0]))[0]
    assert original['daily']['gap_diagnosis']['stocks'][0]['episodes'][0]['source_verification'] is None
    assert local.read_view(full=True)['report']['daily']['gap_diagnosis']['stocks'][0]['episodes'][0]['source_verification']['status']=='source_no_quote'
    monkeypatch.setattr(source.duckdb,'connect',lambda *a,**k:pytest.fail('GET cannot scan history'))
    assert source.read_view()['evidence']['checked_sessions']==1 and len(calls)==1


def test_real_returned_missing_quote_is_repairable_but_does_not_mutate_publication(gap_plan):
    market,_,adapter,_=gap_plan
    row={'date_ms':source.midnight_ms(DAYS[1]),'open_price':10.,'high_price':11.,'low_price':9.,'close_price':10.,'volume':100.,'turnover':1000.}
    adapter.request=lambda *args:{'data':{'item':[row],'thscode':A,'interval':'1d','adjust':'none'}}
    before={path['path']:path['sha256'] for path in market.status()['files']}
    enqueue();worker.dispatch(tasks.claim_next('source-worker'))
    proof=source.read_view(full=True)['evidence']
    assert proof['fillable_sessions']==1 and proof['source_absent_sessions']==0
    assert next(iter(proof['gaps'].values()))['status']=='local_missing'
    assert before=={path['path']:path['sha256'] for path in market.status()['files']}


@pytest.mark.parametrize('payload',[
    {'data':{}}, {'data':{'item':[],'thscode':'000001.SZ'}},
    {'data':{'item':[],'truncated':True}}, {'data':{'item':[{'date_ms':False}]}},
    {'data':{'item':[{'date_ms':source.midnight_ms(DAYS[1]),'open_price':0.}]}},
])
def test_invalid_or_wrong_source_response_is_not_confirmed_empty(gap_plan,payload):
    _,_,adapter,_=gap_plan;adapter.request=lambda *args:payload
    task=enqueue();worker.dispatch(tasks.claim_next('source-worker'))
    proof=source.read_view(full=True)['evidence']
    assert proof['failed_stocks']==1 and proof['source_absent_sessions']==0 and proof['checked_sessions']==0
    assert tasks.task_view(task['job_id'])['status']=='partial'
    assert next(iter(proof['gaps'].values()))['status']=='failed'


def test_pause_during_remote_request_cannot_accept_or_publish(gap_plan):
    _,_,adapter,_=gap_plan;task=enqueue()
    def pause(*args):
        tasks.change_task(task['job_id'],'pause')
        return {'data':{'item':[]}}
    adapter.request=pause
    with pytest.raises(tasks.TaskPaused):source.execute_check(tasks.claim_next('source-worker'))
    assert source.read_view()['evidence'] is None
    with core.connect() as db:assert db.execute('SELECT count(*) FROM sync_batch WHERE job_id=?',(task['job_id'],)).fetchone()[0]==0


def test_recovery_reuses_sha_receipt_and_new_attempt_fences_old_worker(gap_plan,monkeypatch):
    _,_,_,calls=gap_plan;task=enqueue();job=tasks.claim_next('same-worker')
    original=source._publish
    def interrupt(*args):raise RuntimeError('fixture process interrupted after accepted receipt')
    monkeypatch.setattr(source,'_publish',interrupt)
    with pytest.raises(RuntimeError):source.execute_check(job)
    assert len(calls)==1
    with core.connect() as db:db.execute('UPDATE job SET lease_expires_at_ms=? WHERE job_id=?',(core.now_ms()-1,task['job_id']))
    recovered=tasks.claim_next('same-worker')
    assert recovered['lease_owner']!=job['lease_owner']
    monkeypatch.setattr(source,'_publish',original)
    with pytest.raises(tasks.TaskCancelled):source.execute_check(job)
    source.execute_check(recovered)
    assert len(calls)==1 and source.read_view()['evidence']['checked_stocks']==1


def test_stale_context_rejects_creation_and_hides_old_evidence(gap_plan):
    market,_,_,_=gap_plan;old=source.read_view()['plan_id']
    enqueue();worker.dispatch(tasks.claim_next('source-worker'))
    core.set_setting('source-credential-revision:fuyao','new-credential')
    # Credential changes affect future requests, not historical point-in-time evidence.
    assert source.read_view()['is_current']
    with core.connect() as db:db.execute('INSERT INTO listing_status_revision VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET revision=revision+1')
    assert source.read_view()['available'] is False
    with pytest.raises(HTTPException):source.create_check({'plan_id':old})


def test_request_scope_and_identity_are_validated(gap_plan):
    plan=source.read_view()['plan_id']
    for payload in ({'plan_id':plan,'instrument_ids':[]},{'plan_id':plan,'instrument_ids':['000000.SZ']},{'plan_id':plan,'extra':True},{'plan_id':plan,'request_key':False}):
        with pytest.raises(HTTPException):source.create_check(payload)


def test_short_gap_windows_do_not_download_years_between_isolated_gaps():
    dates=['2021-01-04','2021-05-04','2026-10-21']
    windows=source.request_windows(dates,dates)
    assert len(windows)==3
    assert all((source.date.fromisoformat(end)-source.date.fromisoformat(start)).days<=95 for start,end in windows)


def test_row_identity_cannot_override_top_level_identity():
    with pytest.raises(ValueError,match='逐行股票身份'):
        source._quotes({'data':{'item':[{'thscode':'000001.SZ'}]}},A,DAYS[0],DAYS[-1])


@pytest.mark.parametrize('field,value',[('currency','USD'),('interval','1w'),('adjusted',True),('adjust','qfq')])
def test_explicit_conflicting_row_price_metadata_is_rejected(field,value):
    with pytest.raises(ValueError,match='逐行价格口径'):
        source._quotes({'data':{'item':[{field:value}]}},A,DAYS[0],DAYS[-1])


def test_conflicting_overlap_keeps_returned_missing_quotes_unknown(gap_plan):
    _,_,adapter,_=gap_plan
    def quote(day, close):
        return {'date_ms':source.midnight_ms(day),'open_price':10.,'high_price':11.,
                'low_price':9.,'close_price':close,'volume':100.,'turnover':1000.}
    adapter.request=lambda *_:{'data':{'item':[quote(DAYS[0],10.7),quote(DAYS[1],10.)],
                                        'thscode':A,'interval':'1d','adjust':'none'}}
    task=enqueue()
    worker.dispatch(tasks.claim_next('source-worker'))
    proof=source.read_view(full=True)['evidence']
    assert proof['fillable_sessions']==proof['source_absent_sessions']==proof['checked_sessions']==0
    assert proof['conflict_gap_sessions']==proof['overlap_difference_sessions']==1
    gap=next(iter(proof['gaps'].values()))
    assert gap['status']=='source_conflict' and gap['returned_dates']==[DAYS[1]]
    local_report=local.read_view(full=True)['report']
    assert local_report['daily']['gap_diagnosis']['stocks'][0]['episodes'][0]['source_verification']['status']=='source_conflict'
    assert tasks.task_view(task['job_id'])['status']=='partial'


def _extra_fixture_scope(source_module, monkeypatch, total):
    from copy import deepcopy
    market, context, report, diagnosis = source_module._current()
    stock = diagnosis['stocks'][0]
    stocks = [stock]
    for index in range(total-1):
        item = deepcopy(stock)
        item['instrument_id'] = f'{700000+index}.SH'
        item['episodes'][0]['gap_id'] = f'fixture-gap-{index}'
        stocks.append(item)
    updated = {**diagnosis, 'stocks':stocks, 'stock_count':total, 'total_missing_sessions':total}
    monkeypatch.setattr(source_module, '_current', lambda:(market,context,report,updated))


def test_report_checkpoints_are_bounded_and_final_includes_every_receipt(gap_plan, monkeypatch):
    _,_,adapter,_=gap_plan
    _extra_fixture_scope(source, monkeypatch, 9)
    adapter.request=lambda _, params: {'data': {'thscode':params['thscode'], 'interval':'1d', 'item':[]}}
    published = []
    save=source._publish

    def record(job, parameters, diagnosis, results):
        published.append(len(results))
        return save(job, parameters, diagnosis, results)

    monkeypatch.setattr(source, '_publish', record)
    job=enqueue()
    worker.dispatch(tasks.claim_next('source-worker'))
    assert published==[1,2,4,8,9]
    with core.connect() as connection:
        assert connection.execute("SELECT count(*) FROM sync_batch WHERE job_id=? AND status='accepted'",
                                  (job['job_id'],)).fetchone()[0]==9
    assert source.read_view()['evidence']['source_absent_sessions']==9


def test_source_denied_ends_scope_with_remaining_stocks_unattempted(gap_plan, monkeypatch):
    _,_,adapter,calls=gap_plan
    _extra_fixture_scope(source, monkeypatch, 3)

    def denied(_, params):
        calls.append(params)
        raise source.source_service.ProviderError('fixture HTTP 403', 403)

    adapter.request=denied
    task=enqueue()
    worker.dispatch(tasks.claim_next('source-worker'))
    evidence=source.read_view()['evidence']
    assert evidence['source_check_stopped'] is True and evidence['unattempted_stocks']==2
    assert evidence['failed_stocks']==1 and evidence['checked_sessions']==0
    assert len(calls)==1 and tasks.task_view(task['job_id'])['status']=='partial'


def test_uncommitted_raw_receipt_never_counts_as_usable_source_data(gap_plan, monkeypatch):
    _,_,adapter,_=gap_plan
    quote={'date_ms':source.midnight_ms(DAYS[1]),'open_price':10.,'high_price':11.,
           'low_price':9.,'close_price':10.,'volume':100.,'turnover':1000.}
    adapter.request=lambda *_:{'data':{'item':[quote],'thscode':A,'interval':'1d','adjust':'none'}}
    original=source.atomic_json

    def fail_raw(path, value):
        if path.is_relative_to(core.raw_dir()):
            raise OSError('fixture cannot commit raw evidence')
        return original(path,value)

    monkeypatch.setattr(source, 'atomic_json', fail_raw)
    task=enqueue()
    worker.dispatch(tasks.claim_next('source-worker'))
    evidence=source.read_view(full=True)['evidence']
    assert evidence['fillable_sessions']==evidence['source_absent_sessions']==0
    assert evidence['checked_sessions']==evidence['conflict_gap_sessions']==0
    assert evidence['failed_stocks']==1
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM sync_batch WHERE job_id=?',(task['job_id'],)).fetchone()[0]==0


def test_local_duplicate_quote_cannot_anchor_returned_gap(gap_plan, monkeypatch):
    import pandas as pd

    market,_,adapter,_=gap_plan
    filename=core.published_dir()/'market-fixture'/'daily.parquet'
    frame=pd.read_parquet(filename)
    duplicate=frame[(frame['instrument_id']==A)&(frame['date']==DAYS[0])]
    pd.concat([frame,duplicate]).to_parquet(filename)
    manifest=market.status()
    for entry in manifest['files']:
        if entry['role']=='daily.parquet':
            entry.update(bytes=filename.stat().st_size,sha256=core.hash_file(filename))
    report=local.verify(market)
    artifact=local._root()/'reports'/'duplicate.json'
    core.atomic_json(artifact,report)
    core.atomic_json(local._root()/'latest.json',{'artifact':'reports/duplicate.json','sha256':core.hash_file(artifact)})

    def quote(day):
        return {'date_ms':source.midnight_ms(day),'open_price':10.,'high_price':11.,
                'low_price':9.,'close_price':10.,'volume':100.,'turnover':1000.}
    adapter.request=lambda *_:{'data':{'item':[quote(day) for day in DAYS],
                                        'thscode':A,'interval':'1d','adjust':'none'}}
    enqueue()
    worker.dispatch(tasks.claim_next('source-worker'))
    proof=source.read_view()['evidence']
    assert proof['fillable_sessions']==0 and proof['conflict_gap_sessions']==2
    assert proof['overlap_difference_sessions']==1


def test_reading_old_failed_count_receipt_cannot_advertise_an_uncommitted_quote(gap_plan):
    evidence={
        'version':source.VERSION,'overlap_difference_sessions':0,'fillable_sessions':1,'checked_sessions':0,
        'stocks':{A:{'status':'failed','fillable_sessions':1,'gaps':{'gap':{'status':'failed'}}}},
    }
    path=source._root()/'reports'/'older.json'
    core.atomic_json(path,evidence)
    core.atomic_json(source._root()/'latest.json',{'artifact':'reports/older.json','sha256':core.hash_file(path)})
    assert source._read_evidence()['fillable_sessions']==0
    assert path.read_text().count('"fillable_sessions":1')==2
