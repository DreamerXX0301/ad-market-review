"""Sole-worker local preparation and atomic immutable snapshot publication.

Call only from the existing worker. HTTP imports core_observation, never this
module, MarketData, provider clients or an analytical database. Every source read
and all reasoning run outside SQLite transactions. The final transaction checks
both the frozen research revisions and the exact published source generation.
"""
from __future__ import annotations

from collections import Counter
from datetime import date, datetime
import json
import math
import os
import re
from pathlib import Path
from types import SimpleNamespace

from app.core import connect, digest, dumps, hash_file, new_id, now_ms, published_dir
from app.services import core_observation as domain
from app.services.increment_access import require_business_unlocked

MAX_FILE_BYTES = 8 * 1024 * 1024
BOARD_SOURCE_TEXT_VERSION = 'core-source-board-text-v1'
NEXT_SESSION_CALENDAR_VERSION = 'core-next-session-calendar-v1'
EVALUATION_VERSION = 'core-candidate-evaluation-v3'
OVERVIEW_SETUP_VERSION = 'core-observation-setup-v1'
PROTECTED_HISTORY_LIMIT = domain.MAX_CANDIDATES


def _head(connection):
    from app.services.intraday_monitor import _head as existing_head
    return existing_head(connection)


def _source_sql(connection, head):
    from app.services.intraday_monitor_metadata import _sql_inputs
    return _sql_inputs(connection, head)


