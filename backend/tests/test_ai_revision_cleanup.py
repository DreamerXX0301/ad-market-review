"""No real services or credentials. Exercise the API/worker permission split."""
import asyncio
import errno
import os
from pathlib import Path
import time

import pytest
from app.core import connect
from app.infrastructure.credentials import CredentialStore
from app.services import ai_credential_cleanup as cleanup
from app.services import ai_service
from app.services.ai_runtime import AIRuntime
from test_ai_service import configure, drive, enable, fake, isolated, session


def aged(path):
    os.utime(path, (time.time() - 600,) * 2)
    return path


def test_worker_never_unlinks_credentials_on_read_only_mount(isolated, monkeypatch):
    runtime = AIRuntime(fake)
    try:
        enable(isolated, runtime)
        directory = CredentialStore().directory
        orphan = directory / ('ai-deepseek-' + 'f'*32 + '.enc')
        orphan.touch()
        aged(orphan)
        unlink = Path.unlink
        def deny(path, *a, **kw):
            if path.parent == directory:
                raise OSError(errno.EROFS, 'read only')
            return unlink(path, *a, **kw)
        monkeypatch.setattr(Path, 'unlink', deny)
        with pytest.raises(OSError, match='read only'):
            cleanup.reap_revisions()
        for i in range(3):
            runtime.last_cleanup = 0
            runtime.tick('locked', allow_start=False)
            task_id = session(isolated, key=f'fresh-{i}').json()['task_id']
            task = drive(runtime, task_id)
            assert task['state'] == 'completed' and task['cost']['state'] == 'estimated'
        assert orphan.exists()
    finally:
        runtime.shutdown()


def test_old_unbound_revisions_only_and_recheck_active_references(isolated):
    runtime = AIRuntime(fake)
    try:
        enable(isolated, runtime)
        store = CredentialStore()
        task_id = session(isolated).json()['task_id']
        with connect() as db:
            bound = db.execute('SELECT credential_ref FROM ai_task WHERE task_id=?',(task_id,)).fetchone()[0]
            # Exercise the independent active-task check in the absence of a config reference.
            db.execute("UPDATE ai_provider_config SET credential_ref=NULL WHERE provider_id='deepseek'")
        target = aged(store._path(bound))
        orphan = store._path('ai-openai-' + 'a'*32)
        recent = store._path('ai-openai-' + 'b'*32)
        other = store._path('ai-do-not-delete')
        for p in (orphan, recent, other):
            p.touch()
        aged(orphan)
        aged(other)
        assert cleanup.reap_revisions() == 1
        assert target.exists() and not orphan.exists() and recent.exists() and other.exists()
        ai_service.cancel_task(task_id)
        assert cleanup.reap_revisions() == 1 and not target.exists()
        assert cleanup.reap_revisions() == 0
    finally:
        runtime.shutdown()


def test_configuration_keeps_current_file_and_releases_old_revision(isolated):
    configured = configure(isolated)
    store = CredentialStore()
    first = aged(next(store.directory.glob('*.enc')))
    assert cleanup.reap_revisions() == 0 and first.exists()
    ai_service.save_provider('deepseek', dict(expected_revision=configured['config_revision'],
        api_key='only-a-test-revision', model='deepseek-flash', enabled=False))
    assert cleanup.reap_revisions() == 1 and not first.exists()
    assert len(list(store.directory.glob('*.enc'))) == 1


def test_maintenance_failure_does_not_retry_every_tick(isolated, monkeypatch, caplog):
    runtime = AIRuntime(fake)
    calls = []
    def fail(db):
        calls.append(1)
        raise OSError(errno.EROFS, 'private-name-do-not-log')
    monkeypatch.setattr(ai_service, '_purge_expired', fail)
    try:
        for _ in range(4):
            runtime.tick('locked')
        assert calls == [1] and 'private-name-do-not-log' not in caplog.text
    finally:
        runtime.shutdown()


def test_maintenance_catches_permission_failure_and_exits_cleanly(monkeypatch, caplog):
    deadlines = []
    async def wake(wait, timeout):
        wait.close()
        deadlines.append(timeout)
        if len(deadlines) < 2:
            raise TimeoutError()
    def deny():
        raise PermissionError(errno.EACCES, 'secret-location')
    monkeypatch.setattr(cleanup.asyncio, 'wait_for', wake)
    monkeypatch.setattr(cleanup, 'reap_revisions', deny)
    asyncio.run(cleanup.maintain_revisions(asyncio.Event()))
    assert deadlines == [300,600]
    assert 'PermissionError' in caplog.text and 'secret-location' not in caplog.text
