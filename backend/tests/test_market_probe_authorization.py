"""Isolated account consent, fixed probe requests and frozen collection boundaries."""
import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import core, main, worker
from app.adapters import providers
from app.infrastructure.credentials import CredentialStore
from app.services import source_service as sources, task_service as tasks
from test_queue_sources import by_id, isolated
from test_source_latest_probes import insert_probe


ACCOUNT = 'tickflow'
ROOT = '/api/v1/sources'
AUTH = f'{ROOT}/{ACCOUNT}/probe-authorization'
VERIFY = f'{ROOT}/{ACCOUNT}/verify'
SECRET = 'fixture-account-key'
GRANT_KEY = sources._PROBE_AUTHORIZATION + ACCOUNT
MAX_SAFE = 2**53 - 1
TERMINAL = {'authorized': False, 'revision': MAX_SAFE}


@pytest.fixture
def local(isolated, monkeypatch):
    """Real service, SQLite, encryption and adapter retry loop, in-memory HTTP only."""
    requests = []
    replies = []

    def handle(request):
        requests.append(request)
        if not replies:
            pytest.fail('unexpected market transport attempt')
        reply = replies.pop(0)
        return reply() if callable(reply) else reply

    monkeypatch.setattr(providers, '_http_client', lambda: httpx.Client(transport=httpx.MockTransport(handle)))
    monkeypatch.setattr(providers, 'time', SimpleNamespace(monotonic=lambda: 100., sleep=lambda _: None))
    monkeypatch.setattr(main.app.state, 'hosted', False)
    return SimpleNamespace(http=TestClient(main.app), requests=requests, replies=replies)


def success():
    return httpx.Response(200, json={'code': 0, 'data': {'item': [{'fixture': True}]}})


def configure(**values):
    return sources.configure(ACCOUNT, {'api_key': SECRET, 'active': False, **values})['probe_authorization']


def change(local, authorization, enabled):
    response = local.http.post(AUTH, json={'authorized': enabled, 'expected_revision': authorization['revision']})
    assert response.status_code == 200
    assert response.json() == {'authorized': enabled, 'revision': authorization['revision'] + 1}
    return response.json()


def verify(local, authorization):
    return local.http.post(VERIFY, json={'expected_revision': authorization['revision']})


def counts():
    with core.connect() as connection:
        return tuple(connection.execute('SELECT (SELECT count(*) FROM job), (SELECT count(*) FROM capability_probe)').fetchone())


def test_upgrade_preserves_selection_old_evidence_and_ai_without_implicit_consent(local, monkeypatch):
    CredentialStore().save(ACCOUNT, SECRET)
    core.set_setting('active_source', ACCOUNT)
    core.set_setting('source-tier:' + ACCOUNT, 'paid')
    with core.connect() as connection:
        insert_probe(connection, 'legacy', ACCOUNT, 'daily', 100, {'reason': 'old sample'})
        insert_probe(connection, 'old-feature', ACCOUNT, 'minutes', 101, {'reason': 'old adapter'})
        connection.execute('UPDATE ai_provider_config SET enabled=1, config_revision=5')
        before = list(map(tuple, connection.execute('SELECT * FROM ai_provider_config ORDER BY provider_id')))
    monkeypatch.setattr(CredentialStore, 'get', lambda *_: pytest.fail('must not decrypt credentials'))
    view = local.http.get(ROOT).json()
    assert view['paid_collection_supported'] is False
    row = by_id(view, ACCOUNT)
    assert row['active'] and row['enabled'] and row['configured'] and row['billing_mode'] == 'account'
    assert row['probe_authorization'] == {'authorized': False, 'revision': 0}
    capabilities = {c['key']: c for c in row['capabilities']}
    assert capabilities['daily']['status'] == 'available'
    assert capabilities['minutes']['status'] == 'unsupported'
    assert local.http.post(VERIFY).status_code == 403
    assert verify(local, row['probe_authorization']).status_code == 403
    granted = change(local, row['probe_authorization'], True)
    for call in (sources.client, lambda: sources.client(ACCOUNT), lambda: sources.stored_key(None, ACCOUNT)):
        with pytest.raises(providers.ProviderError):
            call()
    assert local.http.post('/api/v1/sync/tasks', json={'mode': 'initialise'}).status_code == 422
    revoked = change(local, granted, False)
    assert by_id(local.http.get(ROOT).json(), ACCOUNT)['probe_authorization'] == revoked
    assert core.setting('active_source') == ACCOUNT and core.setting('source-tier:' + ACCOUNT) == 'paid'
    with core.connect() as connection:
        assert list(map(tuple, connection.execute('SELECT * FROM ai_provider_config ORDER BY provider_id'))) == before
    assert counts() == (0, 2) and not local.requests
    assert SECRET not in json.dumps(view) and 'credential_ref' not in json.dumps(view)


