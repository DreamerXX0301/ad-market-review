"""Opt-in ten-minute monitoring of a deduplicated personal stock universe.

HTTP reads never collect. Only the exclusively locked market worker may enqueue
and execute this operation. Intraday observations never publish a daily candle,
change a tracking round, or start the existing closing-alert expiry clock.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
import json
import logging
import re
import time

from fastapi import HTTPException
from app.services.queue_admission import foreground_pending
from app.infrastructure import worker_timing
from app.core import connect, digest, dumps, get_market, new_id, now_ms
from app.services import task_service as tasks
from app.services.increment_access import require_business_unlocked
from app.services.noon_collection import CHINA, finite
from app.services.noon_service import _configured
from app.services.search_matching import phonetic_keys
from app.services.sync_clock import aligned_check_delay
from app.services.intraday_monitor_capture import collect_quotes
from app.services.intraday_monitor_rules import (
    CONFIRMATION_TYPES, CONFIRMED_VERSIONS, LEGACY_VERSION as LEGACY_RULES_VERSION, OPPORTUNITY_TYPES, SLOTS, TITLES, TYPES,
    VERSION as RULES_VERSION, evaluate_snapshot, merge_observations,
)
from app.services.intraday_monitor_levels import (
    SETUP_LABELS, SETUP_MODES, annotate_action_coverage, automatic_baseline, classify_setup,
    comparable_quote, manual_levels, prefer_manual_levels,
)
from app.services import intraday_monitor_storage as storage

VERSION = 'intraday-monitor-v1'
OPERATION = 'intraday_monitor'
CONFIG_KEY = 'intraday-monitor-config-v1'
CALENDAR_KEY = 'intraday-monitor-calendar-v1'
STATUS_KEY = 'intraday-monitor-status-v1'
MAX_STOCKS = 2000
CAPTURE_SECONDS = 120
CREATION_SECONDS = 60
SYMBOL = re.compile(r'\d{6}\.(?:SH|SZ|BJ)\Z')
SCOPES = ('tracking', 'watchlist', 'manual_lines', 'gainers_30d')
BREAKOUT_TYPES = CONFIRMATION_TYPES
SIGNAL_FILTERS = {
    'active_strength': OPPORTUNITY_TYPES,
    'breakout_only': BREAKOUT_TYPES,
    'support_only': {'support_reclaim'},
    'faded_or_weak': None,
}
EVENT_FILTER_TYPES = TYPES | SIGNAL_FILTERS.keys() | {'unknown', 'strength'}
EVENT_ORIGINS = (*SCOPES, 'core_plan', 'unknown')
CORE_PLAN_VERSION = 'intraday-core-plan-v1'
logger = logging.getLogger(__name__)
_next_check = 0.0
_next_maintenance = 0.0


def now_china():
    return datetime.now(CHINA)


def _day(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def _json(connection, key, default):
    row = connection.execute('SELECT value_json FROM platform_setting WHERE key=?', (key,)).fetchone()
    return json.loads(row[0]) if row else default


def _save(connection, key, value):
    connection.execute('''INSERT INTO platform_setting(key,value_json,updated_at_ms) VALUES(?,?,?)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms''',
        (key, dumps(value), now_ms()))


def _legacy_config(value):
    # A saved pre-split configuration meant to include the old two-stock plan.
    # Normalize in memory only; do not silently migrate a user's saved choice.
    return {**value, 'legacy_core_plan': value.get('legacy_core_plan', True),
            'setup_modes': value.get('setup_modes', list(SETUP_MODES))} if isinstance(value, dict) else value


def _valid_setup_modes(modes):
    return (isinstance(modes, list) and all(mode in SETUP_MODES for mode in modes)
            and len(modes) == len(set(modes)))


def _config(connection):
    value = _json(connection, CONFIG_KEY, {
        'enabled': False, 'revision': 0, 'interval_minutes': 10,
        'scopes': {key: key != 'gainers_30d' for key in SCOPES}, 'manual_enabled': True, 'automatic_enabled': True,
        'legacy_core_plan': False,
    })
    value = _legacy_config(value)
    if (not isinstance(value, dict) or type(value.get('revision')) is not int or value['revision'] < 0
            or any(type(value.get(key)) is not bool for key in ('enabled', 'manual_enabled', 'automatic_enabled', 'legacy_core_plan'))
            or value.get('interval_minutes') != 10 or not isinstance(value.get('scopes'), dict)
            or not _valid_setup_modes(value.get('setup_modes'))
            or set(value['scopes']) != set(SCOPES)
            or any(type(value['scopes'][key]) is not bool for key in SCOPES)):
        raise ValueError('盘中监控设置无效，请核验恢复副本或重新配置')
    return value


def _head(connection):
    row = connection.execute('''SELECT s.snapshot_id,s.lineage_json,s.data_end FROM published_head h
        JOIN dataset_snapshot s USING(snapshot_id) WHERE h.module='daily_raw'
        ORDER BY h.changed_at_ms DESC LIMIT 1''').fetchone()
    if not row:
        return None
    return {'primary_snapshot_id': row['snapshot_id'],
            'market_snapshot_id': json.loads(row['lineage_json']).get('market_snapshot_id') or row['snapshot_id'],
            'business_date': row['data_end']}


def _plan_members(connection, config, day, head):
    if not config['enabled'] or not config.get('legacy_core_plan', True) or not day or not head:
        return []
    from .intraday_core_plan import core_members

    members = core_members(connection, day, head)
    return list(dict.fromkeys(symbol for symbol in members if isinstance(symbol, str) and SYMBOL.fullmatch(symbol)))[:2]


def _universe(connection, config, *, day=None, head=None):
    result = {}
    counts = {}
    pools = {
        'tracking': connection.execute("SELECT instrument_id,count(DISTINCT strategy_id) n FROM tracking_round WHERE status='tracking' AND level_prune_silent=0 GROUP BY instrument_id").fetchall(),
        'watchlist': connection.execute('SELECT instrument_id,1 n FROM watchlist_item').fetchall(),
        'manual_lines': connection.execute("SELECT instrument_id,count(*) n FROM chart_annotation WHERE instrument_kind='stock' AND line_type!='reference' AND json_array_length(alert_modes_json)>0 GROUP BY instrument_id").fetchall(),
    }
    head = head or _head(connection)
    gainers = {'state': 'not_selected', 'items': [], 'reason': '未选择30日榜范围，不读取或准备榜单缓存'}
    if config['scopes']['gainers_30d']:
        from .intraday_monitor_metadata import read_gainers_pool
        gainers = read_gainers_pool(connection, head)
    gainers_by_id = {row['instrument_id']: row for row in gainers.get('items', [])}
    pools['gainers_30d'] = [{'instrument_id': row['instrument_id'], 'n': 1} for row in gainers.get('items', [])]
    for kind, rows in pools.items():
        counts[kind] = (None if kind == 'gainers_30d' and gainers.get('state') != 'ready' else len(rows))
        if not config['scopes'][kind]:
            continue
        for row in rows:
            symbol = row['instrument_id']
            if not isinstance(symbol, str) or not SYMBOL.fullmatch(symbol):
                continue
            entry = result.setdefault(symbol, {'instrument_id': symbol, 'code': symbol.split('.')[0],
                                               'name': symbol.split('.')[0], 'origins': [],
                                               'strategy_count': 0, 'manual_count': 0})
            entry['origins'].append(kind)
            if kind == 'tracking':
                entry['strategy_count'] = row['n']
            elif kind == 'manual_lines':
                entry['manual_count'] = row['n']
            elif kind == 'gainers_30d':
                entry.update(gainers_rank=gainers_by_id[symbol]['rank'],
                             gainers_return_pct=gainers_by_id[symbol].get('change_30d_pct'),
                             gainers_basis_date=gainers.get('basis_date'))
    members = _plan_members(connection, config, day, head)
    included = 0
    for symbol in members:
        if symbol not in result:
            if len(result) >= MAX_STOCKS:
                continue
            result[symbol] = {'instrument_id': symbol, 'code': symbol.split('.')[0],
                              'name': symbol.split('.')[0], 'origins': [], 'strategy_count': 0, 'manual_count': 0}
        result[symbol]['origins'].append('core_plan')
        included += 1
    if day:
        counts.update(core_plan=included, core_plan_deferred=len(members) - included)
    values = [result[key] for key in sorted(result)]
    counts.update(stocks=len(values), eligible=min(MAX_STOCKS, len(values)), excluded=max(0, len(values) - MAX_STOCKS))
    counts['gainers_reason'] = gainers.get('reason')
    return values, counts


def _lines(connection):
    from .line_alerts import active_rules
    return active_rules(connection)


def _auto_rules(connection, universe):
    ids = {row['instrument_id'] for row in universe}
    return {row['instrument_id']: dict(row) for row in connection.execute('SELECT * FROM automatic_price_alert_rule')
            if row['instrument_id'] in ids}


def _signature(universe, lines, rules=None, *, core_plan=False):
    value = {'ids': [row['instrument_id'] for row in universe],
             'lines': [{key: line.get(key) for key in ('annotation_id', 'revision', 'instrument_id', 'price',
                        'price_basis', 'anchor_date', 'line_type', 'alert_modes')} for line in lines],
             'automatic_rules': rules or {}}
    if core_plan:
        value['core_plan'] = [row['instrument_id'] for row in universe if 'core_plan' in row['origins']]
    return digest(value)


def _worker_alive(connection, at):
    value = _json(connection, 'worker_heartbeat', {})
    stamp = value.get('at_ms')
    return isinstance(stamp, (int, float)) and 0 <= int(at.timestamp() * 1000) - stamp <= 90_000


def _preconditions(connection, at):
    if not _head(connection):
        return False, '请先完成真实行情初始化'
    if not _configured(connection):
        return False, '请先配置并启用扶摇数据源'
    if not _worker_alive(connection, at):
        return False, '唯一行情worker未在线；独立预览不承担自动采集'
    return True, None


def save_settings(payload):
    expected = {'expected_revision', 'enabled', 'scopes', 'manual_enabled', 'automatic_enabled'}
    if (not isinstance(payload, dict) or not expected <= set(payload) or set(payload) - expected - {'legacy_core_plan', 'setup_modes'}
            or type(payload.get('expected_revision')) is not int or payload['expected_revision'] < 0
            or any(type(payload.get(key)) is not bool for key in ('enabled', 'manual_enabled', 'automatic_enabled'))
            or 'legacy_core_plan' in payload and type(payload['legacy_core_plan']) is not bool
            or not isinstance(payload.get('scopes'), dict) or set(payload['scopes']) != set(SCOPES)
            or any(type(payload['scopes'][key]) is not bool for key in SCOPES)):
        raise HTTPException(422, '盘中监控需要完整开关、范围及当前设置版本；采集间隔固定10分钟')
    if not any(payload['scopes'].values()) or not (payload['manual_enabled'] or payload['automatic_enabled']):
        raise HTTPException(422, '至少选择一个监控范围和一种价位来源')
    if 'setup_modes' in payload and not _valid_setup_modes(payload['setup_modes']):
        raise HTTPException(422, '重点监控形态必须由不重复的受支持形态组成')
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        old = _config(connection)
        if old['revision'] != payload['expected_revision']:
            raise HTTPException(409, '盘中监控设置已变化，请重新读取后保存')
        if payload['enabled']:
            allowed, reason = _preconditions(connection, now_china())
            if not allowed:
                raise HTTPException(409, reason)
            _, counts = _universe(connection, {**old, **payload})
            if not counts['stocks']:
                raise HTTPException(409, '当前选择范围内没有可监控的股票')
            if counts['excluded']:
                raise HTTPException(409, f'第一版最多监控{MAX_STOCKS}只，请缩小范围；不会静默漏掉超额股票')
            if payload['scopes']['gainers_30d'] and counts['gainers_30d'] is None:
                raise HTTPException(409, '30日榜前1000范围尚未完成本地准备，请等待唯一worker就绪')
        new = {key: payload[key] for key in ('enabled', 'scopes', 'manual_enabled', 'automatic_enabled')}
        new['legacy_core_plan'] = payload.get('legacy_core_plan', old['legacy_core_plan'])
        new['setup_modes'] = [mode for mode in SETUP_MODES if mode in payload.get('setup_modes', old['setup_modes'])]
        new.update(interval_minutes=10, revision=old['revision'])
        if new != old:
            new['revision'] += 1
            _save(connection, CONFIG_KEY, new)
        return new


def _names(universe, market):
    identities = {row['instrument_id']: row for row in market.instruments(limit=10000)}
    return [{**row, 'name': identities.get(row['instrument_id'], {}).get('name') or row['code']} for row in universe]


def _search_fields(name):
    pinyin, initials = phonetic_keys(name) if isinstance(name, str) and not name.isdecimal() else ('', '')
    return {'search_pinyin': pinyin, 'search_initials': initials}


def _decorate(items, head):
    """Current classifications are reread; fixed-generation numeric facts reuse a small worker projection."""
    if not items:
        return items
    named_items = [{**item, **_search_fields(item.get('name'))} for item in items]
    if not head:
        return named_items
    from .intraday_monitor_metadata import read_metadata
    from .stock_memberships import current_memberships
    with connect() as connection:
        metrics = read_metadata(connection, head)
    memberships = current_memberships(get_market(), [row['instrument_id'] for row in items],
                                       expected_day=head['business_date'], include_unregistered_provider=True)
    return [{**_public_metrics(metrics.get(row['instrument_id'], {})), **row,
             'current_topics': [{key: topic[key] for key in (
                 'topic_id', 'name', 'kind', 'source', 'source_code', 'source_observed_date', 'classification_level')
                 if topic.get(key) is not None}
                 for topic in memberships['memberships'].get(row['instrument_id'], [])],
             'topic_date': memberships['business_date'], 'metrics_date': head['business_date'],
             'topics_scope': memberships['scope']} for row in named_items]


def _public_metrics(value):
    """One canonical field per metric; source facts and gaps remain explicit."""
    fields = ('change_30d_pct', 'return_ytd_pct', 'limit_up_30d', 'limit_up_1y',
              'limit_up_ytd', 'last_limit_up_date', 'sessions_since_limit_up')
    prefixes = ('change_30d', 'return_ytd', 'limit_up_30d', 'limit_up_1y', 'limit_up_ytd', 'last_limit_up')
    keys = {'board', 'board_label', 'board_reason', 'board_scope', 'basis_date', 'input_sha256', *fields}
    keys.update(prefix + suffix for prefix in prefixes
                for suffix in ('_coverage', '_complete', '_observed', '_start', '_end'))
    result = {key: value[key] for key in keys if key in value}
    result['metrics_reasons'] = {prefix: value[prefix + '_reason'] for prefix in prefixes
                                 if isinstance(value.get(prefix + '_reason'), str)}
    result['coverage_unknown'] = any(value.get(key) is None for key in fields) or any(
        value.get(prefix + '_complete') is False for prefix in prefixes)
    return result


def _setup_fields(value, levels=()):
    stage = value.get('setup_stage')
    if not isinstance(stage, str) or stage not in SETUP_LABELS:
        if levels and finite(value.get('previous_close')) and value['previous_close'] > 0:
            return classify_setup(levels, value['previous_close'])
        stage = 'range_oscillation' if levels else 'no_setup'
    return {'setup_stage': stage, 'setup_label': SETUP_LABELS[stage], 'setup_reason': value.get('setup_reason')}


def _event_view(row, receipts):
    item = dict(row)
    item['code'] = item['instrument_id'].split('.')[0]
    item['unread'] = item['last_seen_at_ms'] > item.pop('read_at_ms')
    item['sampling_only'] = True
    # A source's first sighting and holding receipt are both retained, while
    # one visible source entry keeps its own original time and later phase.
    sources = {}
    for receipt in receipts:
        source = json.loads(receipt)
        key = source['rule_key']
        if key not in sources:
            sources[key] = source
        else:
            first = sources[key]
            sources[key] = {**source, 'observed_at_ms': first['observed_at_ms'],
                            'source_time_ms': first.get('source_time_ms'),
                            'confirmed_at_ms': source['observed_at_ms'] if source['phase'] == 'holding' else first.get('confirmed_at_ms'),
                            'receipts': [*first.get('receipts', [first]), source]}
    item['sources'] = list(sources.values())
    proofs = [source.get('evidence', {}) for source in sources.values()]
    item['volume_pace'] = next((proof['volume_pace'] for proof in proofs if 'volume_pace' in proof), None)
    setup = next((proof for proof in proofs if proof.get('setup_stage') in SETUP_LABELS), None)
    if setup is not None:
        item.update(_setup_fields(setup))
    kind = item['type']
    legacy_titles = {'pressure_breakout': '盘中采样越过压力', 'support_reclaim': '盘中采样站回支撑上方'}
    item['title'] = (legacy_titles.get(kind) if item['volume_pace'] is None else None) or TITLES.get(kind, kind)
    return item


def _event_views(connection, rows):
    identifiers = [row['event_id'] for row in rows]
    if not identifiers:
        return []
    proofs = {}
    for row in connection.execute('''SELECT proof.event_id,proof.evidence_json FROM json_each(?) ids
        CROSS JOIN intraday_monitor_evidence proof ON proof.event_id=ids.value
        ORDER BY proof.event_id,proof.observed_at_ms,proof.receipt_id''', (dumps(identifiers),)):
        proofs.setdefault(row['event_id'], []).append(row['evidence_json'])
    return [_event_view(row, proofs.get(row['event_id'], ())) for row in rows]


def _event_origin_index(connection, day, *, by_first_seen=False):
    """Resolve first-sample membership from retained batch jobs, not current settings."""
    sort_column = 'first_seen_at_ms' if by_first_seen else 'last_seen_at_ms'
    rows = connection.execute(f'''SELECT e.event_id,e.instrument_id,e.type,e.last_seen_at_ms>e.read_at_ms unread,
            (SELECT proof.batch_id FROM intraday_monitor_evidence proof WHERE proof.event_id=e.event_id
             ORDER BY proof.observed_at_ms,proof.receipt_id LIMIT 1) first_batch_id
        FROM intraday_monitor_event e WHERE e.trade_date=? ORDER BY e.{sort_column} DESC,e.event_id''', (day,)).fetchall()
    symbols_by_batch = {}
    for row in rows:
        if row['first_batch_id']:
            symbols_by_batch.setdefault(row['first_batch_id'], set()).add(row['instrument_id'])
    batch_members = {}
    if symbols_by_batch:
        placeholders = ','.join('?' for _ in symbols_by_batch)
        for batch in connection.execute(f'''SELECT b.batch_id,json_extract(j.parameters_json,'$.universe') universe
            FROM intraday_monitor_batch b JOIN job j USING(job_id)
            WHERE b.trade_date=? AND j.target_date=b.trade_date AND b.status IN ('succeeded','partial')
              AND json_extract(j.parameters_json,'$.date')=b.trade_date
              AND json_extract(j.parameters_json,'$.batch_id')=b.batch_id
              AND json_extract(j.parameters_json,'$.operation')=? AND b.batch_id IN ({placeholders})''',
            (day, OPERATION, *symbols_by_batch)):
            try:
                universe = json.loads(batch['universe'])
            except (TypeError, ValueError):
                continue
            if not isinstance(universe, list):
                continue
            symbols = symbols_by_batch[batch['batch_id']]
            members = {}
            for stock in universe:
                if not isinstance(stock, dict) or not isinstance(stock.get('instrument_id'), str):
                    continue
                identifier = stock['instrument_id']
                if identifier not in symbols:
                    continue
                origins = stock.get('origins')
                if (identifier in members or not isinstance(origins, list) or not origins
                        or any(origin not in EVENT_ORIGINS[:-1] for origin in origins)):
                    members[identifier] = ['unknown']
                else:
                    members[identifier] = [origin for origin in EVENT_ORIGINS if origin in origins]
            batch_members[batch['batch_id']] = members
    return [(row, batch_members.get(row['first_batch_id'], {}).get(row['instrument_id'], ['unknown']))
            for row in rows]


def _event_where(day, event_type, statuses=None):
    if event_type in SIGNAL_FILTERS:
        kinds = SIGNAL_FILTERS[event_type]
        statuses = statuses or {}
        if kinds is None:
            marks = ','.join('?' for _ in OPPORTUNITY_TYPES)
            weak = [key for key, (status, _) in statuses.items() if status == 'faded']
            return (f'trade_date=? AND (type NOT IN ({marks}) OR event_id IN (SELECT value FROM json_each(?)))',
                    [day, *sorted(OPPORTUNITY_TYPES), dumps(weak)])
        if event_type == 'support_only':
            return 'trade_date=? AND type=? AND event_id NOT IN (SELECT value FROM json_each(?))', [
                day, 'support_reclaim', dumps([key for key, (status, _) in statuses.items() if status == 'faded'])]
        marks = ','.join('?' for _ in kinds)
        return (f'trade_date=? AND type IN ({marks}) AND event_id NOT IN (SELECT value FROM json_each(?))',
                [day, *sorted(kinds), dumps(list(statuses))])
    if event_type == 'unknown':
        return 'trade_date=? AND type NOT IN (' + ','.join('?' for _ in TYPES) + ')', [day, *sorted(TYPES)]
    if event_type == 'strength':
        return 'trade_date=? AND type IN (' + ','.join('?' for _ in OPPORTUNITY_TYPES) + ')', [day, *sorted(OPPORTUNITY_TYPES)]
    if event_type is not None:
        return 'trade_date=? AND type=?', [day, event_type]
    return 'trade_date=?', [day]


def _event_matches(kind, event_type, status='active'):
    if event_type in SIGNAL_FILTERS:
        kinds = SIGNAL_FILTERS[event_type]
        if kinds is None:
            return kind not in OPPORTUNITY_TYPES or status == 'faded'
        return kind in kinds and (status == 'active' or event_type == 'support_only' and status == 'quiet')
    if event_type == 'strength':
        return kind in OPPORTUNITY_TYPES
    return event_type is None or kind == event_type


def _events(connection, day, limit, event_type=None, *, with_origins=False, origin=None, statuses=None):
    statuses = _signal_statuses(connection, day, now_china()) if statuses is None and limit != 0 else statuses or {}
    type_counts = {kind: 0 for kind in (*sorted(TYPES), 'unknown')}
    unread_counts = dict(type_counts)
    for row in connection.execute('''SELECT type,count(*) total,
            sum(last_seen_at_ms>read_at_ms) unread_count FROM intraday_monitor_event
            WHERE trade_date=? GROUP BY type''', (day,)):
        kind = row['type'] if row['type'] in TYPES else 'unknown'
        type_counts[kind] += row['total']
        unread_counts[kind] += row['unread_count']
    total, unread = sum(type_counts.values()), sum(unread_counts.values())
    where, parameters = _event_where(day, event_type, statuses)
    result = {'date': day, 'items': [],
              'total': total, 'unread_count': unread, 'type': event_type, 'type_counts': type_counts}
    if not with_origins:
        filtered_counts = {kind: count if _event_matches(kind, event_type) else 0 for kind, count in type_counts.items()}
        filtered_unread = sum(count for kind, count in unread_counts.items() if _event_matches(kind, event_type))
        if event_type in SIGNAL_FILTERS:
            filtered_counts = dict.fromkeys(type_counts, 0)
            filtered_unread = 0
            for row in connection.execute(f'''SELECT type,count(*) total,sum(last_seen_at_ms>read_at_ms) unread
                FROM intraday_monitor_event WHERE {where} GROUP BY type''', parameters):
                kind = row['type'] if row['type'] in TYPES else 'unknown'
                filtered_counts[kind] += row['total']
                filtered_unread += row['unread']
        sort_column = 'first_seen_at_ms' if event_type in OPPORTUNITY_TYPES | SIGNAL_FILTERS.keys() | {'strength'} else 'last_seen_at_ms'
        rows = connection.execute(f'''SELECT * FROM intraday_monitor_event WHERE {where}
            ORDER BY {sort_column} DESC,event_id LIMIT ?''', (*parameters, limit)).fetchall()
        return {**result, 'filtered_total': sum(filtered_counts.values()), 'filtered_unread_count': filtered_unread,
                'filtered_type_counts': filtered_counts,
                'items': [{**_setup_fields({}), **_with_signal_status(item, statuses)}
                          for item in _event_views(connection, rows)]}

    indexed = _event_origin_index(connection, day, by_first_seen=limit is None or event_type in OPPORTUNITY_TYPES | {'strength'})
    origin_counts = dict.fromkeys(EVENT_ORIGINS, 0)
    scoped_type_counts = dict.fromkeys(type_counts, 0)
    signal_counts = dict.fromkeys(SIGNAL_FILTERS, 0)
    filtered_total = filtered_unread = 0
    selected = {}
    for row, origins in indexed:
        for key in origins:
            origin_counts[key] += 1
        if origin is not None and origin not in origins:
            continue
        kind = row['type'] if row['type'] in TYPES else 'unknown'
        scoped_type_counts[kind] += 1
        status, _ = statuses.get(row['event_id'], ('active', None))
        for filter_key in SIGNAL_FILTERS:
            signal_counts[filter_key] += _event_matches(kind, filter_key, status)
        if _event_matches(kind, event_type, status):
            filtered_total += 1
            filtered_unread += row['unread']
            if limit is None or len(selected) < limit:
                selected[row['event_id']] = origins
    rows = connection.execute('''SELECT event.* FROM json_each(?) ids
        CROSS JOIN intraday_monitor_event event ON event.event_id=ids.value
        ORDER BY CAST(ids.key AS INTEGER)''', (dumps(list(selected)),)).fetchall() if selected else []
    return {**result, 'origin': origin, 'origin_counts': origin_counts,
            'origin_type_counts': scoped_type_counts, 'signal_counts': signal_counts,
            'filtered_total': filtered_total, 'filtered_unread_count': filtered_unread,
            'items': [{**_with_signal_status(row, statuses), 'monitor_origins': selected[row['event_id']]}
                      for row in _event_views(connection, rows)]}


def _event_today_quote(saved, day, observed_now_ms, *, require_change=True):
    """Keep current sampled quotes separate from the immutable event evidence."""
    result = {'today_change_pct': None, 'today_price': None, 'today_observed_at_ms': None,
              'today_quote_reason': '所选日期没有留存的最新盘中采样；不以提醒时点旧值代替'}
    if saved is None:
        return result
    if saved['trade_date'] != day:
        return {**result, 'today_quote_reason': '最新留存采样状态与所选日期不一致'}
    try:
        quote = json.loads(saved['quote_json'])
    except (TypeError, ValueError):
        quote = None
    if not isinstance(quote, dict):
        return {**result, 'today_quote_reason': '最新留存采样结构无法核验'}
    if quote.get('instrument_id') != saved['instrument_id'] or quote.get('trade_date') != day:
        return {**result, 'today_quote_reason': '最新留存报价的证券或日期与所选记录不一致'}
    stamp = quote.get('received_at_ms')
    time_reason = None
    if type(stamp) is not int or not 0 < stamp <= 9_007_199_254_740_991:
        time_reason = '最新采样接收时间缺失或无效'
    else:
        try:
            stamp_day = datetime.fromtimestamp(stamp / 1000, CHINA).date().isoformat()
            if stamp_day != day:
                time_reason = '最新采样接收时间不属于所选上海日期'
            elif stamp > observed_now_ms + 5_000:
                time_reason = '最新采样接收时间晚于当前服务时间，暂不可核验'
        except (ValueError, OSError, OverflowError):
            time_reason = '最新采样接收时间缺失或无效'
    if time_reason is None:
        result['today_observed_at_ms'] = stamp
    if quote.get('valid') is not True:
        reason = quote.get('reason')
        reason = reason.strip() if isinstance(reason, str) and reason.strip() else '最新一轮报价未通过核验'
        return {**result, 'today_quote_reason': reason + ('；' + time_reason if time_reason else '')}
    change = quote.get('change_pct')
    if (not finite(quote.get('latest_price')) or quote['latest_price'] <= 0
            or require_change and not finite(change)):
        return {**result, 'today_quote_reason': '最新采样价格或涨幅缺失或无效' + ('；' + time_reason if time_reason else '')}
    if time_reason:
        return {**result, 'today_quote_reason': time_reason}
    return {**result, 'today_change_pct': change if finite(change) else None, 'today_price': quote['latest_price'],
            'today_quote_reason': None}


def _completed_close_batch(connection, day, observed_ms):
    return connection.execute('''SELECT config_revision,completed_at_ms,
        json_extract(manifest_json,'$.market_snapshot_id') market_snapshot_id,
        json_extract(manifest_json,'$.primary_snapshot_id') primary_snapshot_id
        FROM intraday_monitor_batch WHERE trade_date=? AND slot_key=?
        AND status IN ('succeeded','partial') AND completed_at_ms<=?
        AND json_extract(manifest_json,'$.publication_state') = ?''',
        (day, SLOTS[-1], observed_ms, 'published')).fetchone()


def _signal_statuses(connection, day, at, *, states=None, confirmed_ids=None):
    """Project live confirmation without changing the original receipts or read version."""
    today = day == at.date().isoformat()
    observed_now_ms = int(at.timestamp() * 1000)
    where, args = _event_where(day, 'strength')
    events = connection.execute(f'''SELECT event_id,instrument_id,type,lower_price,upper_price,last_seen_at_ms
        FROM intraday_monitor_event WHERE {where}''', args).fetchall()
    state_rows = _event_states(connection, events)
    if states is not None:
        states.update({event['instrument_id']: state_rows.get(event['instrument_id']) for event in events})
    proofs = {}
    for row in connection.execute(f'''SELECT event_id,proof.rule_key,
            json_extract(proof.evidence_json,'$.evidence.rules_version') rules_version,
            json_extract(proof.evidence_json,'$.evidence.context') context,
            json_extract(proof.evidence_json,'$.evidence.level_signature') level_signature,
            json_extract(proof.evidence_json,'$.evidence.confirmation') confirmation
        FROM (SELECT event_id FROM intraday_monitor_event WHERE {where}) e
        JOIN intraday_monitor_evidence proof USING(event_id)
        WHERE json_extract(proof.evidence_json,'$.evidence.rules_version') IN (?,?)''', (*args, *CONFIRMED_VERSIONS)):
        proofs.setdefault(row['event_id'], []).append(row)
    # Once the final capture window has ended, today's published daily bars and
    # monitoring settings may already describe the next session's inputs.
    final_at = datetime.fromisoformat(f'{day}T{SLOTS[-1]}').replace(tzinfo=CHINA)
    final_end = final_at + timedelta(seconds=CAPTURE_SECONDS)
    final_start_ms = int(final_at.timestamp() * 1000)
    final_end_ms = int(final_end.timestamp() * 1000)
    final_batch = _completed_close_batch(connection, day, observed_now_ms) if at >= final_at and proofs else None
    past_close = final_batch is not None or at >= final_end
    basis = final_batch
    revision = final_batch['config_revision'] if final_batch else None
    if today and proofs and not past_close:
        basis, revision = _head(connection), _config(connection)['revision']
    latest_batch = connection.execute("""SELECT max(slot_key) FROM intraday_monitor_batch
        WHERE trade_date=? AND status IN ('succeeded','partial','no_change','failed','missed')""",
        (day,)).fetchone()[0] if today and proofs else None
    deadline_clock = at - timedelta(seconds=CAPTURE_SECONDS)
    expected_slot = max((slot for slot in SLOTS if slot <= deadline_clock.strftime('%H:%M')),
                        default='') if today and deadline_clock.date() == at.date() else ''
    required_slot = max(latest_batch or '', expected_slot)
    current = {}
    samples = {}
    for identifier, row in state_rows.items():
        if row['trade_date'] != day:
            continue
        state = json.loads(row['state_json'])
        state = state if isinstance(state, dict) else {}
        quote = _event_today_quote(row, day, observed_now_ms, require_change=False)
        current[identifier] = (row, state, quote)
        # A missing or rejected new capture leaves the previous evaluated sample in state_json.
        last = state.get('last_quote')
        if (isinstance(last, dict) and type(last.get('received_at_ms')) is int
                and (quote['today_price'] is None or last['received_at_ms'] < quote['today_observed_at_ms'])):
            # v2 saved only the fields needed to check sample continuity.
            last = {'trade_date': state.get('trade_date'), 'valid': True, **last}
            previous = _event_today_quote({**row, 'quote_json': dumps(last)}, day, observed_now_ms, require_change=False)
            if previous['today_price'] is not None:
                quote = previous
        weakness = state.get('weakness')
        samples[identifier] = (quote, weakness if isinstance(weakness, dict) else {})
    statuses = {}
    for event in events:
        identifier = event['event_id']
        if today and not SYMBOL.fullmatch(event['instrument_id']):
            statuses[identifier] = ('quiet', '证券身份待核验')
            continue
        event_proofs = proofs.get(identifier, ())
        if event_proofs:
            if event['type'] == 'support_reclaim':
                statuses[identifier] = ('quiet', '支撑回收留档观察')
                continue
            confirmed = [proof for proof in event_proofs if proof['confirmation'] == 'confirmed']
            if not confirmed:
                statuses[identifier] = ('pending', '原确认依据待核验')
                continue
            if confirmed_ids is not None:
                confirmed_ids.add(identifier)
            saved = current.get(event['instrument_id'])
            if saved is None and not today:
                statuses[identifier] = ('pending', '当日曾确认，后续同日规则状态待核验')
                continue
            if saved:
                row, state, quote = saved
                results = []
                level_reason = None
                for proof in confirmed:
                    level = state.get('levels', {}).get(proof['rule_key'], {})
                    if (proof['rules_version'] == state.get('version') and proof['context'] == state.get('context')
                            and proof['level_signature'] == level.get('signature')):
                        results.append(level.get('confirmations', {}).get(event['type']))
                        level_reason = level_reason or level.get('confirmation_reason')
                if past_close and (today or final_batch or row['slot_key'] == SLOTS[-1]):
                    stamp = quote['today_observed_at_ms']
                    if not (final_batch and row['slot_key'] == state.get('slot_key') == SLOTS[-1]
                            and stamp is not None and final_start_ms <= stamp < final_end_ms
                            and stamp <= final_batch['completed_at_ms']):
                        statuses[identifier] = ('pending', quote['today_quote_reason'] or '收盘末档缺少已完成的同股有效采样')
                        continue
                same_settings = ((not today and basis is None)
                                 or (basis and revision == row['config_revision'] and all(
                                     basis[key] and basis[key] == state.get(key)
                                     for key in ('market_snapshot_id', 'primary_snapshot_id'))))
                fresh_slot = row['slot_key'] >= required_slot
                if same_settings and fresh_slot and results and quote['today_price'] is not None and state.get('continuity') != 'interrupted':
                    if 'active' in results:
                        continue
                    if 'faded' in results:
                        statuses[identifier] = ('faded', '已回落原确认区上沿，保留首次确认')
                        continue
                reason = quote['today_quote_reason'] or state.get('confirmation_reason')
                if same_settings and fresh_slot and results:
                    reason = reason or level_reason
            else:
                reason = None
            statuses[identifier] = ('pending', reason or '最新连续样本或原冻结代际待核验')
            continue
        sample = samples.get(event['instrument_id'])
        if today:
            statuses[identifier] = ('quiet', '沿用历史规则原判；未经过当前确认门槛')
        if sample is None:
            continue
        quote, weakness = sample
        price, stamp = quote['today_price'], quote['today_observed_at_ms']
        if price is None or stamp <= event['last_seen_at_ms']:
            continue
        breakout = event['type'] in BREAKOUT_TYPES
        threshold = event['upper_price'] if breakout else event['lower_price']
        weak_since = weakness.get('observed_at_ms')
        if weak_since is None and weakness.get('slot_key') in SLOTS:
            weak_since = int(datetime.fromisoformat(f"{day}T{weakness['slot_key']}:00+08:00").timestamp() * 1000)
        weak_codes = {'pressure_fallback', 'support_breakdown'} if breakout else {'support_breakdown'}
        weak_price = weakness.get('reference_price')
        if price < threshold or (weakness.get('code') in weak_codes and finite(weak_price)
                                 and event['lower_price'] <= weak_price <= event['upper_price']
                                 and type(weak_since) is int and event['last_seen_at_ms'] < weak_since <= stamp):
            statuses[identifier] = ('faded', '已回落关键位下' if breakout else '已跌破支撑下沿')
    return statuses


def _with_signal_status(item, statuses):
    status, reason = statuses.get(item['event_id'], ('active' if item['type'] in OPPORTUNITY_TYPES else 'weak', None))
    return {**item, 'signal_status': status, 'signal_status_reason': reason}


def _event_states(connection, items):
    identifiers = list(dict.fromkeys(item['instrument_id'] for item in items))
    if not identifiers:
        return {}
    return {row['instrument_id']: row for row in connection.execute(
        '''SELECT instrument_id,trade_date,slot_key,config_revision,quote_json,state_json,levels_json FROM intraday_monitor_state
            WHERE instrument_id IN (SELECT value FROM json_each(?))''', (dumps(identifiers),))}


def _event_today_quotes(connection, day, items, observed_now_ms, states):
    """One bounded SQLite lookup for just the event page's distinct instruments."""
    identifiers = tuple(dict.fromkeys(item['instrument_id'] for item in items))
    if not identifiers:
        return items
    states = {**states, **_event_states(connection, [item for item in items if item['instrument_id'] not in states])}
    quotes = {}
    for identifier in identifiers:
        saved = states.get(identifier)
        quote = _event_today_quote(saved, day, observed_now_ms)
        raw = json.loads(saved['quote_json']) if saved and saved['trade_date'] == day else None
        setup = _setup_fields(raw, json.loads(saved['levels_json'])) if isinstance(raw, dict) else _setup_fields({})
        quotes[identifier] = {**quote, **setup}
    return [{**quotes[item['instrument_id']], **item} for item in items]


