"""The existing monitor's automatic, small watch plan, using published local evidence."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from decimal import Decimal, ROUND_DOWN
import json
import math
import re

from fastapi import HTTPException

from app.core import connect, digest, dumps, get_market, now_ms
from app.services.intraday_monitor_levels import annotate_action_coverage, automatic_baseline, positive
from app.services.noon_collection import CHINA

VERSION = 'intraday-core-plan-v1'
SEED_KEY = 'intraday-core-plan-preview-v2'
CANDIDATE_FACTS_KEY = 'intraday-core-candidate-facts-v1'
TOPIC_CODE = re.compile(r'\d{6}\.TI\Z')
MARKET_SNAPSHOT = re.compile(r'market-[a-f0-9]{24}\Z')
LIMIT = 2
HISTORY_DATES = 60


def _previous_day(day, calendar):
    days = calendar.get('days', ())
    sha = calendar.get('source_sha256', '')
    if (calendar.get('state') != 'ready' or calendar.get('source_id') != 'fuyao'
            or not isinstance(sha, str) or not re.fullmatch(r'[0-9a-f]{64}', sha)
            or not isinstance(days, list) or not all(isinstance(value, str) for value in days)
            or days != sorted(set(days)) or day not in days):
        return None
    index = days.index(day)
    return days[index - 1] if index else None


def _plan_row(connection, day):
    return connection.execute('SELECT * FROM intraday_core_plan WHERE trade_date=?', (day,)).fetchone()


def _matching_plan(connection, day, head):
    if not head:
        return None
    row = _plan_row(connection, day)
    if (row is not None and row['basis_date'] == head['business_date']
            and row['market_snapshot_id'] == head['market_snapshot_id']):
        return json.loads(row['payload_json'])
    return None


def core_members(connection, day, head):
    plan = _matching_plan(connection, day, head) or {}
    return [item['instrument_id'] for item in plan.get('candidates', ())[:LIMIT]]


def _selection(outlook, original_topics):
    """Use the verified ladder's original ranking and only same-source complete membership."""
    topics = {}
    for item in original_topics:
        code = item.get('topic_code', '')
        if not isinstance(code, str) or not TOPIC_CODE.fullmatch(code):
            continue
        key = ('fuyao-' + code, item.get('kind'))
        topics[key] = None if key in topics else item
    for item in outlook.get('watchlist', {}).get('topics', ()):
        members = topics.get((item['id'], item['kind']))
        if (not members or members.get('source') != 'fuyao' or members.get('members_complete') is not True
                or item['observed_limit_up_count'] < 2 or members.get('observed_date') != item['membership_observed_date']):
            continue
        symbols = set(members.get('instrument_ids') or ())
        candidates = [stock for stock in item['stocks'] if stock['instrument_id'] in symbols]
        if len(candidates) >= 2:
            return item, candidates[:LIMIT], digest(sorted(symbols))
    return None, [], None


def _levels(baseline, stock):
    result = {'observation_price': None, 'maximum_price': None, 'invalidation_price': None,
              'levels_reason': None, 'levels_fingerprint': None, 'setup': None}
    levels = (baseline.get('monitoring_baseline') or {}).get('levels', {})
    support, stop = levels.get('support') or {}, levels.get('stop') or {}
    observe, invalid, close = support.get('price'), stop.get('price'), baseline.get('previous_close')
    if (stop.get('state') == 'breached' or not positive(invalid) or not positive(close) or abs(close - stock['close']) > .005 or invalid >= close):
        result['levels_reason'] = '缺少与冻结前收一致的有效短线风险线，保留候选观察。'
        return result
    near_support = positive(observe) and invalid < observe < close
    if not near_support:
        observe = close
    observation, floor = Decimal(str(observe)), Decimal(str(invalid))
    maximum = 2 * observation - floor
    if near_support:
        maximum = min(Decimal(str(close)), maximum)
    maximum = float(maximum.quantize(Decimal('0.01'), rounding=ROUND_DOWN))
    if maximum <= observe:
        result['levels_reason'] = '可接受范围不足一个最小报价单位，保留候选观察。'
        return result
    return {**result, 'observation_price': observe, 'maximum_price': maximum, 'invalidation_price': invalid,
            'setup': 'near_support_reclaim' if near_support else 'prior_close_reclaim',
            'levels_fingerprint': digest([support if near_support else {'previous_close': close}, stop]),
            'levels_reason': ('观察位取已确认近端支撑，失效位取短线风险线，最高价取前收与观察位上方一个风险距离的较低者。'
                              if near_support else '缺少合适的近端支撑，改观察能否站回已核验前收。失效位取短线风险线，最高价为前收上方一个风险距离。')}


