"""Sole-worker local preparation and atomic immutable snapshot publication.

Call only from the existing worker. HTTP imports core_observation, never this
module, MarketData, provider clients or an analytical database. Every source read
and all reasoning run outside SQLite transactions. The final transaction checks
both the frozen research revisions and the exact published source generation.
"""
from __future__ import annotations

from datetime import date
import json
import math
import os
import re
from pathlib import Path

from app.core import connect, digest, dumps, new_id, now_ms, published_dir
from app.services import core_observation as domain
from app.services.increment_access import require_business_unlocked

MAX_FILE_BYTES = 8 * 1024 * 1024
BOARD_SOURCE_TEXT_VERSION = 'core-source-board-text-v1'


def _head(connection):
    from app.services.intraday_monitor import _head as existing_head
    return existing_head(connection)


def _source_sql(connection, head):
    from app.services.intraday_monitor_metadata import _sql_inputs
    return _sql_inputs(connection, head)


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
        sql_sha = _source_sql(connection, head)
    return {'date': day, 'head': dict(head), 'pool': pool,
            'pool_sha256': domain.pool_fingerprint(pool), 'sql_inputs_sha256': sql_sha}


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
            discovery_guard = frozen.get('discovery_source_guard')
            if discovery_guard:
                from app.services.core_observation_discovery import _override_sha
                if _override_sha(connection, discovery_guard['basis_date']) != discovery_guard['overrides_sha256']:
                    raise ValueError('核心观察准备期间市场背景归类已变化，未发布旧背景')
            stamp = now_ms()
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
    return {'snapshot_id': snapshot_id, 'date': day, 'file': file, 'input_sha256': input_sha}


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
            result['reason'] = '同源日期参照未预热或保护时段未读取；几天几板未知，不以连板高度推算'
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