def read_events(day=None, limit=200, event_type=None, origin=None, *, scope='recent'):
    from .intraday_monitor_close import close_for_stock, monitor_close_generations, read_monitor_close
    from . import intraday_monitor_archive_quote as archive_quote

    at = now_china()
    day = day or at.date().isoformat()
    if not _day(day) or type(limit) is not int or not 1 <= limit <= 500:
        raise HTTPException(422, '提醒日期或数量范围无效')
    if event_type is not None and (not isinstance(event_type, str) or event_type not in EVENT_FILTER_TYPES):
        raise HTTPException(422, '盘中提醒类型无效')
    if origin is not None and (not isinstance(origin, str) or origin not in EVENT_ORIGINS):
        raise HTTPException(422, '盘中提醒监控来源无效')
    if scope not in ('recent', 'day'):
        raise HTTPException(422, '盘中提醒读取范围无效')
    complete_day = scope == 'day'
    with connect() as connection:
        connection.execute('BEGIN')
        observed_now_ms = int(at.timestamp() * 1000)
        states = {}
        statuses = _signal_statuses(connection, day, at, states=states)
        result = _events(connection, day, None if complete_day else limit, event_type, with_origins=True,
                         origin=origin, statuses=statuses)
        items = result['items']
        quote_rows = ([{'instrument_id': symbol} for symbol in dict.fromkeys(row['instrument_id'] for row in items)]
                      if complete_day else items)
        rows = _event_today_quotes(connection, day, quote_rows, observed_now_ms, states)
        head = _head(connection)
        from .recent_limit_reasons import attach_monitor_reasons, retained_basis
        generations = monitor_close_generations(connection, day, head)
        basis = retained_basis(connection, day) if rows else None
        historical = bool(rows) and day < at.date().isoformat()
        receipt = archive_quote.final_receipt(connection, day, observed_now_ms, [r['instrument_id'] for r in rows]) if historical else None
    if historical:
        archived = archive_quote.quotes(receipt) if receipt else {}
        for row in rows:
            if quote := archived.get(row['instrument_id']):
                row.update(quote)
            elif row['today_price'] is None and row['today_observed_at_ms'] is None:
                row['today_quote_reason'] = '所选日期没有可核验的 15:00 末档留存报价'
    closing = read_monitor_close(day, generations, now=at)
    decorated = _decorate([{**row, 'close': close_for_stock(closing, row['instrument_id'])} for row in rows], head)
    attach_monitor_reasons(decorated, basis, day)
    result.update(close_date=day if closing else None, chart_as_of=head['business_date'] if head else None)
    if complete_day:
        facts = {row['instrument_id']: row for row in decorated}
        return {**result, 'scope': scope, 'complete': len(items) == result['filtered_total'],
                'items': [{**_setup_fields(facts[row['instrument_id']]), **row, **_search_fields(row['name'])}
                          for row in items],
                'stock_facts': facts}
    return {**result, 'items': decorated}


