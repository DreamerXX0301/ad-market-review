"""Only temporary stores and fake transports. No real model receives a request."""
import json
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

from app import core
from app.infrastructure.credentials import CredentialStore
from app.services import ai_service, strategy_model_source as links
from app.services.ai_runtime import AIRuntime
from test_ai_service import isolated, enable, drive, fake, session
from test_strategy_draft import ROUTE, change, plan

PROVIDERS = '/api/v1/ai/providers'
TEXT = '日线涨幅超过3%'


@pytest.fixture
def source(isolated, tmp_path, monkeypatch):
    base = tmp_path / 'daily'
    master = tmp_path / 'outside'
    master.write_bytes(Fernet.generate_key())
    master.chmod(0o600)
    manifest = tmp_path / 'service.json'
    with monkeypatch.context() as env:
        env.setenv('SHIXU_DATA_DIR', str(base))
        env.setenv('SHIXU_CREDENTIAL_DIR', str(base / 'credentials'))
        env.setenv('SHIXU_CREDENTIAL_MASTER_KEY_FILE', str(master))
        core.ensure_ready()
        with core.connect() as db:
            db.execute("UPDATE ai_instance_limits SET daily_request_limit=12, timeout_seconds=60")
        runtime = AIRuntime(fake)
        try:
            for provider in ['deepseek', 'openai']:
                enable(isolated, runtime, provider)
        finally:
            runtime.shutdown()
        core.sqlite_path().chmod(0o600)
        manifest.write_text(json.dumps(dict(
            url='http://127.0.0.1:8888', data_dir=str(base), sqlite_path=str(core.sqlite_path()),
            storage_roots={'credentials': str(base / 'credentials')}, master_key_path=str(master))))
        manifest.chmod(0o600)
    monkeypatch.setenv(links.ENV, str(manifest))
    return manifest


def listing(client):
    return [p for p in client.get(PROVIDERS + '?purpose=strategy').json()['items'] if p.get('strategy_source')]


def submission(item, key='linked-1', **edits):
    return {**dict(text=TEXT, target='sector', provider_id=item['provider_id'],
                   expected_model=item['model'], expected_config_revision=item['config_revision'],
                   strategy_source=item['strategy_source'], consent=True, request_key=key), **edits}


def test_listing_is_opt_in_read_only_and_only_for_strategy(isolated, source, monkeypatch):
    def forbidden(*args):
        raise AssertionError('API cannot read a model key')
    monkeypatch.setattr(CredentialStore, 'get', forbidden)
    monkeypatch.setattr(CredentialStore, '_cipher', forbidden)
    main = json.loads(source.read_text())
    prior = Path(main['sqlite_path']).read_bytes()
    assert not any(x['configured'] for x in isolated.get(PROVIDERS).json()['items'])
    assert session(isolated).status_code == 409
    options = listing(isolated)
    assert {p['provider_id'] for p in options} == {'openai', 'deepseek'}
    assert all(p['limits']['daily_request_limit'] == 12 and p['limits']['timeout_seconds'] == 60 for p in options)
    for word in ['fixture-secret', 'credential_ref', 'config_signature', 'task_id', 'ai-deepseek-', str(source.parent)]:
        assert word not in json.dumps(options)
    body = submission(options[0])
    assert isolated.post(ROUTE, json={**body, 'consent': False}).status_code == 422
    assert isolated.post(ROUTE, json={**body, 'strategy_source': 'f' * 64}).status_code == 409
    assert isolated.post(ROUTE, json={**body, 'strategy_source': None}).status_code == 409
    assert isolated.post(ROUTE, json={**body, 'strategy_source': str(source)}).status_code == 422
    assert isolated.post(ROUTE, json={**body, 'text': '明显放量'}).status_code == 200
    with core.connect() as db:
        assert db.execute('SELECT COUNT(*) FROM ai_task').fetchone()[0] == 0
    assert prior == Path(main['sqlite_path']).read_bytes()
    with monkeypatch.context() as env:
        env.setenv('SHIXU_HOSTED', '1')
        assert not listing(isolated)
        assert isolated.post(ROUTE, json=body).status_code == 409
    source.chmod(0o644)
    assert not listing(isolated)
    source.chmod(0o600)
    monkeypatch.delenv(links.ENV)
    assert not listing(isolated)


