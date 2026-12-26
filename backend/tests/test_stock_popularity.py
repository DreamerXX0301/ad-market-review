"""Stock popularity contracts. Synthetic sources never leave the isolated test root."""
from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
import runpy
import subprocess
import sys

import pytest
import httpx
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import core, worker
from app.adapters.providers import ProviderClient, ProviderError
from app.hosted import restricted
from app.main import app
from app.services import source_service, task_service as tasks, sync_clock
from app.services.fuyao_review import store
from app.services.stock_popularity import collect, history, jobs, model, sources
from test_platform import isolated as isolated

DAY = '2026-10-20'
API = '/api/v1/market/stock-popularity'
KEY = 'private-stock-popularity-test-key'
CODES = [f'{n:06d}.SZ' for n in range(1, 109)]
DAYS = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-19', DAY]


def board(codes):
    return {'items': [{'instrument_id': code, 'rank': n, 'name': f'合成{code[:6]}'}
                      for n, code in enumerate(codes, 1)]}


def trio():
    return {key: board(CODES[:30]) for key in model.SOURCES}


def test_compare_is_ordered_equal_weight_and_uses_displayed_tenths():
    old, new = trio(), trio()
    for key, position in zip(('ths', 'em', 'cls'), (11, 1, 9)):
        items = new[key]['items']
        items[0]['instrument_id'], items[position - 1]['instrument_id'] = (
            items[position - 1]['instrument_id'], items[0]['instrument_id'])
    row = next(r for r in model.compare(new, old) if r['instrument_id'] == CODES[0])
    assert list(row['ranks']) == ['ths', 'em', 'cls']
    assert row['score'] == 80 and row['delta'] == -20 and row['count'] == 3
    assert [row['ranks'][k]['score'] for k in model.SOURCES] == [66.7, 100, 73.3]
    assert row['ranks']['cls']['moves'] == -8
    assert row['ranks']['ths']['delta'] == -33.3
    # 33.3 -> 26.7, not a rounded unquantized difference.
    assert model._entry(23, 21, True, True) == ('down', -2, -6.6)
    assert model._entry(6, 16, True, True) == ('up', 10, 33.3)


def test_missing_prefix_is_unknown_and_confirmed_exit_is_not_zero():
    old, new = trio(), trio()
    old.pop('ths')
    row = model.compare(new, old)[0]
    assert row['score'] == 100 and row['delta'] is None
    assert row['ranks']['ths']['state'] is None and row['ranks']['em']['delta'] == 0
    short = {**new, 'cls': board(CODES[1:20])}
    row = model.compare(short, new)[0]
    assert row['score'] is None and row['ranks']['cls']['state'] is None and not row['out']
    shifted = {k: board(CODES[1:31]) for k in new}
    shifted['em'] = board([*CODES[1:31], CODES[0]])
    result = {r['instrument_id']: r for r in model.compare(shifted, new)}
    assert result[CODES[0]]['out'] and result[CODES[0]]['score'] is None
    assert result[CODES[0]]['ranks']['em']['rank'] is None
    assert result[CODES[0]]['ranks']['em']['state'] == 'out'
    assert result[CODES[0]]['ranks']['em']['score'] is None
    assert result[CODES[30]]['new'] and result[CODES[30]]['delta'] is None
    shifted['ths'] = board(CODES[:30])
    row = model.compare(shifted, new)[0]
    assert row['count'] == 1 and row['score'] == 33.3 and row['delta'] == -66.7


@pytest.mark.parametrize('bad', [
    [{'instrument_id': CODES[0], 'rank': True}],
    [{'instrument_id': CODES[0], 'rank': 2}],
    [{'instrument_id': '000001', 'rank': 1}],
    [{'instrument_id': CODES[0], 'rank': 1, 'heat': '-9'}],
    [{'instrument_id': CODES[0], 'rank': 1}, {'instrument_id': CODES[0], 'rank': 2}],
    [{'instrument_id': CODES[0], 'rank': 1}, {'instrument_id': CODES[1], 'rank': 1}],
])
def test_invalid_rankings_rejected(bad):
    with pytest.raises(ValueError):
        model.checked_items('ths', bad)


def test_eastmoney_trims_after_rank_validation_and_keeps_response_evidence():
    rows = [{'sc': 'SZ' + symbol[:6], 'rk': rank} for rank, symbol in enumerate(CODES[:100], 1)]
    payload = {'status': 0, 'code': 0, 'data': rows[::-1]}
    data = sources.eastmoney(payload)
    assert [r['instrument_id'] for r in data['items']] == CODES[:30]
    assert data['source_sha256'] == core.digest(payload)
    assert len(sources.eastmoney({**payload, 'data': rows[:27]})['items']) == 27
    payload['data'][0]['rk'] = 99
    with pytest.raises(ValueError):
        sources.eastmoney(payload)