def test_manual_probe_authorization_is_reversible_and_does_not_grant_collection(local):
    saved = configure(tier='paid')
    assert not saved['authorized']
    granted = change(local, saved, True)
    assert counts() == (0, 0) and not local.requests
    assert local.http.post(VERIFY).status_code == 403
    local.replies.extend([success(), httpx.Response(403, text=SECRET)])
    response = verify(local, granted)
    assert response.status_code == 200 and SECRET not in response.text
    caps = {v['key']: v for v in response.json()['capabilities']}
    assert caps['daily']['status'] == 'available' and caps['index']['status'] == 'locked'
    assert all(v['status'] == 'unsupported' for k, v in caps.items() if k not in ('daily', 'index'))
    assert [r.url.params['symbol'] for r in local.requests] == ['600519.SH', '000001.SH']
    for request in local.requests:
        assert request.headers['X-api-key'] == SECRET and SECRET not in str(request.url)
        assert request.url.path == '/v1/klines' and request.url.params['period'] == '1d'
        assert request.url.params['count'] == '2' and request.url.params['adjust'] == 'none'
    with pytest.raises(providers.ProviderError):
        sources.client(ACCOUNT)
    revoked = change(local, granted, False)
    assert verify(local, revoked).status_code == 403 and verify(local, granted).status_code == 409
    assert counts() == (0, 2)
    assert by_id(local.http.get(ROOT).json(), ACCOUNT)['capabilities'] == response.json()['capabilities']
    renewed = change(local, revoked, True)
    assert verify(local, granted).status_code == 409
    local.replies.extend([success(), success()])
    assert verify(local, renewed).status_code == 200
    assert counts() == (0, 4) and len(local.requests) == 4
    with core.connect() as connection:
        assert all(SECRET not in row[0] for row in connection.execute(
            'SELECT value_json FROM platform_setting UNION ALL SELECT evidence_json FROM capability_probe'))


def test_forged_options_missing_configuration_and_stale_grants_never_send(local):
    grant = {'authorized': True, 'expected_revision': 0}
    assert local.http.post(AUTH, json=grant).status_code == 422
    for source, status in [('fuyao', 422), ('tickflow-public', 422), ('unregistered', 404)]:
        assert local.http.post(f'{ROOT}/{source}/probe-authorization', json=grant).status_code == status
    saved = configure()
    valid = {**grant, 'expected_revision': saved['revision']}
    for extra in ({'authorized': 1}, {'authorized': 'false'}, {'expected_revision': True},
                  {'expected_revision': -1}, {'expected_revision': 2**53}, {'expected_revision': 1.0},
                  {'expected_revision': '1'}, {'paid_collection': True},
                  {'api_key': SECRET}, {'capability': 'minutes'}):
        response = local.http.post(AUTH, json={**valid, **extra})
        assert response.status_code == 422 and SECRET not in response.text
    assert local.http.post(AUTH, json=grant).status_code == 409
    for body in ({'allow_paid': True}, {'tier': {'authorized': True}}, {'api_key': True}, {'enabled': 'false'}):
        assert local.http.post(f'{ROOT}/{ACCOUNT}/configure', json=body).status_code == 422
    for path in ('tasks', 'topics', 'market-supplement'):
        assert local.http.post('/api/v1/sync/' + path, json={'mode': 'initialise', 'source_id': ACCOUNT}).status_code == 422
    granted = change(local, saved, True)
    for body in ({'expected_revision': True}, {'expected_revision': 2**53}, {'allow_paid': True},
                 {'expected_revision': granted['revision'], 'path': '/other'}):
        assert local.http.post(VERIFY, json=body).status_code == 422
    with pytest.raises(providers.ProviderError):
        providers.ProviderClient(ACCOUNT, SECRET).request('/v1/klines', {
            'symbol': '600519.SH', 'period': '1d', 'count': 2, 'adjust': 'none'}, before_attempt=lambda: None)
    restricted, _ = sources._session(ACCOUNT, verifying=True, expected_revision=granted['revision'])
    with pytest.raises(providers.ProviderError):
        restricted.request('/v1/klines', {'symbol': '600519.SH', 'period': '1m', 'count': 2, 'adjust': 'none'})
    assert counts() == (0, 0) and not local.requests


