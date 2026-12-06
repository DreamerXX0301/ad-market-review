"""Use real isolated SQLite, HTTP and worker paths with synthetic sources."""
from datetime import datetime, timedelta
import json

import pytest

from app import core, worker
from app.routers.core_observation import router
from app.services import auction_automation as global_auction, core_observation_auction as core_auction
from app.services import core_observation_manual as manual, core_observation_sampling as sampling
from app.services import core_observation_manual_session as session, intraday_mainline as mainline
from app.services import intraday_mainline_sources as sources, task_service as tasks
from test_auction_snapshots import DAY, PREVIOUS, NOW, isolated
from test_intraday_mainline import A, B, D, DAYS, pool_frame
from test_intraday_monitor import monitored, set_clock
from test_workspace import ws

BASE = '/api/v1/core-observation'
A_STOCK, B_STOCK, C_STOCK = '600001.SH', '000001.SZ', '920001.BJ'


def names(monkeypatch, symbols):
    class Catalog:
        def instruments(self, query, limit):
            return [{'instrument_id': key, 'name': '隔离合成' + key, 'kind': 'stock'}
                for key in symbols if query == key]
    monkeypatch.setattr(manual, 'get_market', Catalog)


@pytest.fixture
def manual_env(monitored, monkeypatch):
    env = monitored
    env.client.app.include_router(router)
    monkeypatch.setattr(manual, 'now_china', lambda: env.clock[0])
    monkeypatch.setattr(sampling, 'now_china', lambda: env.clock[0])
    monkeypatch.setattr(sampling, 'now_ms', lambda: manual.timestamp())
    monkeypatch.setattr(sampling, '_next_check', 0)
    names(monkeypatch, (A_STOCK, B_STOCK, C_STOCK))
    set_clock(env, '09:10:00')
    with core.connect() as connection:
        sampling.monitor._save(connection, sampling.CALENDAR_KEY, {'date': env.day, 'state': 'ready',
            'source_id': 'fuyao', 'days': list(env.market.days), 'source_sha256': 'a' * 64})
    return env


def call(env, method, path, *, expect=200, **kwargs):
    response = env.client.request(method, BASE + path, **kwargs)
    assert response.status_code == expect, response.text
    return response.json()


def add_group(env, name, revision):
    return call(env, 'POST', '/manual-groups', json={'name': name, 'revision': revision})


def add_stock(env, symbol, groups, revision):
    return call(env, 'POST', '/manual-pool', json={'instrument_id': symbol, 'group_ids': groups, 'revision': revision})


def settings(env, revision, **payload):
    return call(env, 'PUT', '/manual-settings', json={'revision': revision, **payload})


def sample(env, when, monkeypatch, prices):
    set_clock(env, when)
    default = env.source.request
    def request(*args, **kwargs):
        reply = default(*args, **kwargs)
        rows = reply['data']['item']
        reply['data']['item'] = [row for row in rows if row['thscode'] in prices]
        for row in reply['data']['item']:
            price = prices[row['thscode']]
            previous = row['prev_price']
            row.update(last_price=price, high_price=max(previous, price), low_price=min(previous, price),
                price_change_ratio_pct=(price / previous - 1) * 100, price_change=price - previous)
        return reply
    monkeypatch.setattr(env.source, 'request', request)
    env.monotonic += 10
    assert sampling.tick_automatic(at=env.clock[0], monotonic=env.monotonic, manual_mode=True)
    worker.dispatch(tasks.claim_next('synthetic-manual-worker'))
    monkeypatch.setattr(env.source, 'request', default)