def test_legacy_eastmoney_archive_is_verified_in_full_but_compared_as_top_30(case):
    now = int(case.now.timestamp() * 1000)
    saved = {}
    for slot, codes in [('08:00', CODES[:100]), ('09:00', CODES[1:101])]:
        boards = {key: sources.empty('缺档') for key in model.SOURCES}
        boards['em'].update(items=model.checked_items('em', board(codes)['items']), error=None)
        sha = model.save(DAY, slot, 'auto', boards)
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            store.bind(db, model.slot_key(DAY, slot), {'sha': sha, 'at_ms': now, 'mode': 'auto'})
        saved[slot] = sha
    view = case.get(slot='09:00')
    rows = {row['instrument_id']: row['ranks']['em'] for row in view['items']}
    assert view['boards']['em']['total'] == 30 and view['boards']['em']['previous_complete']
    assert set(rows) == set(CODES[:31])
    assert rows[CODES[0]]['state'] == 'out' and rows[CODES[0]]['rank'] is None
    assert rows[CODES[30]]['state'] == 'new' and rows[CODES[30]]['previous_rank'] is None
    assert len(model.load(DAY, '09:00', saved['09:00'])['boards']['em']['items']) == 100


def test_parsers_keep_the_correct_venue_and_skip_nonstock_rows():
    data = sources.eastmoney({'status': 0, 'code': 0, 'data': [
        {'sc': 'SH600002', 'rk': 2}, {'sc': 'SZ000001', 'rk': 1}]})
    assert [r['instrument_id'] for r in data['items']] == ['000001.SZ', '600002.SH']
    assert data['source_ms'] is None
    sample = '''<div class="hot-list-box">
      <div class="hot-list-item"><div class="hot-number">1</div><div class="hot-list-right-box">
      <div class="openapp" data-openapplink="cailianpressopen://open?stock_id=sz000001">
      <div class="w-46p">测试首位</div></div>
      <div class="openapp" data-openapplink="cailianpressopen://open?stock_id=sh600002">关联股</div>
      </div></div></div><div class="information-list-box"><div class="hot-list-item">资讯</div></div>'''
    cls = sources.cls_page(sample.encode())
    assert len(cls['items']) == 1 and cls['items'][0]['name'] == '测试首位'
    assert cls['items'][0]['instrument_id'] == CODES[0]
    with pytest.raises(ValueError):
        sources.cls_page(sample.replace('sz000001', 'bad').encode())


@pytest.mark.parametrize('platform', ['darwin', 'linux', 'win32'])
def test_cls_uses_one_isolated_render_and_rechecks_grant(platform, monkeypatch):
    calls = []
    def run(command, **options):
        assert calls == ['guard']
        calls.append('launch')
        assert command[-1] == sources.CLS_URL and options == {
            'stdin': subprocess.DEVNULL, 'stdout': subprocess.PIPE, 'stderr': subprocess.DEVNULL,
            'timeout': 22, 'check': False}
        if platform == 'darwin':
            assert command[:3] == ['/usr/bin/osascript', '-l', 'JavaScript']
            assert Path(command[3]).name == 'cls_webkit.js' and Path(command[3]).is_file()
        else:
            assert command[0] == 'test-chromium' and '--dump-dom' in command
            profile = next(s.split('=', 1)[1] for s in command if s.startswith('--user-data-dir='))
            assert Path(profile).is_dir() and not list(Path(profile).iterdir())
            calls.append(Path(profile))
        return subprocess.CompletedProcess(command, 1, stdout=b'unverified', stderr=b'private')
    monkeypatch.setattr(sources.sys, 'platform', platform)
    monkeypatch.setattr(sources, 'browser', lambda: 'test-chromium')
    monkeypatch.setattr(sources.subprocess, 'run', run)
    result = collect._request('cls', {}, lambda: calls.append('guard'))
    assert result['items'] == [] and result['error'] == '财联社公开热股榜暂时无法打开'
    assert calls[:2] == ['guard', 'launch']
    if platform != 'darwin':
        assert not calls[2].exists()


