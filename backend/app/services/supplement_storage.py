"""Immutable per-date supplement objects and small, backwards-compatible indexes."""
from __future__ import annotations

from collections import OrderedDict
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import threading

from app.infrastructure.storage import atomic_json, digest, dumps
from app.services.chart_read_cache import ChartReadCache

STORAGE_VERSION = 'supplement-index-v2'
FIELDS = ('public_pools', 'annual_pools', 'annual_down_pools', 'fund_flows', 'sector_index_history')
LIMIT_POOLS = ('annual_pools', 'annual_down_pools')
_cache = ChartReadCache(entries=1024, bytes_limit=32 * 1024 * 1024)
_lock = threading.RLock()
_metadata_cache = OrderedDict()
_metadata_bytes = 0
MAX_METADATA_BYTES = 4 * 1024 * 1024
MAX_METADATA_ENTRY_BYTES = 64 * 1024
MAX_METADATA_ENTRIES = 8192


def _object_identity(root, pointer):
    if not isinstance(pointer, dict) or set(pointer) != {'record_ref', 'sha256'}:
        raise ValueError('补充数据索引引用格式无效')
    relative, expected = pointer['record_ref'], pointer['sha256']
    if not isinstance(relative, str) or not re.fullmatch(r'artifacts/[0-9a-f]{64}\.json', relative):
        raise ValueError('补充数据引用越出已发布对象目录')
    if not isinstance(expected, str) or not re.fullmatch(r'[0-9a-f]{64}', expected):
        raise ValueError('补充数据对象缺少SHA')
    # The validated relative name has exactly two components. Check each
    # without following links. The same lstat supplies type and cache identity.
    path = Path(root) / relative
    try:
        if path.parent.is_symlink():
            raise ValueError('补充数据对象不接受符号链接')
        info = path.lstat()
    except OSError as error:
        raise ValueError('补充数据索引引用的对象缺失') from error
    # Windows directory junctions can redirect a regular file without either
    # component reporting itself as a symbolic link.
    if os.name == 'nt' and not path.resolve().is_relative_to(Path(root).resolve()):
        raise ValueError('补充数据对象不接受符号链接')
    if stat.S_ISLNK(info.st_mode):
        raise ValueError('补充数据对象不接受符号链接')
    if not stat.S_ISREG(info.st_mode) or info.st_size > 32 * 1024 * 1024:
        raise ValueError('补充数据对象类型或体积不受支持')
    key = (str(path), expected, info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
    return path, key


def _object_value(path, key):
    # _object_identity rechecks the actual file on every lookup. Only data
    # decoded from validated JSON enters this process-local copy cache.
    cached = _cache.read(key)
    if cached is not None:
        return cached
    content = path.read_bytes()
    if hashlib.sha256(content).hexdigest() != key[1]:
        raise ValueError('补充数据索引引用的对象SHA不一致')
    value = json.loads(content)
    if not isinstance(value, dict) or digest(value) != path.stem:
        raise ValueError('补充数据对象内容标识不一致')
    _cache.remember(key, value)
    return value


def _read_object(root, pointer):
    return _object_value(*_object_identity(root, pointer))


def _read_metadata(root, pointer):
    """Verify the same object while retaining only its reference/key shape.

    The large JSON byte cache may churn during a full history scan. This
    separately bounded cache contains no quotations, and every hit still
    checks the original path, SHA identity and full filesystem identity.
    """
    global _metadata_bytes
    path, key = _object_identity(root, pointer)
    with _lock:
        found = _metadata_cache.get(key)
        if found is not None:
            _metadata_cache.move_to_end(key)
            return found[0]
    value = _object_value(path, key)
    references = value.get('__supplement_fields_v1')
    has_items = value.get('items') is not None or isinstance(references, dict) and 'items' in references
    metadata = {'keys': tuple(value), 'references': references,
                'pool_state': ('complete' if value.get('complete') is True else 'partial') if has_items else None}
    size = len(dumps(metadata).encode())
    if size <= MAX_METADATA_ENTRY_BYTES:
        metadata = deepcopy(metadata)
        with _lock:
            if key not in _metadata_cache:
                _metadata_cache[key] = (metadata, size); _metadata_bytes += size
            while len(_metadata_cache) > MAX_METADATA_ENTRIES or _metadata_bytes > MAX_METADATA_BYTES:
                _, (_, removed) = _metadata_cache.popitem(last=False); _metadata_bytes -= removed
    return metadata


def _verify_record(root, pointer):
    metadata = _read_metadata(root, pointer)
    references = metadata['references']
    if references is None:
        return metadata
    if not isinstance(references, dict) or len(references) > 64:
        raise ValueError('补充数据分字段引用无效')
    for key, reference in references.items():
        if not isinstance(key, str) or key in metadata['keys'] or key == '__supplement_fields_v1':
            raise ValueError('补充数据分字段引用与内容冲突')
        if set(_read_metadata(root, reference)['keys']) != {'__supplement_payload_v1'}:
            raise ValueError('补充数据分字段对象格式无效')
    return metadata


def _read_record(root, pointer, *, fields=None):
    value = _read_object(root, pointer)
    references = value.pop('__supplement_fields_v1', None)
    if references is None:
        return value if fields is None else {key: item for key, item in value.items() if key in fields}
    if not isinstance(references, dict) or len(references) > 64:
        raise ValueError('补充数据分字段引用无效')
    for key, reference in references.items():
        if not isinstance(key, str) or key in value or key == '__supplement_fields_v1':
            raise ValueError('补充数据分字段引用与内容冲突')
        if fields is None or key in fields:
            payload = _read_object(root, reference)
            if set(payload) != {'__supplement_payload_v1'}:
                raise ValueError('补充数据分字段对象格式无效')
            value[key] = payload['__supplement_payload_v1']
        elif set(_read_metadata(root, reference)['keys']) != {'__supplement_payload_v1'}:
            raise ValueError('补充数据分字段对象格式无效')
    return value if fields is None else {key: item for key, item in value.items() if key in fields}


def _store_object(root, value):
    content = (dumps(value) + '\n').encode()
    expected = hashlib.sha256(content).hexdigest()
    relative = 'artifacts/' + digest(value) + '.json'
    path = root / relative
    if not path.exists():
        atomic_json(path, value)
    pointer = {'record_ref': relative, 'sha256': expected}
    _read_object(root, pointer)
    return pointer


def compact_document(root, document):
    root = Path(root)
    result = dict(document)
    count = 0
    for field in FIELDS:
        values = document.get(field)
        if values is None:
            continue
        if not isinstance(values, dict):
            raise ValueError('补充数据日期索引需要映射结构')
        references = {}
        for day, record in values.items():
            count += 1
            if count > 4096:
                raise ValueError('补充数据日期对象超过有界索引上限')
            if not isinstance(record, dict):
                references[day] = record
                continue
            if '__supplement_fields_v1' in record:
                raise ValueError('补充数据包含保留的存储字段')
            stored, payloads = dict(record), {}
            # Validation dates/signatures can change while the bulky quoted
            # rows remain identical. Share those rows independently of context.
            for key, value in record.items():
                if isinstance(value, (list, dict)) and len(dumps(value).encode()) >= 2048:
                    payloads[key] = _store_object(root, {'__supplement_payload_v1': value})
                    del stored[key]
            if payloads:
                stored['__supplement_fields_v1'] = payloads
            pointer = _store_object(root, stored)
            references[day] = pointer
        result[field] = references
    result['storage_version'] = STORAGE_VERSION
    return result


def expand_document(root, document, *, dates=None, fields=None, verify_only=False, pool_date=None):
    version = document.get('storage_version')
    if version not in (None, STORAGE_VERSION):
        raise ValueError('补充数据索引存储版本不受支持')
    selected = set(FIELDS) if fields is None else set(fields)
    if selected - set(FIELDS):
        raise ValueError('补充数据选择字段不受支持')
    allowed = None if dates is None else set(dates)
    if allowed is not None and (len(allowed) > 4096 or any(not isinstance(day, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day) for day in allowed)):
        raise ValueError('补充数据选择日期不受支持')
    if pool_date is not None and (not isinstance(pool_date, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', pool_date)):
        raise ValueError('补充数据池日期无效')
    result = {key: value for key, value in document.items() if key != 'storage_version'}
    count = 0
    for field in FIELDS:
        if field not in document:
            continue
        if field not in selected:
            result.pop(field, None)
            continue
        if not isinstance(document[field], dict):
            raise ValueError('补充数据日期索引需要映射结构')
        values = {}
        for day, pointer in document[field].items():
            if allowed is not None and day not in allowed:
                continue
            if pool_date is not None and field in ('public_pools', *LIMIT_POOLS) and day != pool_date:
                continue
            count += 1
            if count > 4096:
                raise ValueError('补充数据日期对象超过有界索引上限')
            if verify_only:
                if version == STORAGE_VERSION and isinstance(pointer, dict):
                    _verify_record(root, pointer)
                continue
            values[day] = _read_record(root, pointer) if version == STORAGE_VERSION and isinstance(pointer, dict) else pointer
        result[field] = values
    return result


def expand_status_document(root, document):
    """Keep current status inputs, verifying every retained reference first.

    Annual coverage is a published aggregate. An unrelated historical object
    becoming invalid must still invalidate this view, as with full expansion.
    Only materialization is narrowed; the source verification scope is not.
    """
    version = document.get('storage_version')
    if version not in (None, STORAGE_VERSION):
        raise ValueError('补充数据索引存储版本不受支持')
    selected = {'public_pools', 'fund_flows', 'sector_index_history'}
    target = document.get('target_date')
    result = {key: value for key, value in document.items() if key != 'storage_version' and key not in FIELDS}
    limit_pool_days = {}
    count = 0
    for field in FIELDS:
        if field not in document:
            continue
        if not isinstance(document[field], dict):
            raise ValueError('补充数据日期索引需要映射结构')
        values = {}
        pool_days = limit_pool_days.setdefault(field, {}) if field in LIMIT_POOLS else None
        for day, pointer in document[field].items():
            count += 1
            if count > 4096:
                raise ValueError('补充数据日期对象超过有界索引上限')
            needed = field in selected and day == target
            if version == STORAGE_VERSION and isinstance(pointer, dict):
                if needed:
                    record_fields = {'date', 'items', 'complete'} if field in ('public_pools', 'fund_flows') else None
                    values[day] = _read_record(root, pointer, fields=record_fields)
                else:
                    metadata = _verify_record(root, pointer)
                    if pool_days is not None and metadata['pool_state']:
                        pool_days[day] = metadata['pool_state']
            elif needed:
                values[day] = pointer
            elif pool_days is not None and isinstance(pointer, dict) and pointer.get('items') is not None:
                pool_days[day] = 'complete' if pointer.get('complete') is True else 'partial'
        if field in selected:
            result[field] = values
    result['limit_pool_days'] = limit_pool_days
    return result