def mark_read(payload):
    allowed = ({'event_ids'}, {'event_ids', 'expected_last_seen_at_ms'})
    ids = payload.get('event_ids') if isinstance(payload, dict) and set(payload) in allowed else None
    if (not isinstance(ids, list) or not 1 <= len(ids) <= 200
            or any(not isinstance(value, str) or not 1 <= len(value) <= 100 for value in ids)):
        raise HTTPException(422, '请明确指定1至200条提醒为已读')
    expected = payload.get('expected_last_seen_at_ms')
    versioned = 'expected_last_seen_at_ms' in payload
    if versioned and (not isinstance(expected, dict) or set(expected) != set(ids)
            or any(type(value) is not int or not 0 < value <= 9_007_199_254_740_991
                   for value in expected.values())):
        raise HTTPException(422, '请逐条提交已查看提醒的有效采样版本')
    result = {'updated': 0, 'stale': 0, 'missing': 0, 'already_read': 0}
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        for identifier in dict.fromkeys(ids):
            if not versioned:
                result['updated'] += connection.execute('''UPDATE intraday_monitor_event SET read_at_ms=last_seen_at_ms
                    WHERE event_id=? AND read_at_ms<last_seen_at_ms''', (identifier,)).rowcount
                continue
            # The click acknowledges the exact saved version the user saw. A
            # later capture can append evidence before this transaction starts.
            changed = connection.execute('''UPDATE intraday_monitor_event SET read_at_ms=last_seen_at_ms
                WHERE event_id=? AND last_seen_at_ms=? AND read_at_ms<last_seen_at_ms''',
                (identifier, expected[identifier])).rowcount
            if changed:
                result['updated'] += changed
                continue
            saved = connection.execute('''SELECT last_seen_at_ms,read_at_ms FROM intraday_monitor_event
                WHERE event_id=?''', (identifier,)).fetchone()
            reason = 'missing' if saved is None else 'stale' if saved['last_seen_at_ms'] != expected[identifier] else 'already_read'
            result[reason] += 1
    return result if versioned else {'updated': result['updated']}


