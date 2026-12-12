"""Read-only pressure watch, separate from signal generation and read receipts.

Use one *published* monitor batch and its frozen roster. The per-security state
is rolling, so an overwritten observation is a gap, never a reason to use a
later quote. No worker I/O, strategy evaluation, membership writes or alerts.
"""
from collections import Counter
from datetime import datetime
import json
import math
import re
from statistics import median

from fastapi import HTTPException

from app.core import connect, digest
from app.services import intraday_monitor as monitor
from app.services.intraday_monitor_rules import (
    CONFIRMATION_TYPES, CONFIRMED_VERSIONS, SLOTS, SOURCE_CLOCK_SKEW_MS, _level_error, _signature, pressure_confirmation_buffer,
)
from app.services.market_rank_distribution import _memberships, _trading_attribute
from app.services.noon_collection import CHINA, finite


VERSION = 'intraday-pressure-watch-v1'
# Display bands. They never enter a frozen monitoring job or change a rule.
MAX_NEAR_PCT = 3
EXTENDED_PCT = 2
SAMPLE_FIELDS = ('batch_id', 'trade_date', 'slot_key', 'status', 'started_at_ms',
                 'completed_at_ms', 'requested_count', 'valid_count', 'unknown_count', 'event_count')


def _stamp(day, slot):
    return int(datetime.fromisoformat(day + 'T' + slot).replace(tzinfo=CHINA).timestamp() * 1000)


def _batch_info(batch):
    if not batch:
        return None
    return {key: batch[key] for key in SAMPLE_FIELDS}


def _timing(day, at, latest, batch, config, head, worker, calendar):
    """Explain the newest task and the last readable sample independently."""
    if day < at.date().isoformat():
        return 'archive', '历史采样，只回看当时的冻结名单', None
    hm = at.strftime('%H:%M')
    if hm < '09:30':
        return 'preopen', '尚未到开盘采样时间', None
    if '11:30' <= hm < '13:00':
        return 'break', '午间休市，不将早盘末档作为当前报价', None
    if hm >= '15:00':
        return 'closed', '已收盘，盘中采样与正式收盘分开核对', None
    if not config['enabled']:
        return 'disabled', '采集已关闭，已有采样只作回看', None
    if not worker:
        return 'offline', '采集进程离线，暂时无法更新', None
    if not monitor._verified_calendar(calendar, day):
        return 'waiting', '尚无监控交易日核验回执，等待有效采样', None
    if '13:00' <= hm < '13:10':
        return 'waiting', '午后首档为 13:10，等待新采样', None
    due = max(key for key in SLOTS if key <= hm)
    if latest and latest['slot_key'] == due and latest['status'] in ('queued', 'running'):
        return 'collecting', '本档采样尚未完成', None
    if not batch or batch['slot_key'] != due or batch['batch_id'] != latest['batch_id']:
        return ('waiting', '等待本档采样发布', None) if not batch else ('expired', '本档未取得新样本，只回看旧档', None)
    if (head != batch['basis'] or config['revision'] != batch['config_revision']
            or calendar['source_sha256'] != batch['calendar_hash']):
        return 'changed', '行情或采集设置已变更，等待按新口径采样', None
    end = _stamp(day, due) + 600_000
    return 'current', '本档已发布，报价是离散采样', end


