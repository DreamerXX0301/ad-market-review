"""Read retained, dated reference artifacts without opening old stock frames.

Only a saved source date can make an archive date selectable. A later current
membership list is never projected backwards over the price-history interval.
"""
from __future__ import annotations

from collections import OrderedDict
from copy import deepcopy
from datetime import date, datetime
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import threading

from app.infrastructure.config import published_dir, sqlite_path
from app.analytics.market_storage import (
    REFERENCE_VERSION, ReferencePartCache, load_reference, safe_object, verify_immutable_file,
)

REFERENCE_CACHE_LIMIT = 4
INDEX_CACHE_LIMIT = 2
CATALOG_ROW_LIMIT = 4096
_references = OrderedDict()
_indexes = OrderedDict()
_building = {}
_lock = threading.RLock()
_FIELDS = ('topics', 'concept_catalog', 'industry_catalog', 'sectors_snapshot',
           'sectors_snapshot_date_semantics', 'sectors_snapshot_trade_date',
           'abnormal', 'abnormal_observed_date', 'abnormal_fetched_at')


def clear_history_cache():
    with _lock:
        _references.clear()
        _indexes.clear()


def _day(value):
    if not isinstance(value, str):
        return None
    try:
        return value if date.fromisoformat(value).isoformat() == value else None
    except ValueError:
        return None


def _subset(reference):
    return {key: reference[key] for key in _FIELDS if key in reference}


def _fetched_order(value):
    try:
        parsed = datetime.fromisoformat(value)
        return parsed.timestamp() if parsed.tzinfo is not None else 0
    except (ValueError, TypeError, OverflowError, OSError):
        return 0


def _catalog_rows(connection, limit, *, snapshot_day=None, snapshot_days=None):
    days = (snapshot_day,) if snapshot_day is not None else snapshot_days
    if days == ():
        return []
    day_filter = ' AND s.data_end IN (' + ','.join('?' for _ in days) + ')' if days is not None else ''
    params = (*days, limit) if days is not None else (limit,)
    return connection.execute(f"""SELECT s.snapshot_id,s.module,s.data_end,
        s.lineage_json,s.published_at_ms,a.object_key,a.sha256,a.byte_count
        FROM dataset_snapshot s JOIN snapshot_artifact a ON a.snapshot_id=s.snapshot_id
        WHERE s.state='published' AND s.module IN ('topics','market_review')
        AND a.role='reference.json' AND NOT EXISTS(
            SELECT 1 FROM snapshot_gc g WHERE g.snapshot_id=s.snapshot_id AND g.state<>'available'){day_filter}
        ORDER BY s.data_end DESC,s.published_at_ms DESC,s.snapshot_id LIMIT ?""",
        params).fetchall()


def _catalog(*, snapshot_day=None, snapshot_days=None):
    path = sqlite_path()
    if not path.is_file():
        return [], False
    connection = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute('PRAGMA foreign_keys=ON')
        connection.execute('PRAGMA recursive_triggers=ON')
        connection.execute('PRAGMA busy_timeout=10000')
        rows = _catalog_rows(connection, CATALOG_ROW_LIMIT + 1, snapshot_day=snapshot_day, snapshot_days=snapshot_days)
    except sqlite3.OperationalError:
        return [], False
    finally:
        connection.close()
    return [dict(row) for row in rows[:CATALOG_ROW_LIMIT]], len(rows) > CATALOG_ROW_LIMIT


def _artifact(row, root):
    try:
        generation = json.loads(row['lineage_json']).get('market_snapshot_id')
        if not isinstance(generation, str) or not re.fullmatch(r'market-[A-Za-z0-9_-]+', generation):
            return None
        path = (root / row['object_key']).resolve()
        if path != (root / generation / 'reference.json').resolve() or not path.is_relative_to(root):
            return None
        stat = path.stat()
        if stat.st_size != row['byte_count']:
            return None
        signature = (str(path), row['sha256'], stat.st_ino, stat.st_size,
                     stat.st_mtime_ns, stat.st_ctime_ns)
        return generation, path, signature
    except (ValueError, TypeError, KeyError, OSError):
        return None


