"""The real receipt, cache, scheduling and API paths with offline provider transports."""
from datetime import datetime
import json
from pathlib import Path

from cryptography.fernet import Fernet
import pytest

from app import core, worker
from app.adapters import stock_notices as primary
from app.adapters.providers import ProviderClient, ProviderError, quota_day
from app.adapters.research_public import AnnouncementDataError
from app.infrastructure.credentials import CredentialStore
from app.services import (close_plan, close_sources, company_materials, notice_fallback as backup, read_revisions,
                          source_service as sources, stock_notices as recent, stock_prepare,
                          stock_view_cache as cache, task_service as tasks)
from app.services.fuyao_review import store
from app.services.fuyao_review.collect import collect_section
from app.services.sync_clock import CHINA
from test_automatic_tasks import scheduled as scheduled
from test_close_plan import DAY as EVENING, configure, publish, run as run_evening, tick
from test_platform import isolated as isolated
from test_stock_notices import (DAY, PARAMS, PATH, SETTINGS, SYMBOL, desk as desk, local as local,
                                consume, create, raw, read, request, run)
from test_stock_tape import Market

KEY = 'test-only-notice-credential'


def row(seq='9001', day=DAY, **extra):
    return {'seq': seq, 'date': day, 'title': '测试公司：股票交易异常波动公告',
            'pc_url': 'http://news.10jqka.com.cn/field/sn/' + day.replace('-', '') + '/' + seq + '.shtml',
            **extra}


def install(monkeypatch, day=DAY):
    monkeypatch.setenv('SHIXU_NOTICE_FALLBACK', '1')
    master = Path(CredentialStore().master_path)
    if not master.exists():
        master.write_bytes(Fernet.generate_key())
    sources.configure('fuyao', {'api_key': KEY, 'enabled': True})
    stamp = int(datetime.fromisoformat(day + 'T20:00:00').replace(tzinfo=CHINA).timestamp() * 1000)
    monkeypatch.setattr(core, 'now_ms', lambda: stamp)
    monkeypatch.setattr(cache, 'now_ms', lambda: stamp)
    calls = []
    data = {'items': [row(day=day)], 'next_ctime': '1.27000E9'}

    def fetch(client, path, params, *, before_attempt, max_attempts, timeout):
        assert client.source_id == 'fuyao' and client.key == KEY
        assert path == '/api/news/notice/list' and (max_attempts, timeout) == (1, 4)
        assert params == {'thscode': params['thscode'], 'ctime': '0', 'limit': 20}
        before_attempt()
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')  # No network inside either API or worker's transaction.
        calls.append(params['thscode'])
        if callback := data.get('hook'):
            callback()
        if failure := data.get('failure'):
            raise failure
        return {'code': 0, 'data': {k: v for k, v in data.items() if k != 'hook'}}

    monkeypatch.setattr(ProviderClient, 'request', fetch)
    return calls, data


def refusal(*args, **kwargs):
    raise ProviderError('do-not-log ' + KEY, 429)


def trigger(desk):
    market, client, *_ = desk
    queued = request(market, client).json()
    assert queued['task']['status'] == 'queued'
    assert request(market, client).json()['task'] == queued['task']
    return run(recent.OPERATION)


def test_receipt_and_attempt_lookups_probe_only_chart_and_evening_keys(isolated):
    with core.connect() as db:
        queries = []
        db.set_trace_callback(queries.append)
        for stage in (backup.VERSION, backup.ATTEMPT):
            assert not backup._events(db, SYMBOL, DAY, stage)
        db.set_trace_callback(None)
        assert len(queries) == 2
        for query in queries:
            assert recent._key(SYMBOL, DAY) in query
            assert all(close_plan.key(DAY, 'evening', slot) in query for slot in close_plan.EVENING)
            plan = [row['detail'] for row in db.execute('EXPLAIN QUERY PLAN ' + query)]
            assert any('SEARCH j ' in step and 'request_key=?' in step for step in plan), plan
            assert any('SEARCH e ' in step and 'job_id=?' in step for step in plan), plan


@pytest.mark.parametrize('response', ['normal', 'zero', 'partial'])
def test_valid_cninfo_including_zero_and_partial_never_spends_fallback(desk, monkeypatch, response):
    calls, _ = install(monkeypatch)
    if response == 'zero':
        desk[3].update(totalAnnouncement=0, announcements=None, totalRecordNum=0, hasMore=False)
    if response == 'partial':
        desk[3]['totalAnnouncement'] = 31
    trigger(desk)
    view = read(desk[1])
    assert view['available'] and 'fallback' not in view and not calls
    assert view['complete'] == (response != 'partial')
    assert bool(view['items']) == (response != 'zero')