def _build_seed(head):
    from app.services.auction_topic_summary import _load_original_topics
    from app.services.market_service import market_page

    basis = head['business_date']
    market = get_market()
    status = market.status()
    if (status.get('snapshot_id'), status.get('data_end')) != (head['market_snapshot_id'], basis):
        return
    # Validate the named member catalog before accepting an outlook candidate.
    original_topics, member_reference_sha = _load_original_topics(head['market_snapshot_id'], basis, basis)
    outlook = market_page('emotion', basis, market=market, summary_only=True).get('market_outlook') or {}
    if (outlook.get('date'), outlook.get('snapshot_id')) != (basis, head['market_snapshot_id']):
        return
    topic, stocks, members_sha = _selection(outlook, original_topics)
    gate = outlook.get('entry_gate') or {}
    payload = {'version': VERSION, 'basis_date': basis, 'source_snapshot_id': head['market_snapshot_id'],
               'source_fingerprint': (outlook.get('provenance') or {}).get('input_fingerprint'),
               'topic': None, 'candidates': [],
               'market_gate': {'state': gate.get('status'), 'label': gate.get('label'),
                               'reason': next(iter(gate.get('reasons') or ()), None)},
               'reason': '前一交易日没有同时具备原始成员证据和至少两只已核验个股的热点候选。'}
    if topic:
        payload['topic'] = {key: topic[key] for key in ('id', 'name', 'kind', 'reason')}
        payload['topic'].update(membership_sha256=members_sha, member_reference_sha256=member_reference_sha,
                                membership_date=topic['membership_observed_date'],
                                confirmed_leaders=[stock['instrument_id'] for stock in topic['stocks']])
        ids = [stock['instrument_id'] for stock in stocks]
        calendar = market.calendar()
        if basis not in calendar:
            return None
        position = calendar.index(basis)
        start = calendar[max(0, position - 129)]
        histories = annotate_action_coverage(market.history_for_instruments(ids, start=start, end=basis),
                                             market.actions_for_instruments(ids))
        for stock in stocks:
            symbol = stock['instrument_id']
            baseline = automatic_baseline(symbol, histories.get(symbol, []), previous_day=basis,
                                          calendar=calendar, snapshot=head['market_snapshot_id'],
                                          primary_snapshot=head['primary_snapshot_id'])
            public = {key: stock[key] for key in ('instrument_id', 'code', 'name', 'reason', 'board_count', 'source_fingerprint')}
            payload['candidates'].append({**public, 'prior_close': stock['close'], **_levels(baseline, stock)})
        payload['reason'] = None
    return payload


def prepare_core_seed(head, *, guard):
    """Precompute on the published basis even if no future session is known yet."""
    from app.services.increment_access import require_business_unlocked
    from app.services.intraday_monitor import _config, _head, _json, _save

    if not head:
        return None
    with connect() as connection:
        saved = _json(connection, SEED_KEY, {})
    if saved.get('head') == head and (saved.get('payload') or {}).get('version') == VERSION:
        return saved['payload']
    guard()
    payload = _build_seed(head)
    if payload is None:
        return None
    guard()
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        if not _config(connection)['enabled'] or _head(connection) != head:
            return None
        _save(connection, SEED_KEY, {'head': head, 'payload': payload})
    return payload


def prepare_core_plan(day, head, calendar, *, guard):
    from app.services.increment_access import require_business_unlocked
    from app.services.intraday_monitor import _config, _head

    basis = _previous_day(day, calendar)
    if not head or basis is None or basis != head['business_date']:
        return
    with connect() as connection:
        if _plan_row(connection, day) is not None:
            return
    payload = prepare_core_seed(head, guard=guard)
    if payload is None:
        return
    created = now_ms()
    payload = {**payload, 'date': day, 'created_at_ms': created,
               'calendar_sha256': calendar['source_sha256'], 'calendar_receipt_date': calendar.get('date')}
    guard()
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        if not _config(connection)['enabled'] or _head(connection) != head:
            return
        connection.execute('''INSERT OR IGNORE INTO intraday_core_plan
            (trade_date,basis_date,market_snapshot_id,created_at_ms,payload_json) VALUES (?,?,?,?,?)''',
            (day, basis, head['market_snapshot_id'], created, dumps(payload)))


