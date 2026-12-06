"""SQLite-only HTTP domain. Imports never open market data or create a task.

Manual research is append-only and records when the application learned it.
A retrospective note is not inserted into an older as-known observation.
Worker projections remain frozen after later pool, lifecycle or source changes.
"""
from __future__ import annotations

from datetime import date, datetime
from copy import deepcopy
import json
import re
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from app.core import connect, digest, dumps, new_id, now_ms
from app.services.increment_access import require_business_unlocked

VERSION = 'core-observation-v1'
MAX_CANDIDATES = 200
MAX_PROJECTION_BYTES = 4 * 1024 * 1024
BACKGROUND_KEY = 'core-observation-background-v1'
BACKGROUND_VERSION = 'core-observation-background-v1'
MAX_BACKGROUND_BYTES = 4 * 1024 * 1024
PATHS = ('trend', 'emotion')
LIFECYCLES = ('trial', 'focus', 'divergence', 'repair', 'acceleration', 'negative_feedback', 'ebb', 'archived')
CHINA = ZoneInfo('Asia/Shanghai')
FIELDS = {'name', 'observed_date', 'direction', 'batch', 'paths', 'lifecycle', 'reason', 'evidence', 'falsification'}


def fail(message, status=422):
    raise HTTPException(status, message)


def today():
    return datetime.now(CHINA).date().isoformat()


def valid_day(value):
    try:
        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
            raise ValueError
    except (TypeError, ValueError):
        fail('日期需要有效的YYYY-MM-DD格式')
    return value


def symbol_scope(symbol):
    if not isinstance(symbol, str):
        fail('需要明确证券代码与交易所')
    if re.fullmatch(r'(?:000|001|002|003)\d{3}\.SZ|(?:600|601|603|605)\d{3}\.SH', symbol):
        return 'mainboard_core'
    if re.fullmatch(r'(?:300|301)\d{3}\.SZ', symbol):
        return 'growth_arbitrage'
    fail('核心仅沪深主板；创业板只列独立套利观察，科创与北交不在范围')


def text(value, label, maximum=600):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > maximum:
        fail(f'{label}需要1至{maximum}字的明确内容')
    return value.strip()


def validate_research(payload, *, allowed_extra=()):
    if not isinstance(payload, dict) or set(payload) != FIELDS | set(allowed_extra):
        fail('研究维护字段缺失或包含额外字段')
    result = {key: text(payload.get(key), label, length) for key, label, length in
              (('name', '名称', 80), ('direction', '方向', 120), ('batch', '批次', 120), ('reason', '观察理由', 1600))}
    day = valid_day(payload['observed_date'])
    if day > today():
        fail('不能维护未来观察事实')
    paths = payload['paths']
    if not isinstance(paths, list) or not paths or len(paths) > 2 or len(set(map(str, paths))) != len(paths) or any(p not in PATHS for p in paths):
        fail('路径仅接受去重的trend/emotion')
    if payload['lifecycle'] not in LIFECYCLES:
        fail('生命周期无效')
    evidence = payload['evidence']
    if not isinstance(evidence, list) or not 1 <= len(evidence) <= 16:
        fail('必须提供1至16条有日期的观察证据，不能只维护名字')
    cleaned = []
    for item in evidence:
        if not isinstance(item, dict) or not {'date', 'title', 'detail'} <= set(item) or set(item) - {'date', 'title', 'detail', 'url'}:
            fail('证据需要date/title/detail，可选url')
        source_day = valid_day(item['date'])
        if source_day > day:
            fail('观察依据不能引用观察日之后的资料')
        row = {'date': source_day, 'title': text(item['title'], '证据标题', 160), 'detail': text(item['detail'], '证据详情', 1600)}
        if item.get('url'):
            url = text(item['url'], '证据链接', 2000)
            if not re.match(r'^https?://[^\s]+$', url):
                fail('证据链接仅接受http/https')
            row['url'] = url
        cleaned.append(row)
    falsification = payload['falsification']
    if not isinstance(falsification, list) or not 1 <= len(falsification) <= 8:
        fail('必须提供1至8条明确证伪条件')
    result.update(observed_date=day, paths=paths, lifecycle=payload['lifecycle'], evidence=cleaned,
                  falsification=[text(v, '证伪条件', 600) for v in falsification], research_only=True)
    if len(dumps(result).encode()) > 32768:
        fail('单次维护证据超过容量')
    return result


def _decode(row):
    value = json.loads(row['payload_json'])
    return {**value, **{key: row[key] for key in ('candidate_id', 'instrument_id', 'scope', 'first_observed_date', 'revision', 'effective_date', 'knowledge_date', 'recorded_at_ms')},
            'retrospective': row['effective_date'] < row['knowledge_date'],
            'management': value.get('management', 'manual')}