def test_frozen_groups_order_ties_missing_and_official_close(manual_env, monkeypatch):
    env = manual_env
    config = call(env, 'GET', '/manual-settings')
    assert not config['sampling_enabled'] and not config['auction_enabled']
    group = add_group(env, ' 华为 ', 0)['groups'][0]
    other = add_group(env, '医药', 1)['groups'][1]
    call(env, 'POST', '/manual-groups', expect=409, json={'name': '华为', 'revision': 2})
    add_stock(env, A_STOCK, [group['id'], other['id'], group['id']], 2)
    add_stock(env, B_STOCK, [group['id']], 3)
    add_stock(env, C_STOCK, [group['id']], 4)
    call(env, 'POST', '/manual-pool', expect=422, json={'instrument_id': '000000.SZ', 'group_ids': [], 'revision': 5})
    call(env, 'PATCH', f'/manual-pool/{A_STOCK}', expect=422, json={'group_ids': None, 'revision': 5})
    seen = call(env, 'GET', '/manual-pool')
    assert seen['today'] == env.day and seen['capacity'] == 100
    assert seen['items'][0]['group_ids'] == [group['id'], other['id']]
    assert env.source.calls == []
    settings(env, 0, sampling_enabled=True)
    call(env, 'PUT', '/manual-settings', expect=409, json={'revision': 0, 'auction_enabled': True})
    assert not call(env, 'GET', '/manual-settings')['auction_enabled']
    with core.connect() as connection:
        connection.execute('''INSERT INTO chart_annotation(annotation_id,instrument_id,price,color,price_basis,
            created_at_ms,updated_at_ms,line_type) VALUES('support-fixture',?,16,'green','none',?,?,'support')''',
            (A_STOCK, manual.timestamp(), manual.timestamp()))
    sample(env, '09:30:05', monkeypatch, {A_STOCK: 17, B_STOCK: 15, C_STOCK: 17})
    assert env.source.calls[0]['params']['thscodes'].split(',') == [A_STOCK, B_STOCK, C_STOCK]
    sample(env, '09:35:05', monkeypatch, {A_STOCK: 18, B_STOCK: 17})
    call(env, 'PATCH', f'/manual-groups/{group["id"]}', json={'name': '华为与算力', 'revision': 5})
    call(env, 'DELETE', f'/manual-groups/{other["id"]}', params={'revision': 6})
    assert call(env, 'GET', '/manual-pool')['items'][0]['group_ids'] == [group['id']]
    set_clock(env, '09:45:21')
    original = call(env, 'GET', '/manual-session', params={'date': env.day})
    assert original['slots'][0]['groups'] == [group, other]
    assert original['slots'][2]['status'] == 'missed' and original['slots'][2]['coverage']['missing'] == 3
    main = original['summary']['groups'][0]
    assert main['leader_ids'] == [A_STOCK, C_STOCK] and main['follower_ids'] == [B_STOCK]
    assert main['coverage']['missing'] == 7
    items = {item['instrument_id']: item for item in original['items']}
    assert items[A_STOCK]['first_positive_state'] == 'first_seen'
    assert items[B_STOCK]['first_positive_state'] == 'observed_after_nonpositive'
    assert items[B_STOCK]['clock_quality'] == 'batch_time_only'
    assert items[A_STOCK]['support']['annotation_id'] == 'support-fixture'
    assert all(slot['slot'] not in ('11:30', '12:00', '15:00') for slot in original['slots'])
    set_clock(env, '15:02:00')
    pending = call(env, 'GET', '/manual-session', params={'date': env.day})
    assert pending['state'] == 'closed' and pending['summary']['state'] == 'pending_close'
    monkeypatch.setattr(session, 'read_monitor_close', lambda *_args, **_kwargs: {
        'date': env.day, 'generation': 'market-test', 'published_at': env.day + 'T15:01:00+08:00',
        'quotes': {A_STOCK: {'latest_price': 15, 'change_pct': 0}, B_STOCK: {'latest_price': 17, 'change_pct': 13.3}},
        'boards': {B_STOCK: ('broken', None)}, 'conflicts': set(), 'all_pools_complete': False})
    closed = call(env, 'GET', '/manual-session', params={'date': env.day})
    assert closed['summary']['state'] == 'closed'
    assert closed['summary']['groups'][0]['max_gainer_ids'] == [B_STOCK]
    assert closed['summary']['groups'][0]['max_pullback_ids'] == [A_STOCK]
    assert closed['summary']['groups'][0]['max_pullback_pct'] == pytest.approx((15 / 18 - 1) * 100)
    assert closed['items'][0]['support']['state'] == 'below'
    assert closed['items'][1]['close']['board_type'] == 'broken'
    assert closed['items'][2]['close']['change_pct'] is None
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM core_observation_candidate').fetchone()[0] == 0