def _topic_frame(snapshot, sha, topic, members):
    from app.services.intraday_board_changes import _quotes
    from app.services.intraday_analysis import _member_metrics
    from app.services.intraday_rotation import _quote_projection

    code = topic['id'].removeprefix('fuyao-')
    rows = [row for row in snapshot.get('comparison_input', {}).get('sectors', ())
            if row.get('instrument_id') == code and row.get('kind') == topic['kind']]
    projected = _quote_projection(rows[0]) if len(rows) == 1 else None
    change = (projected or {}).get('change_pct')
    quotes = _quotes(snapshot)
    _, metrics = _member_metrics(members, quotes, set(), False, {})
    if not metrics['breadth_qualified'] or not _number(change) or not positive((projected or {}).get('prev_close')):
        state, reason = 'unknown', '同源指数或完整成员的可比报价覆盖不足。'
    elif change > 0 and metrics['up_ratio'] > 50 and metrics['median_change_pct'] > 0:
        state, reason = 'strong', '板块指数上涨，过半可比成员上涨，成员涨幅中位数为正。'
    elif change < 0 and metrics['decliners'] * 2 > metrics['rankable_members'] and metrics['median_change_pct'] < 0:
        state, reason = 'weak', '板块指数下跌，过半可比成员下跌，成员涨幅中位数为负。'
    else:
        state, reason = 'neutral', '板块指数与成员广度未形成同向走强。'
    from app.services.intraday_service import slots_for_version

    start, at = (datetime.fromisoformat(snapshot[key]) for key in ('collected_start_at', 'collected_end_at'))
    window = next((slot for slot in slots_for_version(snapshot['version']) if slot['key'] == snapshot['slot']), None)
    if (not window or start.tzinfo is None or at.tzinfo is None or start > at
            or any(value.astimezone(CHINA).date().isoformat() != snapshot['date'] for value in (start, at))
            or not window['start'] <= start.astimezone(CHINA).strftime('%H:%M') <= at.astimezone(CHINA).strftime('%H:%M') < window['end']):
        return None
    leaders = [quotes[symbol]['change_pct'] for symbol in topic['confirmed_leaders'] if symbol in quotes]
    return {'state': state, 'reason': reason, 'observed_at_ms': int(at.timestamp() * 1000),
            'snapshot_id': snapshot['id'], 'snapshot_sha256': sha, 'slot_key': snapshot['slot'],
            'change_pct': change, 'index_prior_close': (projected or {}).get('prev_close'),
            'leaders_available': len(leaders), 'leaders_advancing': sum(value > 0 for value in leaders),
            **{key: metrics[key] for key in
                                       ('rankable_members', 'member_coverage_pct', 'up_ratio', 'median_change_pct')}}


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _topic_sequence(frames):
    from app.services.intraday_service import SLOTS

    prior_slots = {current['key']: previous['key'] for previous, current in zip(SLOTS, SLOTS[1:])}
    for frame in frames:
        earlier = next((prior for prior in frames if prior['slot_key'] == prior_slots.get(frame['slot_key'])
                        and prior['observed_at_ms'] < frame['observed_at_ms']), None)
        if frame['state'] != 'strong':
            yield frame
        elif (earlier and frame['slot_key'] != '1330' and earlier['state'] == 'strong'
              and earlier['index_prior_close'] == frame['index_prior_close']
              and frame['leaders_available'] >= 2 and frame['leaders_advancing'] * 2 > frame['leaders_available']):
            yield {**frame, 'reason': '相邻两档板块指数和成员广度同强，前一日领涨样本中可比股票过半上涨。',
                   'previous_snapshot_id': earlier['snapshot_id'], 'previous_snapshot_sha256': earlier['snapshot_sha256']}
        else:
            yield {**frame, 'state': 'neutral', 'reason': '这一档已走强，仍需相邻板块快照和昨日领涨样本确认延续。'}