def test_one_page_bound_to_stock_close_and_snapshot_never_becomes_evidence(desk, monkeypatch):
    market, client, *_ = desk
    calls, data = install(monkeypatch)
    monkeypatch.setattr(primary, 'collect', refusal)
    data['items'] = [row('1', '2026-09-20'), row('2', '2026-09-21'), row('3', '2026-10-21'),
                     row('4', pc_url='javascript:alert(0)'), row('5'), row('6', pc_url=row('5')['pc_url'])]
    assert 'fallback' not in read(client) and not calls
    task = trigger(desk)
    assert task['status'] == 'partial' and task['error_summary'] == recent.UNAVAILABLE
    result = read(client)
    assert not result['available'] and not result['complete'] and not result['items']
    fallback = result['fallback']
    assert not fallback['official_document'] and not fallback['complete'] and not fallback['reused']
    assert fallback['source'] == '同花顺' and fallback['snapshot_id'] == market.snapshot
    assert fallback['start'] == '2026-09-21' and fallback['end'] == DAY
    assert [item['announcement_id'] for item in fallback['items']] == ['6', '5', '4', '2']
    assert [item['url'] for item in fallback['items']] == [None, row('5')['pc_url'], None, row('2','2026-09-21')['pc_url']]
    assert request(market, client).json() == result
    assert client.get(PATH, params=PARAMS).json()['recent_notices'] == result
    with core.connect() as db:
        assert 0 < recent._cooldown(db) <= 900_000
        assert not backup.preview(db, SYMBOL, DAY, 'other-generation')
        assert not backup.preview(db, '600000.SH', DAY, market.snapshot)
        assert not recent.chart_preview(db, SYMBOL, '2026-10-21', 'next').get('previous')
        assert not company_materials.verified_notice_symbols(db, [SYMBOL], DAY, market.snapshot, 9_999_999_999_999)
        assert not store.head(db, store.slot('current', symbol=SYMBOL))
        assert not db.execute('SELECT 1 FROM job_event WHERE stage=?', (recent.VERSION,)).fetchone()
        saved = list(db.execute('SELECT message,details_json FROM job_event'))
        assert KEY not in str([tuple(r) for r in saved]) and KEY not in str(task)
        proof = backup._events(db, SYMBOL, DAY, backup.VERSION)[0]
        data = cache.read('notices', SYMBOL, backup.VERSION + ':' + DAY, json.loads(proof['details_json'])['proof'])
        assert len(data['page']['items']) == 4 and data['page']['received'] == 6
        assert '2026-10-21' not in str(data) and '_cursor' not in str(data)
    assert calls == [SYMBOL] and cache.usage()['notices']['count'] == 1
    assert 'next_ctime' not in str(result)
    assert create(client, 'notices').status_code == 200
    consume()
    manual = client.get(PATH, params=PARAMS).json()
    assert manual['notices']['available'] and 'recent_notices' not in manual
    assert calls == [SYMBOL]


def test_single_bad_identity_isolated_without_global_cooldown(desk, monkeypatch):
    calls, _ = install(monkeypatch)
    desk[3]['announcements'] = [raw(secCode='000001')]
    assert trigger(desk)['status'] == 'partial'
    view = read(desk[1])
    assert view['reason'] == recent.UNVERIFIED and view['fallback']['items']
    with core.connect() as db:
        assert not recent._cooldown(db)
    assert calls == [SYMBOL]


@pytest.mark.parametrize('failure', ['no_match', 'empty', 'duplicate', 'wrong_stock', 'foreign_page', 'bad_date',
                                     'invalid_id', 'key_echo', 'denied', 'daily', 'over_limit', 'missing_cursor'])
