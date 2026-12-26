"""按正式 API、独立 SQLite 和唯一 worker 跑隔离合成回执，不联网。"""
from datetime import timedelta
import json
import shutil
import sqlite3

import pytest

from app import core, worker
from app.adapters.providers import ProviderError
from app.infrastructure import database
from app.services import core_observation_hot as hot, core_observation_manual as manual
from app.services import core_observation_sampling as sampling, task_service as tasks
from app.services import intraday_mainline as mainline, intraday_mainline_sources as sources
from test_core_observation_manual import A_STOCK, B_STOCK, C_STOCK, manual_env, settings, call, add_stock, sample
from test_intraday_mainline import A, B, D, DAYS, pool_frame
from test_intraday_monitor import monitored, set_clock
from test_workspace import ws


def _view(env, **params):
    return call(env, 'GET', '/manual-session', params={'date': env.day, **params})


def _assert_header(env, original):
    result = call(env, 'GET', '/manual-cadence', params={'date': env.day})
    assert result == {'date': original['date'], 'slots': [
        {'slot': r['slot'], 'interval_minutes': r['interval_minutes']} for r in original['slots']
    ]}


def _enable(env, revision=0, minute=1, auto=False):
    return settings(env, revision, sampling_enabled=True, interval_minutes=minute, include_hot=auto)


def _register(env, when):
    set_clock(env, when)
    return sampling.register_due_sample(env.clock[0], manual_mode=True)


def test_legacy_settings_cannot_implicitly_widen_or_reset_cadence(manual_env):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    default = call(env, 'GET', '/manual-settings')
    assert (default['interval_minutes'], default['include_hot'], default['sampling_enabled']) == (5, False, False)
    assert default['max_quote_requests_per_day'] == 48
    for change in ({'interval_minutes': 1}, {'include_hot': True},
                   {'interval_minutes': True, 'include_hot': True},
                   {'interval_minutes': 0, 'include_hot': False},
                   {'interval_minutes': 1, 'include_hot': 1},
                   {'interval_minutes': 1, 'include_hot': True, 'sampling_enabled': False}):
        call(env, 'PUT', '/manual-settings', expect=422, json={'revision': 0, 'sampling_enabled': True, **change})
    old = settings(env, 0, sampling_enabled=True)
    assert old['interval_minutes'] == 5 and not old['include_hot']
    assert not _register(env, '09:31:03')
    new = _enable(env, 1, auto=True)
    assert new['revision'] == 2 and new['max_quote_requests_per_day'] == 240
    separate = settings(env, 2, auction_enabled=True)
    assert separate['interval_minutes'] == 1 and separate['include_hot'] and separate['revision'] == 3
    assert _enable(env, 3, auto=True)['revision'] == 3
    # 恢复副本只追加关闭修订，不能找回上次的分钟采样和热点授权。
    with core.connect() as connection:
        connection.execute('INSERT INTO core_manual_settings_revision VALUES(4,?,0,0,4,4)', (manual.timestamp(),))
    restored = settings(env, 4, sampling_enabled=True)
    assert restored['interval_minutes'] == 5 and not restored['include_hot']
    assert not _register(env, '09:32:09') and not env.source.calls


