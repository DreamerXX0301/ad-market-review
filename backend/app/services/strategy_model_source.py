"""Optional, read-only use of a local installation's verified strategy models.

Only the native launcher's private manifest is accepted. Browser input never
chooses a path or an endpoint. No credential store is shared with the API's
configuration or cleanup code. Only the worker resolves the key, after claim.
"""
from __future__ import annotations

from contextlib import closing
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import sqlite3
import stat

from app.core import digest, sqlite_path
from app.hosted import hosted_site
from app.infrastructure.credentials import CredentialStore
from app.services import ai_service as service

ENV = 'SHIXU_STRATEGY_MODEL_SOURCE'
PREFIX = service.STRATEGY_SOURCE_PREFIX
_INVALID = (OSError, ValueError, TypeError, KeyError, AttributeError, sqlite3.Error)


def enabled():
    return bool(os.environ.get(ENV)) and not hosted_site()


def _private(path, *, mutable=False):
    info = path.lstat()
    if (not path.is_absolute() or path.resolve() != path or not stat.S_ISREG(info.st_mode)
            or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1):
        raise ValueError('不安全的本机配置路径')
    identity = (info.st_dev, info.st_ino)
    return identity if mutable else (*identity, info.st_size, info.st_mtime_ns)


@dataclass(frozen=True, repr=False)
class Model:
    row: dict
    caps: dict
    directory: Path
    master: Path
    token: str

    def limits(self, local):
        return {**local, 'timeout_seconds': self.caps['timeout_seconds'],
                **{name: min(local[name], self.caps[name])
                   for name in ('daily_budget_nusd', 'daily_request_limit')}}

    def view(self, local):
        key = self.row['provider_id']
        return {'provider_id': key, 'name': 'DeepSeek' if key == 'deepseek' else 'OpenAI',
                'configured': True, 'enabled': True, 'model': self.row['model'],
                'config_revision': self.row['config_revision'], 'strategy_source': self.token,
                'limits': service.limits_view(self.limits(local)), 'verification': {'state': 'passed'}}

    def matches(self, task):
        return (task['credential_ref'] == PREFIX + self.token
                and task['provider_id'] == self.row['provider_id'] and task['model'] == self.row['model']
                and task['session_id'] is None and task['operation'] == 'message'
                and json.loads(task['result_json'] or '{}').get('purpose') == service.STRATEGY_DRAFT)


def _source():
    manifest = Path(os.environ[ENV])
    _private(manifest)
    spec = json.loads(manifest.read_text(encoding='utf-8'))
    base, db = Path(spec['data_dir']), Path(spec['sqlite_path'])
    directory = Path(spec['storage_roots']['credentials'])
    master = Path(spec['master_key_path'])
    if (not re.fullmatch(r'http://127\.0\.0\.1:\d{1,5}', spec['url'])
            or db != base / 'business/app.sqlite3' or directory != base / 'credentials'
            or master.is_relative_to(base) or db.samefile(sqlite_path())
            or directory.resolve() != directory or directory == CredentialStore().directory.resolve()):
        raise ValueError('需要独立的本机模型来源')
    db_id = _private(db, mutable=True)
    master_id = _private(master)
    with closing(sqlite3.connect(db.as_uri() + '?mode=ro', uri=True, timeout=.5)) as connection:
        connection.row_factory = sqlite3.Row
        for pragma in ('foreign_keys=ON', 'recursive_triggers=ON', 'busy_timeout=500', 'query_only=ON'):
            connection.execute('PRAGMA ' + pragma)
        connection.execute('BEGIN')
        caps = service._limits(connection)
        rows = connection.execute("""SELECT provider_id,model,config_revision,credential_revision,
            credential_ref,enabled,verification_json FROM ai_provider_config WHERE enabled=1""").fetchall()
    if (caps['timeout_seconds'] not in (30, 45, 60) or not 1 <= caps['daily_request_limit'] <= 200
            or not 10_000_000 <= caps['daily_budget_nusd'] <= 100_000_000_000):
        raise ValueError('来源限额配置不可用')
    models = {}
    for record in rows:
        row = dict(record)
        key, ref = row['provider_id'], row['credential_ref']
        try:
            if (key not in service.MODELS or not service.price(key, row['model'])
                    or not re.fullmatch(r'ai-' + key + r'-[0-9a-f]{32}', ref or '')):
                continue
            receipt = service._verification(row, caps)
            signature = service.config_signature(row, caps)
            if receipt.get('state') != 'passed' or receipt.get('config_signature') != signature:
                continue
            # Only opaque identities leave this process. Rotating either file,
            # disabling/re-enabling the model or switching installations invalidates it.
            credential = directory / (ref + '.enc')
            token = digest([db_id, master_id, _private(credential), signature,
                            row['config_revision'], receipt.get('checked_at_ms'), caps])
            models[key] = Model(row, caps, directory, master, token)
        except _INVALID:
            continue
    return models


def available():
    if not enabled():
        return {}
    try:
        return _source()
    except _INVALID:
        return {}


def linked(task):
    return bool(task and task['credential_ref'].startswith(PREFIX))


def resolve(task):
    if linked(task):
        model = available().get(task['provider_id'])
        if model and model.matches(task):
            return model
    return None


def peek(db, task_id=None):
    """Inspect only routing fields. The caller rechecks queue identity under lock."""
    fields = 'task_id,operation,session_id,provider_id,model,credential_ref,result_json'
    if task_id is None:
        return db.execute(f"SELECT {fields} FROM ai_task WHERE state='queued' ORDER BY created_at_ms,rowid LIMIT 1").fetchone()
    return db.execute(f'SELECT {fields} FROM ai_task WHERE task_id=?', (task_id,)).fetchone()


def settings(db, task, model):
    limits = service._limits(db)
    if not linked(task):
        return service._provider(db, task['provider_id']), limits
    if model and model.matches(task):
        return model.row, model.limits(limits)
    # A missing source must invalidate the task, even if this installation
    # happens to use the very same provider and model.
    return {'provider_id': task['provider_id'], 'enabled': False, 'model': '',
            'credential_revision': -1, 'credential_ref': ''}, limits


def worker_key(task):
    model = resolve(task)
    if not model or service.config_signature(model.row, model.caps) != task['config_signature']:
        raise ValueError('模型配置已变化')
    store = CredentialStore()
    store.directory, store.master_path, store.explicit_master = model.directory, model.master, True
    return store.get(model.row['credential_ref'])