def _stock_event_summary(connection, day, event_type=None, statuses=None):
    """Aggregate all saved events for the day; expand only the latest five stocks."""
    where, parameters = _event_where(day, event_type, statuses)
    groups = connection.execute(f'''SELECT instrument_id,count(*) event_count,
        sum(last_seen_at_ms>read_at_ms) unread_count,max(last_seen_at_ms) last_seen_at_ms
        FROM intraday_monitor_event WHERE {where} GROUP BY instrument_id
        ORDER BY last_seen_at_ms DESC,instrument_id''', parameters).fetchall()
    result = {'stock_total': len(groups),
              'unread_stock_count': sum(row['unread_count'] > 0 for row in groups),
              'stock_items': []}
    if not groups:
        return result
    selected = {
        row['instrument_id']: {**dict(row), 'name': '', 'code': row['instrument_id'].split('.')[0],
                               'types': [], 'latest_event_id': None}
        for row in groups[:5]
    }
    type_counts = {identifier: {} for identifier in selected}
    placeholders = ','.join('?' for _ in selected)
    rows = connection.execute(f'''SELECT instrument_id,name,event_id,type,last_seen_at_ms,
        last_seen_at_ms>read_at_ms unread FROM intraday_monitor_event
        WHERE {where} AND instrument_id IN ({placeholders})
        ORDER BY last_seen_at_ms DESC,event_id''', (*parameters, *selected))
    for row in rows:
        stock = selected[row['instrument_id']]
        if stock['latest_event_id'] is None:
            stock.update(name=row['name'], latest_event_id=row['event_id'])
        counts = type_counts[row['instrument_id']]
        kind = row['type']
        entry = counts.setdefault(kind, {'type': kind, 'title': TITLES.get(kind, kind),
                                        'count': 0, 'unread_count': 0})
        entry['count'] += 1
        entry['unread_count'] += row['unread']
    for identifier, stock in selected.items():
        counts = type_counts[identifier]
        stock['types'] = [counts[kind] for kind in sorted(counts)]
    result['stock_items'] = list(selected.values())
    return result