def test_minute_path_boundaries_and_slot_detail(manual_env, monkeypatch):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    _enable(env)
    for when in ('09:29:59', '09:30:15'):
        assert not _register(env, when)
    sample(env, '09:31:03', monkeypatch, {A_STOCK: 14})
    assert not _register(env, '09:31:05')
    sample(env, '09:32:04', monkeypatch, {A_STOCK: 16})
    sample(env, '09:34:03', monkeypatch, {A_STOCK: 17})
    sample(env, '11:29:04', monkeypatch, {A_STOCK: 18})
    for when in ('11:30:00', '12:59:59'):
        assert not _register(env, when)
    sample(env, '13:00:06', monkeypatch, {A_STOCK: 16})
    assert not _register(env, '15:00:00')
    assert len(env.source.calls) == 5
    view = _view(env)
    slots = {s['slot']: s for s in view['slots']}
    assert len(slots) == 240 and all(row['interval_minutes'] == 1 for row in slots.values())
    assert slots['09:33']['status'] == 'missed' and not slots['09:33']['items']
    assert slots['09:32']['items'][0]['continuity'] == 'continuous_batch_samples'
    assert slots['09:34']['items'][0]['continuity'] == slots['13:00']['items'][0]['continuity'] == 'reseeded'
    assert view['items'][0]['first_positive_slot'] == '09:32'
    assert view['items'][0]['first_positive_state'] == 'first_seen'  # 09:30 缺档
    compact = _view(env, compact=True)
    assert compact['slots'][2]['compact'] and 'observation' not in compact['slots'][2]['items'][0]
    assert compact['items'] == view['items']
    roster = _view(env, roster=True)
    _assert_header(env, roster)
    _assert_header(env, roster)
    call(env, 'GET', '/manual-cadence', params={'date': 'not-a-day'}, expect=422)
    assert roster['roster_only'] and roster['delivery'] == view['delivery']
    assert [s['slot'] for s in roster['slots'] if s['items']] == ['11:29', '13:00']
    assert 'session_reading' not in roster['items'][0]
    for projected, original in zip(roster['slots'], view['slots'], strict=True):
        assert projected['coverage'] == original['coverage'] and projected['status'] == original['status']
    assert compact['slots'][4]['items'][0]['continuity'] == 'reseeded'
    assert _view(env, roster=True, proof=A_STOCK)['items'] == view['items']
    for invalid in ({'roster': True, 'slot': '09:30'}, {'proof': A_STOCK}, {'roster': True, 'proof': 'bad'}):
        call(env, 'GET', '/manual-session', params={'date': env.day, **invalid}, expect=422)
    assert _view(env, slot='09:32')['slot'] == slots['09:32']
    assert _view(env, slot='12:00')['slot'] is None
    with core.connect() as connection:
        capture, version = connection.execute('SELECT capture_json,sampling_version FROM core_observation_sample_batch LIMIT 1').fetchone()
        assert json.loads(capture)['pilot']['acceptance']['interval_seconds'] == 60
        assert version == manual.MINUTE_VERSION


def test_change_cadence_revokes_queued_job_keeps_original_evidence(manual_env, monkeypatch):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    settings(env, 0, sampling_enabled=True)
    sample(env, '09:30:02', monkeypatch, {A_STOCK: 16})
    _assert_header(env, _view(env, roster=True))
    _enable(env, 1)
    sample(env, '09:31:02', monkeypatch, {A_STOCK: 16})
    _assert_header(env, _view(env, roster=True))
    assert _register(env, '09:32:03')
    _enable(env, 2, minute=5)
    assert tasks.claim_next('isolated-worker') is None
    assert not _register(env, '09:33:01')
    sample(env, '09:35:03', monkeypatch, {A_STOCK: 17})
    slots = {entry['slot']: entry for entry in _view(env)['slots']}
    assert slots['09:30']['interval_minutes'] == slots['09:35']['interval_minutes'] == 5
    assert slots['09:31']['interval_minutes'] == slots['09:32']['interval_minutes'] == 1
    assert slots['09:35']['items'][0]['continuity'] == 'reseeded'
    assert '09:33' not in slots and len(env.source.calls) == 3
    mini = _view(env, roster=True)
    _assert_header(env, mini)
    assert [(x['slot'], x['interval_minutes']) for x in mini['slots'] if x['items']] == [('09:31', 1), ('09:35', 5)]
    assert mini['slots'][-1]['items'] == []
    assert _view(env, roster=True, proof=A_STOCK)['items'] == _view(env)['items']


@pytest.mark.parametrize('status', [401, 403, 429])
def test_source_rejection_exhausts_day_budget_even_after_restart_or_switch(manual_env, monkeypatch, status):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    _enable(env)
    def deny():
        raise ProviderError('not returned', status=status)
    env.source.on_quote = deny
    assert _register(env, '09:30:03')
    worker.dispatch(tasks.claim_next('isolated-worker'))
    assert not _register(env, '09:31:01')
    assert _enable(env, 1, minute=5)['sampling_state'] == 'source_blocked'
    assert not _register(env, '09:35:05')
    set_clock(env, '09:35:25')
    assert _view(env)['slots'][1]['status'] == 'source_blocked'
    assert len(env.source.calls) == 1


def _close(env, monkeypatch):
    monkeypatch.setattr(sources, 'close_record', lambda *a, **opts: {'manifest_sha256': 'a' * 64})
    value = {'generation': 'raw', 'date': env.market.entry, 'pools': {'limit_up': {'state': 'observed',
        'items': [{'instrument_id': A_STOCK, 'name': '合成二板', 'continue_day_cnt': 2},
                  {'instrument_id': C_STOCK, 'name': '合成首板', 'continue_day_cnt': 1}]}},
        'quotes': {A_STOCK: {'amount': 13}, C_STOCK: {'amount': 19}}}
    reads = []
    def close(*_args, **kwargs):
        # 读取本地不可变文件时不能占用写事务。
        with core.connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
        reads.append(1)
        return value, sources.opening(env.day) - timedelta(days=1)
    monkeypatch.setattr(sources, 'read_close', close)
    rows = [{'source': 'fuyao', 'kind': 'industry', 'topic_code': '100.TI', 'observed_date': env.market.entry,
             'name': '合成行业', 'instrument_ids': [A_STOCK, B_STOCK]}]
    monkeypatch.setattr(sources, 'verified_topics', lambda *a, **kw: (rows, 'a' * 64))
    return reads


