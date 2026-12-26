"""Exercise the real scheduler and worker with synthetic source responses in isolated stores."""
from datetime import datetime, timedelta
import json

import duckdb
import httpx
import pytest
from fastapi import HTTPException

from app import core, worker
from app.services import (automatic_tasks as auto, close_plan as plan, close_sources as sources,
                          increment_access, stock_notices, sync_clock, sync_progress, task_service as tasks)
from app.services.sync_service import midnight_ms
from test_automatic_tasks import scheduled as scheduled, DAY, actual_jobs


def configure(enabled=True, at='15:30'):
    return auto.configure({'noon': {'enabled': False, 'time': '12:05'},
                           'after_close': {'enabled': enabled, 'time': at, 'plan': plan.PLAN}})


def tick(clock, at):
    clock[0] = datetime.fromisoformat(DAY + 'T' + at + '+08:00')
    return auto.AutomaticReviewScheduler().tick()['created']


def run(identifier):
    job = tasks.claim_next('fixture')
    assert job['job_id'] == identifier
    worker.dispatch(job)
    return tasks.task_view(identifier)


def publish(identifier=None):
    if not identifier:
        identifier = tasks.create_task('source_check', {}, request_key='synthetic-head')['job_id']
    path = core.published_dir() / 'market-test.json'
    core.atomic_json(path, {'day': DAY})
    core.publish_snapshot(module='daily_raw', job_id=identifier, start='2026-10-27', end=DAY,
                          artifacts=[{'object_key': path.name, 'sha256': core.hash_file(path),
                                      'byte_count': path.stat().st_size, 'row_count': 1}],
                          lineage={'market_snapshot_id': 'fixture-market'})
    tasks.finish(identifier)


def test_early_is_observation_only_and_no_source_before_1530(scheduled, monkeypatch):
    source, clock = scheduled
    with pytest.raises(HTTPException) as error:
        configure(at='15:29')
    assert error.value.status_code == 422
    assert configure()['after_close']['time'] == '15:30'
    assert not tick(clock, '15:29:59') and not source.calls
    (identifier,) = tick(clock, '15:30')
    assert not tick(clock, '15:30:59') and len(source.calls) == 1
    seen = []

    def indices(path, params, *, before_attempt, max_attempts):
        before_attempt()
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
        assert max_attempts == 1 and params['start'] == midnight_ms(DAY)
        seen.append(params['thscode'])
        return {'data': {'item': [{'date_ms': midnight_ms(DAY), 'open_price': 1, 'high_price': 2,
                                    'low_price': 1, 'close_price': 2, 'turnover': 30, 'volume': 20}]}}

    def tail(kind, path):
        assert kind == 'daily-k-10d'
        seen.append(kind)
        with duckdb.connect(':memory:') as con:
            con.execute(f"""COPY (SELECT * FROM (VALUES ('600001.SH'), ('000001.SZ'), ('920001.BJ')) t(thscode)
                CROSS JOIN (SELECT 'CNY' currency, '1d' AS "interval", 'none' adjusted, {midnight_ms(DAY)} date_ms,
                1 open_price, 1 low_price, 2 high_price, 2 close_price, 10 volume, 20 turnover)) TO '{path}' (FORMAT PARQUET)""")

    monkeypatch.setattr(source, 'request', indices)
    monkeypatch.setattr(source, 'download', tail, raising=False)
    assert run(identifier)['status'] == 'partial'
    assert len(seen) == 5
    for at in ('15:45', '16:15'):
        (identifier,) = tick(clock, at)
        assert run(identifier)['status'] == 'partial'
    assert len(seen) == 5
    assert not tick(clock, '16:59:59')
    assert tasks.initialization_state()['data_end'] < DAY
    assert {r['kind'] for r in actual_jobs()} == {'source_check'}
    assert not list(core.work_dir().glob('close-probe-*'))
    assert not sync_progress.session()['active']