@pytest.mark.skipif(sys.platform != 'darwin', reason='Uses the built-in macOS WebKit renderer')
def test_macos_webkit_waits_for_dynamic_list_without_network(monkeypatch, tmp_path):
    page = tmp_path / 'local.html'
    items = ''.join(
        f'<div class="hot-list-item"><div class="hot-number">{i}</div><div class="hot-list-right-box">'
        f'<div class="openapp" data-openapplink="cailianpressopen://open?stock_id=sz{i:06d}">'
        f'<div class="w-46p">测试股票{i}</div></div></div></div>' for i in range(1, 31))
    # Thirty placeholder rows must not be accepted as a populated list.
    skeleton = '<div class="hot-list-item"><div class="hot-number"></div></div>' * 30
    page.write_text('<!DOCTYPE html><meta charset="utf-8"><body><div class="hot-list-box">'
                    + skeleton + '</div>'
                    '<script>setTimeout(() => {document.querySelector(".hot-list-box").innerHTML = '
                    + json.dumps(items) + '}, 850)</script>', encoding='utf-8')
    monkeypatch.setattr(sources, 'CLS_URL', page.as_uri())
    data = sources.cls({}, lambda: None)
    assert [row['instrument_id'] for row in data['items']] == CODES[:30]
    assert data['items'][29]['name'] == '测试股票30'


def test_slots_are_same_day_and_bounded():
    assert model.HOURS == tuple(f'{hour:02d}:00' for hour in range(24))
    for i, slot in enumerate(model.HOURS):
        for suffix, expected in [('00:00', slot), ('04:59', slot), ('05:00', f'manual-{i:02d}'),
                                 ('59:59', f'manual-{i:02d}')]:
            assert model.current_slot(datetime.fromisoformat(f'{DAY}T{i:02d}:{suffix}')) == expected
        assert model.previous(slot) == (model.HOURS[i-1] if i else None)
    assert model.previous('manual-12') is None
    for slot in ['24:00', '0:00', '00:01', 'manual-24']:
        with pytest.raises(ValueError):
            model.slot_key(DAY, slot)


class FakeMarket:
    def __init__(self):
        self.days = []

    def status(self):
        return {'ready': True, 'data_end': DAY, 'snapshot_id': 'frozen-test-market'}

    def calendar(self):
        return DAYS

    def reference(self):
        return {'master': {s: {'kind': 'stock', 'name': '合成股票'} for s in CODES},
                'pool_history': {
                    DAY: {'limitup': [{'thscode': CODES[0], 'continue_day_cnt': 2, 'limit_up_reason': '收盘才有'}]},
                    DAYS[-2]: {'breakpool': [{'thscode': CODES[0]}], 'limitup': []},
                }}

    def popularity_quotes(self, symbols, day):
        self.days.append(day)
        return {(d, symbol): {'close': 9, 'change_pct': None, 'traded': True, 'high': 10}
                for d in DAYS if d <= day for symbol in symbols}


class Case:
    def __init__(self):
        self.api = TestClient(app)
        self.hits = []
        self.market = FakeMarket()
        self.set(9)

    def set(self, hour, minute=0, *, day=DAY):
        self.now = datetime.fromisoformat(day).replace(hour=hour, minute=minute, tzinfo=sync_clock.CHINA)

    def post(self, key='request'):
        return self.api.post(API + '/jobs', json={'request_key':key, 'date':DAY})

    def get(self, **params):
        response = self.api.get(API, params={'date':DAY, **params})
        assert response.status_code == 200, response.text
        assert 'no-store' in response.headers['cache-control'] and KEY not in response.text
        return response.json()

    def run(self, owner='test'):
        job = tasks.claim_next(owner)
        assert job and json.loads(job['parameters_json'])['operation'] == model.OPERATION
        worker.dispatch(job)
        return tasks.task_view(job['job_id'])

    def hit(self, source):
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
        self.hits.append(source)

    def enabled(self):
        return self.api.put(API + '/plan', json={'enabled':True, 'revision':0})

    def calendar(self, days=None):
        with core.connect() as db:
            store.bind(db, jobs.CALENDAR, {'state':'ready', 'date':DAY, 'source_id':'fuyao',
                        'source_sha256':'c' * 64, 'days':days or DAYS})


