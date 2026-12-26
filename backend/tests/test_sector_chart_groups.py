"""Fuyao's documented batch envelope, exercised only with local, synthetic transport."""
from copy import deepcopy
import json
from types import SimpleNamespace

import pytest

from app.adapters import providers
from app.services import sector_chart_batch as batch, sector_charts as charts
from app.services.sector_history import HISTORY_PATH
from app.services.task_service import TaskCancelled, TaskPaused
from test_sector_charts import Adapter, Market, DAY
from test_provider_connection_scope import transport

BATCH = providers.SECTOR_TAIL_BATCH_VERSION
PATH = providers.SECTOR_TAIL_BATCH_PATH


class Sources:
    def __init__(self, market, transform=None):
        self.market = market
        self.transform = transform
        self.calls = []
        self.responses = []
        self.single = Adapter(market)

    def request(self, path, params):
        self.calls.append((path, dict(params)))
        if path == HISTORY_PATH:
            return self.single.request(path, params)
        assert path == PATH
        codes = params['thscodes'].split(',')
        assert len(set(codes)) == len(codes) and 2 <= len(codes) <= 10
        assert set(params) == {'thscodes','start','end','interval'} and params['interval'] == '1d'
        groups = []
        for code in codes:
            single = {**params, 'thscode':code}
            del single['thscodes']
            bars = self.single.request(HISTORY_PATH, single)['data']['item']
            groups.append({'thscode':code, 'timestamp': bars[-1]['date_ms'], 'item':bars})
        payload = {'code':0,'message':'success','data':{'interval':'1d','adjust':None,'item':groups}}
        if self.transform:
            self.transform(payload)
        self.responses.append(payload)
        return payload


def seed(market, count, *, ends=None):
    codes = [f'{885001+i:06d}.TI' for i in range(count)]
    market.ref['industry_catalog'] = []
    market.ref['concept_catalog'] = [{'thscode':code, 'name':f'合成{index}'} for index,code in enumerate(codes)]
    for index, code in enumerate(codes):
        day = market.days[ends[index] if ends else -2] if not ends or ends[index] is not None else None
        if day:
            plan = charts.plan_sector_chart(market, code, day)
            charts.collect_sector_chart(market, plan, Adapter(market))
    return codes


def fake_clock(monkeypatch):
    clock = SimpleNamespace(now=10)
    clock.monotonic = lambda: clock.now
    clock.sleep = lambda delay: setattr(clock, 'now', clock.now+delay)
    monkeypatch.setattr(providers,'time',clock)
    monkeypatch.setattr(batch,'time',clock)
    return clock


@pytest.fixture
def daily(tmp_path,monkeypatch):
    monkeypatch.setattr(charts,'published_dir',lambda: tmp_path/'published')
    monkeypatch.setattr(charts,'_source_today',lambda: DAY)
    monkeypatch.setenv('SHIXU_SECTOR_TAIL_BATCH','1')
    fake_clock(monkeypatch)
    return Market(start='2026-09-15')


def collect(market, source, *, version=BATCH, **opts):
    plan = batch.plan_sector_chart_batch(market, DAY, 'increment', request_policy_version=version)
    return batch.collect_sector_chart_batch(market, plan, source, **opts)


def leaf(market, code):
    record, _ = charts._read_cached(charts.plan_sector_chart(market, code, DAY), market.calendar())
    root = charts._root()
    merge = json.loads((root / record['raw_artifact']).read_bytes())
    return json.loads((root / merge['tail']['artifact']).read_bytes())