def _read_reference(path, signature, *, parts=None):
    with _lock:
        cached = _references.get(signature)
        if cached is not None:
            _references.move_to_end(signature)
    if cached is not None:
        value, sources = cached
        # An unchanged descriptor cannot vouch for a removed/replaced shared
        # object. Check only the source fields retained by this projection.
        for key, digest, size in sources:
            verify_immutable_file(safe_object(path.parent.parent, key), digest, size)
        return value
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != signature[1]:
        raise ValueError('历史参考文件校验失败')
    document = json.loads(raw)
    if not isinstance(document, dict):
        raise ValueError('历史参考文件结构无效')
    sources = ()
    if document.get('storage_version') in ('market-reference-parts-v1', REFERENCE_VERSION):
        # Catalog dates and the selected membership never consume stock master
        # columns or monthly index bars. Verify the signed descriptor above,
        # then the same field objects on a cold read and on a cache hit.
        fields = document.get('fields')
        if not isinstance(fields, dict) or 'indices' in fields or not isinstance(document.get('indices'), dict):
            raise ValueError('历史参考资料轻清单结构无效')
        selected = {key: fields[key] for key in _FIELDS if key in fields}
        document = {'storage_version': document['storage_version'], 'fields': selected, 'indices': {}}
        value = _subset(load_reference(path, document=document, parts=parts))
        sources = tuple((item['object_key'], item['sha256'], item['bytes'])
                        for item in selected.values())
    else:
        value = _subset(document)
    with _lock:
        _references[signature] = (value, sources)
        _references.move_to_end(signature)
        while len(_references) > REFERENCE_CACHE_LIMIT:
            _references.popitem(last=False)
    return value


def _read_reference_fields(path, signature, fields, *, projections=None):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != signature[1]:
        raise ValueError('参考资料文件校验失败')
    document = json.loads(raw)
    if not isinstance(document, dict):
        raise ValueError('参考资料文件结构无效')
    if document.get('storage_version') in ('market-reference-parts-v1', 'market-reference-parts-v2'):
        original = document.get('fields')
        if not isinstance(original, dict):
            raise ValueError('参考资料轻清单结构无效')
        selected = {key: original[key] for key in fields if key in original}
        # Several days can archive the same immutable members object. The
        # request still verifies each day's signed descriptor before reusing it.
        key = (document['storage_version'], json.dumps(selected, sort_keys=True)) if projections is not None else None
        if key is not None and key in projections:
            return projections[key]
        document = {'storage_version': document['storage_version'], 'indices': {}, 'fields': selected}
        document = load_reference(path, document=document)
        if key is not None:
            projections[key] = {name: document[name] for name in fields if name in document}
            return projections[key]
    return {key: document[key] for key in fields if key in document}


def _read_monitor_reference(path, signature):
    # Recheck the original fields even when the descriptor index was cached.
    return _read_reference_fields(path, signature, ('abnormal', 'abnormal_observed_date', 'abnormal_fetched_at'))


def _topics_for_day(reference, snapshot_day, day):
    return [topic for topic in reference.get('topics', [])
            if isinstance(topic, dict) and isinstance(topic.get('instrument_ids'), list)
            and _day(topic.get('observed_date')) is not None
            and topic['observed_date'] <= day
            and (snapshot_day == day or topic['observed_date'] == day)]


def _copy_reference(selected):
    """Return private containers without recursively copying every immutable ID."""
    result = {}
    for key, value in selected.items():
        if key != 'topics' or not isinstance(value, list):
            result[key] = deepcopy(value)
            continue
        copied = []
        for topic in value:
            members = topic.get('instrument_ids') if isinstance(topic, dict) else None
            if isinstance(members, list) and all(type(symbol) is str for symbol in members):
                copied.append(deepcopy(topic, {id(members): members.copy()}))
            else:
                copied.append(deepcopy(topic))
        result[key] = copied
    return result


def retained_monitors_for_market_days(days):
    """Use only signed monitor fields for the selected trading sessions, never later lists."""
    days = tuple(dict.fromkeys(days))
    if not days:
        return {}
    rows, _ = _catalog(snapshot_days=days)
    root = published_dir().resolve()
    result = {}
    for row in rows:
        day = row['data_end']
        if day in result:
            continue
        artifact = _artifact(row, root)
        if not artifact:
            continue
        generation, path, signature = artifact
        try:
            record = _read_monitor_reference(path, signature)
            if record.get('abnormal_observed_date') == day and isinstance(record.get('abnormal'), list):
                result[day] = {**record, 'generation': generation}
        except (OSError, ValueError, TypeError):
            continue
    if sqlite_path().is_file():
        from .close_sources import monitors
        for day, record in monitors(days).items():
            if day not in result or (_fetched_order(record['abnormal_fetched_at']) >
                                     _fetched_order(result[day].get('abnormal_fetched_at'))):
                result[day] = record
    return result


