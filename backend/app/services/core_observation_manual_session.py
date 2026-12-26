"""Read one date's immutable manual observations and summarize their coverage."""
from bisect import bisect_right
from collections import defaultdict
from datetime import datetime, timedelta
from hashlib import sha256
import json

from app.core import connect, digest, get_market
from app.services.chart_read_cache import ChartReadCache
from app.services import core_observation_manual as manual, core_observation_sampling as sampling
from app.services import core_observation_manual_auction as auction_scope
from app.services import core_observation_hot as hot
from app.services import core_observation_manual_auction_reading as auction_reading
from app.services import core_observation_manual_reading as reading, core_observation_manual_levels as levels_review
from app.services import core_observation_manual_sample_levels as sample_levels
from app.services.core_observation_manual_history import read_prior_movement
from app.services.intraday_monitor_close import close_for_stock, monitor_close_generations, read_monitor_close
from app.services.noon_collection import finite


def _iso(stamp):
    return datetime.fromtimestamp(stamp / 1000, manual.CHINA).isoformat() if type(stamp) is int else None


def _at(day, hhmm):
    return datetime.fromisoformat(f'{day}T{hhmm}:00').replace(tzinfo=manual.CHINA)


def _coverage(expected, observed):
    return {'expected': expected, 'observed': observed,
            'missing': expected - observed if expected is not None else None}


def _sample(row):
    if row is None:
        return {'state': 'unknown', 'reason': '本档未留存有效报价格式', 'sampled_at': None, 'clock_quality': None,
                'change_pct': None, 'price': None, 'previous_close': None, 'source_sha256': None}
    quote, state = json.loads(row['quote_json']), json.loads(row['state_json'])
    valid = state['valid']
    stamp = (row['quote_time_ms'] or row['source_time_ms']) if valid else None
    return {'state': 'observed' if valid else 'unknown', 'reason': None if valid else quote.get('reason') or state['reason'],
            'received_at_ms': row['received_at_ms'] if valid else None,
            'sampled_at': _iso(stamp), 'clock_quality': state['clock_quality'], 'source_id': state.get('source_id') if valid else None,
            'continuity': state.get('continuity'), 'open': quote.get('open') if valid else None,
            'price_basis': quote.get('price_basis') if valid and quote.get('source_id') == state.get('source_id')
                and quote.get('trade_date') == state.get('trade_date')
                and quote.get('instrument_id') == row['instrument_id'] else None,
            'source_sha256': quote.get('source_sha256'),
            **{key: quote.get(key) if valid else None for key in ('change_pct', 'previous_close')},
            'price': quote.get('latest_price') if valid else None}


def _auction(day, now, market_day, receipt, intended, scope, *, verified_preview=False):
    saved, snapshot, other = scope
    if not saved:
        state, reason = 'waiting', '09:25集合竞价结束，等待09:26至09:30前记录来源确认的终态'
        if market_day is False:
            state, reason = 'closed', '当日休市'
        elif not intended[0]['auction_enabled']:
            state, reason = 'disabled', '当日09:25前未保存核心竞价授权'
        elif not intended[1]['items']:
            state, reason = 'empty_pool', '09:25前手动池为空'
        elif other:
            state, reason = 'shared_unbound', '全局已有原任务，未冻结本手动池的归属，不另发竞价请求'
        elif now >= _at(day, '09:30'):
            state, reason = 'missed', ('当天没有合法终态留档；可能错过窗口、唯一worker忙碌或授权已改变' if receipt
                else '当日交易日历或竞价窗口缺证，未留存手动池竞价')
        preview = (state == 'waiting' and now.date().isoformat() == day
                   and (market_day is True or verified_preview))
        items = [{**member, 'auction': {'state': 'unknown', 'reason': reason}}
                 for member in intended[1]['items']] if preview else []
        return {'state': state, 'reason': reason, 'as_of': None, 'source_snapshot_id': None,
                'preview': preview, 'coverage': _coverage(len(items) if preview else None, 0),
                'groups': intended[1]['groups'] if preview else [], 'items': items}
    return _saved_auction(day, now, saved, snapshot, other)


def _saved_auction(day, now, saved, snapshot, other):
    proof = json.loads(saved['scope_json'])
    params = json.loads(saved['parameters_json'])
    frozen_range = auction_scope.frozen_range(saved, proof, params)
    available, stamp = {}, None
    if snapshot:
        from app.services.core_observation_auction import _validated_auction
        try:
            value = _validated_auction(snapshot)
            if value['date'] != day or value['quotes']['units']['auction_price'] != 'CNY':
                raise ValueError('竞价原件日期或价格单位与本日不一致')
            available = {item['instrument_id']: item for item in value['quotes']['items']}
            stamp = value['quotes']['source_timestamp'].get('time') or value['collected_end_at']
        except (KeyError, TypeError, ValueError):
            pass
    state, reason = 'pending', '等待原冻结竞价任务完成'
    deadline = _at(day, '09:30')
    if saved['run_state'] == 'skipped':
        state, reason = 'closed', saved['run_reason'] or '来源确认当日休市'
    elif saved['run_state'] == 'waiting_retry' and now < deadline:
        reason = saved['run_reason'] or '来源终态未就绪，等待原任务窗口内重试'
    elif saved['status'] in ('failed', 'paused', 'cancelled', 'no_change') or now >= deadline:
        state, reason = 'missed', saved['run_reason'] or saved['error_summary'] or '原任务没有留存合法终态竞价'
    if other:
        state, reason = 'unknown', '原竞价正文已按留存期限清理'
    if snapshot and not available:
        state, reason = 'unknown', '原竞价终态身份、时钟或来源原件待核'
    items = []
    for member in proof['members']:
        symbol = member['instrument_id']
        item = available.get(symbol, {})
        valid = item.get('state') == 'observed' and finite(item.get('auction_pct')) and finite(item.get('auction_price'))
        scope = ('included' if symbol in frozen_range['included_ids'] else 'outside') if frozen_range else 'unknown'
        gap = ('全局竞价原冻结范围优先，未覆盖此股' if scope == 'outside'
               else item.get('reason') or (reason if not available else '本股缺少可核验的终态报价'))
        items.append({**member, 'auction': {
            'scope_state': scope, 'state': 'observed' if valid else 'unknown', 'reason': None if valid else gap,
            'observed_at': stamp if valid else None, 'clock_quality': 'batch_time_only' if valid else None,
            **{key: item.get(key) if valid else None for key in ('auction_price', 'auction_pct', 'pre_close_price')}}})
    valid_count = sum(item['auction']['state'] == 'observed' for item in items)
    if available:
        state = 'available' if valid_count == len(items) else 'partial'
        reason = None if state == 'available' else '部分股票未被原范围覆盖或没有可核验终态报价'
    return {'state': state, 'reason': reason, 'as_of': stamp,
            'source_snapshot_id': snapshot['snapshot_id'] if snapshot and available else None,
            'coverage': _coverage(len(items), valid_count), 'groups': proof['groups'], 'items': items}