def test_local_config_unchanged_worker_scoped_key_and_receipt(isolated, source, monkeypatch):
    client = isolated
    calls = []
    original = CredentialStore.get
    def read(store, ref):
        calls.append(store.directory)
        return original(store, ref)
    monkeypatch.setattr(CredentialStore, 'get', read)
    def transport(request, key, cancel):
        assert key == 'fixture-secret-' + request['provider_id']
        assert request['timeout_seconds'] == 60
        assert not {'strategy_source', 'strategy_draft', 'agent', 'allow_web', 'tools'} & request.keys()
        assert 'fixture-secret' not in json.dumps(request)
        return {**fake(request, key, cancel), 'output': {**plan(change(TEXT)), 'logic': 'all'}}
    runtime = AIRuntime(transport)
    try:
        for i, item in enumerate(listing(client)):
            body = submission(item, 'linked-' + item['provider_id'], target='stock' if i else 'sector')
            result = client.post(ROUTE, json=body)
            assert result.status_code == 202, result.text
            identifier = result.json()['task_id']
            assert client.post(ROUTE, json=body).json()['task_id'] == identifier
            assert len(calls) == i
            with core.connect() as db:
                task = dict(db.execute('SELECT * FROM ai_task WHERE task_id=?', (identifier,)).fetchone())
                assert task['credential_ref'].startswith(links.PREFIX)
                assert not any(x in str(task) for x in ['fixture-secret', 'ai-deepseek-', 'ai-openai-', str(source)])
                assert not links.resolve({**task, 'session_id': 'chat'})
                assert not links.resolve({**task, 'operation': 'verify'})
            done = drive(runtime, identifier)
            assert done['state'] == 'completed', done
            assert done['proposal']['candidate']['definition']['all'][0]['value'] == 3
            assert done['cost']['state'] == 'estimated'
            assert item['strategy_source'] not in json.dumps(done)
        assert calls == [source.parent / 'daily' / 'credentials'] * 2
        assert not CredentialStore().directory.exists()
        assert not any(x['configured'] for x in client.get(PROVIDERS).json()['items'])
        with core.connect() as db:
            assert not db.execute("SELECT * FROM ai_task WHERE credential_ref!='' OR request_json!='{}'").fetchone()
            db.execute('UPDATE ai_instance_limits SET daily_request_limit=2')
        assert client.post(ROUTE, json=submission(item, 'over-limit')).status_code == 429
    finally:
        runtime.shutdown()


def test_change_or_revocation_never_falls_back_to_the_same_local_model(isolated, source, monkeypatch):
    runtime = AIRuntime(fake)
    try:
        enable(isolated, runtime)
    finally:
        runtime.shutdown()
    provider = next(p for p in listing(isolated) if p['provider_id'] == 'deepseek')
    key = next((source.parent / 'daily/credentials').glob('ai-deepseek-*.enc'))
    body = submission(provider)
    sent = []
    runtime = AIRuntime(lambda *args: sent.append(True))
    try:
        task = isolated.post(ROUTE, json=body).json()['task_id']
        key.rename(key.with_suffix('.retired'))
        assert isolated.post(ROUTE, json={**body, 'request_key': 'after-rotation'}).status_code == 409
        assert isolated.post(ROUTE, json=body).json()['task_id'] == task
        result = drive(runtime, task)
        assert result['reason_code'] == 'configuration_changed' and result['cost']['state'] == 'not_sent'
        assert not sent
        key.with_suffix('.retired').rename(key)
        task = isolated.post(ROUTE, json=submission(provider, 'before-send')).json()['task_id']
        original = CredentialStore.get
        def revoke(*args):
            value = original(*args)
            monkeypatch.delenv(links.ENV)
            return value
        monkeypatch.setattr(CredentialStore, 'get', revoke)
        result = drive(runtime, task)
        assert result['reason_code'] == 'configuration_changed' and result['cost']['state'] == 'not_sent'
        assert not sent
    finally:
        runtime.shutdown()


def test_inflight_source_change_withholds_result_but_keeps_billing(isolated, source):
    provider = listing(isolated)[0]
    def transport(request, key, cancel):
        source.unlink()
        return {**fake(request, key, cancel), 'output': {**plan(change(TEXT)), 'logic': 'all'}}
    runtime = AIRuntime(transport)
    try:
        identifier = isolated.post(ROUTE, json=submission(provider)).json()['task_id']
        done = drive(runtime, identifier)
        assert done['reason_code'] == 'configuration_changed'
        assert 'proposal' not in done and done['cost']['state'] == 'estimated'
    finally:
        runtime.shutdown()
