"""Read dated closing-limit membership facts for the topic directory."""
from __future__ import annotations

from collections import OrderedDict
from datetime import date, datetime, time
from threading import Lock
from zoneinfo import ZoneInfo

import duckdb

from app.analytics.market_storage import (
    _descriptor_structure,
    safe_object,
    verify_immutable_file,
)
from app.core import digest
from app.infrastructure.config import published_dir
from app.services.market_broken_boards import SOURCE_SCOPE, SYMBOL, _container, _mapping, _positive, _record
from app.services.market_history import _day, _read_reference_fields, retained_topics_for_market_days
from app.services.market_supplement import load_supplement


_POOL_FIELDS = ('pool_history', 'pool_trade_date', 'pool_scope', 'pool_coverage',
                'pool_quarantine', 'source', 'limitup', 'limitdown', 'breakpool')
_ANNUAL_UP_SCOPE = 'Fuyao来源涨停池；逐股身份、日期收盘价及分页总量核验'
_MISSING_MEMBERS = '该交易日缺少唯一同源成员档案'
_INCOMPLETE_MEMBERS = '该交易日来源成员名单覆盖不完整'
_POOL_CONFLICT = '该交易日收盘涨停池或事件证据冲突'
_RAW_MISSING = '该交易日原始收盘或成交证据待核验'
_POOL_CACHE = OrderedDict()
_POOL_CACHE_LOCK = Lock()
_POOL_CACHE_DAYS = 64
_CHINA = ZoneInfo('Asia/Shanghai')


def _published_role(status, role, filenames):
    root = published_dir()
    generation = status['snapshot_id']
    rows = [item for item in status.get('files', ()) if item['role'] == role]
    if len(rows) != 1:
        raise ValueError('发布代际未登记唯一来源文件')
    row = rows[0]
    relative = row['path'].removeprefix('published/')
    if relative not in {f'{generation}/{name}' for name in filenames}:
        raise ValueError('来源文件不属于选定发布代际')
    path = safe_object(root, relative)
    verify_immutable_file(path, row['sha256'], row['bytes'])
    return path, row['sha256']


def _reference(status):
    path, sha = _published_role(status, 'reference.json', ('reference.json',))
    return _read_reference_fields(path, (str(path), sha), _POOL_FIELDS)


def _raw_sources(status, days):
    """Verify only raw month objects that can contain the requested days."""
    path, sha = _published_role(status, 'raw-daily.parquet', ('raw-daily.parquet', 'raw-daily.manifest.json'))
    if path.suffix == '.parquet':
        return dict.fromkeys(days, (str(path), sha))
    document, paths, _ = _descriptor_structure(path)
    if document['role'] != 'raw-daily.parquet':
        raise ValueError('来源文件不是原始日行情')
    month_parts = {part['month']: (part, part_path)
                   for part, part_path in zip(document['partitions'], paths, strict=True)}
    root = path.parent.parent
    sources = {}
    for day in days:
        part, part_path = month_parts.get(day[:7], (None, None))
        if part is None or not part['data_begin'] <= day <= part['data_end']:
            continue
        try:
            selected = safe_object(root, part['object_key'])
            if selected != part_path:
                continue
            verify_immutable_file(selected, part['sha256'], part['bytes'])
        except (OSError, ValueError):
            continue
        sources[day] = (str(selected), part['sha256'])
    return sources


def _raw_quotes(sources, candidates):
    dates = {int(datetime.combine(date.fromisoformat(day), time(), _CHINA).timestamp() * 1000): day
             for day in candidates if day in sources}
    paths = sorted({sources[day][0] for day in dates.values()})
    if not paths:
        return {}
    symbols = sorted(set().union(*(candidates[day] for day in dates.values())))
    # The API connects only to a private SQL engine over immutable Parquet.
    quotes = {}
    try:
        with duckdb.connect(':memory:', config={'threads': 2}) as connection:
            rows = connection.execute("""
                SELECT upper(thscode), date_ms, close_price, volume, adjusted, interval, currency
                FROM read_parquet(?)
                WHERE date_ms IN (SELECT unnest(?)) AND upper(thscode) IN (SELECT unnest(?))
            """, [paths, sorted(dates), symbols]).fetchall()
    except duckdb.Error:
        return {}
    for symbol, date_ms, close, volume, adjusted, period, currency in rows:
        day = dates[date_ms]
        if symbol not in candidates[day]:
            continue
        own = quotes.setdefault(symbol, {})
        own[day] = ({'instrument_id': symbol, 'date': day, 'close': close, 'volume': volume,
                     'price_basis': adjusted, 'source': 'fuyao'}
                    if day not in own and (period, currency) == ('1d', 'CNY') else None)
    return quotes