def test_no_fake_negative_or_secret_in_secondary_failure(desk, monkeypatch, failure):
    calls, data = install(monkeypatch)
    monkeypatch.setattr(primary, 'collect', refusal)
    if failure == 'no_match':
        data['items'] = [row(day='2026-10-21'), row('2', '2026-09-20')]
    elif failure == 'empty':
        data['items'] = []
    elif failure == 'wrong_stock':
        data['items'][0]['thscode'] = '600000.SH'
    elif failure == 'foreign_page':
        data['ticker'] = '600000'
    elif failure == 'duplicate':
        data['items'] *= 2
    elif failure == 'bad_date':
        data['items'][0]['date'] = '2026-09-31'
    elif failure == 'invalid_id':
        data['items'][0]['seq'] = 123
    elif failure == 'key_echo':
        data['items'][0]['title'] = KEY
    elif failure in ('denied', 'daily'):
        data['failure'] = ProviderError('private ' + KEY, 403 if failure == 'denied' else 429)
    elif failure == 'over_limit':
        data['items'] = [row(str(i)) for i in range(21)]
    else:
        del data['next_ctime']
    task = trigger(desk)
    result = read(desk[1])
    assert task['status'] == 'partial' and not result['available'] and 'fallback' not in result
    assert not result['complete'] and not result['items'] and not result['can_auto']
    assert result['fallback_reason'] == (backup.EMPTY if failure in ('no_match', 'empty')
                                         else backup.LIMITED if failure == 'daily' else backup.FAILED)
    assert KEY not in str(task) + str(result) and '无公告' not in result['fallback_reason']
    assert calls == [SYMBOL] and not cache.usage()['notices']['count']


@pytest.mark.parametrize('case', ['legacy', 'no_key', 'exhausted', 'off', 'disabled', 'rotated', 'midflight', 'expired'])
def test_frozen_scope_source_revision_and_worker_lease(desk, monkeypatch, case):
    market, client, *_ = desk
    calls, data = install(monkeypatch)
    monkeypatch.setattr(primary, 'collect', refusal)
    if case == 'legacy':
        monkeypatch.delenv('SHIXU_NOTICE_FALLBACK')
    if case == 'no_key':
        monkeypatch.setattr(CredentialStore, 'exists', lambda *_: False)
    if case == 'exhausted':
        with core.connect() as db:
            revision = sources._credential_revision(db, 'fuyao')
        sources._record_fuyao_limit(revision, quota_day())
    identifier = request(market, client).json()['task']['job_id']
    with core.connect() as db:
        plan = json.loads(db.execute('SELECT parameters_json FROM job WHERE job_id=?', (identifier,)).fetchone()[0])
        assert (backup.MARKER in plan) == (case not in ('legacy', 'no_key', 'exhausted'))
    if case == 'legacy':
        monkeypatch.setenv('SHIXU_NOTICE_FALLBACK', '1')
    if case == 'off':
        monkeypatch.delenv('SHIXU_NOTICE_FALLBACK')
    if case == 'disabled':
        sources.configure('fuyao', {'enabled': False})
    if case == 'rotated':
        sources.configure('fuyao', {'api_key': 'other-test-credential'})
    if case == 'midflight':
        data['hook'] = lambda: sources.configure('fuyao', {'enabled': False})
    if case == 'expired':
        def expire():
            with core.connect() as db:
                db.execute('UPDATE job SET lease_expires_at_ms=1 WHERE job_id=?', (identifier,))
        data['hook'] = expire
    assert run(recent.OPERATION)['status'] == 'partial'
    assert 'fallback' not in read(client) and not cache.usage()['notices']['count']
    assert calls == ([SYMBOL] if case in ('midflight', 'expired') else [])


@pytest.mark.parametrize('case', ['corrupt', 'expired', 'cleared'])
def test_secondary_is_disposable_and_not_recreated_on_read(desk, monkeypatch, case):
    calls, _ = install(monkeypatch)
    monkeypatch.setattr(primary, 'collect', refusal)
    trigger(desk)
    window = read(desk[1])['fallback']
    if case == 'corrupt':
        next(cache._directory('notices').glob('*.gz')).write_bytes(b'corrupt')
    elif case == 'expired':
        monkeypatch.setattr(cache, 'now_ms', lambda: window['expires_ms'])
    else:
        cache.trim('notices', through=window['expires_ms'])
    assert read(desk[1])['fallback_reason'] == backup.EXPIRED
    assert 'fallback' not in read(desk[1]) and calls == [SYMBOL]


def test_local_page_is_reused_without_spending_quota_or_overwriting_explicit_archive(desk, monkeypatch):
    market, client, *_ = desk
    calls, _ = install(monkeypatch)
    original = collect_section('notices', sources.client('fuyao'), lambda: None,
                               {'action': 'notices', 'instrument_id': SYMBOL, 'snapshot_id': market.snapshot,
                                'base': None}, {}, None, max_attempts=1, timeout=4)
    key = store.slot('current', symbol=SYMBOL)
    sha = store.save(key, {'notices': original, 'timeline': {'items': []}})
    with core.connect() as db:
        store.bind(db, key, {'sha': sha})
    calls.clear()
    monkeypatch.setattr(primary, 'collect', refusal)
    trigger(desk)
    assert read(client)['fallback']['reused'] and not calls
    with core.connect() as db:
        assert store.head(db, key) == {'sha': sha}
    assert store.load(key, sha)['notices'] == original


