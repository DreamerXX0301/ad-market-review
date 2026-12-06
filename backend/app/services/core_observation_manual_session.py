"""Read one date's immutable manual observations and summarize their coverage."""
from collections import defaultdict
from datetime import datetime, timedelta
import json

from app.core import connect, digest, get_market
from app.services import core_observation_manual as manual, core_observation_sampling as sampling
from app.services import core_observation_manual_auction as auction_scope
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
            'sampled_at': _iso(stamp), 'clock_quality': state['clock_quality'], 'source_sha256': quote.get('source_sha256'),
            **{key: quote.get(key) if valid else None for key in ('change_pct', 'previous_close')},
            'price': quote.get('latest_price') if valid else None}


def _auction(day, now, market_day, receipt, intended, scope):
    saved, snapshot, other = scope
    if not saved:
        state, reason = 'waiting', '等待09:25:30至09:30前唯一worker记录终态竞价'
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
        return {'state': state, 'reason': reason, 'as_of': None, 'source_snapshot_id': None,
                'coverage': _coverage(None, 0), 'groups': [], 'items': []}
    proof = json.loads(saved['scope_json'])
    params = json.loads(saved['parameters_json'])
    universe = (params.get('frozen_inputs') or {}).get('universe') or {}
    planned = {item['instrument_id'] for item in universe.get('items', ())}
    available, stamp = {}, None
    if snapshot:
        from app.services.core_observation_auction import _validated_auction
        try:
            value = _validated_auction(snapshot)
            available = {item['instrument_id']: item for item in value['quotes']['items']}
            stamp = value['quotes']['source_timestamp'].get('time') or value['collected_end_at']
            planned = set(available)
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
        gap = '全局竞价原冻结范围优先，未覆盖此股' if planned and symbol not in planned else item.get('reason') or reason
        items.append({**member, 'auction': {
            'state': 'observed' if valid else 'unknown', 'reason': None if valid else gap,
            'observed_at': stamp if valid else None, 'clock_quality': 'batch_time_only' if valid else None,
            **{key: item.get(key) if valid else None for key in ('auction_price', 'auction_pct', 'pre_close_price')}}})
    valid_count = sum(item['auction']['state'] == 'observed' for item in items)
    if available:
        state = 'available' if valid_count == len(items) else 'partial'
        reason = None if state == 'available' else '部分股票未被原范围覆盖或没有可核验终态报价'
    return {'state': state, 'reason': reason, 'as_of': stamp,
            'source_snapshot_id': snapshot['snapshot_id'] if snapshot and available else None,
            'coverage': _coverage(len(items), valid_count), 'groups': proof['groups'], 'items': items}


def _positive(records):
    valid = [item for item in records if finite(item['change_pct'])]
    first = next((item for item in valid if item['change_pct'] > 0), None)
    if first is None:
        return None, 'not_seen' if valid else 'unknown'
    index = records.index(first)
    predecessor = records[index - 1] if index else None
    has_previous = (predecessor is not None and finite(predecessor['change_pct'])
        and predecessor['previous_close'] == first['previous_close']
        and sampling.MANUAL_POSITIONS[first['slot']] == sampling.MANUAL_POSITIONS[predecessor['slot']] + 1
        and first['slot'] != '13:00')
    complete = has_previous and all(finite(item['change_pct'])
        and item['previous_close'] == first['previous_close'] for item in records[:index])
    return first['slot'], 'observed_after_nonpositive' if complete else 'first_seen'


def _stock_facts(records, close):
    first_slot, first_state = _positive(records)
    quotes = [row for row in records if finite(row['price'])]
    recent = quotes[-1] if quotes else {}
    official = close and finite(close['price'])
    end_price = close['price'] if official else recent.get('price')
    end_slot = '15:00' if official else recent.get('slot')
    peak = max(quotes, key=lambda row: row['price'], default=None)
    pullback = None
    if peak and end_price is not None and len({row['previous_close'] for row in quotes}) == 1:
        pullback = {'peak_price': peak['price'], 'peak_slot': peak['slot'], 'end_price': end_price, 'end_slot': end_slot,
            'change_pct': min(0.0, (end_price / peak['price'] - 1) * 100),
            'basis': 'official_close' if official else 'last_sample'}
    levels = next((row['levels'] for row in records if 'levels' in row), {})
    support = _level_result(levels.get('support'), end_price, end_slot, relation='below')
    resistance = _level_result(levels.get('resistance'), end_price, end_slot, relation='above')
    if (resistance['state'] == 'above' and official
            and any(row['price'] <= levels['resistance']['price'] for row in quotes)):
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