def read_summary(event_type=None):
    if event_type is not None and event_type not in EVENT_FILTER_TYPES:
        raise HTTPException(422, '盘中提醒类型无效')
    at = now_china()
    day = at.date().isoformat()
    with connect() as connection:
        connection.execute('BEGIN')
        config = _config(connection)
        head = _head(connection)
        statuses = _signal_statuses(connection, day, at)
        result = _events(connection, day, 5, event_type, statuses=statuses)
        stocks = _stock_event_summary(connection, day, event_type, statuses)
    result = {**result, 'all_total': result['total'], 'all_unread_count': result['unread_count'],
              'total': result['filtered_total'], 'unread_count': result['filtered_unread_count'],
              'type_counts': result['filtered_type_counts']}
    return {**result, **stocks, 'enabled': config['enabled'], 'server_now_ms': int(at.timestamp() * 1000),
            'chart_as_of': head['business_date'] if head else None,
            'notice': '盘中采样提醒，与盘后收盘确认分别保存'}


def slot_at(at, *, creation=False):
    at = at.astimezone(CHINA)
    for key in reversed(SLOTS):
        scheduled = datetime.fromisoformat(at.date().isoformat() + 'T' + key).replace(tzinfo=CHINA)
        elapsed = (at - scheduled).total_seconds()
        if 0 <= elapsed < (CREATION_SECONDS if creation else CAPTURE_SECONDS):
            return {'key': key, 'scheduled_at': scheduled, 'deadline_at': scheduled + timedelta(seconds=CAPTURE_SECONDS)}
    return None


def _default_event_date(connection, at, head):
    from .observation_display_date import default_display_date

    day = at.date().isoformat()
    saved_event = connection.execute('''SELECT max(trade_date) FROM intraday_monitor_event
        WHERE trade_date<=?''', (day,)).fetchone()[0]
    saved_batch = connection.execute('''SELECT max(trade_date) FROM intraday_monitor_batch
        WHERE trade_date<=? AND status IN ('succeeded','partial') AND valid_count>0 AND purged_at_ms IS NULL''',
        (day,)).fetchone()[0]
    return default_display_date(connection, at, saved_event, saved_batch, (head or {}).get('business_date'))


def _view_revision(connection, at, config, head, latest, worker_alive, scheduler, busy):
    from .intraday_monitor_metadata import METADATA_KEY, POOL_KEY

    keys = [METADATA_KEY, POOL_KEY] if config['scopes']['gainers_30d'] else [METADATA_KEY]
    projections = [tuple(row) for row in connection.execute(f'''SELECT key,updated_at_ms FROM platform_setting
        WHERE key IN ({','.join('?' for _ in keys)}) ORDER BY key''', keys)]
    batch = [latest[key] for key in ('batch_id', 'status', 'completed_at_ms')] if latest else None
    day = at.date().isoformat()
    event_date = _default_event_date(connection, at, head)
    return {'date': day, 'default_event_date': event_date,
        'revision': digest([day, event_date, config['revision'], head, batch, worker_alive,
            scheduler, bool(busy), projections, _plan_members(connection, config, day, head)])}


def read_revision():
    """Probe the date and latest persisted changes without decoding quotes or metadata."""
    at = now_china()
    day = at.date().isoformat()
    with connect() as connection:
        connection.execute('BEGIN')
        config = _config(connection)
        head = _head(connection)
        latest = connection.execute('''SELECT batch_id,status,completed_at_ms FROM intraday_monitor_batch
            WHERE trade_date=? ORDER BY slot_key DESC LIMIT 1''', (day,)).fetchone()
        scheduler = _json(connection, STATUS_KEY, {})
        busy = connection.execute("SELECT 1 FROM job WHERE status='running' LIMIT 1").fetchone()
        return _view_revision(connection, at, config, head, latest, _worker_alive(connection, at), scheduler, busy)


def read_view(view='full'):
    from .intraday_monitor_close import close_for_stock, monitor_close_generations, read_monitor_close

    if view not in ('full', 'summary', 'observation'):
        raise HTTPException(422, '不支持的盘中监控视图')
    detailed = view != 'summary'
    at = now_china()
    day = at.date().isoformat()
    with connect() as connection:
        connection.execute('BEGIN')
        config = _config(connection)
        head = _head(connection)
        universe, counts = _universe(connection, config, day=day, head=head)
        allowed, reason = _preconditions(connection, at)
        worker_alive = _worker_alive(connection, at)
        verified_session = _verified_calendar(_json(connection, CALENDAR_KEY, {}), day)
        latest = connection.execute('''SELECT * FROM intraday_monitor_batch WHERE trade_date=?
            ORDER BY slot_key DESC LIMIT 1''', (day,)).fetchone()
        scheduler = _json(connection, STATUS_KEY, {})
        busy = connection.execute("SELECT job_id,kind FROM job WHERE status='running' LIMIT 1").fetchone()
        version = _view_revision(connection, at, config, head, latest, worker_alive, scheduler, busy)
        # Keep the roster, settings, scheduler and revision on the service clock.
        # Only the opt-in observation view reads evidence from the display session.
        observed = version['default_event_date'] if view == 'observation' else day
        observation_batch = latest if observed == day else connection.execute(
            'SELECT * FROM intraday_monitor_batch WHERE trade_date=? ORDER BY slot_key DESC LIMIT 1',
            (observed,)).fetchone()
        states = {row['instrument_id']: dict(row) for row in connection.execute(
            'SELECT * FROM intraday_monitor_state WHERE trade_date=?', (observed,))} if detailed else {}
        events = _events(connection, observed, 100 if detailed else 0)
        alert_counts = {row[0]: row[1] for row in connection.execute(
            'SELECT instrument_id,count(*) FROM intraday_monitor_event WHERE trade_date=? GROUP BY instrument_id', (observed,))} if detailed else {}
        from .recent_limit_reasons import attach_monitor_reasons, retained_basis
        generations = monitor_close_generations(connection, observed, head) if detailed else ()
        basis = retained_basis(connection, observed) if detailed else None
    closing = read_monitor_close(observed, generations, now=at)
    events['items'] = [{**item, 'close': close_for_stock(closing, item['instrument_id'])} for item in events['items']]
    if head and detailed:
        universe = _names(universe, get_market())
    stocks = []
    for row in universe if detailed else []:
        saved = states.get(row['instrument_id'])
        invalid = None
        if saved and view == 'observation':
            invalid = _event_today_quote(saved, observed, int(at.timestamp() * 1000))['today_quote_reason']
        quote = {'reason': invalid} if invalid else json.loads(saved['quote_json']) if saved else {}
        # A mismatched saved quote cannot attest to its derived levels or weakness either.
        levels = json.loads(saved['levels_json']) if saved and not invalid else []
        evaluated = json.loads(saved['state_json']) if saved and not invalid else {}
        valid = quote.get('valid') is True
        public_levels = [{key: level.get(key) for key in (
            'key', 'kind', 'source_kind', 'source_id', 'revision', 'label', 'lower', 'upper', 'baseline_date', 'price_basis')}
            | {'confirmation_reason': evaluated.get('levels', {}).get(level['key'], {}).get('confirmation_reason')}
            for level in levels]
        stocks.append({**row, 'today_alert_count': alert_counts.get(row['instrument_id'], 0),
                       'close': close_for_stock(closing, row['instrument_id']),
                       'latest_price': quote.get('latest_price') if valid else None,
                       'change_pct': quote.get('change_pct') if valid else None,
                       'last_observed_at_ms': quote.get('received_at_ms'),
                       'source_time_ms': quote.get('source_time_ms'), 'quote_time_ms': None,
                       'state': ('ready' if levels else 'no_level') if valid and not quote.get('reason') else 'unknown' if saved else 'pending',
                       'reason': (quote.get('reason') or (quote.get('monitoring_reason') or '暂无可用提醒价位'
                                  if not levels else None)) if saved else '尚未取得本交易日盘中采样',
                       **_setup_fields(quote, levels),
                       'level_count': len(levels), 'levels': public_levels, 'intraday_weakness': evaluated.get('weakness')})
    state = 'disabled' if not config['enabled'] else 'blocked' if not allowed else 'waiting'
    if not config['enabled']:
        reason = '盘中监控未启用；查看或刷新页面不会采集行情'
    elif busy:
        state, reason = 'delayed', '唯一worker正在执行任务；本轮不会叠加排队或补造错过的报价'
    elif latest and latest['status'] in ('succeeded', 'partial'):
        state, reason = 'ready', '最近采样已保存；仅在真实交易日和指定时段继续'
    elif scheduler.get('date') == day:
        reason = scheduler.get('reason') or reason
    if counts['excluded']:
        state, reason = 'blocked', f'当前范围超过第一版{MAX_STOCKS}只上限，请缩小范围'
        allowed = False
    if config['scopes']['gainers_30d'] and counts.get('gainers_30d') is None:
        reason = counts.get('gainers_reason') or '30日榜前1000范围尚待唯一worker完成本地准备'
        allowed = False
        if config['enabled']:
            state = 'blocked'
    batch = {key: observation_batch[key] for key in ('batch_id', 'trade_date', 'slot_key', 'status', 'started_at_ms',
             'completed_at_ms', 'requested_count', 'valid_count', 'unknown_count', 'level_unknown_count', 'event_count', 'reason')} if observation_batch else None
    if detailed:
        attach_monitor_reasons([*stocks, *events['items']], basis, observed)
    hm = at.strftime('%H:%M')
    return {**version, 'chart_as_of': head['business_date'] if head else None, 'settings': config,
            'server_now_ms': int(at.timestamp() * 1000),
            'in_trading_session': verified_session and ('09:30' <= hm < '11:30' or '13:00' <= hm < '15:00'),
            'status': {'state': state, 'reason': reason, 'worker_alive': worker_alive, 'can_enable': allowed},
            'counts': counts, 'last_batch': batch,
            **({'observation_date': observed, 'view': view} if view == 'observation' else {}),
            **({'stocks': _decorate(stocks, head), 'close_date': observed if closing else None}
               if detailed else {'view': 'summary', 'stocks_deferred': True}),
            'events': {**events, 'items': _decorate(events['items'], head) if detailed else []},
            'retention': {'samples_sessions': storage.SAMPLE_SESSIONS, 'events_sessions': storage.EVENT_SESSIONS},
            'notice': '每10分钟采样；单股报价时间未知，采集时间不等于成交时间。盘中观察不等于收盘确认。'}