def pool_at(connection, day):
    # No clock backfill: notes entered later cannot create past-known plans.
    rows = connection.execute('''SELECT c.candidate_id,c.instrument_id,c.scope,c.first_observed_date,
        e.revision,e.effective_date,e.knowledge_date,e.recorded_at_ms,e.payload_json
        FROM core_observation_candidate c JOIN core_observation_event e USING(candidate_id)
        WHERE e.effective_date<=? AND e.knowledge_date<=? AND NOT EXISTS(
            SELECT 1 FROM core_observation_event n WHERE n.candidate_id=c.candidate_id
            AND n.effective_date<=? AND n.knowledge_date<=? AND n.revision>e.revision)
        ORDER BY c.instrument_id''', (day, day, day, day)).fetchall()
    if len(rows) > MAX_CANDIDATES:
        fail('核心池超过200条容量，未截断研究档案', 409)
    return [_decode(row) for row in rows]


def pool_fingerprint(pool):
    return digest([{'candidate_id': p['candidate_id'], 'revision': p['revision']} for p in pool])


def create_candidate(payload):
    value = validate_research(payload, allowed_extra=('instrument_id',))
    symbol = payload['instrument_id']
    scope = symbol_scope(symbol)
    stamp, identifier, knowledge = now_ms(), new_id('core'), today()
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        if connection.execute('SELECT 1 FROM core_observation_candidate WHERE instrument_id=?', (symbol,)).fetchone():
            fail('该股已有持续观察档案，请追加事件或复核，不重新创建轮次', 409)
        if connection.execute('SELECT count(*) FROM core_observation_candidate').fetchone()[0] >= MAX_CANDIDATES:
            fail('核心池达到200条容量，档案不会自动删除', 409)
        connection.execute('INSERT INTO core_observation_candidate VALUES(?,?,?,?,?,1)',
                           (identifier, symbol, scope, value['observed_date'], stamp))
        connection.execute('INSERT INTO core_observation_event VALUES(?,?,?,?,?,?,?)',
                           (new_id('coreevent'), identifier, 1, value['observed_date'], knowledge, stamp, dumps(value)))
    return {'candidate_id': identifier, 'instrument_id': symbol, 'scope': scope, 'revision': 1,
            'knowledge_date': knowledge, 'research': value}


def revise_candidate(candidate_id, payload):
    value = validate_research(payload, allowed_extra=('expected_revision',))
    expected = payload['expected_revision']
    if type(expected) is not int or expected < 1:
        fail('需要真实正整数expected_revision')
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        row = connection.execute('SELECT * FROM core_observation_candidate WHERE candidate_id=?', (candidate_id,)).fetchone()
        if row is None:
            fail('观察档案不存在', 404)
        if row['revision'] != expected:
            fail('观察档案已变化，请读取后再明确维护', 409)
        latest = connection.execute('SELECT effective_date FROM core_observation_event WHERE candidate_id=? ORDER BY revision DESC LIMIT 1', (candidate_id,)).fetchone()
        if value['observed_date'] < latest['effective_date']:
            fail('新维护不能倒改旧生命周期；历史补充请用当日说明引用旧资料')
        previous_payload = connection.execute('SELECT payload_json FROM core_observation_event WHERE candidate_id=? ORDER BY revision DESC LIMIT 1', (candidate_id,)).fetchone()
        previous_value = json.loads(previous_payload[0])
        if previous_value.get('management') == 'automatic':
            value.update(management='automatic', automation=previous_value.get('automation'),
                         observation_priority=previous_value.get('observation_priority', 'retained'),
                         manual_override_date=today())
        revision = expected + 1
        connection.execute('INSERT INTO core_observation_event VALUES(?,?,?,?,?,?,?)',
                           (new_id('coreevent'), candidate_id, revision, value['observed_date'], today(), now_ms(), dumps(value)))
        connection.execute('UPDATE core_observation_candidate SET revision=? WHERE candidate_id=?', (revision, candidate_id))
    return {'candidate_id': candidate_id, 'revision': revision, 'research': value}


def read_pool(day=None):
    requested = valid_day(day) if day is not None else today()
    with connect() as connection:
        connection.execute('BEGIN')
        items = pool_at(connection, requested)
    return {'date': requested, 'version': VERSION, 'items': items, 'total': len(items),
            'reason': '系统自动持续观察，人工维护可选纠正；研究身份不认证市场龙头，后录资料不回填过去计划。'}


def read_history(candidate_id, limit=100):
    with connect() as connection:
        connection.execute('BEGIN')
        if not connection.execute('SELECT 1 FROM core_observation_candidate WHERE candidate_id=?', (candidate_id,)).fetchone():
            fail('观察档案不存在', 404)
        total = connection.execute('SELECT count(*) FROM core_observation_event WHERE candidate_id=?', (candidate_id,)).fetchone()[0]
        rows = connection.execute('SELECT * FROM core_observation_event WHERE candidate_id=? ORDER BY revision DESC LIMIT ?', (candidate_id, limit)).fetchall()
    return {'candidate_id': candidate_id, 'total': total, 'items': [dict(row) | {'research': json.loads(row['payload_json'])} for row in rows]}


def _revision_records(connection, table, date_column, selected, id_column, time_column):
    # Identifiers are internal constants; only the date is request data.
    return list(connection.execute(f'SELECT count(*),max({id_column}),max({time_column}) FROM {table} WHERE {date_column}=?', (selected,)).fetchone())