def test_one_group_one_unmodified_raw_object_every_leaf_and_reader_verifies(daily, monkeypatch):
    codes = seed(daily, 10)
    source = Sources(daily)
    report = collect(daily, source)
    coverage = report['coverage']
    assert coverage['complete'] and coverage['downloaded_rows'] == 10
    assert coverage['grouped_request_count'] == coverage['request_count'] == coverage['tail_request_count'] == 1
    assert coverage['grouped_code_count'] == 10 and coverage['maximum_inflight'] == 1
    assert coverage['request_interval_anchor'] == 'transport-finish' and coverage['request_interval_seconds'] == 1.2
    assert source.calls == [(PATH, {'thscodes': ','.join(codes), 'interval':'1d',
        'start':charts._midnight(DAY), 'end':charts._midnight(DAY)+86400000-1})]
    tails = [leaf(daily, code) for code in codes]
    assert len({(tail['raw_artifact'],tail['raw_sha256']) for tail in tails}) == 1
    path = charts._root() / tails[0]['raw_artifact']
    assert json.loads(path.read_bytes()) == source.responses[0]
    for code, tail in zip(codes, tails, strict=True):
        assert tail['source_request']['batch_codes'] == codes
        assert tail['source_request']['topic_code'] == code and tail['source_request']['endpoint'] == PATH
    monkeypatch.delenv('SHIXU_SECTOR_TAIL_BATCH')
    assert batch.read_sector_chart_batch_report(daily, DAY, 'increment')['sha256'] == report['sha256']
    monkeypatch.setattr(charts,'_source_today',lambda: '2035-10-20')
    hit = collect(daily, source)
    assert hit['coverage']['cache_hit_count'] == 10 and len(source.calls) == 1
    plan = charts.plan_sector_chart(daily,codes[0],DAY)
    cal = daily.calendar()
    stamps = {charts._midnight(day):day for day in cal}
    assert charts.read_cached_closes(plan,cal,stamps,{DAY}).points[DAY] == tails[0]['bars'][0]['close']
    with pytest.raises(ValueError, match='签名'):
        charts.normalize_sector_chart(source.responses[0],dict(plan,start=DAY),cal,
                                      {**tails[0]['source_request'],'signature':'corrupt'})
    path.write_bytes(b'{}')
    with pytest.raises(ValueError, match='SHA'):
        charts.read_cached_closes(plan, cal, stamps, {DAY})
    with pytest.raises(ValueError, match='SHA'):
        leaf(daily,codes[-1])


def test_only_same_window_grouped_other_dates_new_and_cached_are_separate(daily):
    codes = seed(daily, 8, ends=[-3,-1,-2,-3,None,-2,-4,-2])
    source = Sources(daily)
    report = collect(daily,source)
    assert report['coverage']['cache_hit_count'] == 1 and report['coverage']['full_request_count'] == 1
    assert report['coverage']['request_count'] == 4 and report['coverage']['tail_request_count'] == 3
    assert report['coverage']['grouped_request_count'] == 2 and report['coverage']['grouped_code_count'] == 5
    assert [p.get('thscodes',p.get('thscode')) for _,p in source.calls] == [
        ','.join([codes[0],codes[3]]), ','.join([codes[2],codes[5],codes[7]]), codes[4], codes[6]]
    assert [p['start'] for _,p in source.calls] == [charts._midnight(daily.days[i]) for i in (-2,-1,0,-3)]
    assert [item['topic_code'] for item in report['items']] == codes


@pytest.mark.parametrize('bad', ['empty','missing','no-time','no-list','wrong-code','bad-ohlc','date','null-time','duplicate-row'])
def test_bad_or_missing_group_stays_unknown_and_only_miss_retried(daily,bad):
    codes = seed(daily,4)
    def alter(payload):
        groups = payload['data']['item']
        group = groups[2]
        if bad == 'missing':groups.pop(2)
        elif bad == 'empty':group.update(timestamp=None,item=[])
        elif bad == 'no-time':del group['timestamp']
        elif bad == 'no-list':group['item'] = {}
        elif bad == 'wrong-code':group['item'][0]['thscode'] = codes[0]
        elif bad == 'bad-ohlc':group['item'][0]['low_price'] = 1e9
        elif bad == 'date':group['item'][0]['date_ms'] = charts._midnight(daily.days[-2])
        elif bad == 'null-time':group['timestamp'] = None
        elif bad == 'duplicate-row':group['item'].append(group['item'][0].copy())
    source = Sources(daily, alter)
    partial = collect(daily, source)
    assert not partial['complete'] and len(source.calls) == 1
    assert len(partial['items']) == 3 and len(partial['failures']) == 1
    failure = partial['failures'][0]
    assert failure['topic_code'] == codes[2] and failure['requested']
    assert not (charts._root()/'accepted/fuyao/sector-chart'/f'{DAY}-{codes[2]}.json').exists()
    source.transform = None
    assert collect(daily,source)['complete']
    assert len(source.calls) == 2 and source.calls[-1][0] == HISTORY_PATH
    assert source.calls[-1][1]['thscode'] == codes[2]


@pytest.mark.parametrize('bad', ['duplicate','extra','reordered','adjust','interval','envelope','oversized'])
def test_whole_group_rejects_ambiguous_envelope_or_mixed_identity(daily, bad):
    seed(daily,3)
    def alter(payload):
        groups = payload['data']['item']
        if bad == 'duplicate':groups[1] = deepcopy(groups[0])
        elif bad == 'extra':groups[2]['thscode'] = '999999.TI'
        elif bad == 'reordered':groups.reverse()
        elif bad == 'adjust':payload['data']['adjust'] = 'forward'
        elif bad == 'interval':payload['data']['interval'] = '1m'
        elif bad == 'envelope':payload['code'] = 1001
        elif bad == 'oversized':payload['message'] = 'x' * (charts.MAX_ARTIFACT_BYTES + 1)
    source = Sources(daily,alter)
    result = collect(daily,source)
    assert not result['items'] and len(source.calls) == 1
    assert len(result['failures']) == 3 and all(error['requested'] for error in result['failures'])