@pytest.mark.parametrize('change_type', ['replace', 'disable', 'revoke', 'reopen'])
def test_inflight_probe_cannot_cross_an_authorization_change(local, change_type):
    granted = change(local, configure(), True)

    def interrupt():
        if change_type == 'replace':
            configure(api_key='fixture-second')
        elif change_type == 'disable':
            sources.configure(ACCOUNT, {'active': False, 'enabled': False})
            sources.configure(ACCOUNT, {'active': False, 'enabled': True})
        else:
            closed = sources.authorize_probe(ACCOUNT, {'authorized': False, 'expected_revision': granted['revision']})
            if change_type == 'reopen':
                sources.authorize_probe(ACCOUNT, {'authorized': True, 'expected_revision': closed['revision']})
        return success()

    local.replies.append(interrupt)
    assert verify(local, granted).status_code == 409
    state = by_id(local.http.get(ROOT).json(), ACCOUNT)['probe_authorization']
    assert state['authorized'] == (change_type == 'reopen') and state['revision'] > granted['revision']
    assert len(local.requests) == 1 and counts() == (0, 0)


@pytest.mark.parametrize('first_status', [429, 503, 200])
def test_revocation_during_spacing_blocks_the_next_get(local, monkeypatch, first_status):
    granted = change(local, configure(), True)
    local.replies.append(success() if first_status == 200 else httpx.Response(first_status))
    def revoke(_):
        if not getattr(revoke, 'done', False):
            revoke.done = True
            sources.authorize_probe(ACCOUNT, {'authorized': False, 'expected_revision': granted['revision']})
    monkeypatch.setattr(providers.time, 'sleep', revoke)
    assert verify(local, granted).status_code == 409
    assert len(local.requests) == 1 and counts() == (0, 1)


def test_account_timeouts_and_throttling_never_retry_or_leak_the_provider_error(local):
    granted = change(local, configure(), True)

    def timeout():
        raise httpx.ReadTimeout(SECRET)

    local.replies.extend([timeout, httpx.Response(429, text=SECRET)])
    result = verify(local, granted)
    assert result.status_code == 200 and SECRET not in result.text
    assert [r.url.params['symbol'] for r in local.requests] == ['600519.SH', '000001.SH']
    assert [v['status'] for v in result.json()['capabilities'][:2]] == ['unverified', 'unverified']
    assert counts() == (0, 2)


def test_bad_or_ambiguous_samples_do_not_mark_an_account_verified(local):
    granted = change(local, configure(), True)
    for value in ({'data': [None]}, {'data': {'item': [{}]}}, {'data': {'timestamp': [False]}},
                  {'data': {'item': SECRET}}, {'code': 403, 'data': [{'fixture': True}]},
                  {'error': SECRET, 'data': [{'fixture': True}]}):
        local.replies.extend([httpx.Response(200, json=value), success()])
        result = verify(local, granted)
        assert result.status_code == 200 and SECRET not in result.text
        assert [v['status'] for v in result.json()['capabilities'][:2]] == ['unverified', 'available']