def _follows(row, previous):
    cadence = row.get('interval_minutes', manual.INTERVAL_MINUTES)
    positions = sampling.SLOT_POSITIONS if cadence == 1 else sampling.MANUAL_POSITIONS
    return (cadence == previous.get('interval_minutes', manual.INTERVAL_MINUTES)
        and row['slot'] != '13:00' and row['slot'] in positions and previous['slot'] in positions
        and positions[row['slot']] == positions[previous['slot']] + 1)


def _positive(records):
    valid = [item for item in records if finite(item['change_pct'])]
    first = next((item for item in valid if item['change_pct'] > 0), None)
    if first is None:
        return None, 'not_seen' if valid else 'unknown'
    index = records.index(first)
    predecessor = records[index - 1] if index else None
    has_previous = (predecessor is not None and finite(predecessor['change_pct'])
        and predecessor['previous_close'] == first['previous_close']
        and _follows(first, predecessor))
    complete = has_previous and all(finite(item['change_pct'])
        and item['previous_close'] == first['previous_close'] for item in records[:index])
    return first['slot'], 'observed_after_nonpositive' if complete else 'first_seen'


def _stock_facts(records, close, raw=None):
    first_slot, first_state = _positive(records)
    quotes = [row for row in records if finite(row['price'])]
    recent = quotes[-1] if quotes else {}
    official = close and finite(close['price'])
    end_price = close['price'] if official else recent.get('price')
    end_slot = '15:00' if official else recent.get('slot')
    peak = max(quotes, key=lambda row: row['price'], default=None)
    pullback = None
    raw = raw or {}
    anchor = recent.get('previous_close')
    same_basis = bool(recent.get('source_id') and _positive_price(anchor)
        and all(row.get('previous_close') == anchor and row.get('source_id') == recent['source_id'] for row in quotes))
    close_comparable = bool(official and raw.get('prev_close') == anchor and _positive_price(anchor)
        and raw.get('source', 'fuyao') == recent.get('source_id'))
    if peak and end_price is not None and same_basis and (not official or close_comparable):
        pullback = {'peak_price': peak['price'], 'peak_slot': peak['slot'], 'end_price': end_price, 'end_slot': end_slot,
            'change_pct': min(0.0, (end_price / peak['price'] - 1) * 100),
            'basis': 'official_close' if official else 'last_sample'}
    level_row = next((row for row in reversed(records) if 'levels' in row), {})
    level_price = end_price if (not official or close_comparable) and level_row is recent else None
    line = _frozen_line(level_row, 'resistance')
    support = _level_result(_frozen_line(level_row, 'support'), level_price, end_slot, relation='below')
    resistance = _level_result(line, level_price, end_slot, relation='above')
    if (resistance['state'] == 'above' and official
            and any(row['price'] <= line['price'] and row.get('source_id') == recent['source_id']
                and row.get('previous_close') == anchor and _same_line(line, _frozen_line(row, 'resistance'))
                for row in quotes)):
        resistance['state'] = 'crossed_at_close'
    return {'sampled_at': recent.get('sampled_at'), 'clock_quality': recent.get('clock_quality'), 'price': recent.get('price'),
            'change_pct': recent.get('change_pct'), 'first_positive_slot': first_slot, 'first_positive_state': first_state,
            'close': close, 'pullback': pullback, 'support': support, 'resistance': resistance}


def _level_result(level, price, slot, *, relation):
    if not level:
        return {'state': 'unknown', 'reason': '未留存采样前已冻结的同口径手动画线'}
    if price is None:
        return {'state': 'unknown', 'reason': '缺少可比较的未复权样本或正式收盘', **level}
    state = 'below' if price < level['price'] else 'above' if price > level['price'] else 'at'
    return {'state': state, 'reason': None, 'ref_type': 'manual_' + ('support' if relation == 'below' else 'resistance'),
            **level, 'observed_price': price, 'observed_slot': slot}


def _positive_price(value):
    return finite(value) and value > 0


def _frozen_line(row, kind):
    line = (row.get('levels') or {}).get(kind)
    if (not isinstance(line, dict) or line.get('price_basis') != 'none'
            or not _positive_price(line.get('price')) or not line.get('annotation_id')
            or type(line.get('revision')) is not int or type(line.get('frozen_at_ms')) is not int
            or type(line.get('updated_at_ms')) is not int or line['updated_at_ms'] > line['frozen_at_ms']):
        return None
    sampled_at = row.get('sampled_at')
    if sampled_at and line['updated_at_ms'] > manual.timestamp(datetime.fromisoformat(sampled_at)):
        return None
    return line


