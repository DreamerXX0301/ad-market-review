"""Reclaim only abandoned projections, never an archived disclosure or a dated reference."""
from __future__ import annotations

from datetime import date
import json
import logging
import re
import time

from app import core
from app.services.supplement_access import supplement_access
from app.services.supplement_storage import _object_identity
from . import after_close, store

MAX_DATES = 4096
MAX_FILES = 10000
MAX_REMOVE = 64
MAX_BYTES = 8 * 1024 * 1024
NAME = re.compile(r'[0-9a-f]{64}\.json\Z')


def _references(db):
    rows = db.execute('SELECT key,value_json FROM platform_setting WHERE key GLOB ? ORDER BY key LIMIT ?',
                      (store.VERSION + ':*', MAX_DATES + 1)).fetchall()
    if len(rows) > MAX_DATES:
        raise ValueError('异动留存引用超出核验范围')
    return [tuple(row) for row in rows]


def _candidates(reader, refs, cutoff):
    live = set()
    for key, raw in refs:
        if store.slot(date.fromisoformat(key.split(':', 1)[1]).isoformat()) != key:
            raise ValueError('异动日期引用异常')
        for pointer in json.loads(raw).values():
            path, _ = _object_identity(reader.root, pointer)
            live.add(path.name)
    folder = reader.root / 'artifacts'
    if folder.is_symlink():
        raise ValueError('异动测算目录无效')
    stale, size = [], 0
    for index, path in enumerate(folder.iterdir()):
        if index >= MAX_FILES or not NAME.fullmatch(path.name) or path.is_symlink() or not path.is_file():
            raise ValueError('异动文件超出核验范围')
        if path.name in live:
            continue
        # No caller-specified path. Recheck the canonical content hash as well
        # as its type and its actual quote date before considering removal.
        if path.stat().st_size > MAX_BYTES:
            continue
        pointer = {'record_ref': 'artifacts/' + path.name, 'sha256': core.hash_file(path)}
        _, identity = _object_identity(reader.root, pointer)
        doc = reader.object(pointer)
        if doc.get('version') != store.VERSION or doc.get('source') != store.ROLLING:
            continue
        day = date.fromisoformat(doc['data']['date']).isoformat()
        if doc['days'] != [day] or day >= cutoff:
            continue
        size += path.stat().st_size
        if len(stale) == MAX_REMOVE or size > MAX_BYTES:
            break
        stale.append((path, pointer, identity))
    return stale


def after_success(job, plan):
    """Best effort, after a full scheduled publication. No history pruning on reads."""
    deadline = time.monotonic() + 2

    def current():
        if time.monotonic() > deadline:
            raise after_close.Expired()
        with core.connect() as db:
            db.execute('BEGIN')
            after_close.guard(db, job, plan)
            if not db.execute("""SELECT 1 FROM job WHERE job_id=? AND status='succeeded'
                    AND parameters_hash=?""", (job['job_id'], job['parameters_hash'])).fetchone():
                raise after_close.Expired()
            return _references(db)

    try:
        with supplement_access(exclusive=True, guard=current):
            reader, refs = store.store(), current()
            latest = json.loads(dict(refs)[store.slot(job['target_date'])])
            proof = reader.object(latest[store.ROLLING])
            if (proof['source'] != store.ROLLING or proof['data']['snapshot_id'] != plan['snapshot_id']
                    or proof['data']['date'] != job['target_date']):
                return
            stale = _candidates(reader, refs, plan['days'][-30])
            for path, pointer, identity in stale:
                if current() != refs or _object_identity(reader.root, pointer) != (path, identity):
                    return
                path.unlink()
            if stale:
                logging.getLogger(__name__).info('盘后回收无引用的过期异动测算 %d 份', len(stale))
    except after_close.Expired:
        return
    except Exception as exc:
        logging.getLogger(__name__).warning('异动测算清理未完成，保留已发布记录 %s', type(exc).__name__)
