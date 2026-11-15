"""Index tail scope uses a verified per-index receipt and existing archive."""
import json
from datetime import datetime

import pytest

from app.core import get_market
from app.services import sync_service as sync, task_service as tasks
from test_sync import transport, start_job


def _bars(*days):
    return [{'date': day, 'open': 100, 'high': 102, 'low': 99, 'close': 101, 'volume': 123,
             'amount': 456, 'source': 'fuyao', 'price_basis': 'none'} for day in days]


def test_four_indices_freeze_their_own_tail_and_keep_old_dates_bound():
    days = ['2026-10-15', '2026-10-16', '2026-10-19', '2026-10-20']
    prefixes = {symbol: _bars(*days[:index+1]) for index, symbol in enumerate(sync.INDEX_NAMES)}
    result = sync.index_tail_windows(prefixes, days[0], days[-1], days, '2026-10-20')
    assert [row['start'] for row in result.values()] == [days[1], days[2], days[3], None]
    assert [row['expected_count'] for row in result.values()] == [3, 2, 1, 0]
    for symbol, row in result.items():
        assert row['last_retained'] == prefixes[symbol][-1]['date']

    prefixes['000001.SH'] = _bars(days[0], days[-1])
    with pytest.raises(ValueError, match='内部缺口'):
        sync.index_tail_windows(prefixes, days[0], days[-1], days, '2026-10-20')


def test_index_beyond_rolling_source_calendar_stops_without_expanding():
    days = ['2020-10-19', '2020-10-20', '2026-10-20']
    prefixes = {symbol: _bars(days[0]) for symbol in sync.INDEX_NAMES}
    with pytest.raises(ValueError, match='滚动边界'):
        sync.index_tail_windows(prefixes, days[0], days[-1], days, '2026-10-20')


def _increment(target=None):
    task = tasks.create_task('increment', {'source_id': 'fuyao', 'index_tail_policy': sync.INDEX_TAIL_PLAN,
                                          'sync_completion_date': '2026-10-20'}, target)
    assert tasks.claim_next('fixture-worker')['job_id'] == task['job_id']
    return task['job_id']


def _index_calls(adapter):
    return [params for path, params in adapter.calls if path == '/api/a-share-index/prices/historical']


def test_same_day_skips_source_and_new_tail_resume_keeps_exact_requests_and_prior_prices(transport, monkeypatch):
    sync.execute_sync(start_job())
    published = get_market().status()['snapshot_id']
    previous = get_market().reference()['indices']['000001.SH'][-1]
    monkeypatch.setattr(sync, 'now_china', lambda: datetime(2026, 10, 20, 18, tzinfo=sync.CHINA))
    transport.calls.clear()
    same = _increment('2026-10-19')
    assert sync.execute_sync(same)['status'] == 'no_change'
    assert _index_calls(transport) == [] and get_market().status()['snapshot_id'] == published

    original_request = transport.request

    def new_price(path, params=None):
        payload = original_request(path, params)
        if path == '/api/a-share-index/prices/historical':
            for row in payload['data']['item']:
                row['close_price'] = 3011.0
        return payload

    monkeypatch.setattr(transport, 'request', new_price)
    job = _increment()
    paused = False

    def interrupt(stage, _):
        nonlocal paused
        if stage == '同步index-399001.SZ.json' and not paused:
            paused = True
            tasks.change_task(job, 'pause')

    with pytest.raises(tasks.TaskPaused):
        sync.execute_sync(job, interrupt)
    path = sync.raw_dir() / 'sync' / job / 'checkpoint.json'
    before = json.loads(path.read_bytes())
    assert before['plan']['previous_generation'] == published
    assert len(_index_calls(transport)) == 1
    assert tasks.change_task(job, 'resume')['status'] == 'queued'
    tasks.claim_next('replacement')
    result = sync.execute_sync(job)
    calls = _index_calls(transport)
    assert {row['thscode'] for row in calls} == set(sync.INDEX_NAMES)
    assert len(calls) == 4
    assert {row['start'] for row in calls} == {sync.midnight_ms('2026-10-20')}
    assert {row['end'] for row in calls} == {sync.midnight_ms('2026-10-21')-1}
    after = json.loads(path.read_bytes())
    assert after['files']['index-000001.SH.json'] == before['files']['index-000001.SH.json']
    assert result['coverage']['index_tail_windows']['000001.SH']['expected_count'] == 1
    reference = get_market().reference()['indices']['000001.SH']
    assert reference[-2] == previous and reference[-1]['close'] == 3011.0