def _same_line(left, right):
    return left is not None and right is not None and all(
        left[key] == right[key] for key in ('annotation_id', 'revision', 'price', 'updated_at_ms'))


def _level_observation(kind, line, price, earlier):
    if line is None:
        return None
    reference = line['price']
    state = 'unknown'
    witness = None
    if _positive_price(price):
        state = 'below' if price < reference else 'above' if price > reference else 'at'
        if state == 'above' and earlier:
            point = min(earlier, key=lambda item: item['price'])
            if point['price'] <= reference:
                state = ('recovered' if point['price'] < reference else 'bounced') if kind == 'support' else 'breakout'
                witness = point
        elif state == 'below' and earlier:
            point = max(earlier, key=lambda item: item['price'])
            if point['price'] >= reference:
                state = 'broken' if kind == 'support' else ('failed_breakout' if point['price'] > reference else 'rejected')
                witness = point
    return {'state': state, 'price': reference, 'annotation_id': line['annotation_id'],
            'evidence_slot': witness.get('slot') if witness else None,
            'evidence_price': witness['price'] if witness else None,
            'evidence_basis': witness['basis'] if witness else None}


def _within_levels(price, support, resistance):
    return bool(_positive_price(price) and support and resistance
                and support['price'] < price < resistance['price'])


def _adjacent_prices(row, previous):
    return (previous and 'levels' in previous and _positive_price(row.get('price')) and _positive_price(previous.get('price'))
        and row.get('continuity') in (None, 'continuous_batch_samples') and row.get('source_id')
        and row.get('source_id') == previous.get('source_id') and _positive_price(row.get('previous_close'))
        and row['previous_close'] == previous.get('previous_close') and _follows(row, previous))


def _sample_observation(row, previous, earliest=None):
    price = row.get('price')
    comparable = _adjacent_prices(row, previous)
    direction = 'unknown'
    if comparable:
        prior = previous['price']
        direction = 'rising' if price > prior else 'falling' if price < prior else 'flat'
    levels = {}
    lines = {kind: _frozen_line(row, kind) for kind in ('support', 'resistance')}
    for kind, line in lines.items():
        earlier = ([{**previous, 'basis': 'sample'}]
                   if comparable and _same_line(line, _frozen_line(previous, kind)) else [])
        levels[kind] = _level_observation(kind, line, price, earlier)
    within = _within_levels(price, lines['support'], lines['resistance'])
    reversal = (within and comparable and _adjacent_prices(previous, earliest)
        and (price - previous['price']) * (previous['price'] - earliest['price']) < 0
        and all(_within_levels(item['price'], lines['support'], lines['resistance'])
                and all(_same_line(line, _frozen_line(item, kind)) for kind, line in lines.items())
                for item in (earliest, previous)))
    return {'direction': direction, 'previous_slot': previous['slot'] if comparable else None,
            **levels, 'within_levels': within, 'oscillation_start_slot': earliest['slot'] if reversal else None}


def _close_observation(day, records, close, raw):
    recent = next((row for row in reversed(records) if _positive_price(row.get('price'))), None)
    if not close or not _positive_price(close.get('price')):
        pending = {'state': 'pending', 'last_sample_slot': recent['slot'] if recent else None,
                   'last_sample_price': recent['price'] if recent else None}
        return {**pending, **reading.describe_close(close, pending)}
    price = close['price']
    opening, high, low = (raw.get(key) for key in ('open', 'high', 'low'))
    ohl = (all(map(_positive_price, (opening, high, low)))
           and low <= min(opening, price) <= max(opening, price) <= high)
    if not ohl:
        opening = high = low = None
    prior_close = raw.get('prev_close')
    source_id = raw.get('source', 'fuyao')
    frozen = next((row for row in reversed(records) if 'levels' in row), {})
    market_open_ms = manual.timestamp(_at(day, '09:30'))
    levels = {}
    lines = {kind: _frozen_line(frozen, kind) for kind in ('support', 'resistance')}
    for kind, line in lines.items():
        bound = [row for row in records if _positive_price(row.get('price'))
                 and _same_line(line, _frozen_line(row, kind))] if line else []
        comparable = (bound and _positive_price(prior_close) and bound[-1].get('previous_close') == prior_close
                      and bound[-1].get('source_id') == source_id)
        earlier = []
        if comparable:
            earlier = [{**row, 'basis': 'sample'} for row in bound if row.get('previous_close') == prior_close
                       and row.get('source_id') == source_id]
            # Daily high/low can support an end-of-day comparison only if
            # this exact line existed before every trade in that range.
            if ohl and line['updated_at_ms'] <= market_open_ms:
                earlier.extend(({'price': low, 'basis': 'official_low'}, {'price': high, 'basis': 'official_high'}))
        levels[kind] = _level_observation(kind, line, price if comparable else None, earlier)
        if line and not comparable:
            levels[kind]['reason'] = '缺少可与正式收盘按同源、同前收比较的冻线样本'
    comparable_bounds = all(level and level['state'] != 'unknown' for level in levels.values())
    range_held = bool(ohl and comparable_bounds and lines['support']['price'] < lines['resistance']['price']
        and lines['support']['price'] <= low <= high <= lines['resistance']['price']
        and all(line['updated_at_ms'] <= market_open_ms for line in lines.values()))
    official = {'state': 'official', 'open': opening, 'high': high, 'low': low,
            'open_to_close_pct': (price / opening - 1) * 100 if ohl else None, **levels,
            'within_levels': comparable_bounds and _within_levels(price, levels['support'], levels['resistance']),
            'range_held': range_held}
    samples = [row for row in records if _positive_price(row.get('price')) and _positive_price(prior_close)
               and row.get('previous_close') == prior_close and row.get('source_id') == source_id]
    return {**official, **reading.describe_close(close, official, samples, prior_close)}