def _set_status(connection, day, state, reason):
    value = {'date': day, 'state': state, 'reason': reason}
    if _json(connection, STATUS_KEY, {}) != value:
        _save(connection, STATUS_KEY, value)


def _verified_calendar(calendar, day, *, receipt_date=None):
    sha, days = calendar.get('source_sha256'), calendar.get('days')
    return (calendar.get('date') == (receipt_date or day) and calendar.get('state') == 'ready'
            and calendar.get('source_id') == 'fuyao' and isinstance(days, list) and day in days
            and isinstance(sha, str) and re.fullmatch(r'[a-f0-9]{64}', sha) is not None)


def _prepare_session_plan(day, head, calendar, guard, *, receipt_date=None):
    from .intraday_core_plan import prepare_core_plan

    if not head or not _verified_calendar(calendar, day, receipt_date=receipt_date):
        return
    try:
        prepare_core_plan(day, head, calendar, guard=guard)
    except Exception as error:
        logger.warning('核心计划暂未准备，原盘中监控照常核验 %s', type(error).__name__)


def local_maintenance(*, at=None, monotonic=None):
    """Only the idle worker prepares local projections and resumes bounded cleanup."""
    global _next_maintenance
    clock = time.monotonic() if monotonic is None else monotonic
    if clock < _next_maintenance:
        return
    _next_maintenance = clock + 60
    observed = (at or now_china()).astimezone(CHINA)
    day = observed.date().isoformat()
    from .intraday_service import AUTOMATION_CALENDAR_KEY

    with connect() as connection:
        head = _head(connection)
        config = _config(connection)
        if not head or foreground_pending(connection):
            return
        require_business_unlocked(connection)
        monitor_calendar = _json(connection, CALENDAR_KEY, {})
        observation_calendar = _json(connection, AUTOMATION_CALENDAR_KEY, {}) if config['enabled'] else {}
        calendar = monitor_calendar.get('days', [])
    def guard():
        with connect() as connection:
            if (_head(connection) != head or _config(connection) != config
                    or foreground_pending(connection)):
                raise ValueError('本地监控摘要准备期间行情、范围或任务状态已变化')
            require_business_unlocked(connection)
    from .intraday_core_plan import finalize_core_plans, prepare_core_candidate_facts
    try:
        finalize_core_plans(head, guard=guard)
    except Exception as error:
        logger.warning('核心计划盘后核对稍后继续 %s', type(error).__name__)
    clock_label = observed.strftime('%H:%M')
    if config['legacy_core_plan'] and (observed.weekday() >= 5 or clock_label < '09:25'
            or '11:32' <= clock_label < '13:05' or clock_label >= '15:05'):
        try:
            prepare_core_candidate_facts(guard=guard)
        except Exception as error:
            logger.warning('核心候选历史指标稍后核验 %s', type(error).__name__)
    if config['enabled'] and config['legacy_core_plan']:
        from .intraday_core_plan import prepare_core_seed

        # Warm the published-close work on an idle worker, outside sampling
        # minutes. A dated session still needs the monitor's calendar receipt.
        if observed.weekday() >= 5 or clock_label < '09:25' or clock_label >= '15:05':
            try:
                prepare_core_seed(head, guard=guard)
            except Exception as error:
                logger.warning('核心候选本地预备暂不可用 %s', type(error).__name__)
        receipts = ((CALENDAR_KEY, monitor_calendar), (AUTOMATION_CALENDAR_KEY, observation_calendar))
        current = next((value for _, value in receipts if _verified_calendar(value, day)), None)
        if current:
            _prepare_session_plan(day, head, current, guard)
        elif observed.weekday() < 5 and observed.strftime('%H:%M') < SLOTS[0]:
            previous = head['business_date']
            for key, value in receipts:
                if not _verified_calendar(value, day, receipt_date=previous):
                    continue
                days = value['days']
                if days.index(day) == 0 or days[days.index(day) - 1] != previous:
                    continue

                def guard_preopen():
                    guard()
                    checked_at = now_china().astimezone(CHINA)
                    with connect() as connection:
                        if (checked_at.date().isoformat() != day or checked_at.strftime('%H:%M') >= SLOTS[0]
                                or _json(connection, key, {}) != value):
                            raise ValueError('开盘前使用的原交易日历已变化或准备时段结束')

                _prepare_session_plan(day, head, value, guard_preopen, receipt_date=previous)
                break
    from .intraday_monitor_metadata import ensure_gainers_pool, ensure_metadata
    market = get_market()
    if config['scopes']['gainers_30d']:
        ensure_gainers_pool(market, head, guard=guard)
    with connect() as connection:
        universe, counts = _universe(connection, config, day=day, head=head)
    if not counts['excluded']:
        ensure_metadata(market, head, [row['instrument_id'] for row in universe], guard=guard)
    actual = [value for value in calendar if _day(value) and value <= observed.date().isoformat()]
    if actual:
        receipt = storage.cleanup(calendar, max(actual))
        with connect() as connection:
            previous = _json(connection, 'intraday-monitor-cleanup-v1', {})
            if receipt != previous:
                _save(connection, 'intraday-monitor-cleanup-v1', receipt)