def _up_record(container, day, scope):
    record = _record(container, day, 'limitup')
    declared = _mapping(_mapping(container.get('coverage')).get('limitup'))
    if record['complete'] and record['scope'] != scope:
        record.update(complete=False, reason='来源涨停池统计范围待核验')
    if record['complete'] and not record['groups'] and declared.get('declared_total') != 0:
        record.update(complete=False, reason='空来源涨停池缺少明确零事件证明')
    return record


def _annual_record(supplement, key, day, kind):
    entry = _mapping(supplement.get(key)).get(day)
    if not isinstance(entry, dict) or entry.get('date') != day or entry.get('pool_kind', kind) != kind:
        return {}
    return {kind: entry.get('items'), 'date': day, 'source': entry.get('source'),
            'scope': entry.get('scope'), 'coverage': {kind: entry}}


def _pool_inputs(reference, supplement, day):
    primary, conflict = _container(reference, day, 'fuyao', compare=('limitup',))
    sources = [_up_record(primary, day, SOURCE_SCOPE),
               _up_record(_annual_record(supplement, 'annual_pools', day, 'limitup'), day, _ANNUAL_UP_SCOPE)]
    opposite = set()
    for container, kind in ((primary, 'limitdown'), (primary, 'breakpool'),
                            (_annual_record(supplement, 'annual_down_pools', day, 'limitdown'), 'limitdown')):
        record = _record(container, day, kind)
        if record['usable']:
            opposite.update(record['groups'])
    return sources, opposite, conflict


def _verified_pool(inputs, quotes):
    records, opposite, conflict = inputs
    if conflict:
        return frozenset(), _POOL_CONFLICT
    usable = [record for record in records if record['usable']]
    candidates = set().union(*(record['groups'] for record in usable))
    contradictory = candidates & opposite
    found = set()
    incomplete_quotes = False
    for record in usable:
        positives, unknown = _positive(record, quotes)
        found.update(positives)
        incomplete_quotes |= bool(unknown)
        if record['complete']:
            contradictory.update(candidates - record['groups'].keys())
    found.difference_update(contradictory)
    if contradictory:
        reason = _POOL_CONFLICT
    elif incomplete_quotes:
        reason = _RAW_MISSING
    elif not any(record['complete'] for record in usable):
        reason = next((record['reason'] for record in (*usable, *records) if record['reason']),
                      '该交易日来源涨停池覆盖待核验')
    else:
        reason = None
    return frozenset(found), reason


def _pool_days(status, reference, supplement, days):
    inputs = {day: _pool_inputs(reference, supplement, day) for day in days}
    candidates = {day: set().union(*(record['groups'] for record in records if record['usable']))
                  for day, (records, _, conflict) in inputs.items() if not conflict}
    candidates = {day: symbols for day, symbols in candidates.items() if symbols}
    try:
        sources = _raw_sources(status, candidates) if candidates else {}
    except (KeyError, OSError, TypeError, ValueError):
        sources = {}
    result = {}; misses = {}
    for day, (records, opposite, conflict) in inputs.items():
        key = (day, sources.get(day), digest((records, sorted(opposite), conflict)))
        # Missing files are not memoized. A repaired source can be read next time.
        cacheable = day not in candidates or day in sources
        with _POOL_CACHE_LOCK:
            if cacheable and key in _POOL_CACHE:
                _POOL_CACHE.move_to_end(key)
                result[day] = _POOL_CACHE[key]
            else:
                misses[day] = (key, cacheable)
    quotes = _raw_quotes(sources, {day: candidates[day] for day in misses if day in candidates})
    for day, (key, cacheable) in misses.items():
        result[day] = _verified_pool(inputs[day], quotes)
        if cacheable and result[day][1] != _RAW_MISSING:
            with _POOL_CACHE_LOCK:
                _POOL_CACHE[key] = result[day]
                _POOL_CACHE.move_to_end(key)
                while len(_POOL_CACHE) > _POOL_CACHE_DAYS:
                    _POOL_CACHE.popitem(last=False)
    return result