def test_an_increment_lock_prevents_another_account_send_until_controls_return(local, monkeypatch):
    from app.services import sync_progress

    granted = change(local, configure(), True)
    local.replies.append(success())
    monkeypatch.setattr(providers.time, 'sleep', lambda _: monkeypatch.setattr(
        sync_progress, 'lock_record', lambda _: {'root_task_id': 'fixture'}))
    assert verify(local, granted).status_code == 409
    assert len(local.requests) == 1 and counts() == (0, 1)


def test_free_registered_and_public_paths_keep_original_scope_and_no_account_key(local):
    configure()
    sources.configure('fuyao', {'api_key': 'fixture-baseline'})
    local.replies.extend(success() for _ in range(9))
    for identifier in ('fuyao', 'tickflow-public'):
        result = local.http.post(f'{ROOT}/{identifier}/verify')
        assert result.status_code == 200 and result.json()['probe_authorization'] is None
    assert [req.headers.get('X-api-key') for req in local.requests] == ['fixture-baseline'] * 7 + [None] * 2
    assert counts() == (0, 9)
    old = local.http.post('/api/v1/sync/tasks', json={'mode': 'initialise'}).json()
    assert old['parameters']['source_id'] == 'fuyao'
    tasks.change_task(old['job_id'], 'pause')
    granted = change(local, by_id(local.http.get(ROOT).json(), ACCOUNT)['probe_authorization'], True)
    change(local, granted, False)
    assert tasks.task_view(old['job_id'])['status'] == 'paused'
    assert tasks.task_view(old['job_id'])['parameters'] == old['parameters']
    tasks.change_task(old['job_id'], 'cancel')
    retry = tasks.change_task(old['job_id'], 'retry')
    assert retry['parameters'] == old['parameters'] and retry['parameters_hash'] == old['parameters_hash']
    assert len(local.requests) == 9