@pytest.fixture
def case(isolated, monkeypatch):
    current = Case()
    source_service.configure('fuyao', {'api_key':KEY})
    monkeypatch.setattr(sync_clock, 'now_china', lambda: current.now)
    monkeypatch.setattr(core, 'now_ms', lambda: int(current.now.timestamp()*1000))
    monkeypatch.setattr(tasks, 'now_ms', core.now_ms)
    monkeypatch.setattr(core, 'get_market', lambda: current.market)

    def fake_ths(self, path, params, **options):
        assert self.key == KEY and self.source_id == 'fuyao'
        assert path == sources.THS_PATH and params == {'period':'hour', 'limit':30}
        assert options['max_attempts'] == 1
        options['before_attempt']()
        current.hit('ths')
        return {'code':0, 'data':{'timestamp':core.now_ms()-500,
                'item':[{'thscode':s,'name':'合成股票','rank':i,'heat':str(301-i)}
                        for i,s in enumerate(CODES[:30],1)]}}

    def fake_em(url, **options):
        assert url == sources.EM_URL and options['json']['pageSize'] == 30
        current.hit('em')
        return httpx.Response(200,request=httpx.Request('POST',url),
                              json={'code':0,'status':0,'data':[{'sc':'SZ'+s[:6],'rk':n}
                              for n,s in enumerate(CODES[:100],1)]})

    def fake_cls(plan, guard):
        guard()
        current.hit('cls')
        return sources._result('cls', board(CODES[:30])['items'], 'd'*64)

    monkeypatch.setattr(ProviderClient, 'request', fake_ths)
    monkeypatch.setattr(httpx, 'post', fake_em)
    monkeypatch.setattr(sources, 'cls', fake_cls)
    return current


def test_real_queue_behind_read_only_route_and_strict_dates(case):
    empty = case.get()
    assert empty['items'] == [] and empty['plan'] == {'enabled':False, 'revision':0}
    assert not case.hits and case.post().status_code == 200 and not case.hits
    assert case.post().status_code == 200 and case.post('other').status_code == 409
    assert case.run()['status'] == 'succeeded'
    assert case.hits == ['ths','em','cls']
    view = case.get()
    assert view['source_order'] == ['ths','em','cls'] and view['slot'] == '09:00'
    assert view['quote_date'] == DAYS[-2] and len(view['items']) == 30
    assert view['items'][0]['score'] == 100 and view['items'][0]['delta'] is None
    assert view['items'][0]['events'][0]['kind'] == 'breakpool'
    assert view['items'][0]['events'][0]['from_high_pct'] == pytest.approx(-10)
    assert len(view['items'][0]['events']) == 1 and case.hits == ['ths','em','cls']
    case.set(10)
    assert case.post('next').status_code == 200
    case.run()
    assert case.get()['items'][0]['delta'] == 0
    case.set(15)
    assert case.post('close').status_code == 200
    case.run()
    view = case.get()
    assert view['quote_date'] == DAY and view['items'][0]['events'][0]['reason'] == '收盘才有'
    assert view['items'][0]['delta'] is None
    assert case.get(slot='09:00')['quote_date'] == DAYS[-2]
    assert case.post().status_code == 200 and len(case.hits) == 9
    assert case.get(slot='14:00')['items'] == []


def test_missing_input_isolated_no_fallback_to_dummy_or_other_time(case, monkeypatch):
    def failure(*args, **kwargs):
        raise ProviderError(KEY, 429)
    monkeypatch.setattr(ProviderClient, 'request', failure)
    assert case.post().status_code == 200
    job = case.run()
    assert job['status'] == 'partial' and KEY not in json.dumps(job)
    row = case.get()['items'][0]
    assert row['score'] is None and row['ranks']['ths']['rank'] is None
    assert row['ranks']['em']['rank'] == 1 and row['ranks']['cls']['rank'] == 1
    assert case.hits == ['em','cls']


def test_full_calendar_day_allows_one_capture_per_hour_and_separate_manual_samples(case):
    assert not jobs.tick()
    assert case.enabled().status_code == 200 and not case.hits
    assert case.enabled().status_code == 409
    # A verified holiday still has all 24 slots. The clock leaves one minute
    # for the synthetic provider timestamp to belong to the new date.
    case.calendar([DAYS[-2], '2026-10-21'])
    assert case.get()['trading'] is False
    for hour in range(24):
        case.set(hour, 1)
        assert jobs.tick() and not jobs.tick()
        assert case.run()['status'] == 'succeeded'
        assert not jobs.tick()
        case.set(hour, 5)
        assert not jobs.tick()
        assert case.post(f'manual-{hour}').status_code == 200
        assert case.run()['status'] == 'succeeded'
    view = case.get()
    assert view['hours'] == list(model.HOURS)
    assert len(view['slots']) == 48 and not view['can_capture']
    assert [s['id'] for s in view['slots'] if s['mode'] == 'auto'] == list(reversed(model.HOURS))
    assert view['slot'] == 'manual-23' and view['previous'] is None
    assert case.get(slot='00:00')['items'][0]['delta'] is None
    assert case.get(slot='09:00')['previous'] == '08:00'
    assert case.get(slot='14:00')['quote_date'] == DAYS[-2]
    for slot in ('15:00', '16:00', '23:00'):
        selected = case.get(slot=slot)
        assert selected['quote_date'] == DAY and selected['items'][0]['delta'] == 0
    assert case.get(slot='manual-00')['quote_date'] == DAYS[-2]
    assert case.hits == ['ths', 'em', 'cls'] * 48


