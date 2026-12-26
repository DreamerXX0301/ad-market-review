"""Bounded, disposable projections of already verified pane research inputs."""
from collections import OrderedDict
from contextvars import ContextVar
from datetime import datetime
import fcntl
from functools import wraps
from hashlib import sha256
import json
from pathlib import Path
import re
from sqlite3 import OperationalError
from threading import RLock
from time import monotonic
from zoneinfo import ZoneInfo

from app.infrastructure.config import published_dir, sqlite_path
from app.infrastructure.storage import atomic_json, digest, hash_file, json_clean, now_ms
from app.services.chart_read_cache import ChartReadCache
from app.services.market_source_proof import verified_price_source
from app.services.read_dependencies import stamp

VERSION = 'pane-read-cache-v1'
SESSIONS = 7
MAX_BLOCK_BYTES = 2 * 1024 * 1024
MAX_MEMORY_BYTES = 16 * 1024 * 1024
MAX_FILES = 256
MAX_DISK_BYTES = 64 * 1024 * 1024
HISTORY_TTL_MS = 24 * 60 * 60 * 1000
MAX_HISTORY_FILES = 64
MAX_HISTORY_BYTES = 32 * 1024 * 1024
_HISTORY_EXPIRY = '.expires-at'
_DATE = re.compile(r'\d{4}-\d{2}-\d{2}\Z')
_NAME = re.compile(r'[a-z][a-z0-9-]{0,47}\Z')
_CLOSED_BLOCKS = ('index-summary', 'gainers-price-rank-v1', 'gainers-full-events-v1', 'gainers-overview',
                  'overview-breadth', 'emotion-facts', 'closing-ladder', 'sector-overview')
_CLOSED_OPTIONAL_BLOCKS = ('daily-panel-quotes-v1', 'emotion-histories-v1', 'monitor-historical', 'monitor-latest', 'emotion-broken-board-facts',
                           'emotion-ladder-feedback-facts', 'emotion-first-board-facts',
                           'broken-board-day-facts')
_CLOSED_RECEIPT = 'closed-day-warm'
_warming = ContextVar('closed_day_cache_warming', default=None)
_history_requested = ContextVar('historical_pane_cache_requested', default=False)
_lock = RLock()
_memory = OrderedDict()
_memory_bytes = 0
_pulse_memory = ChartReadCache(entries=24, bytes_limit=12 * 1024 * 1024)


def _root():
    # API and worker already share the writable business volume. This separate
    # directory is disposable and never becomes part of a business transaction.
    return sqlite_path().parent / VERSION


def with_historical_cache(read):
    """Only interactive market reads can create the temporary historical cache."""
    @wraps(read)
    def wrapped(*args, **kwargs):
        token = _history_requested.set(True)
        try:
            return read(*args, **kwargs)
        finally:
            _history_requested.reset(token)
    return wrapped


def historical_cache_requested():
    return _history_requested.get()


def pane_warm_in_progress():
    return _warming.get() is not None


def retained_days(market, *, live_snapshot=False, status=None):
    if market is None:
        from app.core import get_market

        market = get_market()
    latest = (market.status() if status is None else status).get('data_end')
    dates = [day for day in market.calendar() if latest and day <= latest][-SESSIONS:]
    if live_snapshot:
        today = datetime.now(ZoneInfo('Asia/Shanghai')).date().isoformat()
        if not dates or today > dates[-1]:
            dates.append(today)
    return dates