def test_cooldown_only_skips_cninfo_and_does_not_renew_its_timer(desk, monkeypatch):
    calls, _ = install(monkeypatch)
    monkeypatch.setattr(recent, '_cooldown', lambda _: 700_000)
    monkeypatch.setattr(primary, 'collect', lambda *_a, **_k: pytest.fail('should respect cooldown'))
    task = trigger(desk)
    assert task['error_summary'] == recent.COOLING and calls == [SYMBOL]
    assert read(desk[1])['fallback']['items']


def test_revoking_open_grant_mid_request_discards_publication(desk, monkeypatch):
    calls, data = install(monkeypatch)
    monkeypatch.setattr(primary, 'collect', refusal)
    data['hook'] = lambda: stock_prepare.save({**SETTINGS, 'recent_notices': False})
    request(*desk[:2])
    with pytest.raises(ValueError, match='授权'):
        worker.dispatch(tasks.claim_next('fixture'))
    assert calls == [SYMBOL] and not cache.usage()['notices']['count']


def evening_desk(scheduled, monkeypatch):
    _, clock = scheduled
    publish()
    configure()
    calls, data = install(monkeypatch, EVENING)
    roster = [SYMBOL, '600001.SH', '600002.SH']
    monkeypatch.setattr(close_plan, '_symbols', lambda *_: roster)
    monkeypatch.setattr(close_sources, '_monitor', lambda *_: 15)
    monkeypatch.setattr(primary, 'collect', refusal)
    return clock, roster, calls, data


def evening_slot(clock, at):
    (identifier,) = tick(clock, at)
    run_evening(identifier)
    return tasks.task_activity(EVENING)['post_close']['checks']['evening']


def official(symbol, day, *, guard):
    guard()
    start = primary.spec(day)['start']
    return {'items': [], 'raw_pages': [{'totalAnnouncement': 0, 'announcements': []}],
            'coverage': {'complete': True, 'declared_total': 0, 'accepted_count': 0, 'requested_start': start,
                         'requested_end': day, 'pages': 1, 'max_pages': 1}}


def test_evening_outage_reuses_prior_slot_then_yields_to_verified_zero(scheduled, monkeypatch):
    clock, roster, calls, _ = evening_desk(scheduled, monkeypatch)
    def revision():
        with core.connect() as db:
            return read_revisions.read_revisions(db, EVENING)['dates'][EVENING]['close_notices']
    assert revision() is None
    first = evening_slot(clock, '20:00')
    assert first['status'] == 'partial' and first['notices_checked'] == first['new_or_changed'] == 0
    published = revision()
    assert published
    assert first['notices_fallback'] == 3 and calls == roster
    with core.connect() as db:
        assert all(recent.preview(db, s, EVENING, 'fixture-market')['fallback']['items'] for s in roster)
        assert not company_materials.verified_notice_symbols(db, roster, EVENING, 'fixture-market', 9_999_999_999_999)
    second = evening_slot(clock, '20:30')
    assert second['notices_fallback'] == 0 and calls == roster and revision() == published
    monkeypatch.setattr(primary, 'collect', official)
    third = evening_slot(clock, '21:00')
    assert third['notices_checked'] == 3 and third['status'] == 'succeeded' and calls == roster
    assert revision() != published
    with core.connect() as db:
        for symbol in roster:
            view = recent.preview(db, symbol, EVENING, 'fixture-market')
            assert view['available'] and view['complete'] and not view['items'] and 'fallback' not in view


def test_prior_verified_evening_not_replaced_when_only_one_symbol_missing(scheduled, monkeypatch):
    clock, roster, calls, _ = evening_desk(scheduled, monkeypatch)
    def collect(symbol, day, *, guard):
        if symbol == roster[1]:
            raise AnnouncementDataError('invalid identity')
        return official(symbol, day, guard=guard)
    monkeypatch.setattr(primary, 'collect', collect)
    first = evening_slot(clock, '20:00')
    assert first['notices_checked'] == 2 and first['notices_fallback'] == 1
    assert calls == [roster[1]]
    monkeypatch.setattr(primary, 'collect', refusal)
    evening_slot(clock, '20:30')
    assert calls == [roster[1]]
    with core.connect() as db:
        assert recent.preview(db, roster[0], EVENING, 'fixture-market')['complete']