def prepare_core_observation(market, head, *, guard, reasoner=None, allow_discovery_scan=True, bounded_session=False, priority_symbols=(), _frozen=None, _session_calendar=None):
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
        market, head, guard, with_supplement=not bounded_session)
    if sql_inputs != frozen['sql_inputs_sha256']:
        raise ValueError('冻结来源与本地行情准备来源不一致')
    from app.services.core_observation_discovery import prepare_discovery
    discovery_context = prepare_discovery(market, head, guard=guard, context=(selected,calendar,inputs,sql_inputs,supplement,fingerprint), allow_scan=allow_discovery_scan)
    frozen['discovery_source_guard'] = discovery_context.get('source_guard')
    day, observed_day = head['business_date'], frozen['date']
    session = frozen.get('kind') == 'session_plan'
    engine_file = Path(__file__).with_name('core_observation_engine.py')
    from app.core import hash_file
    engine_sha = hash_file(engine_file) if reasoner is None and engine_file.is_file() else None
    metadata_cache, metadata_sha = {}, None
    if bounded_session:
        with connect() as connection:
            cached_metadata=metadata._read(connection,metadata.METADATA_KEY,head)
        retained_inputs=discovery_context.get('source_inputs')
        if cached_metadata and retained_inputs is not None:
            cached_items=cached_metadata.get('items', {})
            expected=digest({**retained_inputs,'symbols':sorted(cached_items)})
            if cached_metadata.get('input_sha256')==expected:
                metadata_cache=cached_items
                metadata_sha=cached_metadata.get('content_sha256')
    source_fingerprint = digest({**inputs, 'rules_version': domain.VERSION, 'engine_source_sha256': engine_sha, 'board_source_text_version': BOARD_SOURCE_TEXT_VERSION,
                                 'kind': frozen.get('kind', 'daily_close'), 'session_date': observed_day,
                                 'calendar_sha256': frozen.get('calendar_sha256'), 'discovery_source_fingerprint': discovery_context['source_fingerprint'],
                                 'preparation_mode':'bounded_session' if bounded_session else 'complete',
                                 'metadata_cache_sha256':metadata_sha})
    if reasoner is None:
        # Source SHA closure is verified first; no history/metrics work on hits.
        with connect() as connection:
            table, date_column = ('core_observation_session_plan', 'session_date') if session else ('core_observation_snapshot', 'trade_date')
            cached = connection.execute(f'''SELECT snapshot_id,input_sha256,file_json FROM {table}
                WHERE {date_column}=? AND version=? AND market_snapshot_id=? AND primary_snapshot_id=?
                  AND pool_sha256=? AND source_fingerprint=?
                ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',
                (observed_day, domain.VERSION, selected['market_snapshot_id'], selected['primary_snapshot_id'],
                 frozen['pool_sha256'], source_fingerprint)).fetchone()
        if cached and _verified_projection_file(json.loads(cached['file_json'])):
            return {'snapshot_id': cached['snapshot_id'], 'date': observed_day, 'file': json.loads(cached['file_json']),
                    'input_sha256': cached['input_sha256'], 'state': 'cached'}
    pool = frozen['pool']
    symbols = [p['instrument_id'] for p in pool]
    previous = calendar[-2] if len(calendar) >= 2 else day
    from app.services.stock_summary import _daily_change, summary_fields
    from app.services.intraday_monitor_close import read_monitor_close, close_for_stock
    if bounded_session:
        # Pilot members are read first. No full-universe or long-year warmup.
        priority={symbol:index for index,symbol in enumerate(priority_symbols[:5])}
        ordered=sorted(symbols,key=lambda symbol:(priority.get(symbol,6),symbol))
        history_start=calendar[max(0,len(calendar)-31)]
        histories={}
        for offset in range(0,len(ordered),5):
            guard()
            histories.update(metadata._histories(market,ordered[offset:offset+5],history_start,day,guard))
        quotes=metadata._quotes(histories,day)
        master=metadata._master(market,day) if symbols else {}
        reader=getattr(market,'actions_for_instruments',None)
        guard()
        actions=reader(symbols) if symbols and callable(reader) else None
        metric_view=metadata._MetricView(market,{},actions,guard)
        unknown_fields=('change_30d_pct','return_ytd_pct','return_mtd_pct','limit_up_30d','limit_up_ytd',
                        'limit_up_1y','last_limit_up_date','sessions_since_limit_up')
        defaults={field:None for field in unknown_fields}
        defaults.update(limit_up_30d_complete=False,limit_up_1y_complete=False,last_limit_up_complete=False)
        statistics={symbol:{**defaults,**metadata_cache.get(symbol,{})} for symbol in symbols}
        thirty={}
        closing=None
        board_proof=None
    else:
        history_start = calendar[max(0, len(calendar)-261)]
        histories = metadata._histories(market, symbols, history_start, day, guard) if symbols else {}
        quotes = metadata._quotes(histories, day)
        statistics, master, metric_view, reference = metadata._member_statistics(
            market, day, symbols, quotes, supplement, fingerprint, guard) if symbols else ({}, {}, None, {})
        thirty = metadata._thirty_limits(market, day, symbols, calendar, supplement, reference, guard) if symbols else {}
        closing = read_monitor_close(day, (head['market_snapshot_id'],))
        from app.services.stock_board_presentation import retained_proof
        board_proof = retained_proof({**reference, '_supplement': supplement}, selected['market_snapshot_id']) if symbols else None
    candidates = []
    for maintained in pool:
        symbol = maintained['instrument_id']
        identity = master.get(symbol)
        flags = identity_flags(identity, day) if identity else {'board': 'unknown', 'is_st': None, 'identity_scope': 'unknown'}
        valid_rows = sorted([dict(r) for r in histories.get(symbol, []) if isinstance(r, dict) and _canonical_day(r.get('date')) and r['date'] <= day and _valid_quote(r)], key=lambda row: row['date'])
        exact = [r for r in valid_rows if r['date'] == day]
        quote = dict(exact[0]) if len(exact) == 1 else None
        facts = summary_fields({**statistics.get(symbol, {}), **thirty.get(symbol, {})}, identity, day)
        change, change_reason = _daily_change(metric_view, symbol, day, previous, calendar, histories.get(symbol, []), quote)
        facts.update(change_pct=change, change_pct_reason=change_reason)
        if bounded_session and symbol not in metadata_cache:
            facts.update(preparation_state='pending_full_metrics', preparation_reason='保护时段仅核验小池最近31市场日报价；年度/完整板况未预热保持未知。')
        if quote:
            quote['change_pct'] = change
        from app.services.intraday_monitor_levels import annotate_action_coverage
        from app.analytics.adjustments import continuous_prices
        action_map = getattr(metric_view, 'action_data', None)
        actions = action_map.get(symbol) if isinstance(action_map, dict) else None
        action_known = isinstance(actions, list) and all(isinstance(a, dict) and _canonical_day(a.get('date')) for a in actions)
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
        candidates.append({**maintained, 'code': symbol[:6], 'name': (identity or {}).get('name') or maintained['name'],
            'identity': flags, 'basis_date': day, 'quote': quote, 'facts': facts, 'history': display_history[-130:], 'close': close,
            'history_quality': {'comparable': comparable, 'price_basis': history_basis, 'anchor': day,
                                'reason': history_reason, 'missing_market_dates': gaps},
            'board_status': {'date': day, 'state': (close or {}).get('board_type'),
                             'consecutive': (close or {}).get('board_count'),
                             'source_text': _source_board_text(board_proof, symbol, day, quote, close),
                             'reason': None if close and close.get('board_type') else '同日正式板况未完成来源核验'},
            'evidence_scope': '人工研究身份与固定行情事实分开；当前ST身份不能当指定日历史身份。',
            'participation_eligible': False,
            'participation_reason': '尚未冻结真实交易计划；没有竞价/分钟确认与持仓成交资料。'})
    payload = {'version': domain.VERSION, 'date': observed_day, 'basis_date': day, 'market_snapshot_id': selected['market_snapshot_id'],
        'source_fingerprint': source_fingerprint, 'candidates': candidates,
        'mainboard_core': [c['instrument_id'] for c in candidates if c['scope'] == 'mainboard_core'],
        'growth_arbitrage': [c['instrument_id'] for c in candidates if c['scope'] == 'growth_arbitrage'],
        'directions': [], 'market': discovery_context['market'], 'discovery': discovery_context['discovery'],
        'sampling': {'state': 'not_enabled', 'minute_signals_verified': False,
            'reason': '本模块未启用新的竞价或分钟采样；既有十分钟监控开关与调度不变。'},
        'close_result': {'date': day, 'source': selected['market_snapshot_id'], 'state': 'published_daily',
                         'reason': '日线收盘事实与盘中过程分开；收涨停不证明盘中条件已确认。'},
        'next_session_plan': None,
        'source': {'head': selected, 'input_sha256': digest(inputs), 'pool_sha256': frozen['pool_sha256'],
                   'sql_inputs_sha256': sql_inputs, 'rules_version': domain.VERSION, 'engine_source_sha256': engine_sha, 'board_source_text_version': BOARD_SOURCE_TEXT_VERSION,
                   'kind': 'session_plan' if session else 'daily_close', 'basis_date': day,
                   'preparation_mode':'bounded_session' if bounded_session else 'complete',
                   'session_date': observed_day if session else None, 'calendar_sha256': frozen.get('calendar_sha256'),
                   'calendar_receipt': ({key: _session_calendar[key] for key in ('date','state','source_id','source_sha256','days')} if session else None),
                   'suspensions_sha256':inputs.get('suspensions_sha256'),
                   'discovery_id': discovery_context['discovery_id'], 'discovery_source_fingerprint': discovery_context['source_fingerprint']},
        'research_only': True}
    known_calendar = _session_calendar['days'] if session else market.calendar()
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
    result = publish_observation_snapshot(payload, frozen, guard=guard)
    return result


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
