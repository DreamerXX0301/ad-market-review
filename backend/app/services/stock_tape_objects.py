"""Stock archive encodings. Receipts identify the original JSON, never its compression."""
from __future__ import annotations

import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import stat
from tempfile import NamedTemporaryFile
import zlib

from app.analytics.market import fsync_directory
from app.core import digest, dumps, published_dir
from app.services.stock_tape_history import VERSION

MAX_BYTES = 12 * 1024**2
MIN_SAVING = 4096


def object_path(key: str) -> Path:
    """Check only the two exact names. A damaged original must not be silently bypassed."""
    if not isinstance(key, str) or not re.fullmatch(r'[0-9a-f]{64}', key):
        raise ValueError('个股资料摘要无效')
    root = published_dir() / VERSION
    if root.is_symlink():
        raise ValueError('个股资料不接受符号链接')
    plain = root / (key + '.json')
    for path in (plain, plain.with_suffix('.json.gz')):
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode):
            raise ValueError('个股资料不接受符号链接')
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('个股资料不是普通文件')
        return path
    return plain


def _decode(encoded: bytes) -> bytes:
    # One complete gzip stream only. Bound inflation even for a damaged file.
    inflater = zlib.decompressobj(zlib.MAX_WBITS | 16)
    try:
        raw = inflater.decompress(encoded, MAX_BYTES + 1)
    except zlib.error:
        raise ValueError('个股压缩资料无法通过 SHA 校验') from None
    if len(raw) > MAX_BYTES:
        raise ValueError('个股资料解压长度超出上限')
    if not inflater.eof or inflater.unused_data or inflater.unconsumed_tail:
        raise ValueError('个股压缩资料不完整或多出内容，SHA 校验失败')
    return raw


def read_object(key, object_id=None):
    path = object_path(object_id or key)
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    except FileNotFoundError:
        raise ValueError('个股资料原件缺失或超出范围') from None
    with os.fdopen(descriptor, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
            raise ValueError('个股资料原件缺失或超出范围')
        data = stream.read(info.st_size + 1)
    if len(data) != info.st_size:
        raise ValueError('个股资料长度发生变化')
    raw = _decode(data) if path.suffix == '.gz' else data
    if not raw.endswith(b'\n') or hashlib.sha256(memoryview(raw)[:-1]).hexdigest() != key:
        raise ValueError('个股资料原件 SHA 校验失败，请手动重新补齐')
    return json.loads(raw)


def _publish(path: Path, raw: bytes):
    if len(raw) > MIN_SAVING:
        compressed = gzip.compress(raw, compresslevel=4, mtime=0)
        if len(compressed) + MIN_SAVING <= len(raw):
            path, raw = path.with_suffix('.json.gz'), compressed
    path.parent.mkdir(parents=True, exist_ok=True)
    # The sole worker links the fully flushed object without replacing existing evidence.
    with NamedTemporaryFile(dir=path.parent, suffix='.tmp', delete_on_close=False) as temp:
        temp.write(raw)
        temp.flush()
        os.fsync(temp.fileno())
        temp.close()
        os.link(temp.name, path)
    fsync_directory(path.parent)


def store(body, identifier):
    content = dumps(body).encode()
    if len(content) + 1 > MAX_BYTES:
        raise ValueError('个股资料原件长度超出上限')
    key = hashlib.sha256(content).hexdigest()
    path = object_path(key)
    proof = {'sha256': key}
    if path.exists():
        try:
            read_object(key)
            return proof
        except (ValueError, OSError):
            # A new explicit repair can acknowledge a separate immutable object.
            proof['object_id'] = digest([key, identifier])
            path = object_path(proof['object_id'])
    if not path.exists():
        _publish(path, content + b'\n')
    read_object(key, proof.get('object_id'))
    return proof