def test_evening_provider_limit_stops_remaining_secondary_calls(scheduled, monkeypatch):
    clock, _, calls, data = evening_desk(scheduled, monkeypatch)
    data['failure'] = ProviderError(KEY, 429)
    status = evening_slot(clock, '20:00')
    assert calls == [SYMBOL] and status['fallback_issue'] == backup.LIMITED
    assert status['notices_checked'] == status['notices_fallback'] == 0
    assert KEY not in str(status)


def test_evening_does_not_query_removed_symbols_or_expand_legacy_tasks(scheduled, monkeypatch):
    clock, roster, calls, _ = evening_desk(scheduled, monkeypatch)
    monkeypatch.delenv('SHIXU_NOTICE_FALLBACK')
    (identifier,) = tick(clock, '20:00')
    monkeypatch.setenv('SHIXU_NOTICE_FALLBACK', '1')
    run_evening(identifier)
    assert not calls
    (identifier,) = tick(clock, '20:30')
    roster.pop(0)
    run_evening(identifier)
    assert calls == roster


@pytest.mark.parametrize('first', ['chart', 'evening'])
def test_chart_and_evening_share_one_attempt_in_either_order(scheduled, monkeypatch, first):
    clock, roster, calls, _ = evening_desk(scheduled, monkeypatch)
    roster[:] = [SYMBOL]
    market = Market()
    market.snapshot = 'fixture-market'
    market.stock[EVENING] = {**market.stock[DAY], 'date': EVENING}
    market.dates.append(EVENING)
    status = {**market.status(), 'data_end': EVENING}
    monkeypatch.setattr(market, 'status', lambda: status)
    monkeypatch.setattr(recent, 'get_market', lambda: market)
    monkeypatch.setattr(recent, 'now_ms', tasks.now_ms)
    stock_prepare.save(SETTINGS)
    def open_chart():
        result = recent.create(market, {'instrument_id': SYMBOL, 'date': EVENING,
                                        'snapshot_id': market.snapshot, 'trigger': 'open'})
        assert result['task']['status'] == 'queued'
        run_evening(result['task']['job_id'])
    if first == 'chart':
        clock[0] = datetime.fromisoformat(EVENING + 'T19:59:00+08:00')
        open_chart()
    evening_slot(clock, '20:00')
    if first == 'evening':
        open_chart()
    view = recent.read(market, SYMBOL, EVENING)
    assert calls == [SYMBOL] and view['fallback']['items'] and not view['available']
    with core.connect() as db:
        assert len(backup._events(db, SYMBOL, EVENING, backup.ATTEMPT)) == 1


def test_preparation_reports_readiness_without_credentials_or_network(desk, monkeypatch):
    market, client, *_ = desk
    assert not stock_prepare.view(market)['notice_fallback']['enabled']
    calls, _ = install(monkeypatch)
    ready = client.get(PATH + '/prepare').json()['notice_fallback']
    assert ready == {'enabled': True, 'ready': True, 'reason': None}
    sources.configure('fuyao', {'enabled': False})
    view = stock_prepare.view(market)['notice_fallback']
    assert view['enabled'] and not view['ready'] and view['reason'] and not calls
    assert KEY not in str(view)
    assert request(market, client, notice_fallback={'version': backup.VERSION}).status_code == 422


def test_secondary_cache_failure_does_not_spend_the_remaining_evening_budget(scheduled, monkeypatch):
    clock, _, calls, _ = evening_desk(scheduled, monkeypatch)
    def no_space(*_args):
        raise OSError('private storage error')
    monkeypatch.setattr(cache, 'store', no_space)
    result = evening_slot(clock, '20:00')
    assert result['status'] == 'partial' and result['fallback_issue'] == backup.FAILED
    assert not result['notices_fallback'] and calls == [SYMBOL]
    assert 'private storage error' not in str(result)


def test_single_stock_removed_during_evening_check_is_not_published(scheduled, monkeypatch):
    clock, roster, calls, data = evening_desk(scheduled, monkeypatch)
    def removed():
        data.pop('hook')
        roster.remove(SYMBOL)
    data['hook'] = removed
    result = evening_slot(clock, '20:00')
    assert calls == [SYMBOL, *roster] and result['notices_fallback'] == 2
    with core.connect() as db:
        assert not backup.preview(db, SYMBOL, EVENING, 'fixture-market')
        assert all(backup.preview(db, s, EVENING, 'fixture-market')['fallback'] for s in roster)