def _frozen(batch, day, now):
    """Bind the manifest, frozen job and batch before considering any stock."""
    if not batch:
        return None
    params = json.loads(batch['parameters_json'])
    manifest = json.loads(batch['manifest_json'])
    slot = batch['slot_key']
    if (not isinstance(params, dict) or not isinstance(manifest, dict)
            or slot not in SLOTS or batch['trade_date'] != day
            or batch['parameters_hash'] != digest(params)
            or params.get('date') != day or params.get('slot_key') != slot
            or params.get('operation') != monitor.OPERATION or params.get('version') != monitor.VERSION
            or params.get('rules_version') not in CONFIRMED_VERSIONS
            or batch['batch_id'] != params.get('batch_id') or batch['purged_at_ms'] is not None
            or manifest.get('publication_state') != 'published'
            or not isinstance(params.get('config'), dict)
            or params['config'].get('revision') != batch['config_revision']
            or not isinstance(params.get('head'), dict)
            or not isinstance(params.get('automatic_rules', {}), dict)
            or not params.get('calendar_sha256') or not params.get('universe_signature')):
        return None
    head = params['head']
    if (not monitor._day(head.get('business_date')) or head['business_date'] >= day
            or any(not head.get(key) or head[key] != manifest.get(key)
                   for key in ('primary_snapshot_id', 'market_snapshot_id'))):
        return None
    universe = params.get('universe')
    if (not isinstance(universe, list) or not 1 <= len(universe) == batch['requested_count'] <= monitor.MAX_STOCKS
            or any(not isinstance(row, dict) or not isinstance(row.get('instrument_id'), str)
                   or not monitor.SYMBOL.fullmatch(row['instrument_id']) for row in universe)
            or len({row['instrument_id'] for row in universe}) != len(universe)):
        return None
    lines, rules = params.get('lines'), params.get('automatic_rules')
    if (not isinstance(lines, list) or any(not isinstance(line, dict) for line in lines)
            or any(not isinstance(row.get('origins'), list) for row in universe)
            or monitor._signature(universe, lines, rules,
                                  core_plan=params.get('core_plan_version') == monitor.CORE_PLAN_VERSION)
            != params['universe_signature']):
        return None
    start = _stamp(day, slot)
    completed = batch['completed_at_ms']
    if (type(completed) is not int or not start <= completed <= now
            or not start <= completed < start + monitor.CAPTURE_SECONDS * 1000 + SOURCE_CLOCK_SKEW_MS):
        return None
    return params