def _group_summary(group, members, facts, *, stage=None):
    known = {symbol: row['first_positive_slot'] for symbol, row in facts.items() if row['first_positive_slot']}
    earliest = min(known.values(), default=None)
    close_count = sum(bool(row['close'] and finite(row['close']['change_pct'])) for row in facts.values())
    official = close_count > 0
    comparison_slot = '15:00' if official else max(
        (row['slot'] for rows in members.values() for row in rows if finite(row['change_pct'])), default=None)
    gains = ({symbol: (row['close'] or {}).get('change_pct') for symbol, row in facts.items()} if official else
        {symbol: row['change_pct'] for symbol, rows in members.items() for row in rows
         if row['slot'] == comparison_slot})
    gains = {symbol: value for symbol, value in gains.items() if finite(value)}
    pullback_basis = ('official_close' if any((row['pullback'] or {}).get('basis') == 'official_close'
        for row in facts.values()) else 'last_sample')
    pullbacks = {symbol: row['pullback']['change_pct'] for symbol, row in facts.items()
        if row['pullback'] and row['pullback']['basis'] == pullback_basis}
    low, high, decline = min(gains.values(), default=None), max(gains.values(), default=None), min(pullbacks.values(), default=None)
    expected_slots = {row['slot'] for records in members.values() for row in records}
    observed_slots = {row['slot'] for records in members.values() for row in records if finite(row['change_pct'])}
    expected = sum(map(len, members.values()))
    observed = sum(finite(row['change_pct']) for records in members.values() for row in records)
    return {**group, 'instrument_ids': list(members), 'first_positive_slot': earliest,
            'leader_ids': [symbol for symbol, slot in known.items() if slot == earliest],
            'follower_ids': sorted((symbol for symbol, slot in known.items() if slot != earliest), key=known.get),
            'unknown_ids': [symbol for symbol, row in facts.items() if row['first_positive_state'] == 'unknown'],
            'change_min': low, 'change_max': high, 'change_basis': 'official_close' if official else 'last_sample',
            'comparison_slot': comparison_slot, 'comparable_stocks': len(gains),
            'max_gainer_ids': [symbol for symbol, change in gains.items() if change == high],
            'max_pullback_pct': decline, 'max_pullback_basis': pullback_basis if pullbacks else None,
            'max_pullback_ids': [symbol for symbol, change in pullbacks.items() if change == decline and change < 0],
            'coverage': {**_coverage(expected, observed), 'expected_slots': len(expected_slots),
                'observed_slots': len(observed_slots), 'missing_slots': len(expected_slots - observed_slots),
                'close_observed': close_count},
            'stage': stage or {'state': 'breakout_pending', 'reason': '本组缺少可绑定的题材升阶原件；股内响应顺序只取已留档'}}


def _schedule(connection, day, now, batches, *, cadence_only=False):
    """按每档当时的授权取展示节奏。已留档始终以其冻结版本为准，换档不补历史。"""
    observed = manual.timestamp(now)
    rosters = {} if cadence_only else {r['roster_id']: hot.unpack(r) for r in connection.execute("""
        SELECT * FROM core_manual_hot_snapshot WHERE trade_date=? AND recorded_at_ms<=?
        ORDER BY recorded_at_ms,roster_id""", (day, observed))}
    first = manual.timestamp(_at(day, '09:30'))
    changes = iter(connection.execute("""SELECT * FROM core_manual_settings_revision
        WHERE recorded_at_ms>=? AND recorded_at_ms<=? ORDER BY recorded_at_ms,revision""",
        (first, min(observed, manual.timestamp(_at(day, '15:00'))))))
    current = manual.config(connection, before_ms=min(first, observed + 1))
    following = next(changes, None)
    stop = next((key for key, (row, _) in batches.items() if row['reason'] == manual.DAY_STOP), None)
    plans, intervals, intent = {}, {}, {}
    for slot in sampling.SLOTS:
        eligible = manual.timestamp(_at(day, slot) + timedelta(seconds=sampling.CREATION_SECONDS))
        if slot in batches:
            intervals[slot] = 1 if batches[slot][1]['version'] == manual.MINUTE_VERSION else manual.INTERVAL_MINUTES
            continue
        while following and following['recorded_at_ms'] < eligible:
            current, following = following, next(changes, None)
        revision = current['sampling_revision']
        if revision not in plans:
            plans[revision] = manual.policy(connection, revision)
        plan = plans[revision]
        if plan['interval_minutes'] != 1 and slot not in sampling.MANUAL_POSITIONS:
            continue
        intervals[slot] = plan['interval_minutes']
        if cadence_only or eligible > observed or not current['sampling_enabled']:
            continue
        pool = manual.pool(connection, before_ms=eligible)
        if plan['include_hot']:
            original = next((r for r in reversed(rosters.values())
                if r['revision'] == revision and r['recorded_at_ms'] < eligible), None)
            pool = hot.merge(pool, original)
            pool['auto'] = True
        pool['stopped'] = bool(stop and stop < slot)
        intent[slot] = pool
    return intent, intervals, rosters


_validated_versions = ChartReadCache(entries=800, bytes_limit=96 * 1024)


def _batches(connection, day, *, cadence_only=False):
    batches = {}
    for row in connection.execute('''SELECT b.batch_id,b.slot_key,b.status,b.reason,b.requested_count,b.completed_at_ms,
        j.parameters_json,j.parameters_hash FROM core_observation_sample_batch b JOIN job j USING(job_id)
        WHERE b.trade_date=? AND b.sampling_version IN (?,?) ORDER BY b.slot_key''', (day, *manual.SAMPLE_VERSIONS)):
        raw, expected = row['parameters_json'], row['parameters_hash']
        if cadence_only:
            key = sha256(raw.encode()).digest(), expected
            version = _validated_versions.read(key)
            if version is not None:
                batches[row['slot_key']] = (row, {'version': version})
                continue
        params = json.loads(raw)
        if digest(params) == expected:
            if cadence_only:
                _validated_versions.remember(key, params['version'])
                batches[row['slot_key']] = (row, {'version': params['version']})
            else:
                batches[row['slot_key']] = (dict(row), params)
    return batches