def read_core_topic(day, head):
    """Worker only. Validate original sector membership and narrow each saved frame."""
    from app.services.auction_topic_summary import _load_original_topics
    from app.services.intraday_service import decode_snapshot

    with connect() as connection:
        plan = _matching_plan(connection, day, head)
        if not plan or not plan['topic']:
            return []
        rows = connection.execute('''SELECT * FROM market_intraday_capture
            WHERE trade_date=? AND snapshot_id IS NOT NULL ORDER BY slot DESC LIMIT 8''', (day,)).fetchall()
    if not rows:
        return []
    topic, basis, snapshot_id = plan['topic'], plan['basis_date'], head['market_snapshot_id']
    topics, sha = _load_original_topics(snapshot_id, basis, basis)
    matches = [row for row in topics if row.get('topic_id') == topic['id'] and row.get('kind') == topic['kind']]
    if len(matches) != 1 or sha != topic['member_reference_sha256']:
        return []
    members = matches[0]
    if (members.get('source') != 'fuyao' or members.get('members_complete') is not True
            or members.get('observed_date') != topic['membership_date']
            or digest(sorted(set(members.get('instrument_ids') or ()))) != topic['membership_sha256']):
        return []
    frames = []
    for row in rows:
        try:
            snapshot = decode_snapshot(row)
            reference = (snapshot or {}).get('member_reference') or {}
            if (reference.get('generation'), reference.get('date')) != (snapshot_id, basis):
                continue
            frame = _topic_frame(snapshot, row['content_sha256'], topic,
                                 {'instrument_ids': members['instrument_ids'], 'complete': True, 'date': members['observed_date']})
            if frame:
                frames.append(frame)
        except (ValueError, KeyError, TypeError, HTTPException):
            continue
    return list(_topic_sequence(sorted(frames, key=lambda item: item['observed_at_ms'])))


def retain_core_quotes(connection, day, head, batch_id, slot_key, evaluations, *, topic_evidence=()):
    """Called in the existing capture commit; records compact copies of relevant receipts."""
    plan = _matching_plan(connection, day, head)
    if not plan:
        return
    for candidate in plan['candidates']:
        symbol = candidate['instrument_id']
        if symbol not in evaluations:
            continue
        quote = evaluations[symbol][0]
        at_ms = quote.get('received_at_ms')
        comparison = quote.get('previous_close_comparison') or {}
        comparable = (quote.get('valid') is True and quote.get('trade_date') == day
                      and positive(quote.get('latest_price')) and comparison.get('baseline_date') == plan['basis_date']
                      and comparison.get('snapshot_id') == plan['source_snapshot_id']
                      and comparison.get('published_previous_close') == candidate['prior_close'])
        frame = next((frame for frame in reversed(topic_evidence)
                      if type(at_ms) is int and frame['observed_at_ms'] <= at_ms), None)
        payload = {'slot_key': slot_key, 'at_ms': at_ms, 'source_time_ms': quote.get('source_time_ms'),
                   'source_sha256': quote.get('source_sha256'),
                   'price': quote.get('latest_price') if comparable else None,
                   'change_pct': quote.get('change_pct') if comparable else None,
                   'comparable': comparable, 'quote_reason': quote.get('reason'), 'batch_id': batch_id,
                   'topic': frame, 'tradability': 'one_price' if comparable and quote.get('high') == quote.get('low') else None}
        connection.execute('INSERT OR IGNORE INTO intraday_core_sample VALUES (?,?,?,?)',
                           (day, symbol, slot_key, dumps(payload)))


def _closing_review(day, plan, market, head):
    from app.services.intraday_stock_detail import closing_for_symbols

    ids = [row['instrument_id'] for row in plan['candidates']]
    if not ids:
        return {}
    result = closing_for_symbols(day, ids, market=market)
    if result.get('closing_date') != day or result.get('closing_snapshot_id') != head['market_snapshot_id']:
        return None
    histories = market.history_for_instruments(ids, start=day, end=day)
    reviews = {}
    for item in plan['candidates']:
        symbol = item['instrument_id']
        values = result['items'].get(symbol, {})
        rows = histories.get(symbol, [])
        quote = rows[0] if len(rows) == 1 and rows[0].get('date') == day else {}
        close = quote.get('close')
        change = values.get('closing_change_pct')
        reviewed = (_number(change) and positive(close) and positive(quote.get('volume'))
                    and abs((close / item['prior_close'] - 1) * 100 - change) <= .01)
        observation = item['observation_price']
        invalidation = item['invalidation_price']
        if not reviewed:
            state, reason = 'unknown', '正式收盘与冻结前收的可比性未能核验。'
        elif not observation:
            state, reason = 'observed', '已核验正式收盘，原计划价位证据不足。'
        elif close < invalidation:
            state, reason = 'invalidated', '正式收盘低于原计划失效位。'
        elif close >= observation:
            state, reason = 'held', '正式收盘处于原观察位之上或相等。'
        else:
            state, reason = 'below_observation', '正式收盘低于观察位，仍未跌破原计划失效位。'
        reviews[symbol] = {'state': state, 'reason': reason, 'close': close if reviewed else None,
                           'change_from_observation_pct': round((close / observation - 1) * 100, 4) if reviewed and observation else None,
                           'source_snapshot_id': head['market_snapshot_id'], 'date': day,
                           'source_fingerprint': digest(quote) if reviewed else None}
    return reviews