def _group_summary(group, members, facts, *, stage=None):
    known = {symbol: row['first_positive_slot'] for symbol, row in facts.items() if row['first_positive_slot']}
    earliest = min(known.values(), default=None)
    close_count = sum(bool(row['close'] and finite(row['close']['change_pct'])) for row in facts.values())
    official = close_count > 0
    gains = {symbol: (row['close'] or {}).get('change_pct') if official else row['change_pct'] for symbol, row in facts.items()}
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
            'max_gainer_ids': [symbol for symbol, change in gains.items() if change == high],
            'max_pullback_pct': decline, 'max_pullback_basis': pullback_basis if pullbacks else None,
            'max_pullback_ids': [symbol for symbol, change in pullbacks.items() if change == decline and change < 0],
            'coverage': {**_coverage(expected, observed), 'expected_slots': len(expected_slots),
                'observed_slots': len(observed_slots), 'missing_slots': len(expected_slots - observed_slots),
                'close_observed': close_count},
            'stage': stage or {'state': 'breakout_pending', 'reason': '本组缺少可绑定的题材升阶原件；股内响应顺序只取已留档'}}


def _load(day, now):
    with connect() as connection:
        connection.execute('BEGIN')
        calendar = sampling._calendar(connection, day, include_closed=True)
        basis = sampling.monitor._head(connection)
        batches = {}
        for row in connection.execute('''SELECT b.batch_id,b.slot_key,b.status,b.reason,b.requested_count,b.completed_at_ms,
            j.parameters_json,j.parameters_hash FROM core_observation_sample_batch b JOIN job j USING(job_id)
            WHERE b.trade_date=? AND b.sampling_version=? ORDER BY b.slot_key''', (day, manual.SAMPLE_VERSION)):
            params = json.loads(row['parameters_json'])
            if digest(params) == row['parameters_hash']:
                batches[row['slot_key']] = (dict(row), params)
        quotes = {(row['batch_id'], row['instrument_id']): dict(row) for row in connection.execute('''SELECT s.*
            FROM core_observation_sample_batch b JOIN core_observation_sample s USING(batch_id)
            WHERE b.trade_date=? AND b.sampling_version=?''', (day, manual.SAMPLE_VERSION))}
        intent = {}
        for slot in sampling.MANUAL_SLOTS:
            eligible = manual.timestamp(_at(day, slot) + timedelta(seconds=sampling.CREATION_SECONDS))
            started = eligible <= manual.timestamp(now)
            if started and slot not in batches and manual.config(connection, before_ms=eligible)['sampling_enabled']:
                intent[slot] = manual.pool(connection, before_ms=eligible)
        bell = auction_scope.cutoff(day)
        auction_intent = manual.config(connection, before_ms=bell), manual.pool(connection, before_ms=bell)
        auction = auction_scope.read_session(connection, day)
        close_generations = monitor_close_generations(connection, day, basis) if batches and now >= _at(day, '15:00') else ()
    return calendar, batches, quotes, intent, auction_intent, auction, close_generations