def cadence(date=None):
    """Only the original slot intervals needed in the independent desk header."""
    day, now = manual.day_value(date), manual.now_china()
    with connect() as connection:
        connection.execute('BEGIN')
        batches = _batches(connection, day, cadence_only=True)
        _, intervals, _ = _schedule(connection, day, now, batches, cadence_only=True)
    return {'date': day, 'slots': [{'slot': k, 'interval_minutes': v} for k, v in intervals.items()]}


def _load(day, now, *, roster=False, proof=None):
    with connect() as connection:
        connection.execute('BEGIN')
        calendar = sampling._calendar(connection, day, include_closed=True)
        basis = sampling.monitor._head(connection)
        batches = _batches(connection, day)
        quotes = {(row['batch_id'], row['instrument_id']): dict(row) for row in connection.execute('''SELECT s.*
            FROM core_observation_sample_batch b JOIN core_observation_sample s USING(batch_id)
            WHERE b.trade_date=? AND b.sampling_version IN (?,?)''', (day, *manual.SAMPLE_VERSIONS))}
        intent, intervals, rosters = _schedule(connection, day, now, batches)
        bell = auction_scope.cutoff(day)
        auction_intent = manual.config(connection, before_ms=bell), manual.pool(connection, before_ms=bell)
        auction = auction_scope.read_session(connection, day)
        auction_preview = (now.date().isoformat() == day and now < _at(day, '09:30')
                           and auction_intent[0]['auction_enabled'] and auction_intent[1]['items'])
        auction_basis = auction_reading.read_inputs(connection, day, now, calendar, basis, auction[0]) if (
            auction[0] or auction_preview) else None
        next_auction = None if roster else auction_reading.next_inputs(connection, day, now, calendar, basis)
        close_generations = monitor_close_generations(connection, day, basis) if (batches or auction[1]) and now >= _at(day, '15:00') else ()
        monitor_proof = levels_review.inputs(connection, day, batches, manual.timestamp(now)) if (
            close_generations and (not roster or proof)) else None
        sample_proofs = sample_levels.inputs(connection, day, batches, manual.timestamp(now))
    return calendar, batches, quotes, intent, auction_intent, auction, close_generations, auction_basis, next_auction, monitor_proof, sample_proofs, intervals, rosters


def revision(date=None):
    """轻量刷新只读 SQLite 批次头。已完成、漏采、换档及来源拒绝时才重读完整名单。"""
    day, now = manual.day_value(date), manual.now_china()
    with connect() as connection:
        connection.execute('BEGIN')
        settings = manual.config(connection)
        interval = manual.policy(connection, settings['sampling_revision'])['interval_minutes']
        pool_rev = connection.execute("SELECT max(revision) FROM core_manual_pool_revision").fetchone()[0]
        scope = connection.execute("""SELECT roster_id FROM core_manual_hot_snapshot
            WHERE trade_date=? ORDER BY recorded_at_ms DESC LIMIT 1""", (day,)).fetchone()
        auction = connection.execute("""SELECT s.job_id,j.status,a.snapshot_id
            FROM core_manual_auction_scope s JOIN job j USING(job_id)
            LEFT JOIN market_auction_snapshot a ON a.trade_date=s.trade_date AND a.job_id=s.job_id
            WHERE s.trade_date=?""", (day,)).fetchone()
        latest = connection.execute("""SELECT slot_key,status,completed_at_ms FROM core_observation_sample_batch
            WHERE trade_date=? AND sampling_version IN (?,?) AND status NOT IN ('queued','running')
            ORDER BY slot_key DESC LIMIT 1""", (day, *manual.SAMPLE_VERSIONS)).fetchone()
        head = sampling.monitor._head(connection)
    cutoff = now - timedelta(seconds=sampling.CAPTURE_SECONDS)
    grid = sampling.SLOTS if interval == 1 else sampling.MANUAL_SLOTS
    idx = bisect_right(grid, cutoff.strftime('%H:%M'))
    # 缺档标记保持到下一次应采或收到回执，避免五分钟间隔与午休触发重复下载。
    current = settings['sampling_enabled'] and day == now.date().isoformat() == cutoff.date().isoformat()
    due = grid[idx - 1] if current and idx else None
    marker = due if due and (not latest or due > latest[0]) else None
    return {'date': day, 'settings_revision': settings['revision'],
            'version': digest([day, settings['revision'], pool_rev, head, scope and scope[0],
                               latest and tuple(latest), auction and tuple(auction), marker])}