def test_empty_pool_and_revocation_or_expired_batch_never_request(manual_env):
    env = manual_env
    settings(env, 0, sampling_enabled=True)
    set_clock(env, '09:30:05')
    assert sampling.tick_automatic(at=env.clock[0], monotonic=10, manual_mode=True) is None
    add_stock(env, A_STOCK, [], 0)
    set_clock(env, '09:35:05')
    first = sampling.tick_automatic(at=env.clock[0], monotonic=20, manual_mode=True)
    assert first
    settings(env, 1, sampling_enabled=False)
    assert tasks.claim_next('synthetic-manual-worker') is None
    settings(env, 2, sampling_enabled=True)
    set_clock(env, '09:40:03')
    second = sampling.tick_automatic(at=env.clock[0], monotonic=30, manual_mode=True)
    assert second
    set_clock(env, '09:40:21')
    assert tasks.claim_next('synthetic-manual-worker') is None and env.source.calls == []
    view = call(env, 'GET', '/manual-session', params={'date': env.day})
    assert [slot['status'] for slot in view['slots'][1:3]] == ['skipped', 'skipped']
    assert view['slots'][2]['coverage']['missing'] == 1


def test_100_stock_batch_and_explicit_capacity_no_auto_candidates(manual_env, monkeypatch):
    env = manual_env
    codes = [f'{600000 + i:06d}.SH' for i in range(101)]
    names(monkeypatch, codes)
    for revision, symbol in enumerate(codes[:100]):
        manual.add_stock({'instrument_id': symbol, 'group_ids': [], 'revision': revision})
    call(env, 'POST', '/manual-pool', expect=409, json={'instrument_id': codes[-1], 'group_ids': [], 'revision': 100})
    settings(env, 0, sampling_enabled=True)
    sample(env, '09:30:05', monkeypatch, {symbol: 16 for symbol in codes[:100]})
    assert len(env.source.calls) == 1
    assert len(env.source.calls[0]['params']['thscodes'].split(',')) == 100
    assert call(env, 'GET', '/manual-session', params={'date': env.day})['slots'][0]['coverage'] == {
        'expected': 100, 'observed': 100, 'missing': 0}


@pytest.fixture
def bell(isolated, monkeypatch):
    env = isolated
    env.client.app.include_router(router)
    names(monkeypatch, (A_STOCK, B_STOCK))
    monkeypatch.setattr(manual, 'now_china', lambda: env.clock[0])
    monkeypatch.setattr(core_auction, 'now_china', lambda: env.clock[0])
    env.clock[0] = NOW.replace(hour=9, minute=10)
    with core.connect() as connection:
        sampling.monitor._save(connection, sampling.CALENDAR_KEY, {'date': DAY, 'state': 'ready',
            'source_id': 'fuyao', 'days': [PREVIOUS, DAY], 'source_sha256': 'e' * 64})
    return env


@pytest.mark.parametrize('shared', [False, True])
def test_auction_independent_or_shared_has_single_daily_request_and_exact_frozen_groups(bell, shared):
    env = bell
    group = add_group(env, '收盘前组', 0)['groups'][0]
    add_stock(env, A_STOCK, [group['id']], 1)
    add_stock(env, B_STOCK, [], 2)
    settings(env, 0, auction_enabled=True)
    assert not call(env, 'GET', '/manual-settings')['sampling_enabled']
    if shared:
        global_auction.update_config({'mode': 'daily', 'expected_revision': 0})
    env.clock[0] = NOW
    call(env, 'PATCH', f'/manual-groups/{group["id"]}', json={'name': '盘中改名', 'revision': 3})
    scheduler = global_auction.tick if shared else core_auction.tick_automatic
    assert scheduler(**({'manual_core': True} if shared else {'manual_mode': True}))
    job = tasks.claim_next('synthetic-core-auction-worker')
    worker.dispatch(job)
    assert core_auction.tick_automatic(manual_mode=True) is None
    paths = [path for path, params in env.source.calls]
    assert paths.count('/api/a-share/auction/snapshot') == 1
    assert ('/api/a-share/auction/short-term-benchmark' in paths) == shared
    view = call(env, 'GET', '/manual-session', params={'date': DAY})['auction']
    assert view['state'] == 'available' and view['groups'] == [group]
    assert view['coverage'] == {'expected': 2, 'observed': 2, 'missing': 0}
    assert view['items'][0]['auction']['auction_pct'] == 10
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM market_auction_capture').fetchone()[0] == 1