def test_first_auto_slot_waits_one_minute_for_source_date_and_only_runs_once(case):
    case.enabled()
    case.set(0)
    assert not jobs.tick()
    case.now = case.now.replace(second=59, microsecond=999999)
    assert not jobs.tick() and not case.hits and not case.get()['job']
    case.set(0, 1)
    assert jobs.tick() and not jobs.tick()
    assert case.run()['status'] == 'succeeded'
    case.set(0, 4)
    assert not jobs.tick() and case.get()['slot'] == '00:00'
    case.set(0, 5)
    assert not jobs.tick()
    case.set(1)
    assert jobs.tick() and case.run()['status'] == 'succeeded'
    assert case.get()['previous'] == '00:00' and case.hits == list(model.SOURCES) * 2


def test_manual_midnight_capture_keeps_valid_sources_and_rejects_yesterdays_list(case):
    case.enabled()
    case.set(0)
    assert case.post().status_code == 200
    # The fixture returns a sample stamped 500 ms earlier, still yesterday.
    assert case.run()['status'] == 'partial'
    view = case.get()
    assert view['slot'] == '00:00' and view['previous'] is None
    assert view['boards']['ths']['total'] == 0 and DAYS[-2] in view['boards']['ths']['error']
    assert view['boards']['em']['total'] == 30 and view['boards']['cls']['total'] == 30
    case.set(0, 1)
    assert not jobs.tick() and case.hits == list(model.SOURCES)


def test_weekend_hours_and_midnight_have_independent_day_keys_and_no_overnight_delta(case):
    case.enabled()
    case.calendar([DAY, '2026-10-26'])
    for day, hour in [('2026-10-24', 23), ('2026-10-25', 0), ('2026-10-25', 1),
                      ('2026-10-25', 23), ('2026-10-26', 0)]:
        case.set(hour, 1, day=day)
        assert jobs.tick()
        assert case.run()['status'] == 'succeeded'
        assert not jobs.tick()
        result = case.get(date=day)
        assert result['slot'] == f'{hour:02d}:00'
        assert result['trading'] is (day == '2026-10-26')
        assert result['quote_date'] == DAY
        assert result['items'][0]['delta'] == (0 if hour == 1 else None)
        if hour == 0:
            assert result['previous'] is None and len(result['slots']) == 1
    assert case.hits == list(model.SOURCES) * 5


def test_legacy_grants_still_require_their_original_hours_and_calendar(case):
    case.enabled()
    case.calendar()
    legacy = {'mode': 'auto', 'date': DAY, 'slot': '09:00', 'version': model.VERSION,
              'sources': list(model.SOURCES), 'operation': model.OPERATION, 'revision': 1,
              'source_id': 'popularity-public', 'calendar_sha256': 'c' * 64}
    with core.connect() as db:
        jobs.validate_grant(db, legacy, DAY)
        with pytest.raises(HTTPException):
            jobs.validate_grant(db, {**legacy, 'calendar_sha256': 'a' * 64}, DAY)
        with pytest.raises(HTTPException):
            jobs.validate_grant(db, {**legacy, 'schedule': 'unknown'}, DAY)
        case.set(23)
        with pytest.raises(HTTPException):
            jobs.validate_grant(db, {**legacy, 'slot': '23:00'}, DAY)
    assert not case.hits


def test_late_or_revoked_task_never_contacts_provider(case):
    case.enabled()
    case.calendar()
    assert jobs.tick()
    request = tasks.claim_next('attempt')
    assert case.api.put(API+'/plan', json={'enabled': False, 'revision': 1}).status_code == 200
    with pytest.raises(ValueError, match='计划已关闭或修订'):
        worker.dispatch(request)
    assert not case.hits and not case.get()['items']