def test_latest_target_with_short_index_response_does_not_advance_existing_generation(transport, monkeypatch):
    monkeypatch.setattr(sync, 'now_china', lambda: datetime(2026, 10, 16, 18, tzinfo=sync.CHINA))
    initial = sync.execute_sync(start_job())
    initial_snapshot = initial['data_status']['snapshot_id']
    monkeypatch.setattr(sync, 'now_china', lambda: datetime(2026, 10, 20, 18, tzinfo=sync.CHINA))
    request = transport.request

    def short_tail(path, params=None):
        payload = request(path, params)
        if path == '/api/a-share-index/prices/historical':
            payload['data']['item'] = payload['data']['item'][1:]
        return payload

    monkeypatch.setattr(transport, 'request', short_tail)
    job = _increment()
    with pytest.raises(ValueError, match='近期指数缺少市场交易日'):
        sync.execute_sync(job)
    assert get_market().status()['snapshot_id'] == initial_snapshot


def test_star50_legacy_prepublication_prefix_uses_the_accepted_calendar_evidence():
    days=['2019-12-30','2019-12-31','2020-07-22','2020-07-23','2020-07-24','2020-07-27']
    prefixes={symbol:_bars(*days[:-1]) for symbol in sync.INDEX_NAMES}
    prefixes['000688.SH']=_bars(*days[3:-1])
    provenance={'indices':{'000688.SH':{
        'matches_bulk':True,'full_window':False,'start':'2020-07-23',
        'prehistory_not_covered':['2019-12-30','2020-07-23'],
    }}}
    with pytest.raises(ValueError,match='内部缺口'):
        sync.index_tail_windows(prefixes,days[0],days[-1],days,'2020-07-27')
    scope=sync.index_tail_windows(prefixes,days[0],days[-1],days,'2020-07-27',provenance=provenance)['000688.SH']
    assert scope['retained_begin']=='2020-07-23' and scope['start']=='2020-07-27'
    source={'code':0,'data':{'thscode':'000688.SH','interval':'1d','item':[
        {'date_ms':sync.midnight_ms(days[-1]),'open_price':100,'high_price':102,'low_price':99,
         'close_price':101,'volume':123,'turnover':456}
    ]}}
    merged=sync.merge_retained_index(source,'000688.SH',prefixes['000688.SH'],days[0],days[-1],days,
                                     scope['start'],plan_version=sync.INDEX_TAIL_PLAN,history_begin=scope['retained_begin'])
    assert len(merged['data']['item'])==3
    prefixes['000688.SH']=_bars(days[3],days[-1])
    with pytest.raises(ValueError,match='内部缺口'):
        sync.index_tail_windows(prefixes,days[0],days[-1],days,'2020-07-27',provenance=provenance)


def test_tail_rejects_changed_prior_reference_even_when_dates_remain_unchanged(transport, monkeypatch):
    original=sync.execute_sync(start_job())['data_status']['snapshot_id']
    monkeypatch.setattr(sync,'now_china',lambda:datetime(2026,10,20,18,tzinfo=sync.CHINA))
    transport.calls.clear()
    job=_increment()
    declared=sync._prior_index_reference(original)
    assert len(declared[1])==64
    raw=sync.data_dir()/'published'/original/'reference.json'
    raw.write_bytes(raw.read_bytes()+b'\n')
    with pytest.raises(ValueError,match='指数参考文件SHA'):
        sync.execute_sync(job)
    assert _index_calls(transport)==[] and get_market().status()['snapshot_id']==original