@pytest.mark.parametrize('reason',[401,403,429,2001,2003,4001])
def test_refusal_stops_next_batch_and_still_verifies_cached_codes(daily,reason):
    codes = seed(daily,13, ends=[-2]*12+[-1])
    def deny(_):
        if reason < 1000:
            raise providers.ProviderError('controlled refusal',status=reason)
        raise providers.ProviderError('controlled refusal',code=reason)
    source = Sources(daily,deny)
    result = collect(daily,source)
    assert len(source.calls) == 1
    assert [row['topic_code'] for row in result['items']] == [codes[12]]
    coverage = result['coverage']
    assert coverage['failed_count'] == 10 and coverage['unrequested_count'] == 2
    assert [row['requested'] for row in result['failures']] == [True]*10 + [False]*2
    assert coverage['cache_hit_count'] == 1


@pytest.mark.parametrize('exc',[TaskCancelled, TaskPaused, ValueError])
def test_no_publication_after_interruption_before_first_leaf(daily,exc):
    seed(daily,12)
    source = Sources(daily)
    def stop():
        if source.calls:raise exc('controlled stop')
    with pytest.raises(exc,match='controlled stop'):
        collect(daily, source, guard=stop)
    assert len(source.calls) == 1
    assert not (charts._root()/'accepted/fuyao/sector-chart-increment-batch').exists()
    assert not (charts._root()/'accepted/fuyao/sector-chart-tail').exists()


def test_pause_after_one_leaf_retains_only_validated_prefix(daily):
    codes = seed(daily,4)
    source = Sources(daily)
    def stop(*args):
        if args[-1]['completed_count']==1:raise TaskPaused()
    with pytest.raises(TaskPaused):
        collect(daily, source, progress=stop)
    assert len(source.calls) == 1
    assert not (charts._root()/'accepted/fuyao/sector-chart-increment-batch').exists()
    result = collect(daily, source)
    assert result['coverage']['cache_hit_count']==1 and result['complete']
    assert source.calls[-1][1]['thscodes']==','.join(codes[1:])


def test_grouped_scope_frozen_only_by_explicit_grant_and_unavailable_on_public_site(daily,monkeypatch):
    seed(daily,2)
    source = Sources(daily)
    assert providers.new_sector_tail_policy()==BATCH
    monkeypatch.setenv('SHIXU_HOSTED','1')
    assert providers.new_sector_tail_policy()==providers.SECTOR_TAIL_PACING_VERSION
    disabled = collect(daily,source)
    assert disabled['coverage']['unrequested_count']==2 and not source.calls
    monkeypatch.delenv('SHIXU_HOSTED')
    monkeypatch.delenv('SHIXU_SECTOR_TAIL_BATCH')
    assert providers.new_sector_tail_policy()==providers.SECTOR_TAIL_PACING_VERSION
    disabled = collect(daily,source)
    assert disabled['coverage']['unrequested_count']==2 and not source.calls
    monkeypatch.setenv('SHIXU_SECTOR_TAIL_BATCH','1')
    assert collect(daily,source,version=providers.SECTOR_TAIL_PACING_VERSION)['complete']
    assert [path for path,_ in source.calls]==[HISTORY_PATH,HISTORY_PATH]


def test_710_board_transport_budget_serial_throttle_and_revoke(transport,monkeypatch):
    clock, clients, calls, _ = transport
    clock['latency'] = .25
    adapter = providers.ProviderClient('fuyao','fixture')
    with pytest.raises(providers.ProviderError):
        adapter.request(PATH)
    monkeypatch.setenv('SHIXU_SECTOR_TAIL_BATCH','1')
    with providers.sector_tail_request_scope(providers.SECTOR_TAIL_PACING_VERSION):
        with pytest.raises(providers.ProviderError):
            adapter.request(PATH)
    assert not calls
    with providers.provider_connection_scope(), providers.sector_tail_request_scope(BATCH) as pacing:
        for index in range(71):
            source = ','.join(f'{885001+index*10+j}.TI' for j in range(10))
            adapter.request(PATH, {'thscodes':source,'interval':'1d','start':1,'end':2})
        monkeypatch.delenv('SHIXU_SECTOR_TAIL_BATCH')
        with pytest.raises(providers.ProviderError):
            adapter.request(PATH)
    assert len(calls) == pacing.attempts == 71 and len(clients) == 1 and clients[0].is_closed
    assert all(b[0]-a[0] >= 1.45-1e-9 for a,b in zip(calls,calls[1:]))
    assert calls[-1][0]-calls[0][0] == pytest.approx(70*1.45)