def _revision_pool(connection, selected):
    return [list(row) for row in connection.execute('''SELECT c.candidate_id,e.event_id,e.revision
        FROM core_observation_candidate c JOIN core_observation_event e USING(candidate_id)
        WHERE e.effective_date<=? AND e.knowledge_date<=? AND NOT EXISTS(
            SELECT 1 FROM core_observation_event n WHERE n.candidate_id=c.candidate_id
            AND n.effective_date<=? AND n.knowledge_date<=? AND n.revision>e.revision)
        ORDER BY c.instrument_id''', (selected,selected,selected,selected))]


def _revision(connection, selected, current):
    """One SQLite read snapshot; no payload decoding, market object or files."""
    daily=_revision_records(connection,'core_observation_snapshot','trade_date',selected,'snapshot_id','published_at_ms')
    sessions=_revision_records(connection,'core_observation_session_plan','session_date',selected,'snapshot_id','published_at_ms')
    daily_current=connection.execute('SELECT 1 FROM core_observation_snapshot WHERE trade_date=? AND version=? LIMIT 1',(selected,VERSION)).fetchone()
    session_current=connection.execute('SELECT 1 FROM core_observation_session_plan WHERE session_date=? AND version=? LIMIT 1',(selected,VERSION)).fetchone()
    basis=None
    if daily_current is None:
        row=connection.execute('''SELECT basis_date FROM core_observation_session_plan WHERE session_date=?
            AND version=? ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',(selected,VERSION)).fetchone()
        basis_day=row[0] if row else connection.execute('SELECT max(trade_date) FROM core_observation_snapshot WHERE trade_date<? AND version=?',(selected,VERSION)).fetchone()[0]
        if basis_day:
            basis=[basis_day,_revision_records(connection,'core_observation_snapshot','trade_date',basis_day,'snapshot_id','published_at_ms')]
    from app.services.core_observation_discovery import VERSION as discovery_version
    discovery_day=connection.execute('SELECT max(basis_date) FROM core_observation_discovery WHERE basis_date<=? AND version=?',(selected,discovery_version)).fetchone()[0]
    discovery=([discovery_day,_revision_records(connection,'core_observation_discovery','basis_date',discovery_day,'discovery_id','created_at_ms')]
               if discovery_day else None)
    from app.services.core_observation_sampling import VERSION as sampling_version
    batches=[list(row) for row in connection.execute('''SELECT status,count(*),max(batch_id),max(completed_at_ms),max(scheduled_at_ms)
        FROM core_observation_sample_batch WHERE trade_date=? AND sampling_version=? GROUP BY status ORDER BY status''',(selected,sampling_version))]
    last=connection.execute('''SELECT batch_id,slot_key,status,completed_at_ms,reason FROM core_observation_sample_batch
        WHERE trade_date=? AND sampling_version=? ORDER BY slot_key DESC,batch_id DESC LIMIT 1''',(selected,sampling_version)).fetchone()
    samples=list(connection.execute('''SELECT count(*),max(s.sample_id),max(s.observed_at_ms) FROM core_observation_sample s
        JOIN core_observation_sample_batch b USING(batch_id) WHERE b.trade_date=? AND b.sampling_version=?''',(selected,sampling_version)).fetchone())
    # Small settings are hashed as their stored text. This detects multiple
    # config/runtime writes within one millisecond, without decoding a snapshot.
    settings=[list(row) for row in connection.execute('''SELECT key,updated_at_ms,length(CAST(value_json AS BLOB)),
        CASE WHEN length(CAST(value_json AS BLOB))<=16384 THEN value_json ELSE NULL END
        FROM platform_setting WHERE key IN ('core-observation-runtime-v1','core-observation-sampling-v1') ORDER BY key''')]
    if selected == current:
        background_revision = connection.execute('''SELECT updated_at_ms,json_extract(value_json,'$.content_sha256')
            FROM platform_setting WHERE key=? AND json_valid(value_json)''', (BACKGROUND_KEY,)).fetchone()
        if background_revision:
            from app.services.intraday_monitor import _head as background_head
            current_head = background_head(connection)
            settings.append([BACKGROUND_KEY, *list(background_revision), current_head,
                _background_source_sql(connection, current_head) if current_head else None])
    calendar=[list(row) for row in connection.execute('''SELECT key,updated_at_ms,length(CAST(value_json AS BLOB)),
        json_extract(value_json,'$.source_sha256'),json_extract(value_json,'$.state'),json_extract(value_json,'$.job_id'),
        json_extract(value_json,'$.request_count'),json_extract(value_json,'$.attempted'),
        CASE WHEN length(CAST(value_json AS BLOB))<=16384 THEN value_json ELSE NULL END
        FROM platform_setting WHERE key IN ('core-observation-sampling-calendar-v1',
            'core-observation-calendar-authorization-v1','core-observation-calendar-attempt-v1',
            'intraday-monitor-calendar-v1','intraday-automation-calendar-v1','automatic-review-calendar-v1')
        AND json_valid(value_json) AND json_extract(value_json,'$.date')=? ORDER BY key''',(selected,))]
    liveness=None
    enabled=connection.execute('''SELECT json_extract(value_json,'$.enabled') FROM platform_setting
        WHERE key='core-observation-sampling-v1' AND json_valid(value_json)''').fetchone()
    if selected==current and enabled and enabled[0]==1:
        stamp=now_ms()
        from app.services.core_observation_intraday import windows_at
        observed=datetime.fromtimestamp(stamp/1000,CHINA)
        windows=windows_at(connection,selected,observed) if observed.weekday()<5 else []
        clock_key=windows[-1][0] if windows else None
        alive=connection.execute('''SELECT CASE WHEN json_type(value_json,'$.at_ms') IN ('integer','real')
            AND json_extract(value_json,'$.at_ms') BETWEEN ? AND ? THEN 1 ELSE 0 END
            FROM platform_setting WHERE key='worker_heartbeat' AND json_valid(value_json)''',(stamp-90000,stamp)).fetchone()
        head=connection.execute('''SELECT s.snapshot_id,s.data_end FROM published_head h
            JOIN dataset_snapshot s USING(snapshot_id) WHERE h.module='daily_raw' ORDER BY h.changed_at_ms DESC LIMIT 1''').fetchone()
        profile=connection.execute("SELECT enabled,credential_ref FROM provider_connection WHERE connection_id='fuyao'").fetchone()
        credential=connection.execute("SELECT updated_at_ms,value_json FROM platform_setting WHERE key='source-credential-revision:fuyao' AND length(value_json)<=4096").fetchone()
        liveness=[clock_key,bool(alive and alive[0]),list(head) if head else None,list(profile) if profile else None,list(credential) if credential else None]
    session_closed=None
    if session_current is not None and daily_current is None:
        end=connection.execute('''SELECT max(s.data_end) FROM published_head h JOIN dataset_snapshot s USING(snapshot_id)
            WHERE h.module=?''',('daily_raw',)).fetchone()[0]
        session_closed=bool(end and end>=selected)
    from app.services.core_observation_auction import revision_token
    from app.services.core_observation_topics import classification_source_sql
    from app.services.intraday_monitor import _head
    classification_head = _head(connection)
    overview_sources = connection.execute('''SELECT max(trade_date),count(*),max(snapshot_id),max(published_at_ms) FROM core_observation_snapshot
        WHERE trade_date=(SELECT max(trade_date) FROM core_observation_snapshot WHERE trade_date<? AND version=?)
        AND version=?''',(selected,VERSION,VERSION)).fetchone()
    auction_terminal = connection.execute('SELECT snapshot_id,content_sha256 FROM market_auction_snapshot WHERE trade_date=?',
                                          (selected,)).fetchone()
    official_close = connection.execute('''SELECT snapshot_id,published_at_ms FROM dataset_snapshot
        WHERE module='daily_raw' AND state='published' AND data_end=? AND price_basis='none'
        ORDER BY published_at_ms DESC LIMIT 1''',(selected,)).fetchone()
    return digest({'version':VERSION,'date':selected,'today':current,'daily':daily,'sessions':sessions,
        'auction':revision_token(connection,selected),
        'overview_sources':list(overview_sources),'auction_terminal':list(auction_terminal) if auction_terminal else None,
        'overview_close':list(official_close) if official_close else None,
        'classification':classification_source_sql(connection,classification_head['business_date']) if classification_head else None,
        'basis':basis,'discovery':discovery,'today_pool':_revision_pool(connection,current),
        'selected_pool':_revision_pool(connection,selected) if selected!=current else None,
        'settings':settings,'calendar':calendar,'batches':batches,'last_batch':list(last) if last else None,
        'samples':samples,'alerts':connection.execute('''SELECT coalesce(max(sequence),0)
            FROM core_observation_alert_event WHERE trade_date=? AND type='core_5m_trigger' ''',(selected,)).fetchone()[0],
        'session_closed':session_closed,'sampling_liveness':liveness})


def read_revision(day=None):
    current=today();selected=valid_day(day) if day is not None else current
    with connect() as connection:
        connection.execute('BEGIN')
        revision=_revision(connection,selected,current)
    return {'date':selected,'today':current,'revision':revision}


def _snapshot_metadata(row, kind):
    if row is None:
        return None
    fields = ('snapshot_id', 'version', 'market_snapshot_id', 'primary_snapshot_id', 'pool_sha256', 'input_sha256', 'published_at_ms')
    value = {key: row[key] for key in fields}
    value['kind'] = kind
    if kind == 'session_plan':
        value.update(session_date=row['session_date'], basis_date=row['basis_date'], created_at_ms=row['created_at_ms'])
    return value


def _background_source_sql(connection, head):
    """Small SQLite source closure, shared with the worker background guard."""
    from app.services.core_observation_discovery import _override_sha
    row = connection.execute('SELECT manifest_sha256 FROM dataset_snapshot WHERE snapshot_id=?',
        (head['primary_snapshot_id'],)).fetchone()
    receipt = connection.execute('SELECT value_json,updated_at_ms FROM platform_setting WHERE key=?',
        ('sync-supplement-completion:' + head['market_snapshot_id'] + ':' + head['business_date'],)).fetchone()
    return digest({'primary_manifest_sha256': row[0] if row else None,
        'supplement_publication': list(receipt) if receipt else None,
        'topic_overrides_sha256': _override_sha(connection, head['business_date'])})


def _prepared_source_current(source):
    """Check derived-code provenance without opening a market file."""
    from pathlib import Path
    from app.core import hash_file
    from app.services.core_observation_policy import VERSION as policy_version
    root = Path(__file__).parent
    return (source.get('attention_policy_version') == policy_version
        and source.get('attention_policy_sha256') == hash_file(root / 'core_observation_policy.py')
        and source.get('engine_source_sha256') == hash_file(root / 'core_observation_engine.py'))


def _validate_classifications(connection, value, basis):
    from pathlib import Path
    from app.core import hash_file
    from app.services.core_observation_topics import validated, classification_source_sql, VERSION as topics_version
    source = (value.get('source') or {}).get('classification') or {}
    current = (source.get('version') == topics_version
        and source.get('algorithm_sha256') == hash_file(Path(__file__).with_name('core_observation_topics.py'))
        and source.get('catalog_sha256') == classification_source_sql(connection, basis))
    for item in value.get('candidates') or []:
        item['classification'] = validated(item.get('classification') if current else None, basis)
    return value


def previous_attention(connection, day, pool):
    """Read prior system decisions only, never carry old quotes into today.

    One newest daily/session row plus the bounded background are sufficient
    for this advisory continuity. Their original dates and revision identities
    must still match; a later background cannot fill an earlier observation.
    Head/business-source changes are allowed because this is explicitly an old
    assessment, not validation of today's facts.
    """
    from app.services.core_observation_policy import VERSION as policy_version
    import hashlib
    known = {p['instrument_id']: p for p in pool if p.get('management')=='manual'}
    if not known:
        return {}
    rows = connection.execute('''SELECT projection_json,file_json,observed_date,published_at_ms FROM (
        SELECT snapshot_id,projection_json,file_json,trade_date AS observed_date,published_at_ms
            FROM core_observation_snapshot WHERE trade_date<=? AND version=?
                AND length(CAST(projection_json AS BLOB))<=?
        UNION ALL
        SELECT snapshot_id,projection_json,file_json,session_date AS observed_date,published_at_ms
            FROM core_observation_session_plan WHERE session_date<=? AND version=?
                AND length(CAST(projection_json AS BLOB))<=?)
        ORDER BY observed_date DESC,published_at_ms DESC,snapshot_id DESC LIMIT 1''',
        (day,VERSION,MAX_PROJECTION_BYTES,day,VERSION,MAX_PROJECTION_BYTES)).fetchall()
    sources = []
    for row in rows:
        try:
            encoded, file = row['projection_json'], json.loads(row['file_json'])
            if (len(encoded.encode()) == file.get('bytes')
                    and hashlib.sha256(encoded.encode()).hexdigest() == file.get('sha256')):
                sources.append((json.loads(encoded),row['published_at_ms']))
        except (TypeError,ValueError,KeyError):
            continue
    background = connection.execute('''SELECT value_json,updated_at_ms FROM platform_setting
        WHERE key=? AND length(CAST(value_json AS BLOB))<=?''',(BACKGROUND_KEY,MAX_BACKGROUND_BYTES)).fetchone()
    if background:
        try:
            value=json.loads(background[0])
            if value.get('content_sha256')==digest({k:v for k,v in value.items() if k!='content_sha256'}):
                sources.append((value,background[1]))
        except (TypeError,ValueError,KeyError):
            pass
    result = {}
    for value, stamp in sorted(sources,key=lambda pair:(pair[0].get('date',''),pair[1])):
        try:
            source=value.get('source') or {}; observed=valid_day(value.get('date')); basis=valid_day(value.get('basis_date'))
            head=source.get('head') or {}; candidates=value.get('candidates')
            if (value.get('version') not in (VERSION,BACKGROUND_VERSION) or observed>day or basis>observed
                    or source.get('rules_version')!=VERSION or not _prepared_source_current(source)
                    or head.get('business_date')!=basis or head.get('market_snapshot_id')!=value.get('market_snapshot_id')
                    or any(not isinstance(head.get(k),str) or not head[k]
                           for k in ('primary_snapshot_id','market_snapshot_id'))
                    or not isinstance(candidates,list) or len(candidates)>MAX_CANDIDATES):
                continue
            for prepared in candidates:
                item=known.get(prepared.get('instrument_id')); assessment=prepared.get('attention_assessment') or {}
                if (not item or prepared.get('candidate_id')!=item['candidate_id'] or prepared.get('revision')!=item['revision']
                        or any(prepared.get(k) is not None and valid_day(prepared[k])>day
                               for k in ('knowledge_date','effective_date','observed_date'))
                        or assessment.get('version')!=policy_version or valid_day(assessment.get('basis_date'))>observed
                        or assessment.get('state') not in ('focus','candidate','risk','insufficient')
                        or prepared.get('system_observation_priority') not in ('focus','retained')):
                    continue
                result[item['instrument_id']]={'attention_assessment':deepcopy(assessment),
                    'system_observation_priority':prepared['system_observation_priority']}
        except (TypeError,ValueError,KeyError,AttributeError,HTTPException):
            continue
    return result


def attention_candidates(connection, day, *, pool=None):
    """SQLite-only evidence ordering, independent of the five quote slots.

    Do not call read_view/read_status here: both rely on this selector. Manual
    research labels alone never become a system focus assessment.
    """
    from app.services.intraday_monitor import _head
    from app.services.core_observation_policy import VERSION as policy_version, attention_order
    pool = list(pool.values()) if isinstance(pool, dict) else pool if pool is not None else pool_at(connection, day)
    head = _head(connection)
    projection = _read_research_background(connection, day, today(), pool, head)
    if projection is None and head and head['business_date'] <= day:
        table, column = ('core_observation_snapshot', 'trade_date') if head['business_date'] == day else ('core_observation_session_plan', 'session_date')
        row = connection.execute(f'''SELECT projection_json,file_json FROM {table} WHERE {column}=? AND version=?
            AND pool_sha256=? AND market_snapshot_id=? AND primary_snapshot_id=?
            ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',
            (day, VERSION, pool_fingerprint(pool), head['market_snapshot_id'], head['primary_snapshot_id'])).fetchone()
        if row and len(row[0].encode()) <= MAX_PROJECTION_BYTES:
            try:
                import hashlib
                candidate = json.loads(row[0]); file = json.loads(row[1]); source = candidate.get('source') or {}
                if (hashlib.sha256(row[0].encode()).hexdigest() == file.get('sha256')
                        and _prepared_source_current(source) and source.get('head') == head):
                    projection = candidate
            except (TypeError, ValueError, KeyError):
                pass
    by_symbol = {p['instrument_id']: p for p in (projection or {}).get('candidates', [])}
    prior = previous_attention(connection,day,pool)
    result = []
    for original in pool:
        item = deepcopy(original); prepared = by_symbol.get(item['instrument_id']) or {}
        assessment = prepared.get('attention_assessment') or {}
        if (prepared.get('revision') == item['revision'] and assessment.get('version') == policy_version
                and assessment.get('basis_date') == (head or {}).get('business_date')):
            item.update({key: deepcopy(prepared[key]) for key in
                ('attention_assessment','system_observation_priority','attention_order') if key in prepared})
        else:
            meta = item.get('automation') or {}; assessed = meta.get('assessment') or {}
            valid = (item.get('management') == 'automatic' and assessed.get('version') == policy_version
                and assessed.get('basis_date') == (head or {}).get('business_date'))
            item['attention_assessment'] = deepcopy(assessed) if valid else {
                'state':'insufficient','label':'待系统评估','reasons':['候选已保存，等待worker核验行情和结构。']}
            item['system_observation_priority'] = item.get('observation_priority','retained') if valid else 'retained'
            item['attention_order'] = list(attention_order({**item,'observation_priority':item['system_observation_priority']}))
            if item.get('management')=='manual' and item['instrument_id'] in prior:
                from app.services.core_observation_policy import assess
                item.update(deepcopy(prior[item['instrument_id']]))
                priority,assessment,_=assess(item,None,(head or {}).get('business_date') or day)
                item.update(system_observation_priority=priority,attention_assessment=assessment)
                item['attention_order']=list(attention_order({**item,'observation_priority':priority}))
        if item.get('lifecycle') == 'archived':
            item['system_observation_priority'] = 'retained'
        result.append(item)
    return sorted(result, key=lambda item: tuple(item.get('attention_order') or (5,item['instrument_id'])))