def test_cancel_after_provider_return_cannot_publish(case, monkeypatch):
    def cancel(plan, guard):
        guard()
        with core.connect() as db:
            task_id = jobs.job_for(db, DAY, '09:00')['task_id']
        tasks.change_task(task_id, 'cancel')
        return sources.empty('停止')

    monkeypatch.setattr(sources, 'em', cancel)
    case.post()
    with pytest.raises(tasks.TaskCancelled):
        case.run()
    assert case.get()['items'] == []
    with core.connect() as db:
        assert not db.execute("SELECT 1 FROM platform_setting WHERE key GLOB 'stock-popularity-v1:pending:*'").fetchone()
    assert case.hits == ['ths']


def test_off_hour_collection_is_independent_and_bound_to_today(case):
    case.set(14,35)
    assert case.api.post(API+'/jobs',json={'date':'2026-10-19','request_key':'yesterday'}).status_code==409
    assert case.post().status_code==200
    case.run()
    data=case.get()
    assert data['slot']=='manual-14' and not data['previous']
    assert case.post('again').status_code==409
    assert case.api.get(API,params={'date':'2026-02-30'}).status_code==422
    assert case.api.get(API,params={'date':DAY,'slot':'../secret'}).status_code==422
    assert case.api.post(API+'/jobs',json={'date':DAY,'request_key':'bad','slot':'09:00'}).status_code==422


def test_checksum_and_missing_file_are_not_readable(case):
    case.post()
    case.run()
    with core.connect() as db:
        ref=store.head(db,model.slot_key(DAY,'09:00'))
    path=model._path(ref['sha'])
    path.write_text('{}')
    assert case.get()['warnings'] and not case.get()['items']
    path.unlink()
    assert case.get()['warnings'] and not case.get()['items']


def test_no_calendar_or_ths_credential_needed_for_hourly_public_boards(case, monkeypatch):
    case.enabled()
    case.set(2, 1)
    monkeypatch.setattr(source_service, 'configured', lambda *args: False)
    with monkeypatch.context() as scope:
        scope.setattr(jobs, 'receipt', lambda *args: pytest.fail('热榜调度不读取交易日历'))
        assert jobs.tick()
        request = tasks.claim_next('no-calendar')
        plan = json.loads(request['parameters_json'])
        assert plan['schedule'] == jobs.SCHEDULE and 'calendar_sha256' not in plan
        worker.dispatch(request)
        assert not jobs.tick()
    assert case.hits == ['em', 'cls']
    view = case.get()
    assert view['trading'] is None and view['slots'][0]['status'] == 'partial'
    assert view['slot'] == '02:00' and view['items'][0]['score'] is None


def test_late_evening_job_cannot_roll_over_or_consume_the_next_day(case):
    case.enabled()
    case.set(23, 4)
    assert jobs.tick()
    case.set(0, 1, day='2026-10-21')
    # Even with a fresh lease, the previous day's queued task has expired.
    job = tasks.claim_next('old')
    with pytest.raises(ValueError, match='未跨档采集'):
        worker.dispatch(job)
    tasks.finish(job['job_id'], 'failed', lease_owner=job['lease_owner'])
    assert not case.hits and jobs.tick()
    assert case.run()['status'] == 'succeeded'
    assert case.get(date='2026-10-21')['slot'] == '00:00'
    assert not case.get()['slots'] and case.hits == list(model.SOURCES)


def test_public_instance_and_unauthorized_inputs_are_rejected(case, monkeypatch):
    for action,path in [('GET',API), ('POST',API+'/jobs'), ('PUT',API+'/plan')]:
        assert restricted(action,path)
    monkeypatch.setenv('SHIXU_HOSTED','1')
    assert case.api.get(API,params={'date':DAY}).status_code==403
    assert case.post().status_code==403
    assert case.enabled().status_code==403
    assert not jobs.tick() and not case.hits


def test_noon_axis_preserves_missing_dates_short_boards_and_publication_cutoff(case, monkeypatch):
    def archived(n, hour=12):
        items = model.checked_items('ths', board(CODES[:n])['items'])
        return {'items': items, 'received_ms': int(case.now.replace(hour=hour).timestamp() * 1000)}

    noon = {d: archived(30) for d in DAYS}
    noon.pop(DAYS[-4])
    noon[DAYS[-3]] = archived(11)
    monkeypatch.setattr(history, 'noon_records', lambda dates, warnings: noon)
    case.set(10)
    case.post()
    assert case.run()['status'] == 'succeeded'
    morning = case.get()
    assert morning['noon_sessions'] == [
        {'date': d, 'total': n} for d, n in zip(DAYS[-6:-1], [30, 30, None, 11, 30])]
    assert all(h['date'] < DAY for row in morning['items'] for h in row['noon_history'])
    case.set(15)
    case.post('close')
    assert case.run()['status'] == 'succeeded'
    evening = case.get()
    assert evening['noon_sessions'] == [
        {'date': d, 'total': n} for d, n in zip(DAYS[-5:], [30, None, 11, 30, 30])]
    row = next(r for r in evening['items'] if r['instrument_id'] == CODES[0])
    assert row['noon_history'][2]['previous_rank'] is None
    assert row['noon_history'][-1]['previous_rank'] == 1
    assert case.get(slot='10:00')['noon_sessions'] == morning['noon_sessions']
    assert case.hits == ['ths', 'em', 'cls'] * 2


