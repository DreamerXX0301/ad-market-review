"""Worker-prepared, dated industry/concept memberships for core observations.

Prices and classifications have independent source closures. This module reads
only the requested market day's saved reference descriptor, never a newer topic
catalog or a quote/history frame. HTTP callers may use ``validated`` and the
SQLite fingerprint helper; preparation belongs to the sole worker.
"""
from __future__ import annotations

from copy import deepcopy
from datetime import date
import re

from app.core import connect, digest, hash_file

VERSION = 'core-observation-classification-v1'
CATALOG_LIMIT = 4096
MAX_SYMBOLS = 200
MAX_TAGS = 512
TRADING_ATTRIBUTES = frozenset(('融资融券', '深股通', '沪股通'))
SCOPE = ('仅使用归属依据日已留存的来源成员样本；采集日与行情日分别保留，'
         '不以最新成员回填历史，不代表完整行业/概念归属、主线地位或上涨原因。')
_SYMBOL = re.compile(r'[0-9]{6}\.(?:SH|SZ|BJ)\Z')
_SHA = re.compile(r'[a-f0-9]{64}\Z')
_CODE = re.compile(r'[A-Za-z0-9_.:-]{1,96}\Z')


def _day(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def _catalog(connection, day):
    return [dict(row) for row in connection.execute('''SELECT s.snapshot_id,s.module,s.data_end,
        s.lineage_json,s.published_at_ms,a.object_key,a.sha256,a.byte_count
        FROM dataset_snapshot s JOIN snapshot_artifact a ON a.snapshot_id=s.snapshot_id
        WHERE s.state='published' AND s.module IN ('topics','market_review')
        AND s.data_end=? AND a.role='reference.json' AND NOT EXISTS(
            SELECT 1 FROM snapshot_gc g WHERE g.snapshot_id=s.snapshot_id AND g.state<>'available')
        ORDER BY s.published_at_ms DESC,s.snapshot_id LIMIT ?''', (day, CATALOG_LIMIT + 1))]


def classification_source_sql(connection, day):
    """Bounded selected-day publication/GC fingerprint; no market or file reads."""
    if not _day(day):
        raise ValueError('行业概念归属依据日无效')
    return digest({'version': VERSION, 'date': day, 'catalog': _catalog(connection, day)})


def _tag(raw, day):
    if not isinstance(raw, dict) or raw.get('kind') not in ('industry', 'concept'):
        return None
    symbol_members = raw.get('instrument_ids')
    observed, identifier, name = raw.get('observed_date'), raw.get('topic_id'), raw.get('name')
    source, code = raw.get('source'), raw.get('topic_code') or raw.get('code')
    if (not isinstance(symbol_members, list) or not _day(observed) or observed > day
            or not isinstance(identifier, str) or not identifier.strip() or len(identifier) > 160
            or not isinstance(name, str) or not name.strip() or len(name) > 160
            or not isinstance(code, str) or not _CODE.fullmatch(code)
            or source is not None and (not isinstance(source, str) or not _CODE.fullmatch(source))
            or raw.get('code') is not None and raw.get('topic_code') is not None
            and raw['code'] != raw['topic_code']):
        return None
    # A Fuyao identity cannot silently point at another source index code.
    if source == 'fuyao' and (not re.fullmatch(r'[0-9]{6}\.TI', code)
            or identifier.startswith('fuyao-') and identifier != 'fuyao-' + code):
        return None
    complete = raw.get('members_complete')
    if complete is True and (any(not isinstance(s, str) or not _SYMBOL.fullmatch(s) for s in symbol_members)
            or len(set(symbol_members)) != len(symbol_members)):
        complete = False
    historical = raw.get('historical_membership')
    level = raw.get('classification_level', raw.get('level'))
    return {'topic_id': identifier, 'name': name, 'kind': raw['kind'], 'source': source,
            'source_code': code, 'source_observed_date': observed,
            'members_complete': complete if type(complete) is bool else None,
            'historical_membership': historical if type(historical) is bool else None,
            **({'classification_level': level} if type(level) is int else {})}


def _unknown(day, reason, *, source=None):
    source = source or {}
    value = {'version': VERSION, 'date': day, 'quote_date': day, 'state': 'unknown',
             'source_snapshot_id': source.get('source_snapshot_id'),
             'source_snapshot_day': source.get('source_snapshot_day'),
             'source_descriptor_sha256': source.get('source_descriptor_sha256'),
             'source_sha256': source.get('source_sha256'),
             'items': [], 'total_count': 0, 'truncated': False, 'scope': SCOPE, 'reason': reason}
    value['content_sha256'] = digest(value)
    return value


def _selected_reference(market, head, catalog, guard):
    from app.services import market_history as history
    from app.core import published_dir
    day = head['business_date']
    if len(catalog) > CATALOG_LIMIT:
        return [], {}, '指定日成员存档目录超过保护上限，归属保持未知'
    root = published_dir().resolve()
    for row in catalog:
        guard()
        artifact = history._artifact(row, root)
        if artifact is None:
            continue
        generation, path, signature = artifact
        try:
            reference = history._read_reference_fields(path, signature, ('topics',))
            topics = history._topics_for_day(reference, day, day)
        except (OSError, ValueError, TypeError):
            continue
        if topics:
            return topics, {'source_snapshot_id': generation, 'source_snapshot_day': day,
                'source_descriptor_sha256': row['sha256'], 'source_object_key': row['object_key'],
                'source_descriptor_bytes': row['byte_count']}, None
    # Legacy adapters may expose a verified current reference without a catalog
    # row. They can supply it only for their own exact market day. A registered
    # (including damaged/GC) source never falls back around its stored evidence.
    with connect() as connection:
        registered = connection.execute('''SELECT 1 FROM dataset_snapshot
            WHERE module IN ('topics','market_review')
            AND json_extract(lineage_json,'$.market_snapshot_id')=? LIMIT 1''',
            (head['market_snapshot_id'],)).fetchone()
    if catalog or registered:
        return [], {}, '指定日来源成员存档缺失或未通过SHA核验；没有用最新成员补齐'
    verifier = getattr(market, 'verify_condition_sources', None)
    proof = verifier() if callable(verifier) else None
    reader = getattr(market, 'reference', None)
    if proof is None or not callable(reader):
        return [], {}, '指定日没有可核验的行业/概念成员来源'
    reference = reader()
    topics = history._topics_for_day(reference, day, day) if isinstance(reference, dict) else []
    if not topics:
        return [], {}, '指定日没有日期可核验的行业/概念成员来源'
    return topics, {'source_snapshot_id': head['market_snapshot_id'], 'source_snapshot_day': day,
        'source_descriptor_sha256': None, 'condition_sources_sha256': digest(proof)}, None


def prepare_classifications(market, head, symbols, *, guard=lambda: None):
    """Freeze dated memberships for a bounded pool, entirely outside write txns."""
    if (not isinstance(head, dict) or not _day(head.get('business_date'))
            or not isinstance(head.get('market_snapshot_id'), str) or not head['market_snapshot_id']):
        raise ValueError('行业概念需要明确已发布行情身份')
    if (not isinstance(symbols, (list, tuple)) or len(symbols) > MAX_SYMBOLS
            or any(not isinstance(s, str) or not _SYMBOL.fullmatch(s) for s in symbols)
            or len(symbols) != len(set(symbols))):
        raise ValueError('行业概念仅支持不重复的有界证券池')
    day = head['business_date']
    guard()
    status = market.status()
    if status.get('snapshot_id') != head['market_snapshot_id'] or status.get('data_end') != day:
        raise ValueError('行业概念准备与行情观察日或代际不一致')
    with connect() as connection:
        connection.execute('BEGIN')
        catalog = _catalog(connection, day)
        catalog_sha = classification_source_sql(connection, day)
    topics, selected, reason = _selected_reference(market, head, catalog, guard)
    from pathlib import Path
    source = {'version': VERSION, 'algorithm_sha256': hash_file(Path(__file__)),
              'date': day, 'catalog_sha256': catalog_sha, **selected,
              'topics_sha256': digest(topics)}
    source['source_sha256'] = digest(source)
    by_symbol = {s: [] for s in symbols}
    ambiguous, known = set(), {}
    for raw in topics:
        tag = _tag(raw, day)
        if tag is None:
            continue
        key = (tag['source'], tag['source_code'], tag['kind'])
        members = {s for s in raw['instrument_ids'] if isinstance(s, str) and s in by_symbol}
        value = (tag, members)
        if key in known and known[key] != value:
            ambiguous.add(key)
        known.setdefault(key, value)
    for key, (tag, members) in known.items():
        if key not in ambiguous:
            for symbol in members:
                by_symbol[symbol].append(tag)
    for symbol, tags in by_symbol.items():
        tags.sort(key=lambda t: (t['kind'] != 'industry', t.get('classification_level', 999),
                                 t['name'], t['source'] or '', t['source_code'], t['topic_id']))
        if not tags:
            by_symbol[symbol] = _unknown(day, reason or '指定日留存成员样本没有该股可核验归属；缺少不等于不属于', source=source)
            continue
        value = {'version': VERSION, 'date': day, 'quote_date': day, 'state': 'known',
                 'source_snapshot_id': source['source_snapshot_id'], 'source_snapshot_day': source['source_snapshot_day'],
                 'source_descriptor_sha256': source.get('source_descriptor_sha256'),
                 'source_sha256': source['source_sha256'], 'items': deepcopy(tags[:MAX_TAGS]),
                 'total_count': len(tags), 'truncated': len(tags) > MAX_TAGS, 'scope': SCOPE,
                 'reason': '该股来源归属超过512项，仅显示有界部分' if len(tags) > MAX_TAGS else None}
        value['content_sha256'] = digest(value)
        by_symbol[symbol] = value
    guard()
    with connect() as connection:
        if classification_source_sql(connection, day) != catalog_sha:
            raise ValueError('行业概念来源在准备期间已变化，未返回混合版本')
    if market.status().get('snapshot_id') != head['market_snapshot_id']:
        raise ValueError('行业概念准备期间行情代际已变化')
    return {'by_symbol': by_symbol, 'source': source}


def validated(value, day):
    """Sanitize a saved field in HTTP without opening files or MarketData.

    A bad/missing classification cannot invalidate independent real prices.
    """
    try:
        if (not _day(day) or not isinstance(value, dict) or value.get('version') != VERSION
                or value.get('date') != day or value.get('quote_date') != day
                or value.get('content_sha256') != digest({k: v for k, v in value.items() if k != 'content_sha256'})
                or value.get('state') not in ('known', 'unknown') or not isinstance(value.get('items'), list)
                or len(value['items']) > MAX_TAGS):
            raise ValueError()
        items = value['items']
        if (value.get('source_snapshot_day') is not None and value['source_snapshot_day'] != day
                or value.get('source_descriptor_sha256') is not None
                and not _SHA.fullmatch(value['source_descriptor_sha256'])
                or value.get('source_sha256') is not None and not _SHA.fullmatch(value['source_sha256'])):
            raise ValueError()
        if value['state'] == 'known' and (not items or value.get('source_snapshot_day') != day
                or not isinstance(value.get('source_snapshot_id'), str) or not value['source_snapshot_id']
                or not _SHA.fullmatch(value.get('source_sha256') or '')):
            raise ValueError()
        if value['state'] == 'unknown' and (items or value.get('total_count') != 0
                or not isinstance(value.get('reason'), str) or not value['reason']):
            raise ValueError()
        seen = set()
        for item in items:
            raw = {**item, 'topic_code': item.get('source_code'), 'observed_date': item.get('source_observed_date'),
                   'instrument_ids': []}
            tag = _tag(raw, day)
            if tag is None or tag != item:
                raise ValueError()
            key = (tag['source'], tag['source_code'], tag['kind'])
            if key in seen:
                raise ValueError()
            seen.add(key)
        if (type(value.get('total_count')) is not int or value['total_count'] < len(items)
                or type(value.get('truncated')) is not bool
                or value['truncated'] != (value['total_count'] > len(items))):
            raise ValueError()
        return deepcopy(value)
    except (TypeError, ValueError, KeyError):
        return _unknown(day, '该归属字段未通过日期、来源代码或内容核验；行情与研究资料独立保留')


def is_trading_attribute(topic):
    return (isinstance(topic, dict) and topic.get('kind') == 'concept'
            and topic.get('source') == 'fuyao' and topic.get('name') in TRADING_ATTRIBUTES)


def featured_items(classification):
    """Small display only; full source membership items remain independently saved."""
    items = classification.get('items', []) if isinstance(classification, dict) else []
    return ([t for t in items if t.get('kind') == 'industry'][:1]
            + [t for t in items if t.get('kind') == 'concept' and not is_trading_attribute(t)][:2])