def _checked_quote(saved, params, batch):
    """A valid quote must belong to this stock, session and price generation."""
    head, day = params['head'], params['date']
    if (saved is None or saved['trade_date'] != day or saved['slot_key'] != params['slot_key']
            or saved['config_revision'] != batch['config_revision']):
        return None
    quote = json.loads(saved['quote_json'])
    if (not isinstance(quote, dict) or quote.get('instrument_id') != saved['instrument_id']
            or quote.get('trade_date') != day or quote.get('valid') is not True
            or quote.get('price_basis') != 'none' or quote.get('reason')
            or quote.get('quality') not in ('quote_time', 'batch_time_only')
            or not isinstance(quote.get('source_sha256'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', quote['source_sha256'])):
        return None
    start = _stamp(day, params['slot_key'])
    received, source = quote.get('received_at_ms'), quote.get('source_time_ms')
    if (type(received) is not int or type(source) is not int
            or not start <= received <= batch['completed_at_ms']
            or received >= start + monitor.CAPTURE_SECONDS * 1000
            or not start - 120_000 <= source <= received + SOURCE_CLOCK_SKEW_MS):
        return None
    comparison = quote.get('previous_close_comparison')
    if (not isinstance(comparison, dict) or comparison.get('snapshot_id') != head['market_snapshot_id']
            or comparison.get('model') != 'published-previous-close-agreement-v1'
            or comparison.get('source_previous_close') != quote.get('previous_close')
            or comparison.get('baseline_date') != head['business_date']
            or not finite(comparison.get('published_previous_close'))
            or not all(finite(quote.get(key)) and quote[key] > 0 for key in
                       ('latest_price', 'previous_close', 'high', 'low', 'open', 'volume', 'turnover'))
            or abs(comparison['published_previous_close'] - quote['previous_close']) > .005 + 1e-9
            or not finite(quote.get('change_pct'))
            or abs((quote['latest_price'] / quote['previous_close'] - 1) * 100 - quote['change_pct']) > .001
            or not quote['low'] <= quote['open'] <= quote['high']
            or not quote['low'] <= quote['latest_price'] <= quote['high']):
        return None
    return quote


def _pressure_levels(saved, quote, params):
    """Inspect only levels that passed the worker's setup and identity gates."""
    state = json.loads(saved['state_json'])
    levels = json.loads(saved['levels_json'])
    day, head = params['date'], params['head']
    if (not isinstance(state, dict) or not isinstance(levels, list)
            or state.get('version') != params['rules_version'] or state.get('trade_date') != day
            or state.get('slot_key') != params['slot_key'] or state.get('continuity') == 'interrupted'
            or state.get('context') != monitor._confirmation_context(params, saved['instrument_id'])
            or any(state.get(key) != head[key] for key in ('primary_snapshot_id', 'market_snapshot_id'))
            or not isinstance(state.get('last_quote'), dict) or not isinstance(state.get('levels'), dict)
            or any(state['last_quote'].get(key) != quote[key] for key in (
                'instrument_id', 'latest_price', 'source_time_ms', 'received_at_ms', 'source_sha256'))):
        return []
    keys = Counter(level['key'] for level in levels if isinstance(level, dict) and isinstance(level.get('key'), str))
    price = quote['latest_price']
    retained = []
    for level in levels:
        if (_level_error(level, day) or level['kind'] != 'resistance'
                or level['baseline_date'] != head['business_date'] or keys[level['key']] != 1):
            continue
        observed = state['levels'].get(level['key'])
        if not isinstance(observed, dict) or observed.get('signature') != _signature(level):
            continue
        upper = level['upper']
        delta = (price / upper - 1) * 100
        if not math.isfinite(delta):
            continue
        confirmations = observed.get('confirmations')
        emitted = observed.get('emitted')
        if (not isinstance(confirmations, dict) or not isinstance(emitted, list)
                or any(name not in CONFIRMATION_TYPES or name not in emitted
                       or status not in ('active', 'pending', 'faded') for name, status in confirmations.items())):
            continue
        confirmed = 'active' in confirmations.values()
        # Use only the sampled weakness marker for the same pressure line.
        # A cumulative intraday high can't prove a crossing and reversal.
        weakness = state.get('weakness')
        fell = (not confirmed and ('faded' in confirmations.values()
                or (isinstance(weakness, dict) and weakness.get('code') == 'pressure_fallback'
                    and state.get('weakness_rule_key') == level['key'] and weakness.get('reference_price') == upper)))
        stage = ('faded' if fell else 'extended' if delta > EXTENDED_PCT + 1e-9 else
                 'held' if confirmed else 'over' if price > upper else
                 'near' if delta >= -MAX_NEAR_PCT - 1e-9 else 'below')
        retained.append({
            'key': level['key'], 'label': level.get('label'), 'source_kind': level['source_kind'],
            'identity': digest([saved['instrument_id'], observed['signature']]),
            'lower': level['lower'], 'upper': upper, 'distance_pct': round(delta, 6), 'stage': stage,
            'confirmation_floor': upper + pressure_confirmation_buffer(upper),
            'streak': observed.get('pressure_streak'), 'confirmed': confirmed,
            'reason': observed.get('confirmation_reason') or state.get('confirmation_reason'),
        })
    return retained


def _topic_context(market, params, changes, candidates):
    """Compare valid quotes from the same batch against the preceding close's members."""
    basis = params['head']
    day = basis['business_date']
    unavailable = {'groups': [], 'classified': None,
                   'reason': '前一交易日的行业题材名单或行情版本无法核验，未使用当前归属回填'}
    if not candidates or not callable(getattr(market, 'reference', None)):
        return unavailable
    try:
        status = market.status()
        members, receipt = _memberships(market, status, market.reference(), day, params['universe'],
                                        include_classifications=day != status.get('data_end'))
        if (receipt.get('state') not in ('dated_partial', 'current_business_partial')
                or receipt.get('snapshot_day') != day
                or receipt.get('snapshot_id') != basis['market_snapshot_id']
                or status.get('snapshot_id') != market.status().get('snapshot_id')):
            return unavailable
    except (HTTPException, OSError, ValueError, KeyError):
        return unavailable
    roster = {stock['instrument_id'] for stock in params['universe']}
    groups = {}
    classified = set()
    for symbol in roster:
        for tag in members.get(symbol, ()):
            kind = tag.get('kind')
            observed = tag.get('source_observed_date')
            if (kind not in ('industry', 'concept') or _trading_attribute(tag)
                    or not monitor._day(observed) or observed > day or not tag.get('topic_id')):
                continue
            identity = (tag.get('source'), kind, tag['topic_id'])
            group = groups.setdefault(identity, {'members': set(), 'labels': set()})
            group['members'].add(symbol)
            group['labels'].add((tag.get('name'), observed))
    references = {row['instrument_id']: row for row in candidates}
    output = []
    # A common ordinal refers to one verified topic identity, never to a name.
    for key, group in sorted(groups.items()):
        if len(group['labels']) != 1:
            continue
        ids = group['members']
        classified.update(ids)
        linked = ids.intersection(references)
        if not linked:
            continue
        values = [changes[symbol] for symbol in ids if symbol in changes]
        name, observed = next(iter(group['labels']))
        count = len(values)
        up = sum(v > 0 for v in values)
        down = sum(v < 0 for v in values)
        center = median(values) if values else None
        strength = ('unknown' if count < 3 else 'strong' if center > 0 and 2 * up > count else
                    'weak' if center < 0 and 2 * down > count else 'mixed')
        for symbol in linked:
            references[symbol]['group_ids'].append(len(output))
        output.append({'topic_id': key[2], 'kind': key[1], 'source': key[0], 'name': name,
                       'source_observed_date': observed, 'members': len(ids), 'valid': count, 'up': up,
                       'down': down, 'median_pct': center, 'strength': strength})
    return {'groups': output, 'classified': len(classified),
            'reason': None if output else '所选股票没有可核对的前日行业题材样本'}


def _project(params, states, batch):
    changes = {}
    items = []
    # An absent level isn't proof of a previous lower price. Keep only verified
    # below-band fingerprints for the next visible, adjacent-slot comparison.
    below = []
    with_level = 0
    tallies = Counter()
    for stock in params['universe']:
        symbol = stock['instrument_id']
        saved = states.get(symbol)
        quote = _checked_quote(saved, params, batch)
        if not quote:
            tallies['unavailable' if not saved else 'unverified'] += 1
            continue
        changes[symbol] = quote['change_pct']
        levels = _pressure_levels(saved, quote, params)
        if not levels:
            tallies['no_pressure'] += 1
            continue
        with_level += 1
        below.extend(row['identity'] for row in levels if row['stage'] == 'below')
        levels = [row for row in levels if row['stage'] != 'below']
        if not levels:
            tallies['outside'] += 1
            continue
        vwap = quote['turnover'] / quote['volume']
        item = {field: stock.get(field) for field in (
            'instrument_id', 'name', 'code', 'origins', 'strategy_count', 'gainers_rank', 'gainers_basis_date',
            'gainers_return_pct')}
        item.update({field: quote.get(field) for field in (
            'latest_price', 'change_pct', 'previous_close', 'high', 'open', 'setup_stage', 'setup_label',
            'source_time_ms', 'received_at_ms', 'quality')})
        # A missing confirmation prerequisite does not erase a verified quote.
        item.update(levels=levels, group_ids=[], vwap=vwap if math.isfinite(vwap) else None,
                    from_high_pct=(quote['latest_price'] / quote['high'] - 1) * 100)
        items.append(item)
    coverage = {key: tallies[key] for key in ('unavailable', 'unverified', 'no_pressure', 'outside')}
    coverage.update(requested=len(params['universe']), verified=len(changes), comparable=with_level)
    return items, changes, coverage, below


def read_pressure(day=None):
    at = monitor.now_china()
    today = at.date().isoformat()
    now = int(at.timestamp() * 1000)
    if day is not None and (not monitor._day(day) or day > today):
        raise HTTPException(422, '请选择不晚于服务当日的监控日期')
    with connect() as db:
        db.execute('BEGIN')
        head = monitor._head(db)
        day = day or monitor._default_event_date(db, at, head) or today
        config = monitor._config(db)
        worker = monitor._worker_alive(db, at)
        calendar = monitor._json(db, monitor.CALENDAR_KEY, {})
        latest = db.execute('''SELECT * FROM intraday_monitor_batch WHERE trade_date=?
                               ORDER BY slot_key DESC LIMIT 1''', (day,)).fetchone()
        selected = db.execute("""SELECT b.*, j.parameters_json, j.parameters_hash
            FROM intraday_monitor_batch b JOIN job j USING(job_id)
            WHERE b.trade_date=? AND b.status IN ('succeeded','partial')
            ORDER BY b.slot_key DESC LIMIT 1""", (day,)).fetchone()
        batch = dict(selected) if selected else None
        params = _frozen(batch, day, now)
        states = {row['instrument_id']: row for row in db.execute('''SELECT * FROM intraday_monitor_state
            WHERE trade_date=? AND slot_key=? AND config_revision=?''',
            (day, batch['slot_key'], batch['config_revision']))} if params else {}
    if params:
        batch['basis'] = params['head']
        batch['calendar_hash'] = params['calendar_sha256']
    mode, reason, expires = _timing(day, at, latest, batch if params else None, config, head, worker, calendar)
    result = {'version': VERSION, 'date': day, 'server_now_ms': now, 'expires_at_ms': expires, 'mode': mode,
              'reason': reason, 'latest_task': _batch_info(latest), 'sample': _batch_info(batch) if params else None,
              'basis_date': params['head']['business_date'] if params else None,
              'max_near_pct': MAX_NEAR_PCT, 'extended_pct': EXTENDED_PCT, 'price_basis': 'none',
              'watch_context': digest([params['config']['revision'], params['head'],
                                       params['rules_version'], params['universe_signature']]) if params else None,
              'items': [], 'below': [], 'coverage': None, 'topics': None, 'gap': None}
    if not params:
        result['gap'] = ('该日没有已发布的采样批次' if not batch else '该档冻结名单、行情版本或来源留档未能核实')
        return result
    items, changes, coverage, below = _project(params, states, batch)
    if mode == 'current':
        result['below'] = below
    result['coverage'] = coverage
    if not changes:
        result['mode'] = mode if mode != 'current' else 'unavailable'
        result['expires_at_ms'] = None
        if result['mode'] == 'unavailable':
            result['reason'] = '当前批次报价无法核实，暂停页内提示'
        result['gap'] = ('原价位状态未保留或已被后日覆盖，可到当日提醒查看首次触发依据'
                         if not states else '该档没有可核验的同日同股报价')
    if items:
        try:
            market = monitor.get_market()
            result['topics'] = _topic_context(market, params, changes, items)
            items = monitor._names(items, market)
        except (HTTPException, OSError, ValueError, KeyError):
            # A missing name or unavailable dated classification cannot erase
            # an independently verified, published original-price comparison.
            result['topics'] = {'groups': [], 'classified': None, 'reason': '行情目录不可读，归属待核验'}
            for item in items:
                item['group_ids'] = []
        from .recent_limit_reasons import attach_monitor_reasons
        attach_monitor_reasons(items, params['head']['market_snapshot_id'], day)
        result['items'] = [{**item, **monitor._search_fields(item.get('name'))} for item in items]
    return result