def _member_index(topics, identities):
    by_id = {}; by_code = {}
    for topic in topics:
        for key, index in (('topic_id', by_id), ('topic_code', by_code)):
            value = topic.get(key)
            if isinstance(value, str):
                index.setdefault(value, []).append(topic)
    result = {}
    for code, identity in identities.items():
        by_id_matches = by_id.get(identity['topic_id'], ())
        by_code_matches = by_code.get(code, ())
        if len(by_id_matches) != 1 or len(by_code_matches) != 1 or by_id_matches[0] is not by_code_matches[0]:
            continue
        topic = by_id_matches[0]
        if topic.get('kind') != identity['kind'] or topic.get('source') != 'fuyao':
            continue
        raw = topic['instrument_ids']
        valid = [item for item in raw if isinstance(item, str) and SYMBOL.fullmatch(item)]
        complete = topic.get('members_complete') is True and len(valid) == len(raw)
        result[code] = (set(valid), topic['observed_date'], complete)
    return result


def limit_metrics(_market, status, days, identities):
    """Return exact counts and confirmed unique lower bounds for each source code."""
    if not identities:
        return {}
    archives = retained_topics_for_market_days(days)
    relevant_days = [day for day in days if day in archives]
    try:
        # The pinned facade supplies generation identity; read the declared
        # original inputs on every request so a cache cannot hide corruption.
        reference = _reference(status) if relevant_days else {}
        supplement = load_supplement(status['snapshot_id'], dates=relevant_days,
                                     fields=('annual_pools', 'annual_down_pools')) if relevant_days else {}
    except (OSError, TypeError, ValueError):
        reference = {}; supplement = {}
    pools = _pool_days(status, reference, supplement, relevant_days)
    current = days[-1]
    result = {code: {'daily_limit_up_count': None, 'daily_limit_up_observed_count': None,
                     'daily_limit_up_reason': _MISSING_MEMBERS, 'membership_observed_date': None,
                     'membership_snapshot_day': None, 'range_complete_days': 0,
                     'range_expected_days': len(days), 'range_first_missing_date': None,
                     'range_limit_up_reason': None} for code in identities}
    hits = {code: set() for code in identities}
    indexes = {}
    for day in days:
        topics = archives.get(day, [])
        # A carry-forward archive can reuse the same topic objects across days.
        key = tuple(map(id, topics))
        if key not in indexes:
            indexes[key] = _member_index(topics, identities)
        memberships = indexes[key]
        securities, pool_reason = pools.get(day, (frozenset(), None))
        for code, row in result.items():
            entry = memberships.get(code)
            if entry is None or not (_day(entry[1]) and entry[1] <= day):
                reason = _MISSING_MEMBERS
                positive = set()
            else:
                symbols, observed, complete = entry
                positive = securities & symbols
                reason = pool_reason if complete else _INCOMPLETE_MEMBERS
                if day == current:
                    row['membership_observed_date'] = observed
                    row['membership_snapshot_day'] = day
            hits[code].update(positive)
            if day == current:
                row['daily_limit_up_count'] = len(positive) if not reason else None
                row['daily_limit_up_observed_count'] = len(positive) if positive or not reason else None
                row['daily_limit_up_reason'] = reason
            if not reason:
                row['range_complete_days'] += 1
            elif row['range_first_missing_date'] is None:
                row['range_first_missing_date'] = day
                row['range_limit_up_reason'] = reason
    for code, row in result.items():
        exact = row['range_complete_days'] == row['range_expected_days']
        count = len(hits[code])
        row['range_limit_up_count'] = count if exact else None
        row['range_limit_up_observed_count'] = count if exact or count else None
    return result