def tick_automatic(*, at=None, monotonic=None):
    """Called in the unique worker after prior authorized schedules, at most /30s."""
    global _next_check
    clock = time.monotonic() if monotonic is None else monotonic
    if clock < _next_check:
        return None
    observed = at or now_china()
    _next_check = clock + aligned_check_delay(observed, 30, SLOTS)
    try:
        local_maintenance(at=observed, monotonic=clock)
    except (OSError, ValueError, HTTPException):
        # Derived display metrics are replaceable. Their failure cannot block
        # valid manual/watchlist monitoring; an unprepared selected rank pool
        # is still rejected explicitly below, never treated as an empty pool.
        with connect() as connection:
            _set_status(connection, observed.date().isoformat(), 'preparing',
                        '部分本地范围或指标摘要尚待准备；缺口保留未知，空闲时继续核验')
    day = observed.astimezone(CHINA).date().isoformat()
    with connect() as connection:
        config = _config(connection)
    if not config['enabled']:
        return None
    slot = slot_at(observed, creation=True)
    if not slot or observed.weekday() >= 5:
        return None
    with connect() as connection:
        allowed, reason = _preconditions(connection, observed)
        if (not allowed or foreground_pending(connection)
                or connection.execute('SELECT 1 FROM intraday_monitor_batch WHERE trade_date=? AND slot_key=?', (day, slot['key'])).fetchone()):
            if not allowed:
                _set_status(connection, day, 'blocked', reason)
            return None
        require_business_unlocked(connection)
        original_head = _head(connection)
    from .automatic_tasks import _calendar
    calendar = _calendar('intraday_monitor', day, observed, setting_key=CALENDAR_KEY)
    def guard_plan():
        with connect() as connection:
            if (_config(connection) != config or _head(connection) != original_head
                    or now_china().astimezone(CHINA).date().isoformat() != day
                    or _json(connection, CALENDAR_KEY, {}) != calendar
                    or foreground_pending(connection)):
                raise ValueError('核心计划准备期间配置、行情、日历或任务已变化')
            require_business_unlocked(connection)
    if config['legacy_core_plan']:
        _prepare_session_plan(day, original_head, calendar, guard_plan)
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        current = now_china()
        if (_config(connection) != config or slot_at(current, creation=True) != slot
                or not _preconditions(connection, current)[0]
                or foreground_pending(connection)):
            return None
        require_business_unlocked(connection)
        if not _verified_calendar(calendar, day):
            _set_status(connection, day, 'calendar_unknown', '当天交易日历未核验或不是交易日，不采集')
            return None
        head = _head(connection)
        universe, counts = _universe(connection, config, day=day, head=head)
        if not universe or counts['excluded'] or config['scopes']['gainers_30d'] and counts['gainers_30d'] is None:
            _set_status(connection, day, 'blocked', '监控股票为空或超过2000只，请调整范围')
            return None
        lines = _lines(connection) if config['manual_enabled'] else []
        rules = _auto_rules(connection, universe) if config['automatic_enabled'] else {}
        key = f'intraday-monitor:{day}:{slot["key"]}'
        if connection.execute('SELECT 1 FROM job WHERE request_key=?', (key,)).fetchone():
            return None
        # All slots share the day's single baseline and latest-state row per stock.
        # A running session must finish on its original rules after an upgrade.
        first_batch = connection.execute('''SELECT coalesce(json_extract(j.parameters_json,'$.rules_version'),?)
            FROM intraday_monitor_batch b JOIN job j USING(job_id)
            WHERE b.trade_date=? ORDER BY b.slot_key LIMIT 1''', (LEGACY_RULES_VERSION, day)).fetchone()
        day_rules_version = first_batch[0] if first_batch else RULES_VERSION
        batch_id, job_id = new_id('monitor'), new_id('job')
        params = {'operation': OPERATION, 'version': VERSION, 'batch_id': batch_id, 'date': day,
                  'slot_key': slot['key'], 'scheduled_at': slot['scheduled_at'].isoformat(),
                  'deadline_at': slot['deadline_at'].isoformat(), 'config': config, 'head': head,
                  'calendar_sha256': calendar['source_sha256'], 'universe': universe, 'lines': lines,
                  'core_plan_version': CORE_PLAN_VERSION, 'automatic_rules': rules, 'rules_version': day_rules_version,
                  'universe_signature': _signature(universe, lines, rules, core_plan=True)}
        connection.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,target_date,requested_by,
            parameters_json,parameters_hash,status,planned_batches,created_at_ms)
            VALUES(?,?,?,'source_check',?,'automatic',?,?,'queued',100,?)''',
            (job_id, key, digest(params), day, dumps(params), digest(params), now_ms()))
        connection.execute('''INSERT INTO intraday_monitor_batch(batch_id,job_id,trade_date,slot_key,config_revision,status,requested_count)
            VALUES(?,?,?,?,?,'queued',?)''', (batch_id, job_id, day, slot['key'], config['revision'], len(universe)))
        tasks.append_event(connection, job_id, 'queued', '已冻结关注池盘中采样；不修改正式日线与跟踪轮次',
                           details={'scheduled_at_ms': int(slot['scheduled_at'].timestamp() * 1000),
                                    'checked_at_ms': int(observed.timestamp() * 1000)})
    return job_id


def _verify_scope(connection, config, parameters):
    core_plan = parameters.get('core_plan_version') == CORE_PLAN_VERSION
    universe, _ = _universe(connection, config, day=parameters['date'] if core_plan else None, head=parameters['head'])
    lines = _lines(connection) if config['manual_enabled'] else []
    rules = _auto_rules(connection, universe) if config['automatic_enabled'] else {}
    if _signature(universe, lines, rules, core_plan=core_plan) != parameters['universe_signature']:
        raise ValueError('关注范围或手动画线已变化，本轮停止且不使用旧规则')


def _capture_guard(connection, job, parameters):
    """Reuse only a stable, SQLite-only scope check on this *same* handle.

    No read transaction spans a request. Every external commit (including
    a heartbeat) invalidates the proof. The write transactions below always
    recompute the full signature under BEGIN IMMEDIATE.
    """
    verified = None

    def version():
        if connection.in_transaction:
            raise RuntimeError('取数期间不能持有数据库事务')
        stamp = connection.execute('PRAGMA data_version').fetchone()
        return (stamp[0], connection.total_changes) if stamp else None

    def guard():
        nonlocal verified
        before = version()
        _guard(connection, job, parameters, _scope_checked=before is not None and before == verified)
        if before != version():
            # A concurrent edit may have landed between the two checks.
            verified = None
            _guard(connection, job, parameters)
        else:
            verified = before
    return guard


def _guard(connection, job, parameters, *, window=True, _scope_checked=False):
    active = connection.execute('SELECT status,lease_owner FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
    if not active or active['status'] != 'running' or active['lease_owner'] != job['lease_owner']:
        raise tasks.TaskCancelled()
    config = _config(connection)
    if config != _legacy_config(parameters['config']) or not config['enabled'] or _head(connection) != parameters['head']:
        raise ValueError('盘中监控设置或已发布行情已变化，本轮停止且不发布旧结果')
    if not _scope_checked:
        _verify_scope(connection, config, parameters)
    require_business_unlocked(connection)
    calendar = _json(connection, CALENDAR_KEY, {})
    if (calendar.get('date') != parameters['date'] or calendar.get('state') != 'ready'
            or calendar.get('source_sha256') != parameters['calendar_sha256'] or parameters['date'] not in calendar.get('days', [])):
        raise ValueError('盘中监控交易日历回执已变化')
    if window:
        observed = now_china()
        if (observed.date().isoformat() != parameters['date']
                or not datetime.fromisoformat(parameters['scheduled_at']) <= observed < datetime.fromisoformat(parameters['deadline_at'])):
            raise ValueError('盘中采样窗口已过期，不补造历史报价')
    return calendar


def _persist_observation(connection, observation, batch_id, stock, quote):
    """Save the original result and each independent frozen level's evidence."""
    day, kind = observation['trade_date'], observation['type']
    symbol = stock['instrument_id']
    if kind not in OPPORTUNITY_TYPES:
        return None
    sources = observation['sources']
    rules_version = sources[0].get('evidence', {}).get('rules_version')
    current = rules_version in CONFIRMED_VERSIONS
    if current:
        keys = {row[0] for row in connection.execute("""SELECT proof.rule_key
            FROM intraday_monitor_event e JOIN intraday_monitor_evidence proof USING(event_id)
            WHERE e.instrument_id=? AND e.trade_date=? AND e.type=?
            AND json_extract(proof.evidence_json,'$.evidence.rules_version')=?
            AND json_extract(proof.evidence_json,'$.evidence.context')=?""",
            (symbol, day, kind, rules_version, sources[0]['evidence']['context']))}
        sources = [source for source in sources if source['rule_key'] not in keys]
        if not sources:
            return None
        observation = {**observation, 'lower': max(source['lower'] for source in sources),
                       'upper': min(source['upper'] for source in sources)}
    elif connection.execute("""SELECT 1 FROM intraday_monitor_event
        WHERE instrument_id=? AND trade_date=? AND type=? LIMIT 1""", (symbol, day, kind)).fetchone():
        return None
    if not current and kind in ('support_reclaim', 'breakout_pullback') and connection.execute("""
        SELECT 1 FROM intraday_monitor_event WHERE instrument_id=? AND trade_date=?
        AND type=? AND lower_price<=? AND upper_price>=? LIMIT 1
        """, (symbol, day, 'support_reclaim' if kind == 'breakout_pullback' else 'breakout_pullback',
              observation['upper'], observation['lower'])).fetchone():
        return None

    identifier = new_id('monitor-event')
    stamp = observation['observed_at_ms']
    connection.execute("""INSERT INTO intraday_monitor_event(event_id,instrument_id,name,trade_date,type,phase,
        lower_price,upper_price,first_seen_at_ms,last_seen_at_ms,confirmed_at_ms,latest_price,change_pct)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (identifier, symbol, stock['name'], day, kind, 'observed', observation['lower'], observation['upper'],
         stamp, stamp, stamp, quote['latest_price'], quote.get('change_pct')))
    for original in sources:
        episode = f'{day}:{symbol}:{original["episode"]}'
        source = {**original, 'episode': f'{episode}:{rules_version}' if current else episode,
                  'sampling_only': True, 'batch_id': batch_id, 'change_pct': quote.get('change_pct')}
        connection.execute("""INSERT INTO intraday_monitor_evidence(receipt_id,event_id,batch_id,rule_key,
            episode,type,phase,observed_at_ms,evidence_json) VALUES(?,?,?,?,?,?,?,?,?)""",
            (new_id('monitor-proof'), identifier, batch_id, source['rule_key'], source['episode'], kind,
            'observed', source['observed_at_ms'], dumps(source)))
    return identifier


def _confirmation_context(parameters, symbol):
    head = parameters['head']
    return digest(['fuyao', head['market_snapshot_id'], head['primary_snapshot_id'],
                   parameters['config']['revision'], parameters['calendar_sha256'],
                   parameters.get('automatic_rules', {}).get(symbol)])


def execute_capture(job):
    parameters = json.loads(job['parameters_json'])
    rules_version = parameters.get('rules_version', LEGACY_RULES_VERSION)
    if (parameters.get('operation') != OPERATION or parameters.get('version') != VERSION
            or parameters.get('core_plan_version') not in (None, CORE_PLAN_VERSION)
            or rules_version not in (LEGACY_RULES_VERSION, *CONFIRMED_VERSIONS)):
        raise ValueError('盘中监控任务操作或冻结版本不受支持')
    batch_id, day = parameters['batch_id'], parameters['date']
    try:
        completed_status = None
        with connect() as connection:
            leased = connection.execute('SELECT status,lease_owner FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
            if not leased or leased['status'] != 'running' or leased['lease_owner'] != job['lease_owner']:
                raise tasks.TaskCancelled()
            batch = connection.execute('SELECT * FROM intraday_monitor_batch WHERE batch_id=? AND job_id=?', (batch_id, job['job_id'])).fetchone()
            if not batch or (batch['trade_date'], batch['slot_key'], batch['config_revision']) != (day, parameters['slot_key'], parameters['config']['revision']):
                raise ValueError('盘中监控批次不存在')
            if batch['status'] in ('succeeded', 'partial', 'no_change', 'failed', 'missed'):
                completed_status = batch['status'] if batch['status'] != 'missed' else 'no_change'
            else:
                calendar_receipt = _guard(connection, job, parameters)
                connection.execute("UPDATE intraday_monitor_batch SET status='running',started_at_ms=coalesce(started_at_ms,?) WHERE batch_id=?", (now_ms(), batch_id))
        if completed_status is not None:
            tasks.finish(job['job_id'], completed_status, '沿用该批次已提交的结果，不重新采集或重新判断',
                         lease_owner=job['lease_owner'])
            return
        market = get_market()
        if market.status().get('snapshot_id') != parameters['head']['market_snapshot_id']:
            raise ValueError('盘中监控使用的已发布行情代际不一致')
        calendar = calendar_receipt['days']
        position = calendar.index(day)
        previous = calendar[position - 1] if position else None
        if previous is None or parameters['head']['business_date'] != previous:
            raise ValueError('前一市场交易日行情尚未发布，本轮不能准备可靠价位')
        universe = _names(parameters['universe'], market)
        symbols = [row['instrument_id'] for row in universe]
        with connect() as connection:
            cached = {row['instrument_id']: json.loads(row['baseline_json']) for row in connection.execute(
                'SELECT * FROM intraday_monitor_baseline WHERE trade_date=? AND market_snapshot_id=?', (day, parameters['head']['market_snapshot_id']))}
            old_states = {row['instrument_id']: dict(row) for row in connection.execute('SELECT * FROM intraday_monitor_state WHERE trade_date=?', (day,))}
            earlier = {row['instrument_id']: json.loads(row['baseline_json']) for row in connection.execute('''
                SELECT b.instrument_id,b.baseline_json FROM intraday_monitor_baseline b
                JOIN (SELECT instrument_id,max(trade_date) day FROM intraday_monitor_baseline WHERE trade_date<? GROUP BY instrument_id) p
                ON b.instrument_id=p.instrument_id AND b.trade_date=p.day''', (day,))}
            official = {}
            for row in connection.execute('''SELECT r.instrument_id,b.* FROM automatic_price_alert_baseline b
                    JOIN automatic_price_alert_rule r USING(rule_id) WHERE b.rule_revision=r.revision'''):
                official[row['instrument_id']] = {**json.loads(row['baseline_json']), 'rule_id': row['rule_id'],
                                                   'rule_revision': row['rule_revision']}
        rules = parameters.get('automatic_rules', {})
        cached = {symbol: value for symbol, value in cached.items()
                  if value.get('rules_version') == rules_version
                  and value.get('configuration_signature') == digest(rules.get(symbol))}
        missing = [symbol for symbol in symbols if symbol not in cached]
        start = calendar[max(0, position - 130)]
        histories = market.history_for_instruments(missing, start=start, end=previous) if missing else {}
        actions = market.actions_for_instruments(symbols)
        histories = annotate_action_coverage(histories, actions)
        with connect() as reader:
            guard = _capture_guard(reader, job, parameters)
            for index, symbol in enumerate(missing):
                if index % 64 == 0:
                    guard()
                cached[symbol] = automatic_baseline(symbol, histories.get(symbol, []), previous_day=previous,
                    calendar=calendar, snapshot=parameters['head']['market_snapshot_id'], rule=rules.get(symbol),
                    saved_baseline=official.get(symbol) or earlier.get(symbol),
                    primary_snapshot=parameters['head']['primary_snapshot_id'])
                cached[symbol]['rules_version'] = rules_version
                cached[symbol]['configuration_signature'] = digest(rules.get(symbol))
            guard()
        manual_by_symbol = {}
        for line in parameters['lines']:
            manual_by_symbol.setdefault(line['instrument_id'], []).append(line)
        prepared, level_unknowns, setups = {}, {}, {}
        for stock in universe:
            symbol = stock['instrument_id']
            baseline = cached[symbol]
            levels = list(baseline['levels']) if parameters['config']['automatic_enabled'] else []
            reasons = [baseline['reason']] if parameters['config']['automatic_enabled'] and baseline['reason'] else []
            if parameters['config']['manual_enabled']:
                selected = manual_by_symbol.get(symbol, [])
                manual, unknowns = manual_levels(selected, previous_day=previous,
                                           actions=actions.get(symbol) if isinstance(actions, dict) else None)
                levels = prefer_manual_levels(levels, manual)
                reasons.extend(item['reason'] for item in unknowns)
            prepared[symbol] = levels
            setups[symbol] = classify_setup(levels, baseline['previous_close'], baseline.get('ma10'))
            level_unknowns[symbol] = list(dict.fromkeys(reasons or ([] if levels else ['暂无可用的手动线或已确认自动价位'])))
        from .source_service import client
        def register_manifest(value):
            with connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                _guard(connection, job, parameters)
                connection.execute('UPDATE intraday_monitor_batch SET manifest_json=? WHERE batch_id=?', (dumps(value), batch_id))
                from .workspace_common import pin
                from .automatic_price_alerts import _baseline_sources
                snapshots = {parameters['head']['primary_snapshot_id']}
                for baseline in cached.values():
                    monitoring = baseline.get('monitoring_baseline')
                    if isinstance(monitoring, dict):
                        snapshots.update(_baseline_sources(monitoring))
                for snapshot in snapshots:
                    pin(connection, snapshot, 'manual', 'intraday-monitor:' + batch_id)
        worker_timing.mark('before_capture')
        saved = storage.recover_prepared(batch_id, day, json.loads(batch['manifest_json']), register_manifest=register_manifest)
        if saved:
            result = storage.load_capture(saved, batch_id, day)
            manifest = saved
        else:
            with connect() as reader:
                guard = _capture_guard(reader, job, parameters)
                result = collect_quotes(symbols, day=day, scheduled_at=datetime.fromisoformat(parameters['scheduled_at']),
                                        deadline_at=datetime.fromisoformat(parameters['deadline_at']), adapter=client('fuyao'),
                                        guard=guard, now=now_china)
                guard()
            manifest = storage.save_capture(batch_id, day, result, calendar=calendar,
                                            generation=parameters['head']['market_snapshot_id'],
                                            primary_snapshot_id=parameters['head']['primary_snapshot_id'],
                                            register_manifest=register_manifest)
        worker_timing.mark('quotes_ready')
        evaluations = {}
        valid = 0
        for stock in universe:
            symbol = stock['instrument_id']
            quote = comparable_quote(result['quotes_by_id'][symbol], cached[symbol])
            symbol_actions = actions.get(symbol) if isinstance(actions, dict) else None
            if rules_version in CONFIRMED_VERSIONS and any(event.get('date') == day for event in symbol_actions or ()):
                quote = {**quote, 'valid': False, 'reason': '观察日存在已知公司行动，暂停原价比较'}
            setup = setups[symbol]
            levels = prepared[symbol]
            eligible = (setup['setup_stage'] in parameters['config'].get('setup_modes', SETUP_MODES)
                        or any(level['source_kind'] == 'manual_line' for level in levels))
            quote = {**quote, **setup, 'monitoring_reason': '；'.join(level_unknowns[symbol]) or None,
                     'level_unknowns': level_unknowns[symbol]}
            valid += int(quote.get('valid') is True)
            old = old_states.get(symbol)
            state = json.loads(old['state_json']) if old and old['config_revision'] == parameters['config']['revision'] else None
            evaluated = evaluate_snapshot(levels if eligible else [], quote, state, trade_date=day,
                                          slot_key=parameters['slot_key'], setup_stage=setup['setup_stage'],
                                          prev_5d_avg_volume=cached[symbol].get('prev_5d_avg_volume'),
                                          ma10=cached[symbol].get('ma10'), rules_version=rules_version,
                                          context=_confirmation_context(parameters, symbol) if rules_version in CONFIRMED_VERSIONS else None)
            if rules_version in CONFIRMED_VERSIONS and evaluated['state'].get('continuity') != 'interrupted':
                evaluated['state'].update({key: parameters['head'][key] for key in ('market_snapshot_id', 'primary_snapshot_id')})
            if evaluated['unknowns']:
                reasons = [item.get('reason', '盘中规则状态待核验') for item in evaluated['unknowns']]
                level_unknowns[symbol] = list(dict.fromkeys([*level_unknowns[symbol], *reasons]))
                quote['monitoring_reason'] = '；'.join(level_unknowns[symbol])
                quote['level_unknowns'] = level_unknowns[symbol]
            evaluations[symbol] = (quote, evaluated)
        core_quotes = {stock['instrument_id']: evaluations[stock['instrument_id']] for stock in universe
                       if 'core_plan' in stock['origins']} if parameters.get('core_plan_version') else {}
        topic_evidence = []
        if core_quotes and (datetime.fromisoformat(parameters['deadline_at']) - now_china()).total_seconds() >= 10:
            from .intraday_core_plan import read_core_topic
            try:
                topic_evidence = read_core_topic(day, parameters['head'])
            except Exception as error:
                logger.warning('核心方向留存证据暂不可读取 %s', type(error).__name__)
        new_events = 0
        worker_timing.mark('before_save')
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            worker_timing.mark('write_locked')
            _guard(connection, job, parameters)
            for symbol in missing:
                connection.execute('''INSERT INTO intraday_monitor_baseline VALUES(?,?,?,?)
                    ON CONFLICT(trade_date,instrument_id) DO UPDATE SET market_snapshot_id=excluded.market_snapshot_id,
                    baseline_json=excluded.baseline_json''',
                    (day, symbol, parameters['head']['market_snapshot_id'], dumps(cached[symbol])))
                from .automatic_price_alerts import _baseline_sources
                from .workspace_common import pin
                owner = 'intraday-monitor-baseline:' + symbol
                connection.execute("DELETE FROM retention_pin WHERE owner_kind='manual' AND owner_id=?", (owner,))
                monitoring = cached[symbol].get('monitoring_baseline')
                snapshots = _baseline_sources(monitoring) if isinstance(monitoring, dict) else set()
                for snapshot in snapshots:
                    pin(connection, snapshot, 'manual', owner)
            for stock in universe:
                symbol = stock['instrument_id']
                quote, evaluated = evaluations[symbol]
                connection.execute('''INSERT INTO intraday_monitor_state VALUES(?,?,?,?,?,?,?,?)
                    ON CONFLICT(instrument_id) DO UPDATE SET trade_date=excluded.trade_date,slot_key=excluded.slot_key,
                    config_revision=excluded.config_revision,state_json=excluded.state_json,quote_json=excluded.quote_json,
                    levels_json=excluded.levels_json,updated_at_ms=excluded.updated_at_ms''',
                    (symbol, day, parameters['slot_key'], parameters['config']['revision'], dumps(evaluated['state']),
                     dumps(quote), dumps(prepared[symbol]), now_ms()))
                for observation in merge_observations(evaluated['observations']):
                    new_events += int(_persist_observation(connection, observation, batch_id, stock, quote) is not None)
            unknown = len(universe) - valid
            status = 'succeeded' if unknown == 0 else 'partial'
            connection.execute('''UPDATE intraday_monitor_batch SET status=?,valid_count=?,unknown_count=?,event_count=?,
                level_unknown_count=?,completed_at_ms=?,reason=? WHERE batch_id=?''',
                (status, valid, unknown, new_events, sum(bool(value) for value in level_unknowns.values()), now_ms(),
                 '部分报价或提醒价位待核验' if unknown or any(level_unknowns.values()) else None, batch_id))
            if core_quotes:
                from .intraday_core_plan import retain_core_quotes
                connection.execute('SAVEPOINT core_plan_evidence')
                try:
                    retain_core_quotes(connection, day, parameters['head'], batch_id, parameters['slot_key'],
                                       core_quotes, topic_evidence=topic_evidence)
                except Exception as error:
                    connection.execute('ROLLBACK TO core_plan_evidence')
                    logger.warning('核心计划采样证据未留存，原盘中结果仍保留 %s', type(error).__name__)
                finally:
                    connection.execute('RELEASE core_plan_evidence')
        worker_timing.mark('committed')
        tasks.finish(job['job_id'], status, f'盘中采样完成：{valid}/{len(universe)}只报价可用，{new_events}张机会卡', lease_owner=job['lease_owner'])
        try:
            storage.cleanup(calendar, day)
        except (OSError, ValueError):
            with connect() as connection:
                tasks.append_event(connection, job['job_id'], 'monitor_cleanup_pending',
                                   '盘中采样已发布；清理保留检查点，由唯一worker空闲时继续', 'warning')
    except (tasks.TaskPaused, tasks.TaskCancelled):
        raise
    except Exception as error:
        with connect() as connection:
            connection.execute("UPDATE intraday_monitor_batch SET status='failed',completed_at_ms=?,reason=? WHERE batch_id=? AND status IN ('queued','running')",
                               (now_ms(), str(error) if isinstance(error, ValueError) else '本轮采样未完成，等待下一时段', batch_id))
        raise