def read(date=None):
    day, now = manual.day_value(date), manual.now_china()
    calendar, batches, quotes, intent, auction_intent, bound_auction, generations = _load(day, now)
    days = calendar['days'] if calendar else []
    if not days and day < now.date().isoformat() and (batches or intent or auction_intent[0]['auction_enabled']):
        days = get_market().calendar()  # Published reference, no provider access.
    market_day = (True if batches or bound_auction[1] or day in days else
        False if (days and days[0] <= day <= days[-1]) or _at(day, '00:00').weekday() >= 5 else None)
    official = read_monitor_close(day, generations, now=now)
    auction = _auction(day, now, market_day, calendar, auction_intent, bound_auction)
    auction_by_id = {row['instrument_id']: row for row in auction['items']}
    board_by_id = {}
    if batches:
        from app.services.intraday_board_changes import read_monitor_boards
        board = read_monitor_boards(day, mode='intraday')
        if board.get('snapshot_id') and board.get('observed_at') and datetime.fromisoformat(board['observed_at']) <= now:
            board_by_id = {item['instrument_id']: {'state': item['type'], 'source_id': board['snapshot_id'],
                'observed_at': board['observed_at'], 'board_count': item.get('board_count')} for item in board['items']}
    from app.services.market_suspensions import suspensions_for_date
    suspended = suspensions_for_date(day) if batches or auction_by_id else {}
    group_defs, identities = {}, {}
    by_stock, by_group, slots = defaultdict(list), defaultdict(lambda: defaultdict(list)), []
    as_of = None
    for slot in sampling.MANUAL_SLOTS:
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
                identities[symbol] = member
                rows.append({**member, **row})
                fact = {'slot': slot, **row}
                if status not in ('queued', 'running'):
                    if status in ('succeeded', 'partial'):
                        fact['levels'] = params.get('support', {}).get(symbol, {})
                    by_stock[symbol].append(fact)
                    for key in member['group_ids'] or [None]:
                        by_group[key][symbol].append(fact)
            stamp = max((row['sampled_at'] for row in rows if row['sampled_at']), default=None)
            as_of = stamp or as_of
            slots.append({'slot': slot, 'status': status, 'reason': reason, 'observed_at': stamp, 'items': rows,
                'groups': groups, 'coverage': _coverage(batch['requested_count'], sum(row['state'] == 'observed' for row in rows))})
            continue
        status, reason, expected = 'pending', None, None
        intended = intent.get(slot)
        if market_day is False:
            status, reason, expected = 'closed', '当日休市', 0
        elif now >= observed + timedelta(seconds=sampling.CAPTURE_SECONDS):
            if intended is None:
                status, reason, expected = 'disabled', '本档无原采样授权', 0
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
                    for key in member['group_ids'] or [None]:
                        by_group[key][symbol].append(fact)
        slots.append({'slot': slot, 'status': status, 'reason': reason, 'observed_at': None,
                      'items': [], 'groups': [], 'coverage': _coverage(expected, 0)})
    from app.services.intraday_board_changes import read_sample_boards
    sampled_rows = [item for slot in slots if slot['status'] in ('succeeded', 'partial') for item in slot['items']]
    sample_boards = read_sample_boards(day, sampled_rows, now=now)
    for item in sampled_rows:
        if board := sample_boards.get((item['instrument_id'], item['sampled_at'])):
            item['intraday_board'] = board
    close_by_id = {symbol: close_for_stock(official, symbol) for symbol in identities}
    from app.services.core_observation_manual_suggestions import stage_for_groups
    stages = stage_for_groups(day, now, group_defs.values())
    summaries = []
    for key in (*group_defs, None):
        members = {symbol: rows for symbol, rows in by_group[key].items() if symbol in identities}
        if key is None and not members:
            continue
        group = group_defs.get(key, {'id': None, 'name': '未分组'})
        # A group gets exact-date close facts only for its last frozen
        # affiliation; historical observations within it keep their old name.
        facts = {symbol: _stock_facts(rows, close_by_id.get(symbol)
            if key in (identities[symbol]['group_ids'] or [None]) else None) for symbol, rows in members.items()}
        summaries.append(_group_summary(group, members, facts, stage=stages.get(key)))
    from app.services.core_observation_manual_history import read_prior_movement
    prior = read_prior_movement(batches)
    items = [{**member, **_stock_facts(by_stock[symbol], close_by_id.get(symbol)), 'prior_movement': prior.get(symbol),
        'auction': (auction_by_id.get(symbol) or {}).get('auction'), 'intraday_board': board_by_id.get(symbol),
        'suspension': suspended.get(symbol) if not any(finite(r['change_pct']) for r in by_stock[symbol]) else None}
        for symbol, member in identities.items()]
    for item in items:
        if board := sample_boards.get((item['instrument_id'], item['sampled_at'])):
            item['quote_board'] = board
    items.extend({**row, **_stock_facts([], None), 'intraday_board': board_by_id.get(symbol),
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
    reason = {'empty': '该日暂无手动核心观察采样留档', 'future': '未来日期没有观察留档',
              'market_closed': '当日休市', 'waiting_calendar': '该日正式交易日历待核'}.get(state)
    catalog = {group['id']: group for group in auction['groups']}
    catalog.update(group_defs)
    return {'date': day, 'state': state, 'reason': reason, 'as_of': as_of,
            'groups': list(catalog.values()), 'items': items, 'slots': slots,
            'summary': {'state': summary_state, 'reason': '正式收盘待核；以下仍为盘中留样' if summary_state == 'pending_close' else reason,
                'groups': summaries, 'source_snapshot_id': official['generation'] if official else None,
                'as_of': official['published_at'] if official else as_of}, 'auction': auction}