def test_auction_revoked_before_worker_no_replay(bell):
    env = bell
    add_stock(env, A_STOCK, [], 0)
    settings(env, 0, auction_enabled=True)
    env.clock[0] = NOW
    assert core_auction.tick_automatic(manual_mode=True)
    settings(env, 1, auction_enabled=False)
    assert tasks.claim_next('synthetic-core-auction-worker') is None
    assert not env.source.calls
    assert core_auction.tick_automatic(manual_mode=True) is None


def test_only_verified_v2_suggestion_and_one_transaction_to_adopt(manual_env, monkeypatch):
    env = manual_env
    point = pool_frame(DAYS[1], '1000', {('concept', '华为合成测试'): ([A, B, D], [A, B], 5)})
    day = DAYS[1]
    source_row = {'snapshot_id': point['point']['snapshot_id'], 'content_sha256': 'a' * 64}
    hit = [False]
    def next_frame(*_args):
        if not hit[0]:
            hit[0] = True
            return day, sources.SLOTS.index('1000'), '1000', source_row
        return None
    monkeypatch.setattr(mainline, '_next', next_frame)
    monkeypatch.setattr(mainline, '_same_source', lambda *_: True)
    monkeypatch.setattr(sources, 'capture_frame', lambda *_: point)
    assert mainline.step(today=day)
    env.clock[0] = datetime.fromisoformat(point['point']['available_at']) + timedelta(seconds=1)
    collected = call(env, 'GET', '/manual-suggestions', params={'date': day})['items']
    assert len(collected) == 1 and collected[0]['name'] == '华为合成测试'
    assert not call(env, 'GET', '/manual-suggestions', params={'date': day, 'cutoff': '10:00'})['items']
    later = call(env, 'GET', '/manual-suggestions', params={'date': day, 'cutoff': '10:45'})
    assert later['cutoff'] == '10:45' and later['items'] == collected
    call(env, 'GET', '/manual-suggestions', expect=422, params={'date': day, 'cutoff': '10:70'})
    suggestion = collected[0]
    adopt = {'date': day, 'suggestion_id': suggestion['id'], 'name': '初期观察组',
             'instrument_ids': [suggestion['members'][0]['instrument_id']], 'revision': 0}
    call(env, 'POST', '/manual-suggestions/adopt', expect=409, json={**adopt, 'cutoff': '10:00'})
    call(env, 'POST', '/manual-suggestions/adopt', expect=422, json={**adopt, 'instrument_ids': ['600000.SH']})
    assert call(env, 'GET', '/manual-pool')['revision'] == 0
    pool = call(env, 'POST', '/manual-suggestions/adopt', json={**adopt, 'cutoff': '10:45'})
    assert pool['revision'] == 1 and len(pool['items']) == len(pool['groups']) == 1
    assert pool['items'][0]['group_ids'] == [pool['groups'][0]['id']]
    assert pool['groups'][0]['origin']['source_id'] == source_row['snapshot_id']
    call(env, 'POST', '/manual-suggestions/adopt', expect=409, json=adopt)
    assert call(env, 'GET', '/manual-suggestions', params={'date': day})['items'] == []
    config = call(env, 'GET', '/manual-settings')
    assert not config['sampling_enabled'] and not config['auction_enabled']
    assert not env.source.calls