def test_split_root_preserves_chain_and_allows_safe_reads_and_edits(scheduled):
    source, clock = scheduled
    configure()
    (identifier,) = tick(clock, '17:00')
    params = tasks.task_view(identifier)['parameters']
    assert params['close_plan'] == plan.PLAN and params['sync_completion_date'] == DAY
    assert params['data_chain_version'] == 'sector-charts-increment-v1'
    assert 'dragon_tiger_policy' not in params
    assert not sync_progress.session()['active']
    assert not increment_access._access('GET', '/api/v1/market/desk')
    assert not increment_access._access('PATCH', '/api/v1/watchlist/item')
    assert increment_access._access('DELETE', '/api/v1/sources/fuyao')
    with pytest.raises(HTTPException):
        sync_progress.acknowledge(request_key=auto.request_key('after_close', DAY))
    assert not sync_progress.settle_background()
    assert not tick(clock, '17:01')
    with core.connect() as db:
        assert sync_progress.lock_record(db)['background']
    tasks.finish(identifier, 'failed', 'synthetic gap')
    sync_progress.worker_released(identifier)
    assert sync_progress.settle_background()['status'] == 'failed'
    assert not tick(clock, '17:15')
    with core.connect() as db:
        assert not sync_progress.lock_record(db)
        stages = {r[0] for r in db.execute('SELECT stage FROM job_event WHERE job_id=?', (identifier,))}
    assert 'post_close_settled' in stages and 'increment_session_acknowledged' not in stages


def test_usable_market_precedes_later_workers_and_only_one_dragon_request(scheduled):
    _, clock = scheduled
    configure()
    (identifier,) = tick(clock, '17:00')
    activity = tasks.task_activity(DAY)
    assert activity['post_close']['running'] and activity['post_close']['published_date'] < DAY
    assert not activity['read_revisions']['market_locked']
    job = tasks.claim_next('fixture')
    assert job['job_id'] == identifier
    publish(identifier)
    plan.after_publication(job)
    plan.after_publication(job)
    assert not tick(clock, '17:01') and not sync_progress.settle_background()
    activity = tasks.task_activity(DAY)
    bar = activity['post_close']
    assert bar['published_date'] == DAY and bar['running'] and bar['root_id'] == identifier
    assert bar['checks']['dragon']['slot'] == '17:00'
    assert len(bar['ids']) == 2 and activity['active_count'] == 1
    assert not activity['read_revisions']['market_locked'] and not sync_progress.session()['active']


def test_worker_settles_only_after_the_last_child_and_does_not_ack_for_user(scheduled):
    _, clock = scheduled
    tick(clock, '17:00')
    root = tasks.create_task('increment', {'interaction': 'background-v1', 'sync_completion_date': DAY,
                             'increment_session_version': sync_progress.LOCK_VERSION}, request_key='fixture-background')
    identifier = root['job_id']
    publish(identifier)
    assert not sync_progress.settle_background()
    child = tasks.create_task('source_check', {}, request_key='fixture-check')['job_id']
    with core.connect() as db:
        tasks.append_event(db, identifier, 'followup_queued', 'fixture', details={'next_task_id': child})
    assert not sync_progress.settle_background()
    tasks.finish(child)
    assert sync_progress.settle_background()['status'] == 'succeeded'
    assert not sync_progress.settle_background()
    with core.connect() as db:
        assert not sync_progress.lock_record(db)
        stages = [r[0] for r in db.execute('SELECT stage FROM job_event WHERE job_id=?', (identifier,))]
    assert stages.count('post_close_settled') == 1 and 'increment_session_acknowledged' not in stages
    status = tasks.task_activity(DAY)['post_close']
    assert not status['running'] and status['finished'] == status['total'] == 2


def test_missed_slots_are_coalesced_and_old_configuration_never_expands(scheduled):
    source, clock = scheduled
    publish()
    auto.configure({'noon': {'enabled': False, 'time': '12:05'}, 'after_close': {'enabled': True, 'time': '17:00'}})
    assert not tick(clock, '20:34') and not source.calls
    configure()
    (identifier,) = tick(clock, '20:34')
    assert tasks.task_view(identifier)['parameters']['slot'] == '20:30'
    assert not tick(clock, '20:59')
    configure(False)
    assert run(identifier)['status'] == 'partial'
    assert not tick(clock, '21:00')
    configure()
    assert not tick(clock, '21:01')
    assert not tick(clock, '23:59')
    assert len(source.calls) == 1
    assert not tick(clock, '00:01')