def retained_topics_for_market_day(day):
    """Read only topic constituents from an archive whose market date is day."""
    return retained_topics_for_market_days((day,)).get(day, [])


def retained_topics_for_market_days(days):
    """Resolve selected market-day archives without expanding the archive index."""
    days = tuple(dict.fromkeys(days))
    rows, _ = _catalog(snapshot_days=days)
    root = published_dir().resolve()
    seen = set(); result = {}; projections = {}
    for row in rows:
        day = row['data_end']
        if day in result:
            continue
        artifact = _artifact(row, root)
        if artifact is None or (day, artifact[2]) in seen:
            continue
        _, path, signature = artifact
        seen.add((day, signature))
        try:
            source = _read_reference_fields(path, signature, ('topics',), projections=projections)
            topics = _topics_for_day(source, day, day)
            if topics:
                result[day] = topics
        except (OSError, ValueError, TypeError):
            continue
    return result


def _source_dates(reference, snapshot_day):
    topics = reference.get('topics', [])
    dates = {_day(topic.get('observed_date')) for topic in topics if isinstance(topic, dict)}
    if _topics_for_day(reference, snapshot_day, snapshot_day):
        dates.add(snapshot_day)
    dates = {day for day in dates if day and _topics_for_day(reference, snapshot_day, day)}
    abnormal = _day(reference.get('abnormal_observed_date')) if isinstance(reference.get('abnormal'), list) else None
    return sorted(dates), abnormal


def _archive_index(*, monitor_only=False):
    root = published_dir().resolve()
    rows, truncated = _catalog()
    descriptors = []
    seen = set()
    listed_generations = set()
    failures = 0
    for row in rows:
        try:
            listed_generations.add(json.loads(row['lineage_json']).get('market_snapshot_id'))
        except (ValueError, TypeError):
            failures += 1
        artifact = _artifact(row, root)
        if artifact is None:
            failures += 1
            continue
        generation, path, signature = artifact
        key = (generation, row['data_end'], signature)
        if key in seen:
            continue
        seen.add(key)
        descriptors.append({'generation': generation, 'snapshot_day': row['data_end'],
                            'published_at_ms': row['published_at_ms'],
                            'path': str(path), 'signature': signature})
    if monitor_only:
        return _build_index(descriptors, listed_generations, failures, truncated, monitor_only=True)
    fingerprint = (str(root), str(sqlite_path()), truncated, failures,
                   tuple(sorted(str(value) for value in listed_generations)),
                   tuple((item['generation'], item['snapshot_day'], item['published_at_ms'],
                          item['signature']) for item in descriptors))
    # Overview and sectors can arrive together on a cold start. Only identical
    # catalogs wait for one another. Hold no SQLite connection or lock over I/O.
    while True:
        with _lock:
            if fingerprint in _indexes:
                _indexes.move_to_end(fingerprint)
                return _indexes[fingerprint]
            ready = _building.get(fingerprint)
            if ready is None:
                ready = _building[fingerprint] = threading.Event()
                break
        ready.wait()
    try:
        result = _build_index(descriptors, listed_generations, failures, truncated, monitor_only=False)
        with _lock:
            _indexes[fingerprint] = result
            while len(_indexes) > INDEX_CACHE_LIMIT:
                _indexes.popitem(last=False)
        return result
    finally:
        with _lock:
            del _building[fingerprint]
            ready.set()


def _build_index(descriptors, listed_generations, failures, truncated, *, monitor_only):
    entries = []
    # A complete catalog walk encounters identical content-addressed objects
    # across generations. Keep them only while building this index.
    parts = None if monitor_only else ReferencePartCache()
    for descriptor in descriptors:
        try:
            reference = (_read_monitor_reference(Path(descriptor['path']), descriptor['signature']) if monitor_only
                         else _read_reference(Path(descriptor['path']), descriptor['signature'], parts=parts))
            dates, abnormal = _source_dates(reference, descriptor['snapshot_day'])
            entries.append({**descriptor, 'topic_dates': dates, 'abnormal_date': abnormal,
                            'abnormal_fetched_at': reference.get('abnormal_fetched_at'),
                            **({'monitor_reference': reference} if monitor_only else {})})
        except (OSError, ValueError, TypeError):
            failures += 1
    return {'entries': entries, 'listed_generations': listed_generations,
            'failure_count': failures, 'truncated': truncated}