def _read_research_background(connection, selected, current, pool, head):
    if selected != current or not head or not head['business_date'] < selected:
        return None
    row = connection.execute('''SELECT value_json FROM platform_setting WHERE key=?
        AND length(CAST(value_json AS BLOB))<=?''', (BACKGROUND_KEY, MAX_BACKGROUND_BYTES)).fetchone()
    if row is None:
        return None
    try:
        value = json.loads(row[0])
        source = value.get('source') or {}
        items = value.get('candidates')
        if (value.get('version') != BACKGROUND_VERSION or value.get('date') != selected
                or value.get('basis_date') != head['business_date'] or source.get('head') != head
                or source.get('pool_sha256') != pool_fingerprint(pool)
                or source.get('business_source_sha256') != _background_source_sql(connection, head)
                or value.get('content_sha256') != digest({k: v for k, v in value.items() if k != 'content_sha256'})
                or not _prepared_source_current(source)
                or not isinstance(items, list) or len(items) > MAX_CANDIDATES):
            return None
        known = {p['instrument_id']: p['revision'] for p in pool}
        if len({item.get('instrument_id') for item in items}) != len(items):
            return None
        for item in items:
            quote = item.get('quote')
            if (known.get(item.get('instrument_id')) != item.get('revision') or item.get('background_only') is not True
                    or (item.get('analysis') or {}).get('stage', {}).get('code') != 'unknown'
                    or quote and quote.get('date') != value['basis_date']):
                return None
        return _validate_classifications(connection, value, value['basis_date'])
    except (TypeError, ValueError, KeyError, AttributeError):
        return None