def finalize_core_plans(head, *, guard):
    if not head:
        return
    with connect() as connection:
        plans = connection.execute('''SELECT * FROM intraday_core_plan WHERE trade_date<=? AND closing_json IS NULL
                                      ORDER BY trade_date DESC LIMIT 3''', (head['business_date'],)).fetchall()
        cleanup = connection.execute('SELECT 1 FROM intraday_core_plan LIMIT 1 OFFSET ?', (HISTORY_DATES,)).fetchone()
    if cleanup:
        guard()
        with connect() as connection:
            connection.execute('''DELETE FROM intraday_core_plan WHERE trade_date IN (
                SELECT trade_date FROM intraday_core_plan ORDER BY trade_date DESC LIMIT 30 OFFSET ?)''', (HISTORY_DATES,))
    if not plans:
        return
    market = get_market()
    for row in plans:
        plan = json.loads(row['payload_json'])
        guard()
        day = row['trade_date']
        closing_market, closing_head = market, head
        if day < head['business_date']:
            with connect() as connection:
                original = connection.execute('''SELECT json_extract(lineage_json,'$.market_snapshot_id')
                    FROM dataset_snapshot WHERE module='daily_raw' AND state='published' AND data_end=?
                    ORDER BY published_at_ms,snapshot_id LIMIT 1''', (day,)).fetchone()
            if not original or not original[0]:
                reviews = {item['instrument_id']: {'state': 'unknown', 'close': None, 'change_from_observation_pct': None,
                           'reason': '缺少对应日期的原正式发布代际，盘后收盘证据待核验。'} for item in plan['candidates']}
            else:
                from app.analytics.market import MarketData
                from app.core import data_dir

                closing_market = MarketData(data_dir(), snapshot_id=original[0])
                closing_head = {'market_snapshot_id': original[0], 'business_date': day}
                reviews = _closing_review(day, plan, closing_market, closing_head)
                if reviews is None:
                    reviews = {item['instrument_id']: {'state': 'unknown', 'close': None, 'change_from_observation_pct': None,
                               'reason': '对应日期的原正式发布资料无法完整核验。'} for item in plan['candidates']}
        else:
            reviews = _closing_review(day, plan, closing_market, closing_head)
        if reviews is not None:
            guard()
            with connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                from app.services.increment_access import require_business_unlocked
                from app.services.intraday_monitor import _head

                require_business_unlocked(connection)
                if _head(connection) == head:
                    connection.execute('UPDATE intraday_core_plan SET closing_json=? WHERE trade_date=? AND closing_json IS NULL',
                                       (dumps(reviews), row['trade_date']))


def _quote_history(samples, day, now):
    from app.services.intraday_monitor_rules import SLOT_POSITIONS, SLOTS

    ordered = sorted(samples, key=lambda sample: SLOT_POSITIONS[sample['slot_key']])
    day_value = date.fromisoformat(day)
    if now.date() < day_value:
        return ordered
    deadlines_passed = [slot for slot in SLOTS if now >= datetime.combine(day_value, time.fromisoformat(slot), CHINA)
                        + timedelta(minutes=2)]
    if deadlines_passed and (not ordered or SLOT_POSITIONS[ordered[-1]['slot_key']] < SLOT_POSITIONS[deadlines_passed[-1]]):
        ordered.append({'slot_key': deadlines_passed[-1], 'comparable': False})
    return ordered