def test_noon_requires_previous_market_day_and_never_bridges_gap():
    items=board(CODES[:30])
    for row in items['items']:
        row['heat']='200'
    archives={DAYS[0]:items,DAYS[2]:items,DAYS[3]:items}
    values=history.noon_history(DAYS[:4],archives)[CODES[0]]
    assert values[0]['previous_rank']==1 and values[1]['previous_rank'] is None


def test_restore_disabled_even_if_review_plan_was_never_set(case, monkeypatch):
    scripts = Path(__file__).resolve().parents[2]/'scripts'
    monkeypatch.syspath_prepend(str(scripts))
    restore = runpy.run_path(str(scripts/'restore.py'))
    case.enabled()
    with core.connect() as db:
        assert restore['disable_switch_automation'](db,core.now_ms(),model.CONFIG)
        assert jobs.config(db)=={'enabled':False,'revision':2}

def test_event_time_preserves_observed_precision_and_date():
    assert history._clock('09:51', DAY) == '09:51'
    assert history._clock('13:51:39', DAY) == '13:51:39'
    assert history._clock('25:10', DAY) is None
    instant = datetime.fromisoformat(DAY + 'T10:23:12').replace(tzinfo=sync_clock.CHINA)
    assert history._clock(int(instant.timestamp() * 1000), DAY) == '10:23:12'
    assert history._clock(int(instant.timestamp() * 1000), DAYS[-2]) is None


def test_interrupted_provider_reserved_once_and_recovery_reuses_previous_result(case, monkeypatch):
    def interrupted(plan, guard):
        guard()
        case.hit('cls')
        raise RuntimeError('进程在请求中断开')
    monkeypatch.setattr(sources, 'cls', interrupted)
    task_id = case.post().json()['task_id']
    with pytest.raises(RuntimeError, match='进程'):
        case.run()
    with core.connect() as db:
        db.execute("UPDATE job SET lease_expires_at_ms=? WHERE job_id=?", (core.now_ms() - 1, task_id))
    assert case.run('recovery')['status'] == 'partial'
    assert case.hits == ['ths', 'em', 'cls']
    view = case.get()
    assert view['boards']['em']['total'] == 30 and '不重复' in view['boards']['cls']['error']
    with core.connect() as db:
        assert not store.head(db, jobs.checkpoint(task_id))
    with pytest.raises(HTTPException) as exc:
        tasks.change_task(task_id, 'retry')
    assert exc.value.status_code == 409


def test_pause_resume_expiration_and_checkpoint_cleanup(case, monkeypatch):
    task_id = case.post().json()['task_id']
    def pause(plan, guard):
        guard()
        tasks.change_task(task_id, 'pause')
        return sources.empty('已暂停')
    monkeypatch.setattr(sources, 'em', pause)
    with pytest.raises(tasks.TaskPaused):
        case.run()
    assert tasks.claim_next('other') is None
    with core.connect() as db:
        assert store.head(db, jobs.checkpoint(task_id))['ths']['items']
    case.set(9,5)
    with pytest.raises(HTTPException) as exc:
        tasks.change_task(task_id, 'resume')
    assert exc.value.status_code == 409 and not case.get()['items']
    tasks.change_task(task_id, 'cancel')
    assert case.hits == ['ths']
    with core.connect() as db:
        assert not store.head(db, jobs.checkpoint(task_id))


def test_late_inflight_worker_stops_and_never_relabels_slot(case, monkeypatch):
    def late(plan, guard):
        guard()
        case.set(9, 5)
        return sources.empty('已过时')
    monkeypatch.setattr(sources, 'em', late)
    case.set(9, 4)
    case.now = case.now.replace(second=59)
    task_id = case.post().json()['task_id']
    job = tasks.claim_next('late')
    with pytest.raises(ValueError, match='未跨档采集'):
        worker.dispatch(job)
    tasks.finish(task_id, 'failed', lease_owner=job['lease_owner'])
    with core.connect() as db:
        assert not store.head(db, jobs.checkpoint(task_id))
    assert case.hits == ['ths'] and case.get()['slots'] == []


