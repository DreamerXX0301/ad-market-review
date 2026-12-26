"""One local backoff for explicit BaoStock access denials, independent of quote storage."""

from __future__ import annotations

from contextlib import contextmanager
import json
import logging
import stat
import threading
import time

from app.adapters.providers import ProviderError
from app.infrastructure.config import work_dir
from app.infrastructure.storage import atomic_json, now_ms
from app.infrastructure.work_cache import private_directory

CODE = '10001011'
MESSAGE = 'BaoStock 限制访问（10001011），请等来源解除限制后再补齐'
# This is our minimum quiet period, never a prediction of provider availability.
QUIET_MS = 6 * 60 * 60_000
INTERVAL = 1.0
_DIRECTORY = 'baostock-access-v1'
_FILE = 'denied.json'
_memory = {}
_connection = threading.Lock()
_last_end = None


class AccessDenied(ProviderError):
    def __init__(self):
        super().__init__(MESSAGE, code=CODE, failure_kind='access_denied')


def record_denial():
    """The worker records only a fixed code and the observation time, never an SDK message."""
    stamp = now_ms()
    _memory[work_dir()] = stamp
    try:
        folder = private_directory(_DIRECTORY, create=True)
        atomic_json(folder / _FILE, {'code': CODE, 'observed_at_ms': stamp})
    except (OSError, ValueError):
        logging.getLogger(__name__).warning('BaoStock 访问限制仅在当前工作进程生效')


def restriction():
    """Reading a status must not create any files, contact BaoStock or extend a pause."""
    now = now_ms()
    observed = _memory.get(work_dir(), 0)
    try:
        folder = private_directory(_DIRECTORY, create=False)
        if folder:
            path = folder / _FILE
            info = path.lstat()
            if stat.S_ISREG(info.st_mode) and 0 < info.st_size <= 256:
                doc = json.loads(path.read_bytes())
                if isinstance(doc, dict) and doc.get('code') == CODE:
                    stamp = doc.get('observed_at_ms')
                    if type(stamp) is int and 0 < stamp <= now:
                        observed = max(observed, stamp)
    except (OSError, ValueError):
        pass
    if observed and now >= observed:
        return {'code': CODE, 'observed_at_ms': observed, 'retry_at_ms': observed + QUIET_MS,
                'can_verify': now >= observed + QUIET_MS}
    return None


def require_access(probe=None):
    state = restriction()
    if state and not (state['can_verify'] and probe == state['observed_at_ms']):
        raise AccessDenied()


@contextmanager
def serial_request(*, probe=None):
    """All four readers enter here, inside the exclusive market worker, outside SQLite."""
    global _last_end
    with _connection:
        require_access(probe)
        if _last_end is not None:
            delay = _last_end + INTERVAL - time.monotonic()
            if delay > 0:
                time.sleep(delay)
                require_access(probe)
        try:
            yield
        finally:
            _last_end = time.monotonic()


def verified(probe):
    """Release only the denial that a manually approved, reconciled full day tested."""
    with _connection:
        state = restriction()
        if not state or state['observed_at_ms'] != probe or not state['can_verify']:
            return
        try:
            folder = private_directory(_DIRECTORY, create=False)
            if folder:
                (folder / _FILE).unlink(missing_ok=True)
        except (OSError, ValueError):
            logging.getLogger(__name__).warning('BaoStock 已核验，未能清除本机暂停记录')
            return
        _memory.pop(work_dir(), None)