@pytest.mark.parametrize('action', ['cancel', 'expired', 'no_calendar'])
def test_stop_expiry_and_calendar_fences(scheduled, action, monkeypatch):
    source, clock = scheduled
    configure()
    if action == 'no_calendar':
        source.days.remove(DAY)
        assert not tick(clock, '15:30') and not tick(clock, '17:00') and not tick(clock, '20:30')
        assert len(source.calls) == 1 and not actual_jobs()
        return
    (identifier,) = tick(clock, '15:30')
    if action == 'cancel':
        tasks.change_task(identifier, 'cancel')
        assert not tick(clock, '15:45') and not tick(clock, '17:00')
        with pytest.raises(HTTPException):
            tasks.change_task(identifier, 'retry')
    else:
        clock[0] += timedelta(minutes=15)
        monkeypatch.setattr(sources, 'probe', lambda *_: pytest.fail('expired request'))
        assert run(identifier)['status'] == 'partial'
    with pytest.raises(HTTPException):
        tasks.create_task('source_check', {'operation': plan.OPERATION})


def test_dragon_empty_then_complete_only_missing_requests(scheduled, monkeypatch):
    from test_dragon_tiger import Market, Provider, Public, board
    from app.services import dragon_tiger as dragon
    provider, public = Provider(), Public()
    market = Market([DAY])
    first = True
    original = provider.request

    def fetch(path, params):
        if first:
            return {'code': 0, 'data': {**board(DAY)['data'], 'count': 0, 'stock_count': 0, 'stock_items': []}}
        return original(path, params)

    monkeypatch.setattr(provider, 'request', fetch)
    missing = dragon.collect_for_market(market, DAY, adapter=provider, public=public, scheduled=True)
    assert not missing['accepted_days'] and missing['failures']
    assert not dragon.Store().day(dragon.Store().index(), DAY)
    first = False
    accepted = dragon.collect_for_market(market, DAY, adapter=provider, public=public, scheduled=True)
    assert accepted['accepted_days'] == 1
    replay = dragon.collect_for_market(market, DAY, adapter=provider, public=public, scheduled=True)
    assert replay['reused_days'] == 1 and not replay['requested_components']