def _matching_facts(cache, row):
    entry = cache.get(row['trade_date']) if isinstance(cache, dict) else None
    if (isinstance(entry, dict) and entry.get('basis_date') == row['basis_date']
            and entry.get('source_snapshot_id') == row['market_snapshot_id']
            and isinstance(entry.get('items'), dict)):
        return entry
    return None


def _candidate_facts(value, basis):
    last = value.get('last_limit_up_date')
    try:
        last = last if isinstance(last, str) and date.fromisoformat(last).isoformat() == last and last <= basis else None
    except ValueError:
        last = None
    returns = ('change_30d_pct', 'return_ytd_pct')
    counts = ('limit_up_ytd', 'limit_up_ytd_observed')
    return {**{key: value[key] if _number(value.get(key)) else None for key in returns},
            **{key: value[key] if type(value.get(key)) is int and value[key] >= 0 else None for key in counts},
            'last_limit_up_date': last,
            **{key: value.get(key) if isinstance(value.get(key), str) else None for key in (
                'change_30d_reason', 'return_ytd_reason', 'limit_up_ytd_reason', 'last_limit_up_reason')}}


def prepare_core_candidate_facts(*, guard):
    """Fill one plan's display-only cache during existing worker maintenance."""
    from app.analytics.market import MarketData
    from app.core import data_dir
    from app.services.increment_access import require_business_unlocked
    from app.services.intraday_monitor import _json, _save
    from app.services.intraday_monitor_metadata import SYMBOL, core_basis_statistics, read_metadata

    with connect() as connection:
        cache = _json(connection, CANDIDATE_FACTS_KEY, {})
        plans = connection.execute('''SELECT trade_date,basis_date,market_snapshot_id FROM intraday_core_plan
                                    ORDER BY trade_date DESC LIMIT ?''', (HISTORY_DATES,)).fetchall()
        selected = next((plan for plan in plans if _matching_facts(cache, plan) is None), None)
        if selected is None:
            return
        row = _plan_row(connection, selected['trade_date'])
        basis, snapshot = row['basis_date'], row['market_snapshot_id']
        plan = json.loads(row['payload_json'])
        symbols = [item['instrument_id'] for item in plan['candidates'][:LIMIT] if SYMBOL.fullmatch(item['instrument_id'])]
        origin = connection.execute('''SELECT snapshot_id FROM dataset_snapshot
            WHERE module='daily_raw' AND state='published' AND data_end=?
              AND coalesce(nullif(json_extract(lineage_json,'$.market_snapshot_id'),''),snapshot_id)=?
            ORDER BY published_at_ms,snapshot_id LIMIT 1''', (basis, snapshot)).fetchone() if symbols else None
        head = {'business_date': basis, 'market_snapshot_id': snapshot, 'primary_snapshot_id': origin[0]} if origin else None
        cached = read_metadata(connection, head) if head else {}
    statistics, reason = {}, None
    if symbols:
        if all(symbol in cached for symbol in symbols):
            statistics = cached
        elif head and MARKET_SNAPSHOT.fullmatch(snapshot):
            guard()
            market = MarketData(data_dir(), snapshot_id=snapshot)
            try:
                statistics = core_basis_statistics(market, head, symbols, guard=guard)
            except (OSError, ValueError):
                guard()
                reason = '计划依据日的原正式行情或历史覆盖未通过核验。'
            finally:
                market.close()
        else:
            reason = '未留存计划依据日的原正式发布代际。'
    entry = {'basis_date': basis, 'source_snapshot_id': snapshot, 'reason': reason,
             'items': {symbol: _candidate_facts(statistics.get(symbol, {}), basis) for symbol in symbols}}
    guard()
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        if _plan_row(connection, row['trade_date']) != row:
            return
        cache = _json(connection, CANDIDATE_FACTS_KEY, {})
        if not isinstance(cache, dict):
            cache = {}
        cache[row['trade_date']] = entry
        _save(connection, CANDIDATE_FACTS_KEY, {plan['trade_date']: cache[plan['trade_date']] for plan in plans
                                                if plan['trade_date'] in cache})