def test_hot_daily_roster_frozen_once_without_mutating_pool_or_auction(manual_env, monkeypatch):
    env = manual_env
    reads = _close(env, monkeypatch)
    _enable(env, auto=True)
    sample(env, '09:30:03', monkeypatch, {A_STOCK: 14})
    sample(env, '09:31:04', monkeypatch, {A_STOCK: 15})
    assert len(reads) == 1
    view = _view(env)
    assert view['hot_scope']['included'] == view['hot_scope']['count'] == 1
    item, = view['items']
    assert item['hot']['first_slot'] == '09:30' and item['hot']['origins'][0]['member']['height'] == 2
    assert item['hot']['topics'][0]['name'] == '合成行业'
    assert view['auction']['items'] == [] and call(env, 'GET', '/manual-pool')['items'] == []
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM core_manual_hot_snapshot').fetchone()[0] == 1
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute('DELETE FROM core_manual_hot_snapshot')
    add_stock(env, A_STOCK, [], 0)
    sample(env, '09:32:03', monkeypatch, {A_STOCK: 16})
    assert len(env.source.calls) == 3 and env.source.calls[-1]['params']['thscodes'] == A_STOCK


def test_suggestion_member_priority_is_independent_of_review_table_sort():
    from app.services.core_observation_manual_suggestions import _candidate_member_key

    def member(code, change, minute):
        return {'instrument_id': code, 'change_pct': change,
                'first_at': {'available_at': f'2026-04-14T10:{minute:02}:25+08:00'}}

    candidates = [member('F', float('nan'), 9), member('C', 3, 6),
                  member('B', 3, 5), member('A', 3, 5), member('E', None, 4),
                  member('D', -1, 1), member('G', 8, 9), member('H', True, 8)]
    assert [r['instrument_id'] for r in sorted(candidates, key=_candidate_member_key)] == list('GABCDEHF')


def test_hot_rejects_unknown_prior_and_waits_for_dated_topic_evidence(manual_env, monkeypatch):
    env = manual_env
    _enable(env, auto=True)
    monkeypatch.setattr(sources, 'close_record', lambda *a, **kw: None)
    assert not _register(env, '09:30:03') and not env.source.calls
    frame = pool_frame(DAYS[1], '1000', {('concept', '合成初现'): ([A, B, D], [A, B], 5)})
    stamp = env.day + 'T10:00:25+08:00'
    frame['point'].update(date=env.day, observed_at=stamp, available_at=stamp)
    frame['calendar'] = list(env.market.days)
    for topic in frame['topics'].values():
        topic['membership_date'] = env.market.entry
    frame['proof'] = {'membership_generation': 'raw', 'previous_date': env.market.entry}
    source = {'snapshot_id': frame['point']['snapshot_id'], 'content_sha256': 'a' * 64}
    monkeypatch.setattr(mainline, '_next', lambda *_: (env.day, sources.SLOTS.index('1000'), '1000', source))
    monkeypatch.setattr(mainline, '_same_source', lambda *_: True)
    monkeypatch.setattr(sources, 'capture_frame', lambda *_: frame)
    set_clock(env, '10:01:30')
    monkeypatch.setattr(mainline, 'now_ms', lambda: manual.timestamp())
    assert mainline.step(today=env.day)
    assert not _register(env, '10:00:03') and not _register(env, '10:01:03')
    sample(env, '10:02:02', monkeypatch, {A: 16, B: 18})
    view = _view(env)
    assert {i['instrument_id'] for i in view['items']} == {A, B}
    assert view['items'][0]['hot']['origins'][0]['name'] == '合成初现'
    assert view['items'][0]['hot']['first_slot'] == '10:02'
    assert view['slots'][0]['status'] == 'waiting_hot' and not view['slots'][0]['items']