@pytest.mark.parametrize('status,code',[(401,None),(403,None),(429,None),(200,2001),(200,2003),(200,4001),(200,'4001')])
def test_actual_adapter_refusals_never_retried(transport,monkeypatch,status,code):
    _, _, calls, responses = transport
    monkeypatch.setenv('SHIXU_SECTOR_TAIL_BATCH','1')
    responses.append((status,{'code':code,'data':None}))
    with providers.provider_connection_scope(), providers.sector_tail_request_scope(BATCH) as pacing:
        adapter = providers.ProviderClient('fuyao','fixture')
        for path in [PATH, PATH, HISTORY_PATH]:
            with pytest.raises(providers.ProviderError):
                adapter.request(path)
    assert len(calls) == pacing.attempts == 1


def test_actual_adapter_transient_retries_share_response_clock_and_guard(transport,monkeypatch):
    clock, _, calls, responses = transport
    monkeypatch.setenv('SHIXU_SECTOR_TAIL_BATCH','1')
    clock['latency'] = .17
    responses.extend([(503,{}),(500,{})])
    with providers.provider_connection_scope(), providers.sector_tail_request_scope(BATCH) as pacing:
        adapter = providers.ProviderClient('fuyao','fixture')
        adapter.request(PATH)
        adapter.request(HISTORY_PATH)
        assert [round(b[0]-a[0],2) for a,b in zip(calls,calls[1:])] == [2.17,4.17,1.37]
        assert len(calls)==pacing.attempts==4
    def stop():
        if len(calls)>4:raise TaskCancelled()
    with pytest.raises(TaskCancelled):
        with providers.sector_tail_request_scope(BATCH,stop):
            responses.append((503,{}))
            adapter.request(PATH)
    assert len(calls)==5


def test_new_initial_group_only_for_matching_grant_preserves_one_raw_and_cache(daily, monkeypatch):
    codes = seed(daily, 11, ends=[None]*11)
    monkeypatch.delenv('SHIXU_SECTOR_TAIL_BATCH')
    policy = providers.SECTOR_INITIAL_BATCH_VERSION
    plan = batch.plan_sector_chart_batch(daily, DAY, initial_batch=policy)
    source = Sources(daily)
    assert batch.collect_sector_chart_batch(daily, plan, source)['coverage']['unrequested_count'] == 11
    assert source.calls == []
    monkeypatch.setenv('SHIXU_SECTOR_INITIAL_BATCH', '1')
    report = batch.collect_sector_chart_batch(daily, plan, source)
    assert report['coverage']['collection_complete']
    assert report['coverage']['grouped_code_count'] == 10
    assert [x[0] for x in source.calls] == [PATH, HISTORY_PATH]
    assert len(set(x['raw_sha256'] for x in report['items'])) == 2
    assert [x['topic_code'] for x in report['items']] == codes
    assert batch.read_sector_chart_batch_report(daily, DAY)['sector_initial_batch'] == policy
    monkeypatch.delenv('SHIXU_SECTOR_INITIAL_BATCH')
    assert batch.collect_sector_chart_batch(daily, plan, source)['coverage']['cache_hit_count'] == 11
    assert len(source.calls) == 2
    with pytest.raises(ValueError):
        batch.plan_sector_chart_batch(daily, DAY, mode='increment', initial_batch=policy)


def test_initial_batch_skip_cache_stop_and_old_frozen_plan(daily, monkeypatch):
    codes = seed(daily, 4, ends=[None]*4)
    monkeypatch.setenv('SHIXU_SECTOR_INITIAL_BATCH', '1')
    plan = batch.plan_sector_chart_batch(daily, DAY)
    source = Sources(daily)
    def stop(*args):
        if args[-1]['completed_count'] == 1:
            raise TaskPaused()
    with pytest.raises(TaskPaused):
        batch.collect_sector_chart_batch(daily, plan, source, progress=stop)
    assert [p for p,_ in source.calls] == [HISTORY_PATH]
    frozen = batch.plan_sector_chart_batch(daily, DAY, initial_batch=providers.SECTOR_INITIAL_BATCH_VERSION)
    report = batch.collect_sector_chart_batch(daily, frozen, source)
    assert report['coverage']['cache_hit_count'] == 1
    assert source.calls[-1][1]['thscodes'] == ','.join(codes[1:])
    assert report['coverage']['collection_complete']