def _preview_session(head, receipts, today):
    basis = head['business_date']
    unknown = {'state': 'unknown', 'receipt_date': None, 'source_sha256': None,
               'reason': '已保存日历尚未核验依据日之后的下一交易日。'}
    for receipt in receipts:
        if not isinstance(receipt, dict):
            continue
        days = receipt.get('days')
        receipt_date = receipt.get('date')
        if (not isinstance(receipt_date, str) or not basis <= receipt_date <= today
                or not isinstance(days, list) or basis not in days):
            continue
        position = days.index(basis)
        if position + 1 >= len(days):
            continue
        following = days[position + 1]
        try:
            valid_dates = all(isinstance(day, str) and date.fromisoformat(day).isoformat() == day for day in days)
            valid_receipt = date.fromisoformat(receipt_date).isoformat() == receipt_date
        except ValueError:
            continue
        if valid_dates and valid_receipt and _previous_day(following, receipt) == basis:
            return following, {'state': 'ready', 'receipt_date': receipt_date,
                               'source_sha256': receipt['source_sha256'], 'reason': None}
    return None, unknown


def read_next_core_plan(*, now=None):
    """Project the worker's saved close-based candidates before a dated session exists."""
    from app.services.intraday_monitor import _config, _head, _json, CALENDAR_KEY
    from app.services.intraday_monitor_metadata import SYMBOL, read_metadata
    from app.services.intraday_service import AUTOMATION_CALENDAR_KEY

    now = now or datetime.now(CHINA)
    today = now.astimezone(CHINA).date().isoformat()
    with connect() as connection:
        connection.execute('BEGIN')
        head = _head(connection)
        config = _config(connection)
        enabled = config['enabled'] and config['legacy_core_plan']
        dates = [row[0] for row in connection.execute('''SELECT trade_date FROM intraday_core_plan
            ORDER BY trade_date DESC LIMIT ?''', (HISTORY_DATES,))]
        result = {'view': 'next', 'stage': 'preview', 'date': None, 'available_dates': dates, 'plan': None,
                  'preparation': {'state': 'preparing' if enabled else 'disabled',
                      'basis_date': head['business_date'] if head else None,
                      'source_snapshot_id': head['market_snapshot_id'] if head else None,
                      'prepared_at_ms': None,
                      'reason': ('等待唯一工作进程保存最新正式盘面的候选摘要。' if enabled
                                 else '旧双股核心计划尚未开启，候选摘要由唯一工作进程在明确开启后准备。')},
                  'calendar': {'state': 'unknown', 'receipt_date': None, 'source_sha256': None,
                               'reason': '下一交易日尚待已保存日历核验。'}, 'reason': None}
        if not head or head['business_date'] > today:
            result['preparation'].update(state='unavailable', reason='暂无可核验的已发布盘面依据日。')
        else:
            receipts = [_json(connection, key, {}) for key in (CALENDAR_KEY, AUTOMATION_CALENDAR_KEY)]
            result['date'], result['calendar'] = _preview_session(head, receipts, today)
            saved = connection.execute('''SELECT value_json,updated_at_ms FROM platform_setting
                WHERE key=? AND length(CAST(value_json AS BLOB))<=?''', (SEED_KEY, 64 * 1024)).fetchone()
            try:
                value = json.loads(saved['value_json']) if saved else None
                payload = value.get('payload') if isinstance(value, dict) else None
                candidates = payload.get('candidates') if isinstance(payload, dict) else None
                valid = (isinstance(payload, dict) and value.get('head') == head
                         and payload.get('version') == VERSION and payload.get('basis_date') == head['business_date']
                         and payload.get('source_snapshot_id') == head['market_snapshot_id']
                         and type(saved['updated_at_ms']) is int and 0 < saved['updated_at_ms'] <= int(now.timestamp() * 1000)
                         and isinstance(candidates, list) and len(candidates) <= LIMIT
                         and all(isinstance(item, dict) and isinstance(item.get('instrument_id'), str)
                                 and SYMBOL.fullmatch(item['instrument_id']) for item in candidates)
                         and len({item['instrument_id'] for item in candidates}) == len(candidates))
            except (ValueError, TypeError):
                valid = False
            if valid:
                metrics = read_metadata(connection, head)
                plan = {**payload, 'stage': 'preview', 'date': result['date'],
                        'prepared_at_ms': saved['updated_at_ms'], 'created_at_ms': None, 'candidates': []}
                for item in candidates:
                    history = metrics.get(item['instrument_id'])
                    plan['candidates'].append({**item, 'review': None, 'close': None,
                        'status': {'state': 'unknown', 'label': '待开盘确认',
                                   'reason': '候选和参考价已保存，等待适用交易日的个股与题材采样。',
                                   'quote': None, 'topic': None},
                        'history': {'basis_date': head['business_date'],
                            **_candidate_facts(history if isinstance(history, dict) else {}, head['business_date']),
                            'reason': None if history is not None else '依据日的历史指标待工作进程准备。'}})
                result['plan'] = plan
                result['preparation'].update(state='ready', prepared_at_ms=saved['updated_at_ms'], reason=None)
                result['reason'] = payload.get('reason')
    if result['plan'] is None:
        result['reason'] = result['preparation']['reason']
    return result


