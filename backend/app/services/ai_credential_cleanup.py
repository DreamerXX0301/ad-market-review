"""Reap old, unreferenced AI revisions in the API, never in the read-only worker."""
import asyncio
import logging
import os
import re
import sqlite3
import time
from contextlib import suppress

from app.core import connect
from app.infrastructure.credentials import CredentialStore

_INTERVAL = 300
_REVISION = re.compile(r'ai-(?:deepseek|openai)-[a-f0-9]{32}\.enc')
logger = logging.getLogger('shixu.api')


def reap_revisions():
    store = CredentialStore()
    if not store.directory.is_dir():
        return 0
    cutoff = time.time() - _INTERVAL
    candidates = []
    with os.scandir(store.directory) as entries:
        for entry in entries:
            if not _REVISION.fullmatch(entry.name) or not entry.is_file(follow_symlinks=False):
                continue
            with suppress(FileNotFoundError):
                if entry.stat(follow_symlinks=False).st_mtime < cutoff:
                    candidates.append(store.directory / entry.name)
                    if len(candidates) == 100:
                        break
    if not candidates:
        return 0
    removed = 0
    with store.source_write_lock('ai-revisions'):
        # A task can bind only a currently configured revision. Key replacement
        # is serialized with this read and all deletes. No filesystem IO in SQLite.
        with connect() as db:
            bound = {row[0] for row in db.execute("""
                SELECT credential_ref FROM ai_provider_config
                UNION SELECT credential_ref FROM ai_task WHERE state IN ('queued','running')
            """)}
        for path in candidates:
            with suppress(FileNotFoundError):
                if path.stem not in bound and not path.is_symlink() and path.stat().st_mtime < cutoff:
                    path.unlink()
                    removed += 1
    return removed


async def maintain_revisions(stopping):
    failures = 0
    while not stopping.is_set():
        try:
            await asyncio.wait_for(stopping.wait(), timeout=min(3600, _INTERVAL * 2 ** min(4, failures)))
            return
        except TimeoutError:
            pass
        try:
            await asyncio.to_thread(reap_revisions)
            failures = 0
        except (OSError, sqlite3.Error) as exc:
            failures += 1
            logger.warning('AI 凭据清理延后 type=%s errno=%s failures=%d',
                           type(exc).__name__, getattr(exc, 'errno', None), failures)