def test_reject_older_ths_timestamp_and_timeout_preserves_other_board(case, monkeypatch):
    def stale(*args, **kwargs):
        return {'code': 0, 'data': {'timestamp': core.now_ms() - 3600001, 'item': []}}
    def timeout(*args):
        raise subprocess.TimeoutExpired('browser', 22)
    monkeypatch.setattr(ProviderClient, 'request', stale)
    monkeypatch.setattr(sources, 'cls', timeout)
    case.post()
    assert case.run()['status'] == 'partial'
    result = case.get()
    assert '时间' in result['boards']['ths']['error']
    assert '超时' in result['boards']['cls']['error']
    assert result['boards']['em']['complete'] and not result['items'][0]['score']


def test_archives_follow_explicit_backup_restore_and_reject_missing_or_altered_files(case, monkeypatch, tmp_path):
    scripts = Path(__file__).resolve().parents[2] / 'scripts'
    monkeypatch.syspath_prepend(str(scripts))
    backup = runpy.run_path(str(scripts / 'backup.py'))
    restore = runpy.run_path(str(scripts / 'restore.py'))
    case.enabled()
    case.post()
    case.run()
    bundle, target = tmp_path / 'bundle', tmp_path / 'restored'
    with core.connect() as db:
        pointer = store.head(db, model.slot_key(DAY, '09:00'))
        files = backup['stock_popularity_files'](db, core.published_dir())
    path = model._path(pointer['sha'])
    assert list(files) == [model.VERSION + '/' + path.name]
    backup['perform_backup'](core.data_dir(), bundle)
    report = restore['perform_restore'](bundle, target)
    assert report['stock_popularity_disabled'] is True
    assert (target / 'published' / model.VERSION / path.name).read_bytes() == path.read_bytes()
    with core.connect() as db:
        assert jobs.config(db)['enabled']
        path.write_bytes(b'{}')
        with pytest.raises(ValueError, match='differs'):
            backup['stock_popularity_files'](db, core.published_dir())
        path.unlink()
        with pytest.raises(ValueError, match='Missing'):
            backup['stock_popularity_files'](db, core.published_dir())

def test_bad_pointer_does_not_hide_other_slots_or_allow_overwrite(case):
    case.post()
    case.run()
    case.set(10)
    with core.connect() as db:
        store.bind(db, model.slot_key(DAY, '10:00'), {'at_ms': 'bad', 'mode': 'manual'})
    view = case.get()
    assert view['slot'] == '09:00' and view['warnings'] and not view['can_capture']
    assert case.get(slot='10:00')['items'] == []
    assert case.post('second').status_code == 409


def test_published_calendar_can_be_reused_without_another_daily_request(case):
    case.enabled()
    with core.connect() as db:
        store.bind(db, jobs.news_plan.CALENDAR_KEYS[0], {
            'state': 'failed', 'last_ready': {'state': 'ready', 'date': DAYS[-2], 'source_id': 'fuyao',
                                              'source_sha256': 'd' * 64, 'days': DAYS}})
    assert case.get()['trading'] is True and jobs.tick()
    assert case.run()['status'] == 'succeeded'
    assert case.hits == ['ths', 'em', 'cls']


def test_missing_ths_authorization_is_not_an_empty_or_successful_list(case, monkeypatch):
    monkeypatch.setattr(source_service, 'configured', lambda *a: False)
    assert case.get()['ths_gap']
    case.post()
    assert case.run()['status'] == 'partial'
    view = case.get()
    assert not view['boards']['ths']['complete'] and view['boards']['ths']['error'] == view['ths_gap']
    assert view['items'][0]['score'] is None
    assert case.hits == ['em', 'cls']


def test_published_quote_requires_a_traded_session(case, monkeypatch):
    def suspended(symbols, day):
        return {(day, CODES[0]): {'close': 9, 'change_pct': 0, 'traded': False, 'high': 9}}
    monkeypatch.setattr(case.market, 'popularity_quotes', suspended)
    case.post()
    case.run()
    first = case.get()['items'][0]
    assert first['close'] is first['change_pct'] is None
    assert not first['events'] and first['score'] == 100


def test_empty_install_can_see_dates_without_initializing_or_requesting(isolated):
    result = TestClient(app).get(API, params={'date': DAY})
    assert result.status_code == 200
    body = result.json()
    assert not body['items'] and not body['slots'] and body['quote_date'] is None
    assert not body['plan']['enabled']
    with core.connect() as db:
        assert not db.execute('SELECT 1 FROM job').fetchone()