def _observation_summary(pool, selected):
    """Known identities only: a missing daily/session projection has no quote."""
    result = []
    for item in pool:
        meta = item.get('automation') or {}
        basis = meta.get('basis_date')
        reason = ('所选日没有已发布事实投影；仅保留系统在' + str(basis) + '来源上的观察身份，当前阶段待核验。'
                  if basis else '候选已保存，等待worker评估；行情、行业概念、阶段与预案准备后自动显示。')
        result.append({**item, 'quote': None, 'facts': {'basis_date': None}, 'basis_date': None,
            'observation_priority': item.get('observation_priority', 'retained'),
            'analysis': {'stage': {'code': 'unknown', 'label': '待核验', 'state': 'pending',
                'basis_date': None, 'source_basis_date': basis, 'source_stage': meta.get('stage'),
                'reasons': [reason], 'evidence': deepcopy(meta.get('evidence') or [])},
                'selection': {'thesis': item['reason'], 'why_now': [reason], 'role_evidence': [],
                              'not_established': ['当前行情与阶段待核验，来源身份不代表当日强弱。']},
                'participation': {'state': 'none', 'label': '当前证据待核验', 'reasons': [reason]},
                'support': [], 'counter': [reason], 'falsification': [], 'retention': {'why': reason},
                'process': {'state': 'not_verified', 'label': '当前过程待核验', 'evidence': []}},
            'plan': None, 'history': [], 'participation_eligible': False,
            'summary_only': True, 'current_date': selected, 'reason': reason})
    return result