def test_legacy_mutations_closed_but_reads_preserved(manual_env):
    env = manual_env
    for path in ('/pool', '/sampling/settings', '/auction/settings', '/discovery'):
        call(env, 'GET', path)
    for method, path in (('POST', '/pool'), ('POST', '/discovery/old/accept'),
                         ('PUT', '/auction/settings'), ('PUT', '/sampling/settings'), ('POST', '/sampling/prepare')):
        call(env, method, path, expect=410, json={})
    assert not env.source.calls


def test_shared_auction_reports_full_global_scope_without_second_source_request(bell, monkeypatch):
    env = bell
    names(monkeypatch, (C_STOCK,))
    add_stock(env, C_STOCK, [], 0)
    settings(env, 0, auction_enabled=True)
    with core.connect() as connection:
        connection.executemany('''INSERT INTO watchlist_item(instrument_id,source_kind,source_name,
            added_business_date,event_basis_json,created_at_ms) VALUES(?,'stock','合成自选',?,'{}',?)''',
            [(f'{600100 + i:06d}.SH', PREVIOUS, manual.timestamp()) for i in range(100)])
    global_auction.update_config({'mode': 'daily', 'expected_revision': 0})
    env.clock[0] = NOW
    assert global_auction.tick(manual_core=True)
    worker.dispatch(tasks.claim_next('synthetic-global-auction-worker'))
    view = call(env, 'GET', '/manual-session', params={'date': DAY})['auction']
    assert view['state'] == 'partial'
    assert view['coverage'] == {'expected': 1, 'observed': 0, 'missing': 1}
    assert '原冻结范围优先' in view['items'][0]['auction']['reason']
    assert view['items'][0]['auction']['auction_price'] is None
    quote_requests = [params for path, params in env.source.calls if path.endswith('/auction/snapshot')]
    assert len(quote_requests) == 1 and C_STOCK not in quote_requests[0]['thscodes']


def test_upgrade_preserves_populated_legacy_archive_and_its_constraint():
    from pathlib import Path
    import sqlite3

    root = Path(__file__).resolve().parents[1] / 'app' / 'migrations'
    with sqlite3.connect(':memory:') as connection:
        connection.execute('PRAGMA foreign_keys=ON')
        connection.execute('PRAGMA recursive_triggers=ON')
        connection.execute('PRAGMA busy_timeout=10000')
        for migration in sorted(root.glob('0[0-5][0-9]_*.sql')):
            if migration.name >= '054':
                continue
            body = '\n'.join(line for line in migration.read_text().splitlines()
                if not line.strip().upper().startswith('PRAGMA ') and line.strip().upper() not in ('BEGIN;', 'BEGIN IMMEDIATE;', 'COMMIT;'))
            connection.executescript('BEGIN IMMEDIATE;\n' + body + '\nCOMMIT;')
        connection.execute("""INSERT INTO job(job_id,request_key,logical_key,kind,parameters_json,parameters_hash,status,created_at_ms)
            VALUES('j','req','logical','source_check','{}',?,'succeeded',1)""", ('a' * 64,))
        connection.execute("""INSERT INTO core_observation_sample_batch VALUES('b','j',?,'09:30',1000,21000,1,5,'succeeded','{}',2000,NULL)""",
            (DAY,))
        connection.execute("INSERT INTO core_observation_sample VALUES('sample','b',?,1000,1500,NULL,'{}','{}',2000)", (A_STOCK,))
        original = connection.execute('SELECT * FROM core_observation_sample_batch').fetchone()
        connection.executescript('BEGIN IMMEDIATE;\n' + (root / '054_core_observation_manual.sql').read_text() + '\nCOMMIT;')
        upgraded = connection.execute('SELECT * FROM core_observation_sample_batch').fetchone()
        assert upgraded == (*original, sampling.VERSION)
        assert not connection.execute('PRAGMA foreign_key_check').fetchall()
        assert connection.execute('SELECT instrument_id FROM core_observation_sample').fetchone()[0] == A_STOCK
        assert manual.config(connection)['sampling_enabled'] is False and manual.pool(connection)['items'] == []
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute("UPDATE core_observation_sample SET quote_json='[]'")
        assert connection.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