def _encode(value):
    return json.dumps(json_clean(value), ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()


def _remember(key, value):
    global _memory_bytes
    with _lock:
        if (old := _memory.pop(key, None)) is not None:
            _memory_bytes -= len(old)
        _memory[key] = value
        _memory_bytes += len(value)
        while _memory_bytes > MAX_MEMORY_BYTES or len(_memory) > MAX_FILES:
            _, removed = _memory.popitem(last=False)
            _memory_bytes -= len(removed)


def _on_disk(path, token):
    try:
        with path.open('rb') as stream:
            raw = stream.read(2 * MAX_BLOCK_BYTES + 4096)
            if stream.read(1):
                return None
        record = json.loads(raw)
        if record.get('key') != token:
            return None
        encoded = record.get('body')
        if not isinstance(encoded, str):
            return None
        body = encoded.encode()
        if len(body) <= MAX_BLOCK_BYTES and sha256(body).hexdigest() == record.get('sha256'):
            return body
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return None


def _date_folders(root):
    return [directory for directory in root.iterdir()
            if _DATE.fullmatch(directory.name) and directory.is_dir() and not directory.is_symlink()]


def _folder_files(directory):
    return [file for file in directory.iterdir()
            if file.suffix == '.json' and _NAME.fullmatch(file.stem) and file.is_file() and not file.is_symlink()]


def _prune_files(root, days=None, *, newest=None, historical=False, prefer_recent=False):
    records = []
    folders = _date_folders(root)
    for folder in folders:
        for file in _folder_files(folder):
            try:
                if days is not None and folder.name not in days:
                    file.unlink(missing_ok=True)
                    continue
                stat = file.stat()
                # The worker visits recent dates first. In a busy week,
                # backfilling older slots must not evict the latest close.
                priority = ((folder.name, file.stem == 'slot-close') if prefer_recent
                            else (file == newest,))
                records.append((priority, stat.st_mtime_ns, stat.st_size, file))
            except OSError:
                continue
    file_limit, byte_limit = (MAX_HISTORY_FILES, MAX_HISTORY_BYTES) if historical else (MAX_FILES, MAX_DISK_BYTES)
    total = sum(item[2] for item in records)
    for index, (_, _, size, file) in enumerate(sorted(records)):
        if len(records) - index <= file_limit and total <= byte_limit:
            break
        file.unlink(missing_ok=True)
        total -= size
    for folder in folders:
        if not _folder_files(folder):
            if historical:
                (folder / _HISTORY_EXPIRY).unlink(missing_ok=True)
            try:
                folder.rmdir()
            except OSError:
                pass


def _history_active(folder, at):
    try:
        if folder.is_symlink() or (folder / _HISTORY_EXPIRY).is_symlink():
            return False
        with (folder / _HISTORY_EXPIRY).open('rb') as stream:
            deadline = int(stream.read(24))
        return at < deadline <= at + HISTORY_TTL_MS
    except (OSError, ValueError):
        return False


def _prune_history(root, at, *, newest=None):
    keep = {folder.name for folder in _date_folders(root) if _history_active(folder, at)}
    _prune_files(root, keep, newest=newest, historical=True)


def prune_historical():
    root = _root() / 'historical'
    if root.is_dir():
        with (root / '.write-lock').open('a') as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            _prune_history(root, now_ms())


def _write_record(path, token, body):
    atomic_json(path, {'key': token, 'sha256': sha256(body).hexdigest(), 'body': body.decode()})


def _save(root, path, token, body, *, days=None, prefer_recent=False):
    # A late request can finish with an older proof. The saved token always
    # belongs to that proof, so it cannot be used for a newer publication.
    try:
        root.mkdir(parents=True, exist_ok=True)
        with (root / '.write-lock').open('a') as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            _write_record(path, token, body)
            _prune_files(root, days, newest=path, prefer_recent=prefer_recent)
    except OSError:
        # Disk caches are optional, including on read-only deployments.
        pass


def pulse_path(day, slot, *, replay=False):
    """Separate file budget so an optional projection cannot evict pane receipts."""
    if not _DATE.fullmatch(day) or not _NAME.fullmatch('slot-' + slot):
        raise ValueError('无效的时点缓存位置')
    root = _root() / ('replay' if replay else 'pulse')
    path = root / day / ('slot-' + slot + '.json')
    if path.resolve() != path:
        raise ValueError('时点缓存位置无法核验')
    return path


def pulse_block(path, token):
    # Each projection is replaced atomically. Only reuse a verified decode
    # while both the live proof and the particular file are still identical.
    try:
        key = path, token, stamp(path)
    except OSError:
        return None
    value = _pulse_memory.read(key)
    if value is not None:
        return value
    body = _on_disk(path, token)
    if body is None:
        return None
    value = json.loads(body)
    try:
        if stamp(path) != key[-1]:
            return None
    except OSError:
        return None
    _pulse_memory.remember(key, value)
    return value


def pulse_marker_fits(value, key):
    """Avoid restarting an idle upgrade when even its empty marker cannot fit."""
    return len(_encode({**value, key: None})) <= MAX_BLOCK_BYTES


def save_pulse_block(day, slot, token, value, days, *, max_bytes=MAX_BLOCK_BYTES, replay=False,
                     optional_key=None):
    path = pulse_path(day, slot, replay=replay)
    body = _encode(value)
    limit = min(max_bytes, MAX_BLOCK_BYTES)
    if len(body) > limit and optional_key and optional_key in value:
        # Keep the original view. A null marker prevents a futile rebuild
        # every time the worker scans an unusually large, unchanged archive.
        body = _encode({**value, optional_key: None})
        if len(body) > limit:
            body = _encode({k: v for k, v in value.items() if k != optional_key})
    if len(body) <= limit and day in days:
        _save(path.parent.parent, path, token, body, days=days, prefer_recent=replay)


def _record_warm_file(name, path, token):
    checked = _warming.get()
    if checked is not None and name in _CLOSED_BLOCKS and _on_disk(path, token) is not None:
        checked.add(name)


def _read_historical(name, day, evidence, build, market, status):
    if not historical_cache_requested():
        return build()
    try:
        if market is None:
            from app.core import get_market

            market = get_market()
        status = market.status() if status is None else status
        eligible = status['data_begin'] <= day <= status['data_end'] and day in market.calendar()
        root = _root() / 'historical'
        token = digest((VERSION, name, day, evidence))
    except (OSError, ValueError, TypeError, AttributeError, KeyError, OperationalError):
        return build()
    if not eligible:
        return build()
    folder = root / day
    if root.is_symlink() or folder.is_symlink():
        return build()
    path = folder / (name + '.json')
    if _history_active(folder, now_ms()):
        body = _on_disk(path, token)
        if body is not None:
            try:
                return json.loads(body)
            except ValueError:
                pass
    value = build()
    if status.get('snapshot_id') and market.status().get('snapshot_id') != status['snapshot_id']:
        return value
    try:
        body = _encode(value)
        if len(body) <= MAX_BLOCK_BYTES:
            root.mkdir(parents=True, exist_ok=True)
            with (root / '.write-lock').open('a') as lock:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
                at = now_ms()
                create_window = not _history_active(folder, at)
                if create_window:
                    _prune_history(root, at)
                _write_record(path, token, body)
                if create_window:
                    at = now_ms()
                    atomic_json(folder / _HISTORY_EXPIRY, at + HISTORY_TTL_MS)
                _prune_history(root, at, newest=path)
    except (OSError, ValueError, TypeError):
        pass
    return value


def read_block(name, day, evidence, build, *, market=None, live_snapshot=False):
    """Read a cacheable JSON projection. Callers verify real evidence first."""
    if evidence is None or not isinstance(day, str) or not _DATE.fullmatch(day):
        return build()
    if not isinstance(name, str) or not _NAME.fullmatch(name):
        raise ValueError('无效的盘面缓存分区')
    status = None
    try:
        status = market.status() if market is not None else None
        days = retained_days(market, live_snapshot=live_snapshot, status=status)
    except (OSError, ValueError, TypeError, AttributeError, OperationalError):
        days = ()
    if day not in days:
        return _read_historical(name, day, evidence, build, market, status)
    try:
        root = _root()
        token = digest((VERSION, name, day, evidence))
    except (OSError, ValueError, TypeError, AttributeError):
        return build()
    path = root / day / (name + '.json')
    key = (root, name, day, token)
    body = None
    # The API and worker do not share memory. A warm pass must verify the
    # shared file so a previous process hit cannot hide a missing block.
    if not pane_warm_in_progress():
        with _lock:
            body = _memory.get(key)
            if body is not None:
                _memory.move_to_end(key)
    if body is None:
        body = _on_disk(path, token)
        if body is not None:
            _remember(key, body)
    if body is not None:
        try:
            value = json.loads(body)
        except ValueError:
            pass
        else:
            _record_warm_file(name, path, token)
            return value
    value = build()
    if status and status.get('snapshot_id') and market.status().get('snapshot_id') != status['snapshot_id']:
        return value
    try:
        body = _encode(value)
    except (ValueError, TypeError):
        return value
    if len(body) <= MAX_BLOCK_BYTES:
        _remember(key, body)
        _save(root, path, token, body)
        _record_warm_file(name, path, token)
    return value


def snapshot_evidence(market, status, reference=None, *, verified_source=None):
    """Use only the generation already selected by the ordinary read path."""
    snapshot = status.get('snapshot_id')
    manifest = status.get('manifest')
    if not snapshot or not isinstance(manifest, dict) or not manifest:
        return None
    if reference is not None:
        verified = reference.get('_supplement_cache_source')
        if not isinstance(verified, tuple) or len(verified) != 2 or verified[0] is not reference.get('_supplement'):
            return None
    if verified_source is not None and verified_source[0] == snapshot:
        return (*verified_source[:3], verified[1] if reference is not None else None)
    try:
        source = verified_price_source(market, status)
    except (ValueError, OSError):
        return None
    if source is None or market.status().get('snapshot_id') != snapshot:
        return None
    return (snapshot, digest(manifest), source, verified[1] if reference is not None else None)


def _warm(readers, *, checked=None):
    capture = _warming.set(set() if checked is None else checked)
    try:
        for read in readers:
            try:
                read()
            except Exception:
                # Warming must not change a verified publication's outcome.
                continue
    finally:
        _warming.reset(capture)


def warm_noon(day):
    from app.services.noon_service import read_view

    _warm((lambda: read_view(day),))


def warm_auction(day):
    from app.services import auction_feedback, auction_service

    _warm((lambda: auction_service.read_view(day), lambda: auction_feedback.read_view(day)))


def _warm_source(market, status):
    from app.services.market_suspensions import suspension_revision

    proof = snapshot_evidence(market, status)
    if proof is not None:
        try:
            return proof, hash_file(published_dir() / 'market-supplement/head.json'), suspension_revision()
        except OSError:
            pass
    return None


def _warm_token(folder, source):
    """A completed pass can be skipped while its input and cache files match."""
    if source is None:
        return None
    try:
        files = [(name, info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
                 for name in _CLOSED_BLOCKS for info in [(folder / (name + '.json')).stat()]]
        for name in _CLOSED_OPTIONAL_BLOCKS:
            try:
                info = (folder / (name + '.json')).stat()
            except FileNotFoundError:
                continue
            files.append((name, info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns))
    except OSError:
        return None
    return digest((VERSION, _CLOSED_RECEIPT, _CLOSED_BLOCKS, _CLOSED_OPTIONAL_BLOCKS, source, files))


def _prune_recent(dates):
    root = _root()
    try:
        if root.is_dir():
            with (root / '.write-lock').open('a') as lock:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
                today = datetime.now(ZoneInfo('Asia/Shanghai')).date().isoformat()
                _prune_files(root, {*dates, today})
    except OSError:
        pass


def closed_day_warm_steps(day=None):
    """Warm the day just published by a verified closing or initial chain."""
    from app.core import get_market

    market = get_market()
    status = market.status()
    latest = status.get('data_end')
    day = day or latest
    dates = retained_days(market, status=status)
    if day not in dates or latest != day:
        return
    _prune_recent(dates)
    yield from _pane_warm_steps(market, status, day)


def _idle_rotation(market, generation, day, days):
    # These projections are optional. Bound the lifetime of a paused replay
    # to the head that was current when the worker selected this date.
    try:
        from app.services.core_pulse.dashboard import warm_steps
        from app.services.intraday_saved_reference import prepare_sectors
        from app.services.intraday_mainline_cache import prepare_tracking
        if market.status().get('snapshot_id') != generation:
            return
        if day == days[-1]:
            for _ in prepare_sectors(market, day, days):
                yield
                if market.status().get('snapshot_id') != generation:
                    return
        for _ in warm_steps(day, days):
            yield
            if market.status().get('snapshot_id') != generation:
                return
        # Bound tracking uses the same three-session window as the date
        # shortcuts. Keep sector expansion limited to the newest date above.
        for _ in prepare_tracking(day, days):
            yield
            if market.status().get('snapshot_id') != generation:
                return
    except (ValueError, OSError, KeyError, TypeError, AttributeError, IndexError,
            OverflowError, OperationalError, RuntimeError):
        return


def _idle_replay(market, generation, day, days, *, phase="all"):
    """Optional worker work, outside job completion and trading deadlines."""
    from app.services.core_pulse import replay_cache

    if market.status().get('snapshot_id') != generation:
        return
    try:
        # Give the queue a turn after the closing lookup. Group only short
        # operations after that, so a verified file doesn't cost an entire
        # worker polling interval each time.
        deadline = 0
        for _ in replay_cache.warm_steps(day, days, phase=phase):
            if monotonic() < deadline:
                continue
            yield
            if market.status().get('snapshot_id') != generation:
                return
            deadline = monotonic() + 0.15
    except replay_cache.CACHE_ERRORS:
        return


def recent_pane_warm_steps(*, live_only=False):
    """Fill the rolling window, yielding between readers for scheduled work."""
    from functools import partial

    from app.core import get_market
    from app.services import news_events

    market = get_market()
    status = market.status()
    generation = status.get('snapshot_id')
    dates = retained_days(market, status=status)
    if not generation or not dates:
        return
    rotation_days = dates[-3:]
    replay_days = dates
    if status.get('files'):
        today = datetime.now(ZoneInfo('Asia/Shanghai'))
        current = today.date().isoformat()
        if current > dates[-1]:
            from app.services.core_pulse.sources import available
            if available(current, today):
                # An actually published intraday receipt, never a fabricated
                # weekend or a synthetic close for the current day.
                rotation_days = [*dates[-2:], current]
                replay_days = [*dates, current][-SESSIONS:]
                yield from _idle_rotation(market, generation, current, rotation_days)
                yield from _idle_replay(market, generation, current, replay_days)
    if live_only:
        return
    # A new close should be ready before extended rotation histories and
    # older intraday slots. Keep capture-day work ahead of this short pass.
    first_close = dates[-1] if status.get('files') and replay_days[-1] == dates[-1] else None
    if first_close:
        yield from _idle_replay(market, generation, first_close, replay_days, phase="close")
        if market.status().get('snapshot_id') != generation:
            return
    _prune_recent(dates)
    for day in reversed(dates):
        if get_market().status().get('snapshot_id') != generation:
            return
        yield from _pane_warm_steps(market, status, day)
        # This runs only in the existing idle pass, never inside completion
        # of a market job. A changed head aborts further preparation.
        if day in rotation_days and status.get('files'):
            yield from _idle_rotation(market, generation, day, rotation_days)
        if day in replay_days and status.get('files'):
            yield from _idle_replay(market, generation, day, replay_days,
                                    phase="intraday" if day == first_close else "all")
        for read in (partial(news_events.read_view, day),
                     partial(news_events.read_calendar, day, 30),
                     partial(news_events.read_calendar, day, 7)):
            if get_market().status().get('snapshot_id') != generation:
                return
            _warm((read,))
            yield


def _pane_warm_steps(market, status, day):
    from functools import partial

    from app.core import get_market
    from app.routers.intraday import view as intraday_view
    from app.services import (auction_feedback, auction_service, dragon_tiger,
                              market_node_replay, market_service, noon_service)

    generation = status.get('snapshot_id')
    root = _root()
    folder = root / day
    receipt = folder / (_CLOSED_RECEIPT + '.json')
    closed_readers = (
        partial(market_service.index_overview, day),
        partial(market_service.market_page, 'gainers', day, 25, top_n=100, page_size=25),
        partial(market_service.overview, day),
        partial(market_service.market_page, 'emotion', day, 1000),
        partial(market_service.market_page, 'broken-boards', day, 1000),
        partial(market_service.market_page, 'sectors', day, 1000),
        partial(market_service.market_page, 'ladder', day, 1000),
        partial(market_service.market_page, 'abnormal', day, 1000),
    )
    if day == status.get('data_end'):
        closed_readers += (partial(market_service.market_page, 'abnormal', day, 1000, monitor_scope='latest'),)
    source = _warm_source(market, status)
    token = _warm_token(folder, source)
    if token is None or _on_disk(receipt, token) is None:
        checked = set()
        for read in closed_readers:
            if get_market().status().get('snapshot_id') != generation:
                return
            _warm((read,), checked=checked)
            yield
        if get_market().status().get('snapshot_id') != generation:
            return
        if set(_CLOSED_BLOCKS) == checked and _warm_source(market, status) == source:
            completed = _warm_token(folder, source)
            if completed is not None:
                _save(root, receipt, completed, b'true')

    readers = (
        partial(auction_service.read_view, day),
        partial(auction_feedback.read_view, day),
        partial(noon_service.read_view, day),
        partial(intraday_view, day),
        partial(dragon_tiger.read_view, day),
        partial(market_node_replay.read_nodes, day, market=market),
    )
    for read in readers:
        if get_market().status().get('snapshot_id') != generation:
            return
        _warm((read,))
        yield


def warm_closed_day(day):
    for _ in closed_day_warm_steps(day):
        pass