def resolve_reference(kind, day, market_status, current_reference, *, latest=False):
    """Return only branch-local dated metadata, never a replacement global ref."""
    if latest and kind != 'abnormal':
        raise ValueError('最新名单范围仅适用于监管监控')
    index = _archive_index(monitor_only=latest)
    entries = list(index['entries'])
    generation = market_status.get('snapshot_id')
    # Fixtures and older non-catalog imports may have a current trusted ref. It
    # is only a dated source, never a fallback around a damaged catalog entry.
    current = None
    if not latest and generation not in index['listed_generations']:
        current = _subset(current_reference)
        topic_dates, abnormal = _source_dates(current, market_status['data_end'])
        entries.append({'generation': generation, 'snapshot_day': market_status['data_end'],
                        'published_at_ms': 0, 'topic_dates': topic_dates,
                        'abnormal_date': abnormal, 'current': True})
    candidates = [entry for entry in entries if day in entry['topic_dates']] if kind == 'sectors' else [entry for entry in entries if entry['abnormal_date'] == day]
    if latest:
        # 名单观察日独立于行情日；非交易日采集的名单仍可显式查看。
        candidates = [entry for entry in entries if entry['abnormal_date']]
        candidates.sort(key=lambda entry: (entry['abnormal_date'], _fetched_order(entry.get('abnormal_fetched_at')),
                                           entry['published_at_ms'] or 0), reverse=True)
    else:
        candidates.sort(key=lambda entry: (entry['snapshot_day'] == day, entry['published_at_ms'] or 0), reverse=True)
    chosen = None
    reference = {}
    unreadable = set()
    for entry in candidates:
        try:
            source = entry['monitor_reference'] if latest else current if entry.get('current') else _read_reference(Path(entry['path']), entry['signature'])
            selected = _subset(source)
            if kind == 'sectors':
                selected['topics'] = _topics_for_day(source, entry['snapshot_day'], day)
                if not selected['topics']:
                    continue
            elif selected.get('abnormal_observed_date') != (entry['abnormal_date'] if latest else day) or not isinstance(selected.get('abnormal'), list):
                continue
            chosen = entry
            reference = _copy_reference(selected)
            break
        except (ValueError, OSError, TypeError):
            unreadable.add(entry.get('signature'))
    available = sorted({value for entry in entries if entry.get('signature') not in unreadable
                        for value in (entry['topic_dates'] if kind == 'sectors' else [entry['abnormal_date']])
                        if value and (latest or value <= market_status['data_end'])})
    if kind == 'abnormal' and sqlite_path().is_file():
        from .close_sources import monitor, monitor_dates
        dates = [d for d in monitor_dates() if latest or d <= market_status['data_end']]
        observed = reference.get('abnormal_observed_date') or ''
        skipped = set()
        for anchor in dates:
            if not latest and anchor != day:
                continue
            if anchor < observed:
                break
            newer = monitor(anchor)
            if not newer:
                skipped.add(anchor)
                unreadable.add(('evening', anchor))
                continue
            if (observed, _fetched_order(reference.get('abnormal_fetched_at'))) < (
                    anchor, _fetched_order(newer['abnormal_fetched_at'])):
                chosen = {'generation': newer['generation'], 'snapshot_day': anchor}
                reference = _subset(newer)
            break
        available = sorted(set(available) | (set(dates) - skipped))
    if kind == 'sectors':
        notice = '仅使用选择日已有留存、当日所知的成员样本；成员采集日期可能早于盘面日，须不晚于观察日。日增量沿用成员，完整成员需手动刷新；这不是当日新采集或完整历史时点成分。存档日期是离散日期，不保证中间每日连续；未确认交易日的行业指数快照不冒充指数涨跌幅。'
        label = '行业与题材成员存档'
    else:
        notice = ('仅显示已发布存档中观察日最新的来源监控名单，读取不联网；名单观察日与行情日分别标明，不代表所选盘面日的历史状态。'
                  if latest else '仅显示名单来源观察日与选择日完全一致的来源监控名单；日期无留存即未知，监控标签不等于交易所正式函件。')
        label = '最新已留存监控名单' if latest else '异动与监管名单存档'
    failures = index['failure_count'] + len(unreadable)
    if failures:
        notice += f' {failures}条存档缺失或校验失败，已跳过。'
    if index['truncated']:
        notice += ' 存档目录超过本次4096条元数据保护上限，仅列已核验范围。'
    coverage = {'label': label, 'start': available[0] if available else None,
                'end': available[-1] if available else None, 'available_dates': available,
                'basis': '已留存、日期可核验的成员或监控名单快照', 'notice': notice,
                'selected_date_available': chosen is not None, 'partial': True,
                'source_snapshot_id': chosen['generation'] if chosen else None,
                'source_snapshot_day': chosen['snapshot_day'] if chosen else None}
    if kind == 'abnormal':
        coverage.update(source_observed_date=reference.get('abnormal_observed_date'),
                        source_fetched_at=reference.get('abnormal_fetched_at'))
    return reference, coverage