def read_core_plan(day=None, *, now=None, view='today'):
    """Read the saved plan and same-day published close evidence."""
    if view == 'next':
        if day is not None:
            raise HTTPException(422, '下一交易日候选预览由已发布盘面确定，请勿同时指定日期')
        return read_next_core_plan(now=now)
    if view != 'today':
        raise HTTPException(422, '请选择当日计划或下一交易日候选预览')
    from app.services.intraday_core_rules import evaluate_core_status
    from app.services.intraday_monitor_close import close_for_stock, monitor_close_generations, read_monitor_close

    if day is not None:
        try:
            if date.fromisoformat(day).isoformat() != day:
                raise ValueError
        except ValueError as exc:
            raise HTTPException(422, '请选择有效的核心计划日期') from exc
    now = now or datetime.now(CHINA)
    today = now.date().isoformat()
    requested = day or today
    from app.services.intraday_monitor import _json

    with connect() as connection:
        connection.execute('BEGIN')
        row = _plan_row(connection, requested)
        if row is None and day is None and date.fromisoformat(today).weekday() >= 5:
            row = connection.execute('SELECT * FROM intraday_core_plan WHERE trade_date<=? ORDER BY trade_date DESC LIMIT 1',
                                     (today,)).fetchone()
        dates = [item[0] for item in connection.execute('''SELECT trade_date FROM intraday_core_plan ORDER BY trade_date DESC LIMIT ?''',
                                                       (HISTORY_DATES,))]
        if row is None:
            return {'date': requested, 'available_dates': dates, 'plan': None,
                    'reason': '暂无当日计划。开启盘中监控后，系统在已核验交易日使用前一日正式行情准备。'}
        samples = connection.execute('''SELECT instrument_id,payload_json FROM intraday_core_sample
                                        WHERE trade_date=? ORDER BY instrument_id,slot_key''', (row['trade_date'],)).fetchall()
        facts = _matching_facts(_json(connection, CANDIDATE_FACTS_KEY, {}), row)
        generations = monitor_close_generations(connection, row['trade_date'])
    closing = read_monitor_close(row['trade_date'], generations, now=now)
    plan = json.loads(row['payload_json'])
    reviews = json.loads(row['closing_json'] or '{}')
    for item in plan['candidates']:
        symbol = item['instrument_id']
        quotes = _quote_history([json.loads(sample['payload_json']) for sample in samples
                                 if sample['instrument_id'] == symbol], row['trade_date'], now)
        topic = next((quote['topic'] for quote in reversed(quotes) if quote.get('topic')), None)
        status = evaluate_core_status(item, quotes, topic)
        gate = plan.get('market_gate') or {}
        if status['state'] == 'ready_for_review' and gate.get('state') == 'blocked':
            status.update(state='waiting_market', label='等待市场复核', reason=gate['reason'])
        review = reviews.get(symbol)
        if review is not None:
            first_ready = None
            if gate.get('state') != 'blocked':
                for index, quote in enumerate(quotes):
                    if evaluate_core_status(item, quotes[:index + 1], quote.get('topic'))['state'] == 'ready_for_review':
                        first_ready = quote['at_ms']
                        break
            review = {**review, 'first_ready_at_ms': first_ready}
        saved_facts = facts['items'].get(symbol) if facts else None
        item.update(status=status, review=review, close=close_for_stock(closing, symbol), history={
            'basis_date': row['basis_date'],
            **_candidate_facts(saved_facts if isinstance(saved_facts, dict) else {}, row['basis_date']),
            'reason': facts.get('reason') if facts else '计划依据日的历史指标待准备。',
        })
    return {'date': row['trade_date'], 'available_dates': dates, 'plan': plan, 'reason': plan.get('reason')}