def test_three_evening_receipts_visible_without_market_republish(scheduled, monkeypatch):
    source, clock = scheduled
    publish()
    configure()
    original = source.request
    symbol = '000818.SZ'
    monkeypatch.setattr(plan, '_symbols', lambda *_: [symbol])
    calls = []

    def monitor(path, params=None, *, before_attempt, **kwargs):
        if path.endswith('trading-days'):
            return original(path, params, before_attempt=before_attempt)
        assert 'abnormal-monitor-list' in path
        before_attempt()
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
        calls.append('monitor')
        if len(calls) == 5:
            return {'data': {'item': []}}
        return {'data': {'item': [{'thscode': symbol, 'monitor_label': 'fixture'}],
                         'pagination': {'total': 1}}}

    monkeypatch.setattr(source, 'request', monitor)
    collector = stock_notices.source.collect
    monkeypatch.setattr(stock_notices.source, '_directory', None)

    def collect(symbol, day, *, guard):
        calls.append('notice')
        count = 1 if len(calls) <= 2 else 2
        def reply(request):
            if request.url.path == stock_notices.source.IDENTITIES:
                return httpx.Response(200, json={'stockList': [{'code': symbol[:6], 'orgId': 'gssz02'}]})
            rows = [{'announcementId': str(121 + i), 'secCode': symbol[:6], 'orgId': 'gssz02',
                     'announcementTime': midnight_ms(day), 'announcementTitle': 'test'} for i in range(count)]
            return httpx.Response(200, json={'totalAnnouncement': count, 'announcements': rows})
        return collector(symbol, day, guard=guard, transport=httpx.MockTransport(reply))

    monkeypatch.setattr(stock_notices.source, 'collect', collect)
    previous = tasks.initialization_state()
    for index, at in enumerate(plan.EVENING):
        (identifier,) = tick(clock, at)
        result = run(identifier)
        assert result['status'] == ('partial' if index == 2 else 'succeeded')
        with core.connect() as db:
            detail = next(sources._accepted(db, DAY, 'evening', plan.RESULT))[1]
            assert detail['new_or_changed'] == (1 if index < 2 else 0)
            assert detail['official'] == 'unavailable'
            view = stock_notices.preview(db, symbol, DAY, 'fixture-market')
            assert view['available'] and len(view['items']) == min(2, index + 1)
        assert not tick(clock, at)
    assert tasks.initialization_state() == previous
    assert sources.monitor(DAY)['abnormal_fetched_at'][11:16] == '20:30'
    assert not sources.monitor('2026-10-28')
    from app.services import market_history
    monkeypatch.setattr(market_history, '_archive_index',
                        lambda **_: {'entries': [], 'listed_generations': [], 'failure_count': 0, 'truncated': False})
    next_day = '2026-10-30'
    head = {'data_end': next_day, 'snapshot_id': 'fixture-market-next'}
    latest, coverage = market_history.resolve_reference('abnormal', next_day, head, {}, latest=True)
    assert latest['abnormal_observed_date'] == DAY and coverage['source_observed_date'] == DAY
    strict, coverage = market_history.resolve_reference('abnormal', next_day, head, {})
    assert not strict.get('abnormal') and not coverage['selected_date_available']
    assert coverage['available_dates'] == [DAY]
    assert calls == ['monitor', 'notice'] * 3
    assert not tick(clock, '21:01')


@pytest.mark.parametrize('case,checked,attempts,issue', [
    ('empty', 3, 3, None), ('foreign', 2, 3, '核验'), ('ambiguous', 2, 2, '核验'),
    ('inconsistent', 2, 3, '核验'), ('limited', 0, 1, '限流'), ('transport', 0, 1, '来源'),
    ('cooldown', 0, 0, '冷却'), ('cache', 0, 1, '暂存'),
])
def test_evening_isolates_symbol_gaps_and_stops_on_source_errors(
        scheduled, monkeypatch, case, checked, attempts, issue):
    from urllib.parse import parse_qs
    _, clock = scheduled
    publish()
    configure()
    roster = ['000818.SZ', '600001.SH', '600002.SH']
    monkeypatch.setattr(plan, '_symbols', lambda *_: roster)
    monkeypatch.setattr(sources, '_monitor', lambda *_: 15)
    monkeypatch.setattr(stock_notices.source, '_directory', None)
    monkeypatch.setattr(stock_notices, '_cooldown', lambda db: case == 'cooldown')
    collector, calls = stock_notices.source.collect, []

    def reply(request):
        if request.url.path == stock_notices.source.IDENTITIES:
            entries = [{'code': stock[:6], 'orgId': 'org' + stock[:6]} for stock in roster]
            if case == 'ambiguous':
                entries.append({'code': roster[0][:6], 'orgId': 'ambiguous'})
            return httpx.Response(200, json={'stockList': entries})
        code, org = parse_qs(request.content.decode())['stock'][0].split(',')
        calls.append(code)
        if code == roster[0][:6]:
            if case == 'limited':
                return httpx.Response(429)
            if case == 'transport':
                raise httpx.ConnectError('private-fixture-do-not-log')
            if case in ('empty', 'inconsistent'):
                return httpx.Response(200, json={'totalAnnouncement': 0, 'totalRecordNum': int(case != 'empty'),
                                                 'announcements': None, 'totalpages': 0, 'hasMore': False})
            if case == 'foreign':
                org = 'other'
        item = {'announcementId': '123', 'secCode': code, 'orgId': org,
                'announcementTime': midnight_ms(DAY), 'announcementTitle': 'fixture'}
        return httpx.Response(200, json={'totalAnnouncement': 1, 'announcements': [item]})

    def fetch(symbol, day, *, guard):
        return collector(symbol, day, guard=guard, transport=httpx.MockTransport(reply))

    def fail_store(*args):
        raise OSError('private-fixture-do-not-log')

    monkeypatch.setattr(stock_notices.source, 'collect', fetch)
    if case == 'cache':
        monkeypatch.setattr(stock_notices.cache, 'store', fail_store)
    (identifier,) = tick(clock, '21:00')
    assert run(identifier)['status'] == ('succeeded' if checked == 3 else 'partial')
    assert len(calls) == attempts
    status = tasks.task_activity(DAY)['post_close']['checks']['evening']
    assert status['notices_checked'] == checked and status['notices_planned'] == 3
    assert status['new_or_changed'] == min(2, checked)
    if issue:
        assert issue in status['notice_issue']
    else:
        assert not status.get('notice_issue')
    with core.connect() as db:
        assert not db.execute("SELECT 1 FROM job_event WHERE details_json LIKE '%private-fixture%'").fetchone()
        for i, symbol in enumerate(roster):
            item = stock_notices.preview(db, symbol, DAY, 'fixture-market')
            assert item['available'] == (checked == 3 or (checked == 2 and i > 0))
            if checked and (i or case == 'empty'):
                assert item['complete'] and len(item['items']) == int(i > 0)
    assert not tick(clock, '21:00:45')