def _delivery(slots, day, now):
    """Account for the whole original pool, before compacting the rows.

    A source timestamp is not a local receipt. Do not substitute one for
    the other on old records or count a disabled interval as a missed call.
    """
    result = dict(due=0, within_5s=0, late=0, unregistered=0, invalid=0, blocked=0, pending=0,
                  no_receipt_time=0, consecutive_gaps=0, longest_gap=0, last_valid_slot=None,
                  last_received_at=None, last_reason=None, expected_stocks=0, observed_stocks=0)
    gap = 0
    for entry in slots:
        slot, status = entry['slot'], entry['status']
        scheduled = _at(day, slot)
        if scheduled > now:
            break
        if slot == '13:00':
            gap = 0
        if status in ('pending', 'queued', 'running') and now < scheduled + timedelta(seconds=sampling.CAPTURE_SECONDS):
            continue
        if status in ('disabled', 'closed', 'empty_pool', 'calendar_unknown', 'waiting_hot'):
            gap = 0
            continue
        result['due'] += 1
        result['expected_stocks'] += entry['coverage']['expected'] or 0
        result['observed_stocks'] += entry['coverage']['observed']
        if entry['coverage']['observed']:
            gap = 0
            result['last_valid_slot'] = slot
            received = max((item['received_at_ms'] for item in entry['items']
                            if type(item.get('received_at_ms')) is int), default=None)
            elapsed = received - manual.timestamp(scheduled) if received is not None else None
            if elapsed is None or not 0 <= elapsed < sampling.CAPTURE_SECONDS * 1000:
                result['no_receipt_time'] += 1
                result['last_received_at'] = None
            else:
                result['within_5s' if elapsed <= 5000 else 'late'] += 1
                entry['receipt_lag_ms'] = elapsed
                result['last_received_at'] = entry['received_at'] = _iso(received)
            continue
        kind = {'missed': 'unregistered', 'source_blocked': 'blocked', 'queued': 'pending',
                'running': 'pending', 'pending': 'pending'}.get(status, 'invalid')
        result[kind] += 1
        gap += 1
        result['longest_gap'] = max(result['longest_gap'], gap)
        reasons = {item.get('reason') for item in entry['items'] if item.get('reason')}
        reason = next(iter(reasons)) if len(reasons) == 1 and status == 'partial' else entry['reason']
        result['last_reason'] = {'slot': slot, 'message': {
            'stale_or_future_source': '来源批次时间不在本档有效范围内',
            'duplicate_or_reordered_source': '来源时间重复或倒序',
            'same_time_conflict': '同一来源时刻出现不同报价',
            'invalid_quote': '本档未取得有效报价',
        }.get(reason, reason or '本档仍无有效报价')}
    result['consecutive_gaps'] = gap
    return result


def _compact_quote(item):
    quote = {k: item[k] for k in ('instrument_id', 'price', 'change_pct', 'group_ids')}
    if item.get('continuity') and item['continuity'] != 'continuous_batch_samples':
        quote['continuity'] = item['continuity']
    return quote


def _thin_slots(slots):
    """名单保留覆盖、缺档和各股最后两条实价。相邻性仍由原档时钟决定。"""
    retained = defaultdict(int)
    for entry in reversed(slots):
        keep = []
        if entry['status'] in ('succeeded', 'partial'):
            for item in entry['items']:
                key = item['instrument_id']
                if _positive_price(item['price']) and retained[key] < 2:
                    retained[key] += 1
                    keep.append(_compact_quote(item))
        entry.update(compact=True, items=keep, groups=[])


def _last_reading(rows):
    if rows and (reading := rows[-1].get('reading')):
        return {'slot': rows[-1]['slot'], 'label': reading['label'],
                'previous_slot': reading['previous_slot'], 'step_pct': reading['step_pct']}
    return None