@pytest.mark.parametrize('identifier', [ACCOUNT, 'unregistered', 'tickflow-public'])
def test_worker_and_retries_reject_unadapted_frozen_source_without_rewriting_it(local, identifier, monkeypatch):
    granted = change(local, configure(), True)

    def frozen(kind):
        # Simulate pre-existing jobs without passing through today's admission checks.
        params = {'source_id': identifier}
        with core.connect() as connection:
            connection.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,parameters_json,
                parameters_hash,status,created_at_ms) VALUES(?,?,?,?,?,?,'queued',?)''',
                (kind, kind, kind, kind, core.dumps(params), core.digest(params), core.now_ms()))
        return tasks.task_view(kind)

    if identifier in sources.CATALOG:
        with pytest.raises(HTTPException, match='账号验证授权'):
            tasks.create_task('initialise', {'source_id': identifier})
        assert counts() == (0, 0)
    job = frozen('topic_refresh')
    tasks.change_task(job['job_id'], 'pause')
    with pytest.raises(HTTPException, match='账号验证授权'):
        tasks.change_task(job['job_id'], 'resume')
    assert tasks.task_view(job['job_id'])['status'] == 'paused'
    tasks.change_task(job['job_id'], 'cancel')
    change(local, granted, False)
    assert local.http.post(f"/api/v1/tasks/{job['job_id']}/retry").status_code == 409
    assert counts() == (1, 0)
    assert tasks.task_view(job['job_id'])['parameters_hash'] == job['parameters_hash']
    frozen('initialise')
    claimed = tasks.claim_next('fixture-worker')
    monkeypatch.setattr(sources, 'client', lambda *_: pytest.fail('unexpected market client'))
    with pytest.raises(ValueError, match='账号验证授权'):
        worker.dispatch(claimed)
    assert not local.requests


def test_hosted_and_cross_origin_are_denied_before_authorization(local, monkeypatch):
    saved = configure()
    payload = {'authorized': True, 'expected_revision': saved['revision']}
    assert local.http.post(AUTH, json=payload, headers={'Origin': 'https://untrusted.example'}).status_code == 403
    monkeypatch.setattr(main.app.state, 'hosted', True)
    for path in (AUTH, AUTH.replace('/sources/', '/%73ources/'), VERIFY):
        assert local.http.post(path, json=payload).status_code == 403
    assert local.http.get('/api/v1/bootstrap').json()['sources'] == []
    assert 'probe_authorization' not in local.http.get('/api/v1/data/status').text
    assert by_id(sources.list_sources(), ACCOUNT)['probe_authorization'] == saved
    assert counts() == (0, 0) and not local.requests


def test_standard_restore_revokes_grants_but_preserves_keys_selection_and_history(local, tmp_path, monkeypatch):
    from test_market_storage_backup import module

    granted = change(local, configure(active=True), True)
    local.replies.extend([success(), success()])
    original = verify(local, granted).json()
    bundle, restored = tmp_path / 'bundle', tmp_path / 'restored'
    module('backup').perform_backup(core.data_dir(), bundle)
    restore = module('restore')
    before = restore.verify_backup(bundle)
    assert restore.perform_restore(bundle, restored)['market_probe_authorizations_reset'] == 1
    assert restore.verify_backup(bundle) == before
    assert by_id(sources.list_sources(), ACCOUNT)['probe_authorization'] == granted
    monkeypatch.setenv('SHIXU_DATA_DIR', str(restored))
    row = by_id(sources.list_sources(), ACCOUNT)
    assert row['active'] and row['configured'] and row['enabled']
    assert row['capabilities'] == original['capabilities']
    assert row['probe_authorization'] == {'authorized': False, 'revision': granted['revision'] + 1}
    assert verify(local, granted).status_code == 409
    assert verify(local, row['probe_authorization']).status_code == 403
    assert counts() == (0, 2) and len(local.requests) == 2
    reopened = change(local, row['probe_authorization'], True)
    assert reopened['revision'] > granted['revision']
    assert counts() == (0, 2) and len(local.requests) == 2


def seed_revision(revision, *, authorized=True):
    configure()
    saved = {**core.setting(GRANT_KEY), 'authorized': authorized, 'revision': revision}
    core.set_setting(GRANT_KEY, saved)
    return saved


def assert_terminal(local):
    before = core.setting(GRANT_KEY)
    assert before['authorized'] is False and before['revision'] == MAX_SAFE
    assert by_id(local.http.get(ROOT).json(), ACCOUNT)['probe_authorization'] == TERMINAL
    for old in (0, 1, MAX_SAFE - 1, MAX_SAFE):
        assert local.http.post(AUTH, json={'authorized': True, 'expected_revision': old}).status_code == 409
        assert verify(local, {'revision': old}).status_code == 409
    repeated = local.http.post(AUTH, json={'authorized': False, 'expected_revision': MAX_SAFE})
    assert repeated.status_code == 200 and repeated.json() == TERMINAL
    assert core.setting(GRANT_KEY) == before


def test_revoke_legacy_maximum_does_not_recycle_revision_zero(local):
    original = seed_revision(MAX_SAFE)
    assert by_id(local.http.get(ROOT).json(), ACCOUNT)['probe_authorization'] == TERMINAL
    assert verify(local, original).status_code == 409
    assert core.setting(GRANT_KEY) == original
    reply = local.http.post(AUTH, json={'authorized': False, 'expected_revision': MAX_SAFE})
    stale = local.http.post(AUTH, json={'authorized': True, 'expected_revision': 0})
    assert (reply.status_code, reply.json(), stale.status_code) == (200, TERMINAL, 409)
    assert_terminal(local)
    assert counts() == (0, 0) and not local.requests


def test_last_usable_grant_can_be_revoked_before_publication(local):
    saved = seed_revision(MAX_SAFE - 2, authorized=False)
    granted = change(local, saved, True)
    assert granted['revision'] == MAX_SAFE - 1

    def revoke():
        assert change(local, granted, False) == TERMINAL
        return success()

    local.replies.append(revoke)
    assert verify(local, granted).status_code == 409
    assert_terminal(local)
    assert counts() == (0, 0) and len(local.requests) == 1


def test_closed_penultimate_revision_cannot_grant_without_room_to_revoke(local):
    saved = seed_revision(MAX_SAFE - 1, authorized=False)
    assert local.http.post(AUTH, json={'authorized': True, 'expected_revision': MAX_SAFE - 1}).status_code == 409
    assert core.setting(GRANT_KEY) == saved
    assert change(local, saved, False) == TERMINAL
    assert_terminal(local)
    assert not local.requests


def test_invalid_saved_values_are_never_treated_as_a_fresh_install(local):
    saved = seed_revision(1)
    invalid = [None, False, {}, {**saved, 'authorized': 1}, {**saved, 'extra': True},
               {**saved, 'credential_revision': None}]
    invalid.extend({**saved, 'revision': v} for v in (None, False, True, 0, -1, 1.0, '2', MAX_SAFE + 1, 10**30))
    for value in invalid:
        core.set_setting(GRANT_KEY, value)
        assert by_id(sources.list_sources(include_supplement=False), ACCOUNT)['probe_authorization'] == TERMINAL
        assert local.http.post(AUTH, json={'authorized': True, 'expected_revision': 0}).status_code == 409
        assert verify(local, {'revision': MAX_SAFE}).status_code == 409
        assert core.setting(GRANT_KEY) == value
        closed = local.http.post(AUTH, json={'authorized': False, 'expected_revision': MAX_SAFE})
        assert closed.status_code == 200 and closed.json() == TERMINAL
        assert core.setting(GRANT_KEY)['revision'] == MAX_SAFE
    assert not local.requests


def test_revocation_requires_no_valid_credential_binding_and_rotation_does_not_replay_it(local):
    saved = seed_revision(10)
    core.set_setting('source-credential-revision:' + ACCOUNT, {'unknown': True})
    closed = change(local, saved, False)
    assert core.setting(GRANT_KEY)['credential_revision'] is None
    assert by_id(local.http.get(ROOT).json(), ACCOUNT)['probe_authorization'] == closed
    assert local.http.post(AUTH, json={'authorized': True, 'expected_revision': 11}).status_code == 409
    assert configure(api_key='fixture-repair') == {'authorized': False, 'revision': 12}
    assert local.http.post(AUTH, json={'authorized': True, 'expected_revision': 11}).status_code == 409
    assert verify(local, saved).status_code == 409
    assert not local.requests


@pytest.mark.parametrize('revision', [MAX_SAFE - 1, MAX_SAFE, MAX_SAFE + 1])
def test_rotation_and_disable_cannot_reset_exhausted_authorization(local, revision):
    original = seed_revision(revision)
    assert configure(api_key='fixture-rotation') == TERMINAL
    assert core.setting(GRANT_KEY)['credential_revision'] != original['credential_revision']
    for enabled in (False, True):
        row = sources.configure(ACCOUNT, {'enabled': enabled, 'active': False})
        assert row['probe_authorization'] == TERMINAL
    assert_terminal(local)
    assert not local.requests


@pytest.mark.parametrize('revision', [MAX_SAFE - 1, MAX_SAFE, MAX_SAFE + 1])
def test_standard_restore_closes_exhausted_grants_without_reusing_a_revision(local, tmp_path, monkeypatch, revision):
    from test_market_storage_backup import module

    original = seed_revision(revision, authorized=revision <= MAX_SAFE)
    bundle, restored = tmp_path / 'bundle', tmp_path / 'restored'
    module('backup').perform_backup(core.data_dir(), bundle)
    restore = module('restore')
    before = restore.verify_backup(bundle)
    assert restore.perform_restore(bundle, restored)['market_probe_authorizations_reset'] == 1
    assert restore.verify_backup(bundle) == before and core.setting(GRANT_KEY) == original
    monkeypatch.setenv('SHIXU_DATA_DIR', str(restored))
    core.ensure_ready()
    assert_terminal(local)
    assert not local.requests


@pytest.mark.parametrize('damage', [
    {'revision': True}, {'revision': -1}, {'revision': 0}, {'revision': '1'},
    {'authorized': 1}, {'extra': True}, {'credential_revision': None},
])
def test_standard_restore_rejects_invalid_grant_without_leaving_a_copy(local, tmp_path, damage):
    from test_market_storage_backup import module

    original = {**seed_revision(1), **damage}
    core.set_setting(GRANT_KEY, original)
    bundle, target = tmp_path / 'bundle', tmp_path / 'rejected'
    module('backup').perform_backup(core.data_dir(), bundle)
    restore = module('restore')
    before = restore.verify_backup(bundle)
    with pytest.raises(ValueError, match='Invalid market probe authorization'):
        restore.perform_restore(bundle, target)
    assert not target.exists() and not list(tmp_path.glob('.shixu-restore-*'))
    assert restore.verify_backup(bundle) == before and core.setting(GRANT_KEY) == original
    assert not local.requests


def test_unrecognized_authorizations_and_billing_modes_fail_closed(local, monkeypatch):
    granted = change(local, configure(), True)
    key = sources._PROBE_AUTHORIZATION + ACCOUNT
    stored = core.setting(key)
    for invalid in (True, {'authorized': True}, {**stored, 'authorized': 1}, {**stored, 'override': True},
                    {**stored, 'credential_revision': 'obsolete'}, {**stored, 'revision': True}):
        core.set_setting(key, invalid)
        row = by_id(sources.list_sources(include_supplement=False), ACCOUNT)
        assert not row['probe_authorization']['authorized']
        assert verify(local, granted).status_code in (403, 409)
    core.set_setting(key, stored)
    for mode in ('paid', 'unknown', None):
        monkeypatch.setitem(sources.CATALOG[ACCOUNT], 'billing_mode', mode)
        assert by_id(sources.list_sources(include_supplement=False), ACCOUNT)['probe_authorization'] is None
        assert local.http.post(AUTH, json={'authorized': True, 'expected_revision': granted['revision']}).status_code == 422
        assert local.http.post(VERIFY).status_code == 422
        with pytest.raises(providers.ProviderError):
            sources.client(ACCOUNT)
    monkeypatch.setitem(sources.CATALOG[ACCOUNT], 'billing_mode', 'account')
    monkeypatch.delitem(sources.CATALOG[ACCOUNT], 'probes')
    assert by_id(sources.list_sources(include_supplement=False), ACCOUNT)['probe_authorization'] is None
    assert local.http.post(AUTH, json={'authorized': True, 'expected_revision': granted['revision']}).status_code == 422
    assert verify(local, granted).status_code == 422
    assert counts() == (0, 0) and not local.requests


@pytest.mark.parametrize('kind,params', [
    ('initialise', {'window': 'near-one-year'}),
    ('topic_refresh', {'source_id': 'fuyao'}),
    ('source_check', {'operation': 'local_coverage_check', 'source_id': 'local-files'}),
    ('source_check', {'operation': 'market_supplement', 'source_id': 'local-cache', 'revalidate_only': True}),
    ('source_check', {'operation': 'market_supplement', 'source_id': 'akshare-public', 'year_history': False}),
])
def test_legacy_free_and_local_retries_do_not_gain_an_account_or_new_fields(local, kind, params):
    original = tasks.create_task(kind, params)
    tasks.change_task(original['job_id'], 'pause')
    change(local, configure(), True)
    resumed = tasks.change_task(original['job_id'], 'resume')
    assert resumed['status'] == 'queued' and resumed['parameters'] == params
    tasks.change_task(original['job_id'], 'cancel')
    retried = tasks.change_task(original['job_id'], 'retry')
    assert retried['parameters'] == params and retried['parameters_hash'] == original['parameters_hash']
    assert not local.requests