def test_full_evening_roster_retains_empty_first_and_reuses_first_verified_batch(scheduled, monkeypatch):
    from urllib.parse import parse_qs
    _, clock = scheduled
    publish()
    configure()
    roster = [f'{n:06}.SZ' for n in range(1, plan.NOTICE_LIMIT + 1)]
    monkeypatch.setattr(plan, '_symbols', lambda *_: roster)
    monkeypatch.setattr(sources, '_monitor', lambda *_: 15)
    monkeypatch.setattr(stock_notices.source, '_directory', None)
    collector, queried, directories = stock_notices.source.collect, [], []

    def reply(request):
        if request.url.path == stock_notices.source.IDENTITIES:
            directories.append(True)
            return httpx.Response(200, json={'stockList': [
                {'code': s[:6], 'orgId': 'org' + s[:6]} for s in roster]})
        code, org = parse_qs(request.content.decode())['stock'][0].split(',')
        queried.append(code)
        if code == roster[0][:6]:
            return httpx.Response(200, json={'totalAnnouncement': 0, 'totalRecordNum': 0,
                                             'hasMore': False, 'announcements': None, 'totalpages': 0})
        if len(queried) == len(roster) + 3:
            return httpx.Response(403)
        row = {'announcementId': '1' + code, 'secCode': code, 'orgId': org,
               'announcementTime': midnight_ms(DAY), 'announcementTitle': 'synthetic notice'}
        return httpx.Response(200, json={'totalAnnouncement': 1, 'announcements': [row]})

    def fetch(symbol, day, *, guard):
        return collector(symbol, day, guard=guard, transport=httpx.MockTransport(reply))

    monkeypatch.setattr(stock_notices.source, 'collect', fetch)
    (first,) = tick(clock, '20:00')
    assert run(first)['status'] == 'succeeded'
    assert queried == [s[:6] for s in roster]
    first_status = tasks.task_activity(DAY)['post_close']['checks']['evening']
    assert first_status['notices_checked'] == 30 and first_status['new_or_changed'] == 29
    (second,) = tick(clock, '20:30')
    assert run(second)['status'] == 'partial'
    second_status = tasks.task_activity(DAY)['post_close']['checks']['evening']
    assert second_status['notices_checked'] == 2 and second_status['new_or_changed'] == 0
    assert '拒绝' in second_status['notice_issue']
    assert len(queried) == 33 and len(directories) == 1
    with core.connect() as db:
        for i, symbol in enumerate(roster):
            saved = stock_notices.preview(db, symbol, DAY, 'fixture-market')
            assert saved['available'] and len(saved['items']) == int(i != 0)
