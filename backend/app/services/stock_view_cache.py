"""Discardable stock views. Only the market worker writes or removes files."""

from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import stat
import zlib

from app.core import connect, digest, dumps, now_ms, published_dir
from app.infrastructure.work_cache import private_directory

MIB = 1024**2
HOUR = 3_600_000
FORMAT = 'stock-view-v1'
# Bytes (including filesystem allocation), count, lifetime since fetch and
# maximum retained versions for the same symbol and session.
LIMITS = {'history': (32 * MIB, 2048, 15 * 24 * HOUR, 1), 'live': (8 * MIB, 256, 48 * HOUR, 2),
          'notices': (8 * MIB, 512, 7 * 24 * HOUR, 1)}
_FILENAME = re.compile(r'([0-9]{13})-([0-9a-f]{64})-([0-9a-f]{64})\.gz')
_ARCHIVES = {'tape': ('stock-tape-v1', r'json(?:\.gz)?'), 'turnover': ('stock-turnover-v1', 'parquet')}


def _directory(kind, create=False):
    if kind not in LIMITS:
        raise ValueError('个股临时资料范围无效')
    return private_directory('stock-view-' + kind + '-v1', create=create)


def _file_size(info):
    return max(info.st_size, getattr(info, 'st_blocks', 0) * 512)


def _files(kind):
    directory = _directory(kind)
    if directory is None:
        return []
    items = []
    with os.scandir(directory) as entries:
        for entry in entries:
            match = _FILENAME.fullmatch(entry.name)
            if not match or not entry.is_file(follow_symlinks=False):
                continue
            try:
                info = entry.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            if stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid():
                items.append((int(match[1]), match[2], entry.name, _file_size(info), info.st_size))
    return items


def _archive(name, extension):
    root = published_dir() / name
    pattern = re.compile(r'[a-f0-9]{64}\.' + extension)
    size = allocated = count = 0
    if not root.is_symlink() and root.is_dir():
        with os.scandir(root) as files:
            for entry in files:
                if pattern.fullmatch(entry.name) and entry.is_file(follow_symlinks=False):
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except FileNotFoundError:
                        continue
                    size += info.st_size
                    allocated += _file_size(info)
                    count += 1
    return {'count': count, 'bytes': size, 'allocated': allocated}


def usage():
    """Only a user-opened storage detail view requests this directory scan."""
    now = now_ms()
    result = {'checked_at_ms': now, **{k: _archive(*v) for k, v in _ARCHIVES.items()}}
    with connect() as db:
        result['receipts'] = dict(db.execute(
            """SELECT COUNT(*) AS jobs, COALESCE(SUM((SELECT COUNT(*) FROM job_event e
                    WHERE e.job_id = j.job_id)), 0) AS events
            FROM job j WHERE j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')
            IN ('stock_today','stock_session','stock_study','stock_notices','stock_cache_clear')"""
        ).fetchone())
    for kind, (budget, limit, ttl, keep) in LIMITS.items():
        files = _files(kind)
        result[kind] = {
            'count': len(files),
            'bytes': sum(item[4] for item in files),
            'allocated': sum(item[3] for item in files),
            'expired': sum(t + ttl <= now for t, *_ in files),
            'max_bytes': budget,
            'max_count': limit,
            'ttl_hours': ttl // HOUR,
            'versions': keep,
        }
    return result


def trim(kind, *, through=None, guard=None, max_delete=None):
    """Never traverse archives or follow links. A clear has a frozen cutoff."""
    budget, limit, ttl, versions = LIMITS[kind]
    now = now_ms()
    remaining = {}
    directory = _directory(kind)
    if directory is None:
        return 0
    removed = count = size = 0
    for stamp, identity, name, allocated, _ in sorted(_files(kind), reverse=True):
        if through is not None:
            delete = stamp <= through
        else:
            delete = (stamp + ttl <= now or stamp > now or count >= limit or size + allocated > budget
                      or remaining.get(identity, 0) >= versions)
        if not delete:
            count += 1
            size += allocated
            remaining[identity] = remaining.get(identity, 0) + 1
            continue
        if guard and removed % 16 == 0:
            guard()
        if directory != _directory(kind):
            raise ValueError('个股临时目录已变更')
        path = directory / name
        try:
            info = path.lstat()
            if stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid():
                path.unlink()
                removed += 1
        except FileNotFoundError:
            continue
        if max_delete and removed >= max_delete:
            break
    return removed


def _identity(kind, symbol, day):
    return digest([FORMAT, kind, symbol, day])


def store(kind, symbol, day, body):
    directory = _directory(kind, create=True)
    data = dumps(body).encode()
    if len(data) > MIB:
        raise ValueError('个股临时资料超出单次上限')
    key = hashlib.sha256(data).hexdigest()
    identity = _identity(kind, symbol, day)
    stamp = now_ms()
    name = f'{stamp}-{identity}-{key}.gz'
    path = directory / name
    encoded = gzip.compress(data, compresslevel=4, mtime=0)
    # No directory discovery on read. The file is only visible to the API
    # when the worker has acknowledged the complete file in a job receipt.
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as stream:
        stream.write(encoded)
    proof = {'sha256': key, 'cache': FORMAT, 'stored_ms': stamp}
    trim(kind)
    read(kind, symbol, day, proof)
    return proof


def read(kind, symbol, day, proof):
    directory = _directory(kind)
    key, stamp = proof.get('sha256'), proof.get('stored_ms')
    if (not directory or proof.get('cache') != FORMAT or type(stamp) is not int
            or not 0 <= now_ms() - stamp < LIMITS[kind][2]
            or not isinstance(key, str) or not re.fullmatch('[0-9a-f]{64}', key)):
        raise ValueError('临时分时已到期或回收')
    path = directory / f'{stamp}-{_identity(kind, symbol, day)}-{key}.gz'
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
            or info.st_size > MIB + 4096):
        raise ValueError('临时分时文件异常')
    with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)), 'rb') as stream:
        encoded = stream.read(MIB + 4097)
    try:
        decoder = zlib.decompressobj(zlib.MAX_WBITS | 16)
        raw = decoder.decompress(encoded, MIB + 1)
    except zlib.error:
        raise ValueError('临时分时无法解压') from None
    if (not decoder.eof or decoder.unused_data or len(raw) > MIB
            or hashlib.sha256(raw).hexdigest() != key):
        raise ValueError('临时分时摘要校验失败')
    return json.loads(raw)


def idle_cleanup(now):
    """Small batches in idle time, never inside the intraday monitoring window."""
    from app.hosted import hosted_site

    if hosted_site() or '09:00' <= now.strftime('%H:%M') < '15:30':
        return False
    for kind in LIMITS:
        if trim(kind, max_delete=16) == 16:
            return True
    return False