def test_manual_members_win_with_overlap_and_no_extra_batch():
    symbols = [f'{i:06d}.SZ' for i in range(1, 103)]
    pool = {'items': [{'name': s, 'instrument_id': s, 'group_ids': []} for s in symbols[:99]], 'groups': []}
    roster = {'groups': [{'kind': 'close', 'name': '合成连板', 'id': 'auto',
                          'members': [{'instrument_id': s, 'name': s} for s in symbols[98:]]}]}
    merged = hot.merge(pool, roster)
    assert [m['instrument_id'] for m in merged['items']] == symbols[:100]
    assert merged['items'][-2]['group_ids'] == ['auto'] and not pool['items'][-1]['group_ids']
    assert len(pool['items']) == 99


def test_migration_060_is_atomic_keeps_old_batches_constraints_and_disabled_default(tmp_path, monkeypatch):
    source, staging = database.MIGRATIONS_DIR, tmp_path / 'migrations'
    staging.mkdir()
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path / 'data'))
    for key in ('SQLITE_PATH', 'PUBLISHED_DIR', 'RAW_DIR', 'WORK_DIR'):
        monkeypatch.delenv('SHIXU_' + key, raising=False)
    for path in source.glob('[0-9]*.sql'):
        if path.name < '060':
            shutil.copyfile(path, staging / path.name)
    monkeypatch.setattr(database, 'MIGRATIONS_DIR', staging)
    with database.connect() as connection:
        for i, version in enumerate((sampling.VERSION, manual.SAMPLE_VERSION)):
            key = str(i)
            connection.execute("""INSERT INTO job(job_id,request_key,logical_key,kind,parameters_json,
                parameters_hash,status,created_at_ms) VALUES(?,?,?,'source_check','{}',?,'succeeded',1)""",
                (key, key, key, 'a' * 64))
            connection.execute("""INSERT INTO core_observation_sample_batch VALUES(?,?,?,?,
                1000,21000,1,?,'succeeded','{}',2000,NULL,?)""",
                (key, key, '2026-12-01', f'09:3{i*5}', 100 if i else 5, version))
            connection.execute("INSERT INTO core_observation_sample VALUES(?,?,?,1000,1500,NULL,'{}','{}',2000)",
                               (key, key, A_STOCK))
        connection.execute('INSERT INTO core_manual_settings_revision VALUES(1,1,1,0,1,0)')
    migration = next(source.glob('060*.sql'))
    target = staging / migration.name
    target.write_text(migration.read_text() + '\nSELECT fail_migration();')
    with pytest.raises(sqlite3.OperationalError):
        database.ensure_ready()
    with database._raw_connection(database.sqlite_path()) as connection:
        assert connection.execute('PRAGMA user_version').fetchone()[0] == 59
        assert not connection.execute("SELECT 1 FROM _schema_migration WHERE name LIKE '060%'").fetchone()
        assert not connection.execute("SELECT 1 FROM sqlite_master WHERE name='core_manual_sampling_policy'").fetchone()
    shutil.copyfile(migration, target)
    with database.connect() as connection:
        assert connection.execute('PRAGMA user_version').fetchone()[0] == 60
        assert manual.policy(connection, 1) == {'interval_minutes': 5, 'include_hot': False}
        assert connection.execute('SELECT count(*) FROM core_observation_sample').fetchone()[0] == 2
        assert [r[0] for r in connection.execute('SELECT sampling_version FROM core_observation_sample_batch ORDER BY batch_id')] == [sampling.VERSION, manual.SAMPLE_VERSION]
        assert not connection.execute('PRAGMA foreign_key_check').fetchall()
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute("UPDATE core_observation_sample SET quote_json='[]'")
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute("UPDATE core_observation_sample_batch SET requested_count=6 WHERE batch_id='0'")
        assert connection.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'


def test_revision_only_changes_on_new_evidence_or_missing_slot(manual_env, monkeypatch):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    _enable(env)
    def stamp():
        return call(env, 'GET', '/manual-session-revision', params={'date': env.day})['version']
    set_clock(env, '09:30:01')
    initial = stamp()
    sample(env, '09:30:03', monkeypatch, {A_STOCK: 16})
    accepted = stamp()
    assert initial != accepted
    set_clock(env, '09:30:25')
    assert stamp() == accepted
    set_clock(env, '09:31:23')
    assert stamp() != accepted and len(env.source.calls) == 1


def test_revision_tracks_only_expired_five_minute_windows(manual_env):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    _enable(env, minute=5)

    def version(when):
        set_clock(env, when)
        return call(env, 'GET', '/manual-session-revision', params={'date': env.day})['version']

    missed = version('09:30:20')
    assert version('09:30:19') != missed
    assert version('09:31:50') == version('09:35:19') == missed
    assert version('09:35:20') != missed
    assert version('11:25:20') == version('11:52:00') == version('13:00:19')
    assert version('13:00:20') != version('12:59:00')
    assert not env.source.calls