def _plan_calendar_receipt(value, day):
    """Narrow verified same-day evidence; it may name a future date, not prices."""
    if not isinstance(value, dict):
        return None
    days = value.get('days')
    if (value.get('date') != day or value.get('state') != 'ready' or value.get('source_id') != 'fuyao'
            or not isinstance(value.get('source_sha256'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', value['source_sha256'])
            or not isinstance(days, list) or not 0 < len(days) <= 4096
            or not all(_canonical_day(d) for d in days) or days != sorted(set(days))
            or day not in days or not any(d > day for d in days)):
        return None
    return {key: value[key] for key in ('date', 'state', 'source_id', 'source_sha256', 'days')}


def _next_session_calendar_proof(connection, head):
    day = head['business_date']
    if day == domain.today():
        from app.services.core_observation_sampling import _calendar
        receipt = _plan_calendar_receipt(_calendar(connection, day), day)
        return {'kind': 'same_day_receipt', 'receipt': receipt} if receipt else None
    if day > domain.today():
        return None
    # A later run can reuse only calendar evidence frozen on the close's own
    # day. Today's live calendar cannot add knowledge to an old projection.
    row = connection.execute('''SELECT snapshot_id,file_json,projection_json
        FROM core_observation_snapshot WHERE trade_date=? AND version=?
        AND market_snapshot_id=? AND primary_snapshot_id=?
        AND json_extract(projection_json,'$.source.next_session_calendar_version')=?
        AND json_type(projection_json,'$.source.next_session_calendar_receipt')='object'
        ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',
        (day, domain.VERSION, head['market_snapshot_id'], head['primary_snapshot_id'], NEXT_SESSION_CALENDAR_VERSION)).fetchone()
    if row is None:
        return None
    receipt = _plan_calendar_receipt(json.loads(row['projection_json']).get('source', {}).get('next_session_calendar_receipt'), day)
    return {'kind': 'frozen_projection', 'receipt': receipt, 'snapshot_id': row['snapshot_id'],
            'file_json': row['file_json']} if receipt else None


def _freeze(head):
    day = head.get('business_date') if isinstance(head, dict) else None
    domain.valid_day(day)
    if any(not isinstance(head.get(k), str) or not head[k] for k in ('primary_snapshot_id', 'market_snapshot_id')):
        raise ValueError('核心观察需要明确已发布行情身份')
    with connect() as connection:
        connection.execute('BEGIN')
        if _head(connection) != head:
            raise ValueError('核心观察来源已变化')
        pool = domain.pool_at(connection, day)
        prior = domain.previous_attention(connection,day,pool)
        for item in pool:
            if item.get('management')=='manual' and item['instrument_id'] in prior:
                item.update(prior[item['instrument_id']])
        sql_sha = _source_sql(connection, head)
        calendar_proof = _next_session_calendar_proof(connection, head)
    if (calendar_proof and calendar_proof['kind'] == 'frozen_projection'
            and not _verified_projection_file(json.loads(calendar_proof['file_json']))):
        raise ValueError('原收盘预案的冻结日历来源未通过不可变文件核验')
    return {'date': day, 'head': dict(head), 'pool': pool,
            'pool_sha256': domain.pool_fingerprint(pool), 'sql_inputs_sha256': sql_sha,
            'next_session_calendar_proof': calendar_proof}


def _file(payload):
    encoded = dumps(payload).encode()
    if len(encoded) > MAX_FILE_BYTES:
        raise ValueError('核心观察不可变快照超过8MiB，未截断结果')
    from hashlib import sha256
    content_sha = sha256(encoded).hexdigest()
    root = published_dir()
    relative = Path('core-observation') / payload['date'] / (content_sha + '.json')
    target = root / relative
    if root.is_symlink() or any(p.is_symlink() for p in (target, *target.parents) if p == root or root in p.parents):
        raise ValueError('核心观察不接受软链接保存路径')
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        if target.read_bytes() != encoded:
            raise ValueError('核心观察内容寻址文件冲突')
    else:
        pending = target.with_suffix('.pending')
        if pending.exists() and (pending.is_symlink() or pending.read_bytes() != encoded):
            raise ValueError('核心观察准备文件冲突')
        if not pending.exists():
            with pending.open('xb') as writer:
                writer.write(encoded)
                writer.flush()
                os.fsync(writer.fileno())
        pending.replace(target)
        target.chmod(0o600)
        descriptor = os.open(target.parent, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    return {'root': 'published', 'path': relative.as_posix(), 'sha256': content_sha, 'bytes': len(encoded)}


def _assert_bounded(value, day, path=()):
    # Plan target dates may be later, but factual source/reference dates cannot.
    if isinstance(value, dict):
        for key, item in value.items():
            if key in ('date', 'source_date', 'sourceDate', 'reference_date', 'referenceDate', 'basis_date') and isinstance(item, str):
                try:
                    parsed = date.fromisoformat(item).isoformat()
                except ValueError as exc:
                    raise ValueError('核心观察证据日期无效') from exc
                future_calendar_target = key == 'date' and path and path[-1] == 'next_session'
                if item != parsed or (item > day and not future_calendar_target):
                    raise ValueError('核心观察引用了观察日后的事实')
            _assert_bounded(item, day, (*path, key))
    elif isinstance(value, list):
        for item in value:
            _assert_bounded(item, day, path)
    elif type(value) is float and not math.isfinite(value):
        raise ValueError('核心观察不接受非有限数值')


def _verified_projection_file(file):
    from hashlib import sha256
    relative = file.get('path')
    if (file.get('root') != 'published' or not isinstance(relative, str)
            or not re.fullmatch(r'core-observation/\d{4}-\d{2}-\d{2}/[a-f0-9]{64}\.json', relative)):
        return False
    target = published_dir() / relative
    if published_dir().is_symlink() or target.is_symlink() or any(p.is_symlink() for p in target.parents if published_dir() in p.parents):
        return False
    return (target.is_file() and target.stat().st_size == file.get('bytes')
            and sha256(target.read_bytes()).hexdigest() == file.get('sha256'))


def _discard_unreferenced(file):
    """Remove only this failed publication's verified, unreferenced output."""
    with connect() as connection:
        referenced = connection.execute("SELECT 1 FROM core_observation_snapshot WHERE json_extract(file_json,'$.sha256')=? UNION ALL SELECT 1 FROM core_observation_session_plan WHERE json_extract(file_json,'$.sha256')=? UNION ALL SELECT 1 FROM core_observation_discovery WHERE json_extract(file_json,'$.sha256')=? LIMIT 1", (file['sha256'], file['sha256'], file['sha256'])).fetchone()
    if referenced:
        return
    path = published_dir() / file['path']
    from hashlib import sha256
    if path.is_file() and not path.is_symlink() and path.stat().st_size == file['bytes'] and sha256(path.read_bytes()).hexdigest() == file['sha256']:
        path.unlink()
        try:
            path.parent.rmdir()
        except OSError:
            pass


def publish_observation_snapshot(payload, frozen, *, guard):
    """Publish an already prepared deterministic payload; retries are idempotent."""
    guard()
    day, head = frozen['date'], frozen['head']
    session = frozen.get('kind') == 'session_plan'
    if (not isinstance(payload, dict) or payload.get('version') != domain.VERSION or payload.get('date') != day
            or payload.get('market_snapshot_id') != head['market_snapshot_id']):
        raise ValueError('核心观察准备结果与冻结身份不符')
    candidates = payload.get('candidates')
    if not isinstance(candidates, list) or len(candidates) > domain.MAX_CANDIDATES:
        raise ValueError('核心观察候选数量无效')
    frozen_ids = {p['instrument_id'] for p in frozen['pool']}
    scopes = {p['instrument_id']: p['scope'] for p in frozen['pool']}
    actual_ids = [p.get('instrument_id') for p in candidates]
    if len(set(actual_ids)) != len(actual_ids) or set(actual_ids) != frozen_ids:
        raise ValueError('核心观察候选与冻结持续池不一致')
    if any(c.get('scope') != scopes[c['instrument_id']] for c in candidates):
        raise ValueError('核心观察不可把创业套利混入主板核心')
    payload = {**payload,
               'mainboard_core': [c['instrument_id'] for c in candidates if c['scope'] == 'mainboard_core'],
               'growth_arbitrage': [c['instrument_id'] for c in candidates if c['scope'] == 'growth_arbitrage']}
    _assert_bounded(payload, day)
    projection = dumps(payload)
    if len(projection.encode()) > domain.MAX_PROJECTION_BYTES:
        raise ValueError('核心观察SQLite投影超过4MiB，未写入截断结果')
    source_fingerprint = payload.get('source_fingerprint')
    if not isinstance(source_fingerprint, str) or len(source_fingerprint) != 64:
        raise ValueError('核心观察缺少冻结来源指纹')
    file = _file(payload)  # fsync precedes the durable pointer; never in SQL txn.
    input_sha = digest({'version': domain.VERSION, 'head': head, 'pool': frozen['pool_sha256'],
                        'sql': frozen['sql_inputs_sha256'], 'payload': file['sha256']})
    snapshot_id = 'core-observation-' + input_sha[:32]
    try:
        guard()
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            require_business_unlocked(connection)
            atomic_guard=getattr(guard,'check_connection',None)
            if callable(atomic_guard):
                atomic_guard(connection)
            if (_head(connection) != head or _source_sql(connection, head) != frozen['sql_inputs_sha256']
                    or domain.pool_fingerprint(domain.pool_at(connection, day)) != frozen['pool_sha256']):
                raise ValueError('核心观察准备期间来源或研究池已变化，未发布混合版本')
            if ('next_session_calendar_proof' in frozen
                    and _next_session_calendar_proof(connection, head) != frozen['next_session_calendar_proof']):
                raise ValueError('核心观察准备期间下一交易日日历依据已变化')
            classification_guard = frozen.get('classification_source_guard')
            if classification_guard:
                from app.services.core_observation_topics import classification_source_sql
                if classification_source_sql(connection, classification_guard['date']) != classification_guard['catalog_sha256']:
                    raise ValueError('核心观察准备期间行业概念来源已变化')
            discovery_guard = frozen.get('discovery_source_guard')
            if discovery_guard:
                from app.services.core_observation_discovery import _override_sha
                if _override_sha(connection, discovery_guard['basis_date']) != discovery_guard['overrides_sha256']:
                    raise ValueError('核心观察准备期间市场背景归类已变化，未发布旧背景')
            stamp = now_ms()
            if (any('overview_setup' in candidate for candidate in candidates)
                    and datetime.fromtimestamp(stamp / 1000, domain.CHINA).date().isoformat() != day):
                raise ValueError('核心观察收盘形态已跨日，未发布为当时留存')
            common = (snapshot_id, day, domain.VERSION, head['market_snapshot_id'], head['primary_snapshot_id'],
                      frozen['pool_sha256'], input_sha, source_fingerprint, dumps(file), projection, stamp)
            if session:
                connection.execute('''INSERT INTO core_observation_session_plan
                    (snapshot_id,session_date,version,market_snapshot_id,primary_snapshot_id,pool_sha256,input_sha256,source_fingerprint,file_json,projection_json,published_at_ms,basis_date,created_at_ms)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(session_date,version,input_sha256) DO NOTHING''',
                    (*common, head['business_date'], stamp))
            else:
                connection.execute('''INSERT INTO core_observation_snapshot
                    (snapshot_id,trade_date,version,market_snapshot_id,primary_snapshot_id,pool_sha256,input_sha256,source_fingerprint,file_json,projection_json,published_at_ms)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(trade_date,version,input_sha256) DO NOTHING''', common)
            connection.execute('''INSERT INTO retention_pin(pin_id,snapshot_id,owner_kind,owner_id,created_at_ms)
                VALUES(?,?,'research',?,?) ON CONFLICT(snapshot_id,owner_kind,owner_id) DO NOTHING''',
                (new_id('pin'), head['primary_snapshot_id'], snapshot_id, now_ms()))
    except BaseException:
        _discard_unreferenced(file)
        raise
    from app.services.core_observation_auction import publish_plans
    plans = publish_plans(payload, source={'snapshot_id': snapshot_id, 'content_sha256': file['sha256']}, guard=guard)
    return {'snapshot_id': snapshot_id, 'date': day, 'file': file, 'input_sha256': input_sha, 'auction_plans': plans}


def _canonical_day(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except (TypeError, ValueError):
        return False


def _valid_quote(row):
    return (isinstance(row, dict) and row.get('price_basis', 'none') == 'none' and all(type(row.get(k)) in (int, float) and math.isfinite(row[k]) and row[k] > 0
            for k in ('open', 'high', 'low', 'close', 'volume')) and
            row['low'] <= min(row['open'], row['close']) <= max(row['open'], row['close']) <= row['high'])


def _source_board_text(proof, symbol, day, quote, close):
    """Reuse only retained dated pool records; never derive counts or read sources."""
    from app.services.stock_board_presentation import board_text_for, source_board_events
    from app.services.chart_limits import _pattern_dates_match, _quarantined

    confirmed = bool(proof is not None and isinstance(close, dict) and close.get('date') == day
                     and close.get('board_type') == 'sealed' and _valid_quote(quote)
                     and quote.get('date') == day and close.get('price') == quote['close'])
    if not confirmed:
        result = board_text_for([], symbol, day, quote, False)
        if proof is None:
            result['reason'] = '同源日期参照缺失；几天几板未知，不以连板高度推算'
        return {**result, 'source_path': None}

    class DatedPools:
        def _records(self, selected, kind):
            # Keep each original event intact and reject a mismatched or
            # quarantined parent pool even when another source sealed the stock.
            for record, by_code, source, path, *flags in proof._records(selected, kind):
                if (isinstance(record, dict) and record.get('date', record.get('trade_date')) == day
                        and _pattern_dates_match(record, day)
                        and record.get('pool_kind') in (None, 'limitup')
                        and isinstance(record.get('items'), list) and not _quarantined(record, symbol)):
                    yield record, by_code, source, path, *flags

    result = board_text_for(source_board_events(DatedPools(), symbol, day), symbol, day, quote, True)
    return {'source_path': None, **result}


def prepare_core_observation(market, head, *, guard, reasoner=None, allow_discovery_scan=True, bounded_session=False, priority_symbols=(), _frozen=None, _session_calendar=None, _projection_only=False):
    """Prepare the explicitly maintained pool using the worker's immutable market.

    reasoner receives (base_snapshot, calendar=known_calendar), returns the full
    projection. It is a pure function and cannot change frozen pool membership.
    No provider request, task creation or monitoring switch is involved here.
    """
    from app.services import intraday_monitor_metadata as metadata
    from app.domain.universe import identity_flags
    frozen = _frozen or _freeze(head)
    guard()
    selected, calendar, inputs, sql_inputs, supplement, fingerprint = metadata._context(
        market, head, guard, with_supplement=True)
    if sql_inputs != frozen['sql_inputs_sha256']:
        raise ValueError('冻结来源与本地行情准备来源不一致')
    from app.services.core_observation_discovery import closing_market_events, prepare_discovery
    discovery_context = prepare_discovery(market, head, guard=guard, context=(selected,calendar,inputs,sql_inputs,supplement,fingerprint), allow_scan=allow_discovery_scan)
    frozen['discovery_source_guard'] = discovery_context.get('source_guard')
    day, observed_day = head['business_date'], frozen['date']
    session = frozen.get('kind') == 'session_plan'
    daily_today = frozen.get('kind', 'daily_close') == 'daily_close' and day == observed_day == domain.today()
    from app.services.intraday_monitor_close import read_monitor_close, close_for_stock
    closing = read_monitor_close(day, (selected['market_snapshot_id'],)) if daily_today else None
    setup_source = {'overview_setup_version': OVERVIEW_SETUP_VERSION} if (
        closing and closing['date'] == day and closing['generation'] == selected['market_snapshot_id']) else {}
    from app.services.core_observation_alert_rules import VERSION as intraday_version
    plan_calendar = (frozen.get('next_session_calendar_proof') or {}).get('receipt')
    engine_file = Path(__file__).with_name('core_observation_engine.py')
    from app.core import hash_file
    engine_sha = hash_file(engine_file) if reasoner is None and engine_file.is_file() else None
    from app.services.core_observation_policy import VERSION as attention_version, assess, attention_order
    attention_sha = hash_file(Path(__file__).with_name('core_observation_policy.py'))
    from app.services.core_observation_topics import prepare_classifications
    classifications = prepare_classifications(market, head, [p['instrument_id'] for p in frozen['pool']], guard=guard)
    classification_source = classifications['source']
    frozen['classification_source_guard'] = {'date': day, 'catalog_sha256': classification_source['catalog_sha256']}
    auction_sha = hash_file(Path(__file__).with_name('core_observation_auction.py'))
    metadata_cache, metadata_sha = {}, None
    if bounded_session:
        with connect() as connection:
            cached_metadata=metadata._read(connection,metadata.METADATA_KEY,head)
        if cached_metadata:
            cached_items=cached_metadata.get('items', {})
            expected=digest({**inputs,'symbols':sorted(cached_items)})
            if cached_metadata.get('input_sha256')==expected:
                metadata_cache=cached_items
                metadata_sha=cached_metadata.get('content_sha256')
    source_fingerprint = digest({**inputs, **setup_source, 'rules_version': domain.VERSION, 'engine_source_sha256': engine_sha, 'board_source_text_version': BOARD_SOURCE_TEXT_VERSION,
                                 'kind': frozen.get('kind', 'daily_close'), 'session_date': observed_day,
                                 'calendar_sha256': frozen.get('calendar_sha256'), 'discovery_source_fingerprint': discovery_context['source_fingerprint'],
                                 'next_session_calendar_version': NEXT_SESSION_CALENDAR_VERSION,
                                 'next_session_calendar_sha256': digest(plan_calendar) if plan_calendar else None,
                                 'preparation_mode':'bounded_session' if bounded_session else 'complete',
                                 'metadata_cache_sha256':metadata_sha, 'evaluation_version':EVALUATION_VERSION,
                                 'attention_policy_version':attention_version,'attention_policy_sha256':attention_sha,
                                 'classification':classification_source,'auction_summary_sha256':auction_sha})
    if session:
        source_fingerprint = digest({'source': source_fingerprint, 'intraday_version': intraday_version})
    if reasoner is None and not _projection_only:
        # Source SHA closure is verified first; no history/metrics work on hits.
        with connect() as connection:
            table, date_column = ('core_observation_session_plan', 'session_date') if session else ('core_observation_snapshot', 'trade_date')
            cached = connection.execute(f'''SELECT snapshot_id,input_sha256,file_json,projection_json FROM {table}
                WHERE {date_column}=? AND version=? AND market_snapshot_id=? AND primary_snapshot_id=?
                  AND pool_sha256=? AND source_fingerprint=?
                ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',
                (observed_day, domain.VERSION, selected['market_snapshot_id'], selected['primary_snapshot_id'],
                 frozen['pool_sha256'], source_fingerprint)).fetchone()
        if cached and _verified_projection_file(json.loads(cached['file_json'])):
            from app.services.core_observation_auction import publish_plans
            plans = publish_plans(json.loads(cached['projection_json']), source={'snapshot_id':cached['snapshot_id'],
                'content_sha256':json.loads(cached['file_json'])['sha256']}, guard=guard)
            return {'snapshot_id': cached['snapshot_id'], 'date': observed_day, 'file': json.loads(cached['file_json']),
                    'input_sha256': cached['input_sha256'], 'state': 'cached', 'auction_plans':plans}
    pool = frozen['pool']
    symbols = [p['instrument_id'] for p in pool]
    previous = calendar[-2] if len(calendar) >= 2 else None
    from app.services.stock_summary import _daily_change, summary_fields
    from app.services.stock_board_presentation import retained_proof
    from app.services.topic_member_metrics import _return
    from app.services.intraday_monitor_levels import annotate_action_coverage
    from app.analytics.adjustments import continuous_prices
    first = calendar[-min(len(calendar), 65 if bounded_session else 261)]
    batch_size = 25 if bounded_session else 5
    ordered = symbols
    if bounded_session:
        if len(symbols) > PROTECTED_HISTORY_LIMIT:
            raise ValueError('保护时段核心候选超出观察池上限')
        priority = {symbol: index for index, symbol in enumerate(priority_symbols[:5])}
        ordered = sorted(symbols, key=lambda symbol: (priority.get(symbol, 5), symbol))
    histories = {}
    for offset in range(0, len(ordered), batch_size):
        guard()
        histories.update(metadata._histories(market, ordered[offset:offset+batch_size], first, day, guard))
    quotes = metadata._quotes(histories, day)
    if bounded_session:
        master = metadata._master(market, day) if symbols else {}
        reader = getattr(market, 'actions_for_instruments', None)
        reference_reader = getattr(market, 'reference', None)
        guard()
        actions = reader(symbols) if symbols and callable(reader) else None
        original_reference = reference_reader() if callable(reference_reader) else {}
        reference = {key: original_reference[key] for key in metadata.REFERENCE_FIELDS if key in original_reference}
        metric_view = metadata._MetricView(market, reference, actions, guard)
        statistics = metadata_cache
        # Reuse the full path's board coverage rules on the in-memory rows.
        retained_prices = SimpleNamespace(closing_prices_for_instruments=lambda batch, **_: {
            symbol: histories.get(symbol, []) for symbol in batch
        })
    else:
        statistics, master, metric_view, reference = metadata._member_statistics(
            market, day, symbols, quotes, supplement, fingerprint, guard) if symbols else ({}, {}, None, {})
        retained_prices = market
    thirty = metadata._thirty_limits(retained_prices, day, symbols, calendar, supplement, reference, guard) if symbols else {}
    guard()
    if not daily_today:
        closing = read_monitor_close(day, (selected['market_snapshot_id'],))
    guard()
    board_proof = retained_proof({**reference, '_supplement': supplement}, selected['market_snapshot_id'])
    market_context = closing_market_events(discovery_context['market'], closing, day, selected['market_snapshot_id'],
                                           proof=board_proof)
    deferred_metrics = dict.fromkeys(('return_ytd_pct','return_mtd_pct','limit_up_ytd',
                                      'limit_up_1y','last_limit_up_date','sessions_since_limit_up'))
    deferred_metrics.update(limit_up_1y_complete=False,last_limit_up_complete=False)
    candidates = []
    action_map = getattr(metric_view, 'action_data', None)
    from app.services.core_observation_setups import board_divergence
    for maintained in pool:
        symbol = maintained['instrument_id']
        identity = master.get(symbol)
        flags = identity_flags(identity, day) if identity else {'board': 'unknown', 'is_st': None, 'identity_scope': 'unknown'}
        valid_rows = sorted([dict(r) for r in histories.get(symbol, []) if isinstance(r, dict) and _canonical_day(r.get('date')) and r['date'] <= day and _valid_quote(r)], key=lambda row: row['date'])
        current = quotes.get(symbol)
        quote = dict(current) if _valid_quote(current) else None
        actions = action_map.get(symbol) if isinstance(action_map, dict) else None
        action_known = isinstance(actions, list) and all(
            isinstance(action, dict) and _canonical_day(action.get('date')) for action in actions)
        stats = {**(deferred_metrics if bounded_session else {}),
                 **statistics.get(symbol, {}), **thirty.get(symbol, {})}
        if bounded_session and stats.get('change_30d_pct') is None:
            dates = Counter(row.get('date') for row in histories.get(symbol, []) if isinstance(row, dict))
            baseline = calendar[-31] if len(calendar) >= 31 else None
            change_30d, reason, coverage = _return(
                [row for row in valid_rows if dates[row['date']] == 1],
                actions if action_known else None, calendar, baseline, day, quote,
                baseline_proof='业务日向前精确30个市场交易日' if baseline else None,
                listed=(identity or {}).get('list_date'))
            stats.update(change_30d_pct=change_30d, change_30d_reason=reason, change_30d_coverage=coverage)
        facts = summary_fields(stats, identity, day)
        change, change_reason = _daily_change(metric_view, symbol, day, previous, calendar, histories.get(symbol, []), quote)
        facts.update(change_pct=change, change_pct_reason=change_reason)
        if bounded_session and symbol not in metadata_cache:
            facts.update(preparation_state='pending_full_metrics',
                         preparation_reason='已核验最近65个市场交易日内的本地报价；年度指标未预热，保留未知。')
        if quote:
            quote['change_pct'] = change
        comparable, history_basis, history_reason = False, 'none', '公司行动覆盖未核验，结构价位保持未知'
        display_history = valid_rows
        if action_known:
            eligible_actions = [a for a in actions if a['date'] <= day]
            annotated = annotate_action_coverage({symbol: valid_rows}, {symbol: eligible_actions})[symbol]
            display_history, adjustment = continuous_prices(annotated, eligible_actions, day, calendar)
            comparable = adjustment.get('usable') is True
            history_basis = 'forward_event_affine' if comparable else 'none'
            history_reason = adjustment.get('reason')
        display_history = [{**row, 'price_basis': history_basis, 'action_coverage_verified': comparable}
                           for row in display_history]
        retained = {row['date'] for row in valid_rows}
        gaps = [d for d in calendar if valid_rows and valid_rows[0]['date'] <= d <= day and d not in retained]
        close = close_for_stock(closing, symbol)
        if close and (not quote or close.get('price') != quote['close']):
            close = None
        from app.services.core_observation_auction import source_board_process
        candidates.append({**maintained, 'code': symbol[:6], 'name': (identity or {}).get('name') or maintained['name'],
            'identity': flags, 'basis_date': day, 'quote': quote, 'facts': facts, 'history': display_history[-130:], 'close': close,
            'classification': classifications['by_symbol'][symbol],
            'board_process': source_board_process(board_proof, symbol, day, quote, close),
            'history_quality': {'comparable': comparable, 'price_basis': history_basis, 'anchor': day,
                                'reason': history_reason, 'missing_market_dates': gaps},
            'board_status': {'date': day, 'state': (close or {}).get('board_type'),
                             'consecutive': (close or {}).get('board_count'),
                             'source_text': _source_board_text(board_proof, symbol, day, quote, close),
                             'reason': None if close and close.get('board_type') else '同日正式板况未完成来源核验'},
            'evidence_scope': '人工研究身份与固定行情事实分开；当前ST身份不能当指定日历史身份。',
            'participation_eligible': False,
            'participation_reason': '尚未冻结真实交易计划；没有竞价/分钟确认与持仓成交资料。'})
        if setup_source and maintained['scope'] == 'mainboard_core' and quote and (close or {}).get('board_type') is not None:
            setup = board_divergence(board_proof, candidates[-1], calendar, valid_rows, actions if action_known else None)
            if setup:
                candidates[-1]['overview_setup'] = setup
        if session:
            candidates[-1]['intraday_5m_action_check'] = {
                'basis_date': day, 'trade_date': observed_day, 'coverage_known': action_known,
                'action_dates': sorted({a['date'] for a in actions if day < a['date'] <= observed_day}) if action_known else None,
            }
    payload = {'version': domain.VERSION, 'date': observed_day, 'basis_date': day, 'market_snapshot_id': selected['market_snapshot_id'],
        'source_fingerprint': source_fingerprint, 'candidates': candidates,
        'mainboard_core': [c['instrument_id'] for c in candidates if c['scope'] == 'mainboard_core'],
        'growth_arbitrage': [c['instrument_id'] for c in candidates if c['scope'] == 'growth_arbitrage'],
        'directions': [], 'market': market_context, 'discovery': discovery_context['discovery'],
        'sampling': {'state': 'not_enabled', 'minute_signals_verified': False,
            'reason': '本模块未启用新的竞价或分钟采样；既有十分钟监控开关与调度不变。'},
        'close_result': {'date': day, 'source': selected['market_snapshot_id'], 'state': 'published_daily',
                         'reason': '日线收盘事实与盘中过程分开；收涨停不证明盘中条件已确认。'},
        'next_session_plan': None,
        'source': {'head': selected, 'input_sha256': digest(inputs), 'pool_sha256': frozen['pool_sha256'],
                   'sql_inputs_sha256': sql_inputs, 'rules_version': domain.VERSION, 'engine_source_sha256': engine_sha, 'board_source_text_version': BOARD_SOURCE_TEXT_VERSION,
                   'kind': frozen.get('kind') or 'daily_close', 'basis_date': day,
                   'attention_policy_version':attention_version,'attention_policy_sha256':attention_sha,
                   'classification':classification_source,'auction_summary_sha256':auction_sha,
                   'evaluation_version':EVALUATION_VERSION, **setup_source,
                   'preparation_mode':'bounded_session' if bounded_session else 'complete',
                   'session_date': observed_day if session else None, 'calendar_sha256': frozen.get('calendar_sha256'),
                   'calendar_receipt': ({key: _session_calendar[key] for key in ('date','state','source_id','source_sha256','days')} if session else None),
                   'next_session_calendar_version': NEXT_SESSION_CALENDAR_VERSION,
                   'next_session_calendar_receipt': plan_calendar,
                   'suspensions_sha256':inputs.get('suspensions_sha256'),
                   'discovery_id': discovery_context['discovery_id'], 'discovery_source_fingerprint': discovery_context['source_fingerprint']},
        'research_only': True}
    known_calendar = _session_calendar['days'] if session else market.calendar()
    if not session and plan_calendar:
        # The published price calendar ends at the close. Extend only its plan
        # target; a newer receipt must never change the historical signal days.
        known_calendar = [d for d in known_calendar if d <= day]
        known_calendar.append(next(d for d in plan_calendar['days'] if d > day))
    if session:
        payload['basis_close_result'] = payload['close_result']
        payload['close_result'] = None
    if reasoner is not None:
        payload = reasoner(payload, calendar=known_calendar)
    else:
        from app.services.core_observation_engine import build_observation_snapshot
        derived = build_observation_snapshot(observed_day, candidates, payload['market'], known_calendar,
                                            source=payload['source'], sampling=payload['sampling'])
        payload = {**payload, **derived, 'market_snapshot_id': selected['market_snapshot_id'],
                   'source_fingerprint': source_fingerprint}
    for item in payload.get('candidates', []):
        from app.services.core_observation_auction import build_close_summary
        item['close_summary'] = build_close_summary(item, payload.get('market'), known_calendar)
        system_priority, assessment, stage = assess(item, item, day)
        item['attention_assessment'] = assessment
        item['system_observation_priority'] = system_priority
        item['attention_order'] = list(attention_order({**item, 'observation_priority':system_priority,
            'automation':{**(item.get('automation') or {}),'stage':(stage or {}).get('code'),'assessment':assessment}}))
    if _projection_only:
        _assert_bounded(payload, observed_day)
        guard()
        return payload
    result = publish_observation_snapshot(payload, frozen, guard=guard)
    return result


def prepare_research_background(day, head, *, market, guard, bounded_session=False, priority_symbols=(), calendar_receipt=None):
    """Current identities against older real facts, never a historical plan."""
    from copy import deepcopy
    if day != domain.today() or not head or not head['business_date'] < day:
        return {'state': 'not_applicable'}
    guard()
    with connect() as c:
        c.execute('BEGIN')
        pool = domain.pool_at(c, day)
        prior = domain.previous_attention(c,day,pool)
        for item in pool:
            if item.get('management')=='manual' and item['instrument_id'] in prior:
                item.update(prior[item['instrument_id']])
        pool_sha = domain.pool_fingerprint(pool)
        sql_sha = _source_sql(c, head)
        business_sha = domain._background_source_sql(c, head)
        cached_background = domain._read_research_background(c, day, day, pool, head) if bounded_session else None
        latest_discovery = c.execute('''SELECT discovery_id,source_fingerprint FROM core_observation_discovery
            WHERE basis_date=? AND market_snapshot_id=? AND primary_snapshot_id=?
            ORDER BY created_at_ms DESC,discovery_id DESC LIMIT 1''',
            (head['business_date'],head['market_snapshot_id'],head['primary_snapshot_id'])).fetchone()
    if cached_background:
        from app.services.market_suspensions import suspension_revision
        source = cached_background.get('source') or {}
        if (source.get('preparation_mode') == 'complete'
                and source.get('evaluation_version') == EVALUATION_VERSION
                and source.get('engine_source_sha256') == hash_file(Path(__file__).with_name('core_observation_engine.py'))
                and source.get('attention_policy_sha256') == hash_file(Path(__file__).with_name('core_observation_policy.py'))
                and source.get('auction_summary_sha256') == hash_file(Path(__file__).with_name('core_observation_auction.py'))
                and source.get('suspensions_sha256') == digest(suspension_revision())
                and latest_discovery and source.get('discovery_id') == latest_discovery['discovery_id']
                and source.get('discovery_source_fingerprint') == latest_discovery['source_fingerprint']):
            guard()
            from app.services.core_observation_auction import publish_plans
            plans = publish_plans(cached_background, source={'kind':'research_background',
                'content_sha256':cached_background['content_sha256']}, calendar_receipt=calendar_receipt, guard=guard)
            return {'state':'cached','date':day,'basis_date':head['business_date'],
                    'candidate_count':len(cached_background['candidates']),
                    'content_sha256':cached_background['content_sha256'],'auction_plans':plans}
    # All current non-archived identities are evaluated, independently of the
    # five-row homepage and five-symbol minute request. Historical closed cases
    # remain in the ledger; at most three accompany the active risk review.
    from app.services.core_observation_policy import attention_order
    selected = sorted([p for p in pool if p['lifecycle'] != 'archived'], key=attention_order)
    risks = sorted([p for p in pool if p['lifecycle'] == 'archived'],
                   key=lambda p: (p['scope'] != 'mainboard_core', p['instrument_id']))[:3]
    selected.extend(risks)
    if not selected:
        return {'state': 'empty', 'date': day, 'basis_date': head['business_date']}
    frozen = {'date': day, 'kind': 'research_background', 'head': dict(head), 'pool': selected,
        'pool_sha256': pool_sha, 'sql_inputs_sha256': sql_sha}
    # Materialized discovery is read only. Projection-only skips both daily CAS
    # publication and its cache, so newly known identities cannot enter history.
    value = prepare_core_observation(market, head, guard=guard, allow_discovery_scan=False,
        bounded_session=bounded_session, priority_symbols=priority_symbols, _frozen=frozen, _projection_only=True)
    basis = head['business_date']
    risk_ids = {item['instrument_id'] for item in selected if item['lifecycle'] in ('negative_feedback', 'ebb', 'archived')}
    for item in value['candidates']:
        item['basis_analysis'] = deepcopy(item['analysis'])
        item['background_only'] = True
        if item['instrument_id'] in risk_ids:
            item['background_role'] = 'retained_risk'
        item['summary_only'] = False
        item['facts']['basis_date'] = basis
        # Preserve every dated structural field once. Copying the entire
        # analysis into both fields doubles a 200-candidate projection without
        # adding evidence; today's assessment genuinely has no current facts.
        item['analysis'] = {'basis_date': None, 'stage': {
            'code': 'unknown', 'label': '当前阶段待核验', 'state': 'pending',
            'basis_date': None, 'source_basis_date': basis,
            'reasons': [f'报价与结构依据截至{basis}；不能将背景阶段当作{day}当日事实。']}}
        item['analysis_scope'] = '完整来源日结构保存在basis_analysis；analysis仅表示当前观察日尚未核验。'
        if isinstance(item.get('plan'), dict):
            item['plan']['falsification_reference'] = 'basis_analysis.falsification'
        item['current_date'] = day
    value.update(version=domain.BACKGROUND_VERSION, kind='research_background', background_only=True,
        date=day, basis_date=basis, close_result=None, research_only=True)
    value['source'].update(business_source_sha256=business_sha, pool_sha256=pool_sha,
        background_version=domain.BACKGROUND_VERSION)
    from app.services.core_observation_engine import build_research_background_briefing
    value['briefing'] = build_research_background_briefing(value)
    value['source_fingerprint'] = digest({'date': day, 'head': head, 'pool': pool_sha, 'business': business_sha,
        'prepared_source': value['source_fingerprint'], 'background_version': domain.BACKGROUND_VERSION})
    value['content_sha256'] = digest(value)
    encoded = dumps(value)
    if len(encoded.encode()) > domain.MAX_BACKGROUND_BYTES:
        raise ValueError('当前研究背景超过配置容量，未保存截断投影')
    guard()
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        require_business_unlocked(c)
        atomic = getattr(guard, 'check_connection', None)
        if callable(atomic):
            atomic(c)
        from app.services.core_observation_topics import classification_source_sql
        if (domain.today() != day or _head(c) != head or _source_sql(c, head) != sql_sha
                or domain._background_source_sql(c, head) != business_sha
                or classification_source_sql(c, basis) != value['source']['classification']['catalog_sha256']
                or domain.pool_fingerprint(domain.pool_at(c, day)) != pool_sha):
            raise ValueError('当前研究背景准备期间日期、来源或研究池已变化')
        previous = c.execute('SELECT value_json FROM platform_setting WHERE key=?', (domain.BACKGROUND_KEY,)).fetchone()
        if not previous or previous[0] != encoded:
            c.execute('''INSERT INTO platform_setting VALUES(?,?,?) ON CONFLICT(key) DO UPDATE
                SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms''',
                (domain.BACKGROUND_KEY, encoded, now_ms()))
    from app.services.core_observation_auction import publish_plans
    plans = publish_plans(value, source={'kind':'research_background','content_sha256':value['content_sha256']},
        calendar_receipt=calendar_receipt, guard=guard)
    return {'state': 'ready', 'date': day, 'basis_date': basis, 'candidate_count': len(value['candidates']),
        'content_sha256': value['content_sha256'], 'auction_plans':plans}


def prepare_core_session_plan(day, head, calendar, *, guard, market=None, reasoner=None, allow_discovery_scan=True, bounded_session=False, priority_symbols=()):
    """Today's newly known pool, strict previous-session facts, no backdated close."""
    from app.services.intraday_core_plan import _previous_day
    from app.services.intraday_monitor import _verified_calendar
    domain.valid_day(day)
    if day != domain.today():
        return {'state': 'not_today', 'reason': '不自动回填历史盘前计划'}
    if not head or head.get('business_date') == day:
        return {'state': 'not_applicable', 'reason': '已发布同日收盘时不补造旧盘前计划'}
    if not isinstance(calendar, dict) or not _verified_calendar(calendar, day) or _previous_day(day, calendar) != head.get('business_date'):
        return {'state': 'calendar_unknown', 'reason': '未核验当日日历或严格前一交易日正式行情'}
    with connect() as connection:
        connection.execute('BEGIN')
        if _head(connection) != head:
            raise ValueError('当日计划的依据行情已变化')
        pool = domain.pool_at(connection, day)
        prior = domain.previous_attention(connection,day,pool)
        for item in pool:
            if item.get('management')=='manual' and item['instrument_id'] in prior:
                item.update(prior[item['instrument_id']])
        sql_sha = _source_sql(connection, head)
    frozen = {'date': day, 'kind': 'session_plan', 'head': dict(head), 'pool': pool,
              'pool_sha256': domain.pool_fingerprint(pool), 'sql_inputs_sha256': sql_sha,
              'calendar_sha256': calendar['source_sha256']}
    if market is None:
        from app.core import get_market
        market = get_market()  # Worker-only; API never calls this function.
    return prepare_core_observation(market, head, guard=guard, reasoner=reasoner,
                                    _frozen=frozen, _session_calendar=calendar, allow_discovery_scan=allow_discovery_scan,
                                    bounded_session=bounded_session, priority_symbols=priority_symbols)