def read(date=None, *, compact=False, detail=None, roster=False, proof=None):
    day, now = manual.day_value(date), manual.now_china()
    calendar, batches, quotes, intent, auction_intent, bound_auction, generations, auction_basis, next_auction, monitor_proof, sample_proofs, intervals, rosters = _load(
        day, now, roster=roster, proof=proof)
    days = calendar['days'] if calendar else []
    if not days and day < now.date().isoformat() and (batches or intent or auction_intent[0]['auction_enabled']):
        days = get_market().calendar()  # Published reference, no provider access.
    market_day = (True if batches or bound_auction[1] or day in days else
        False if (days and days[0] <= day <= days[-1]) or _at(day, '00:00').weekday() >= 5 else None)
    official = read_monitor_close(day, generations, now=now)
    auction = _auction(day, now, market_day, calendar, auction_intent, bound_auction,
                       verified_preview=auction_basis is not None)
    if not roster or proof:
        auction_reading.describe(auction, auction_basis)
    next_reference = None if roster else auction_reading.describe_next(next_auction)
    if next_reference is not None:
        auction['next_reference'] = next_reference
    auction_by_id = {row['instrument_id']: row for row in auction['items']} if not auction.get('preview') else {}
    board_by_id = {}
    if batches and (not roster or proof):
        from app.services.intraday_board_changes import read_monitor_boards
        board = read_monitor_boards(day, mode='intraday')
        if board.get('snapshot_id') and board.get('observed_at') and datetime.fromisoformat(board['observed_at']) <= now:
            board_by_id = {item['instrument_id']: {'state': item['type'], 'source_id': board['snapshot_id'],
                'observed_at': board['observed_at'], 'board_count': item.get('board_count')} for item in board['items']}
    from app.services.market_suspensions import suspensions_for_date
    suspended = suspensions_for_date(day) if batches or auction_by_id else {}
    group_defs, identities = {}, {}
    by_stock, by_group, slots = defaultdict(list), defaultdict(lambda: defaultdict(list)), []
    prior = read_prior_movement(batches)
    # 名单只展示当前档的逐笔说明。展开走势依据时才重算这一只的整日证据。
    # “震荡”需同时核验当前及此前三档的冻结价位。五档价差基准另从原价提取。
    tail = [key for key, (row, _) in batches.items() if row['status'] in ('succeeded', 'partial')]
    tail = set(tail[-4:])
    if roster and not proof:
        sample_proofs = {key: value for key, value in sample_proofs.items() if key in tail}
    replayed_by_batch = sample_levels.replay(sample_proofs)
    as_of = None
    first_hot, latest_hot = {}, {}
    for slot, interval in intervals.items():
        observed = _at(day, slot)
        saved = batches.get(slot)
        if saved:
            batch, params = saved
            rows = []
            status, reason = batch['status'], batch['reason']
            groups = params['groups']
            group_defs.update((group['id'], group) for group in groups)
            for member in params['members']:
                symbol = member['instrument_id']
                row = _sample(quotes.get((batch['batch_id'], symbol)))
                if row['state'] == 'unknown' and symbol in suspended:
                    row.update(reason='独立来源有本日整日停牌证据，未填旧价', suspension=suspended[symbol])
                if original_hot := rosters.get(params.get('hot_roster_id')):
                    origins = [g for g in original_hot['groups'] if g['id'] in member['group_ids']]
                    if origins:
                        first_hot.setdefault(symbol, slot)
                        latest_hot[symbol] = {'first_slot': first_hot[symbol],
                            'origins': [{**{k: v for k, v in g.items() if k != 'members'},
                                'member': next(m for m in g['members'] if m['instrument_id'] == symbol)}
                                for g in origins], **original_hot['related'].get(symbol, {})}
                identities[symbol] = member
                item = {**member, **row}
                rows.append(item)
                fact = {'slot': slot, 'interval_minutes': interval, 'instrument_id': symbol, **row}
                if status not in ('queued', 'running'):
                    if status in ('succeeded', 'partial'):
                        fact['levels'] = params.get('support', {}).get(symbol, {})
                        if roster and slot not in tail and symbol != proof:
                            fact['reading'] = {}
                    if status in ('succeeded', 'partial') and (not roster or slot in tail or symbol == proof):
                        prior_rows = by_stock[symbol]
                        preceding = []
                        current = fact
                        for previous in reversed(prior_rows[-5:]):
                            if not _adjacent_prices(current, previous):
                                break
                            preceding.append(previous)
                            current = previous
                        preceding.reverse()
                        observation = _sample_observation(fact, prior_rows[-1] if prior_rows else None,
                            prior_rows[-2] if len(prior_rows) >= 2 else None)
                        fact['reading'] = item['observation'] = {
                            **observation, **reading.describe_sample(fact, observation, preceding)}
                        line_proof = sample_proofs.get(slot)
                        refs = sample_levels.references(fact, (prior.get(symbol) or {}).get('prior_range'), params,
                            line_proof, replayed_by_batch.get(line_proof['batch'], {}) if line_proof else {}, preceding[-1] if preceding else None)
                        sample_levels.describe(fact, preceding, fact['reading'], refs,
                                               manual_interaction=bool(reading._line_evidence(observation)))
                    by_stock[symbol].append(fact)
                    if not roster:
                        for key in member['group_ids'] or [None]:
                            by_group[key][symbol].append(fact)
            stamp = max((row['sampled_at'] for row in rows if row['sampled_at']), default=None)
            as_of = stamp or as_of
            slots.append({'slot': slot, 'interval_minutes': interval, 'hot_roster_id': params.get('hot_roster_id'),
                'status': status, 'reason': reason, 'observed_at': stamp, 'items': rows,
                'groups': groups, 'coverage': _coverage(batch['requested_count'], sum(row['state'] == 'observed' for row in rows))})
            continue
        status, reason, expected = 'pending', None, None
        intended = intent.get(slot)
        if market_day is False:
            status, reason, expected = 'closed', '当日休市', 0
        elif now >= observed + timedelta(seconds=sampling.CAPTURE_SECONDS):
            if intended is None:
                status, reason, expected = 'disabled', '本档无原采样授权', 0
            elif intended['stopped']:
                status, reason, expected = 'source_blocked', manual.DAY_STOP, len(intended['items'])
            elif not intended['items'] and intended.get('auto'):
                status, reason = 'waiting_hot', '本档没有已冻结的热点股票，未发送空名单请求'
            elif not intended['items']:
                status, reason, expected = 'empty_pool', '本档授权时手动池为空', 0
            elif market_day is None:
                status, reason = 'calendar_unknown', '市场交易日历待核'
            else:
                status, reason, expected = 'missed', '本档无原采样留档，可能错过窗口、来源未就绪或唯一worker忙碌', len(intended['items'])
                for member in intended['items']:
                    symbol = member['instrument_id']
                    fact = {'slot': slot, 'price': None, 'change_pct': None, 'previous_close': None}
                    by_stock[symbol].append(fact)
                    if not roster:
                        for key in member['group_ids'] or [None]:
                            by_group[key][symbol].append(fact)
        slots.append({'slot': slot, 'interval_minutes': interval, 'status': status, 'reason': reason, 'observed_at': None,
                      'items': [], 'groups': [], 'coverage': _coverage(expected, 0)})
    delivery = _delivery(slots, day, now)
    # 首屏只展开最近的原档。时间轴保留各档原分组和可核涨幅，点选再取完整一档。
    if compact and not roster:
        latest = next((s for s in reversed(slots) if s['coverage']['observed']), None)
        for entry in slots:
            if entry is not latest and entry['slot'] != detail and entry['items']:
                entry.update(compact=True, items=[_compact_quote(r) for r in entry['items']], groups=[])
    from app.services.intraday_board_changes import read_sample_boards
    sampled_rows = [] if roster else [item for slot in slots if not slot.get('compact') and slot['status'] in ('succeeded', 'partial') for item in slot['items']]
    if roster:
        last = next((s for s in reversed(slots) if s['coverage']['observed']), None)
        sampled_rows = [r for r in last['items'] if r['instrument_id'] == proof] if last and proof else []
        _thin_slots(slots)
    sample_boards = read_sample_boards(day, sampled_rows, now=now)
    for item in sampled_rows:
        if board := sample_boards.get((item['instrument_id'], item['sampled_at'])):
            item['intraday_board'] = board
    if detail is not None:
        selected = next((entry for entry in slots if entry['slot'] == detail), None)
        if selected:
            hot.bind_related(day, batches, [selected], [], {}, None)
        return {'date': day, 'slot': selected}
    paired = {}
    for symbol, member in auction_by_id.items():
        comparison = auction_reading.close_comparison(day, symbol, member['auction'], auction['source_snapshot_id'], official)
        if not comparison:
            continue
        paired[symbol] = comparison
        if symbol not in identities:
            # An auction-only member can have a verified closing price and zero five-minute observations.
            identities[symbol] = member
            group_defs.update((group['id'], group) for group in auction['groups']
                              if group['id'] in member['group_ids'] and group['id'] not in group_defs)
            for key in member['group_ids'] or [None]:
                by_group[key].setdefault(symbol, [])
    close_by_id = {symbol: close_for_stock(official, symbol) for symbol in identities}
    raw_by_id = official['quotes'] if official else {}
    from app.services.core_observation_manual_suggestions import stage_for_groups
    stages = {} if roster else stage_for_groups(day, now, group_defs.values())
    summaries = []
    for key in (() if roster else (*group_defs, None)):
        members = {symbol: rows for symbol, rows in by_group[key].items() if symbol in identities}
        if key is None and not members:
            continue
        group = group_defs.get(key, {'id': None, 'name': '未分组'})
        # A group gets exact-date close facts only for its last frozen
        # affiliation; historical observations within it keep their old name.
        facts = {symbol: _stock_facts(rows, close_by_id.get(symbol)
            if key in (identities[symbol]['group_ids'] or [None]) else None, raw_by_id.get(symbol))
            for symbol, rows in members.items()}
        summaries.append(_group_summary(group, members, facts, stage=stages.get(key)))
    items = [{**member, **_stock_facts(by_stock[symbol], close_by_id.get(symbol), raw_by_id.get(symbol)),
        'prior_movement': prior.get(symbol), 'hot': latest_hot.get(symbol),
        **({'roster_reading': _last_reading(by_stock[symbol])} if roster and symbol != proof else {
            'session_reading': reading.describe_path(by_stock[symbol]),
            'close_observation': _close_observation(day, by_stock[symbol], close_by_id.get(symbol),
                raw_by_id.get(symbol, {}))}),
        'auction': (auction_by_id.get(symbol) or {}).get('auction'), 'intraday_board': board_by_id.get(symbol),
        'suspension': suspended.get(symbol) if not any(finite(r['change_pct']) for r in by_stock[symbol]) else None}
        for symbol, member in identities.items()]
    auto_levels = levels_review.replay_levels(monitor_proof) if official and (not roster or proof) else {}
    for item in items:
        symbol = item['instrument_id']
        if roster and symbol != proof:
            continue
        previous = (item.get('prior_movement') or {}).get('prior_range')
        refs = levels_review.close_references(item['close'], raw_by_id.get(symbol), previous,
                                             auto_levels.get(symbol, ()), monitor_proof)
        note = refs[0]['detail'] if refs else None
        if not note and item['close_observation']['state'] == 'official':
            note = '前日可比原价或冻结价位依据不全，自动支撑与压力暂待核验。'
        item['close_observation'].update(level_references=refs, level_reference_note=note)
        if symbol in paired:
            item['close_observation']['auction_to_close'] = paired[symbol]
        if board := sample_boards.get((item['instrument_id'], item['sampled_at'])):
            item['quote_board'] = board
    items.extend({**row, **_stock_facts([], None), 'session_reading': reading.describe_path([]),
        'close_observation': _close_observation(day, [], None, {}), 'intraday_board': board_by_id.get(symbol),
        'suspension': suspended.get(symbol) if row['auction']['state'] != 'observed' else None}
        for symbol, row in auction_by_id.items() if symbol not in identities)
    if now.date().isoformat() < day:
        state = 'future'
    elif market_day is False:
        state = 'market_closed'
    elif market_day is True and now >= _at(day, '15:00') and (batches or auction['items']):
        state = 'closed'
    elif market_day is None and (intent or auction_intent[0]['auction_enabled']):
        state = 'waiting_calendar'
    else:
        state = 'open' if batches else 'empty'
    summary_state = 'closed' if official else ('pending_close' if now >= _at(day, '15:00') else 'intraday') if batches else 'unavailable'
    reason = {'empty': '该日暂无核心观察采样留档', 'future': '未来日期没有观察留档',
              'market_closed': '当日休市', 'waiting_calendar': '该日正式交易日历待核'}.get(state)
    catalog = {group['id']: group for group in auction['groups']} if not auction.get('preview') else {}
    catalog.update(group_defs)
    if compact:
        hot.bind_related(day, batches, slots, items, auction, None if roster else auction_basis)
    current_hot = next(reversed(rosters.values()), None)
    scope = None
    if current_hot:
        selected = {m['instrument_id'] for group in current_hot['groups'] for m in group['members']}
        included = {m['instrument_id'] for _, original in batches.values()
            if original.get('hot_roster_id') == current_hot['roster_id'] for m in original['members']}
        scope = {'gaps': current_hot['gaps'], 'recorded_at': _iso(current_hot['recorded_at_ms']),
                 'count': len(selected), 'included': len(selected & included),
                 'previous_date': current_hot['head']['business_date']}
    if roster:
        for item in items:
            if item['instrument_id'] != proof:
                for key in ('prior_movement', 'auction', 'support', 'resistance', 'intraday_board'):
                    item.pop(key, None)
    return {**({'roster_only': True, 'proof': proof} if roster else {}),
            'date': day, 'state': state, 'reason': reason, 'as_of': as_of, 'hot_scope': scope,
            'groups': list(catalog.values()), 'items': items, 'slots': slots, 'delivery': delivery,
            'summary': {'state': summary_state, 'reason': '正式收盘待核；以下仍为盘中留样' if summary_state == 'pending_close' else reason,
                'groups': summaries, 'source_snapshot_id': official['generation'] if official else None,
                'as_of': official['published_at'] if official else as_of}, 'auction': None if roster else auction}