def data_coverage(kind, status, day, reference, calendar, page=None):
    """Describe this feature's actual dates, separately from global OHLC dates."""
    if kind in ('overview', 'emotion', 'gainers'):
        notice = ('指数、市场广度和技术观察按已留存日行情计算；首日、预热或缺报价处保持未知。'
                  '涨跌停、封板和异动等附加来源有独立覆盖，不能把本区间理解为整页所有字段完整。')
        if kind == 'gainers':
            notice += ' 近30日涨幅需要T与T-30两个市场交易日端点，最初30日不足时不排名。'
        return {'label': '已留存行情推导范围', 'start': status.get('data_begin'),
                'end': status.get('data_end'), 'basis': '已发布日行情推导，附加来源单独核验',
                'notice': notice, 'selected_date_available': day in calendar, 'partial': True}
    supplement = reference.get('_supplement', {})
    if kind == 'ladder':
        dates = set()
        for value, pool in reference.get('pool_history', {}).items():
            if isinstance(pool.get('limitup'), list):
                dates.add(value)
        if isinstance(reference.get('limitup'), list):
            dates.add(reference.get('pool_trade_date'))
        for key in ('annual_pools', 'public_pools'):
            dates.update(value for value, pool in supplement.get(key, {}).items() if isinstance(pool.get('items'), list))
        dates.update(row.get('date') for row in reference.get('ladder', {}).get('item', []))
        details = sorted(value for value, pool in supplement.get('public_pools', {}).items() if pool.get('items') and _day(value) and value <= status['data_end'])
        notice = ('涨跌停与连板使用已留存逐日来源池，整池覆盖与逐股可核验覆盖不同；不完整时次数只是已确认下界。'
                  f' 封板细节由近20日采集任务逐日留存，当前可读{len(details)}日；只按实际存档日期展示，缺字段保持未知。')
        label = '涨跌停与梯队来源存档'
    elif kind == 'flow':
        dates = set()
        for record in supplement.get('fund_flows', {}).values():
            dates.update(row.get('date') for row in record.get('items', []) + record.get('history', []))
        details = []
        coverage = (page or {}).get('coverage', {})
        notice = ('仅为当前行业目录留存的跨日资金趋势；每次任务按近20日窗口核验，实际可回看按已留存离散日，有日期不代表全行业覆盖。不代表全部概念或全天盘中轮动。'
                  f' 所选日已核验{coverage.get("accepted_count", 0)}个行业，目录{coverage.get("directory_count", "未知")}个；失败或预算未请求均保留缺口。')
        label = '行业日级资金实际留存'
    else:
        raise ValueError('unsupported market coverage kind')
    dates = sorted(value for value in dates if _day(value) and value <= status['data_end'])
    result = {'label': label, 'start': dates[0] if dates else None,
              'end': dates[-1] if dates else None, 'available_dates': dates,
              'basis': '逐日已留存来源事件池' if kind == 'ladder' else '供应商明确日期的行业日级历史序列',
              'notice': notice, 'selected_date_available': day in dates, 'partial': True}
    if kind == 'ladder':
        result['detail_available_dates'] = details
    return result