def read_view(day=None):
    current = today()
    selected = valid_day(day) if day is not None else current
    from app.services.intraday_monitor import _head
    from app.services import core_observation_intraday as intraday
    from app.services.core_observation_overview import build as build_overview
    from app.services import core_observation_sampling as sampling_service
    from app.services.core_observation_alerts import _source_db_ready
    observed = datetime.fromtimestamp(now_ms()/1000, CHINA)
    with connect() as connection:
        connection.execute('BEGIN')
        date_sql = 'SELECT trade_date AS day FROM core_observation_snapshot UNION SELECT session_date AS day FROM core_observation_session_plan'
        dates = [r[0] for r in connection.execute('SELECT day FROM ('+date_sql+') ORDER BY day DESC LIMIT 250')]
        date_count = connection.execute('SELECT count(*) FROM ('+date_sql+')').fetchone()[0]
        row = connection.execute('SELECT * FROM core_observation_snapshot WHERE trade_date=? AND version=? ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1', (selected, VERSION)).fetchone()
        session = connection.execute('SELECT * FROM core_observation_session_plan WHERE session_date=? AND version=? ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1', (selected, VERSION)).fetchone()
        head = _head(connection)
        session_closed = bool(head and head['business_date'] >= selected)
        basis = None
        if row is None:
            if session:
                basis = connection.execute('SELECT * FROM core_observation_snapshot WHERE trade_date=? AND version=? ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1', (session['basis_date'], VERSION)).fetchone()
            else:
                basis = connection.execute('SELECT * FROM core_observation_snapshot WHERE trade_date<? AND version=? ORDER BY trade_date DESC,published_at_ms DESC,snapshot_id DESC LIMIT 1', (selected, VERSION)).fetchone()
        pool = pool_at(connection, selected)
        today_pool = pool if selected == current else pool_at(connection, current)
        background = _read_research_background(connection, selected, current, pool, head)
        from app.services.core_observation_discovery import read_projection
        discovery = read_projection(connection, selected)
        runtime_row=connection.execute("SELECT value_json FROM platform_setting WHERE key='core-observation-runtime-v1'").fetchone()
        preparation=json.loads(runtime_row[0]) if runtime_row else None
        revision=_revision(connection,selected,current)
        attention=attention_candidates(connection,selected,pool=pool)
        active = unavailable = None
        members = []
        after_sampling = selected == current and observed.strftime('%H:%M') >= '15:05'
        replay = (intraday.replay_context(connection, selected, observed, session, VERSION)
                  if session_closed or selected < current or after_sampling else None)
        intraday_session = session
        if replay is not None:
            intraday_session, members = replay
        elif selected == current and not session_closed:
            config = sampling_service._config(connection)
            selection = sampling_service._selection_projection(connection, config, selected)
            members = selection['selection_members']
            if not config['enabled'] or not members:
                members = [p for p in attention if p['scope'] == 'mainboard_core'
                           and p.get('system_observation_priority') == 'focus'][:sampling_service.MAX_STOCKS]
            calendar = sampling_service._calendar(connection, selected)
            if not config['enabled']:
                unavailable = '盘中采样未开启'
            elif not calendar:
                unavailable = ('今日休市' if sampling_service._calendar(connection, selected, include_closed=True)
                               else '当日交易日历待核验')
            elif not _source_db_ready(connection):
                unavailable = '采样来源待就绪'
            elif session and (not head or (head['market_snapshot_id'], head['primary_snapshot_id']) !=
                              (session['market_snapshot_id'], session['primary_snapshot_id'])):
                unavailable = '冻结计划的行情依据已变化'
            else:
                frozen_members = [{k: v for k, v in member.items() if k != 'name'} for member in selection['selection_members']]
                active = (config, sampling_service._source_signature(connection), calendar['source_sha256'], frozen_members)
        intraday_5m = intraday.project(connection, selected, observed, intraday_session, members,
                                       active=active, unavailable=unavailable, replay=replay is not None, read_evidence=True)
        overview = build_overview(connection, selected, current, observed, intraday_5m)
    from app.services.core_observation_sampling import read_status
    from app.services.core_observation_auction import read_view as read_auction
    auction=read_auction(selected)
    sampling = read_status(selected)
    sampling = {**sampling, 'minute_signals_verified': False,
                'state': sampling.get('state') or (sampling.get('last_batch') or {}).get('status') or
                         ('waiting_sample' if sampling.get('settings', {}).get('enabled') else 'not_enabled')}
    basis_snapshot = ({**json.loads(basis['projection_json']), 'snapshot': _snapshot_metadata(basis, 'daily_close')}
                      if basis is not None else None)
    common = {'date': selected, 'today':current, 'revision':revision, 'available_dates': dates, 'available_date_count': date_count,
              'available_dates_complete': date_count <= len(dates), 'today_pool': today_pool,
              'today_pool_date': current, 'research_pool': pool, 'sampling': sampling, 'auction':auction,
              'intraday_5m': intraday_5m, 'overview': overview,
              'attention_selection':{'homepage_limit':5,'minute_limit':5,
                'focus_count':sum(p.get('system_observation_priority')=='focus' for p in attention),
                'candidate_count':sum(p.get('attention_assessment',{}).get('state')=='candidate' for p in attention),
                'pending_count':sum(p.get('attention_assessment',{}).get('state')=='insufficient' for p in attention),
                'risk_count':sum(p.get('attention_assessment',{}).get('state')=='risk' for p in attention)},
              'basis_snapshot': basis_snapshot,
              'session_plan': _snapshot_metadata(session, 'session_plan') if session is not None else None, 'discovery': discovery,
              'preparation':preparation, 'research_background':background,
              'observation_summary':_observation_summary(attention,selected)}
    kind = 'daily_close' if row is not None else 'session_plan'
    chosen = row if row is not None else (session if not session_closed else None)
    from app.services.core_observation_engine import build_observation_briefing, append_primary_judgment_compat
    if chosen is None:
        value = {**common, 'version': VERSION, 'snapshot': None, 'kind': 'no_snapshot',
                'candidates': [], 'mainboard_core': [], 'growth_arbitrage': [],
                'close_result': None, 'directions': [],
                'market': {'state': 'unknown', 'reason': '所选日没有本规则冻结行情事实'}, 'next_session_plan': None,
                'reason': ('同日正式收盘已发布，核心收盘投影待worker准备；旧盘前计划仅保留档案。' if session and session_closed else
                           '所选日尚无本规则的worker冻结快照；可见今日研究池，昨日依据与今日条件计划分开，不补造今日收盘。')}
        value['briefing'] = build_observation_briefing(value, sampling=sampling, retained_evidence=True)
        if background:
            by_symbol = {item['instrument_id']: item for item in background['candidates']}
            value['observation_summary'] = [deepcopy(by_symbol.get(item['instrument_id'], item))
                for item in value['observation_summary']]
            from app.services.core_observation_engine import build_research_background_briefing
            value['briefing'] = build_research_background_briefing(background, sampling=sampling, retained_evidence=True)
        system_items = {item['instrument_id']: item for item in [
            *value['briefing']['sections']['after_close']['items'], *value['briefing']['retained_risks']]}
        for item in value['observation_summary']:
            system = system_items.get(item['instrument_id'])
            if system is not None:
                analysis = item.get('basis_analysis') if item.get('background_only') else item.get('analysis')
                analysis.setdefault('selection', {})['thesis'] = system['why_watch']
                analysis['selection']['why_now'] = [system['assessment'], *system['watch_next'][:2]]
        return value
    with connect() as connection:
        value = _validate_classifications(connection, json.loads(chosen['projection_json']),
            chosen['trade_date'] if kind == 'daily_close' else chosen['basis_date'])
    result = {**value, **common, 'kind': kind, 'sampling_snapshot': value.get('sampling'), 'discovery_snapshot': value.get('discovery'),
              'snapshot': _snapshot_metadata(chosen, kind)}
    # The frozen three-period summary remains in the immutable projection.
    # Current sampling only updates a separately derived intraday section.
    local_briefing = build_observation_briefing(result, sampling=sampling, retained_evidence=True)
    if value.get('briefing'):
        compatible = append_primary_judgment_compat(value['briefing'], local_briefing)
        result['briefing'] = {**compatible, 'gaps': local_briefing['gaps'], 'sections': {
            **compatible['sections'], 'intraday': local_briefing['sections']['intraday']}}
    else:
        result['briefing'] = local_briefing
    return result
