"""Only original terminal captures and published immutable Parquet enter the scan."""
from collections import Counter
from datetime import datetime, time
import json
import re

from fastapi import HTTPException

from app.analytics.market_storage import safe_object, verify_immutable_file
from app.core import connect, digest, published_dir
from app.services import intraday_service as intraday
from app.services.auction_topic_summary import _load_original_topics
from app.services.intraday_board_changes import _pools, _record_payload, frame_quotes, sealed_heights
from app.services.intraday_close import closing_data, _prices
from app.services.noon_membership_context import GENERATION, MAX_TOPICS, MAX_MEMBERS
from app.services.noon_collection import CHINA, STOCK_CODE

SLOTS = ('0935', '0945', '1000', '1030', '1100', 'noon', '1330', '1400', '1430', 'close')
TERMINAL = "'succeeded','partial','no_change'"
SHA = re.compile('[a-f0-9]{64}')
TOPIC_CODE = re.compile(r'[0-9A-Za-z._-]{1,32}')
MAX_STOCKS = 10000
STOCK_CHECK = re.compile(r'stocks_page_[0-9]+')
MAX_MA_SYMBOLS = 1500

CLOSE_SQL = '''SELECT s.snapshot_id AS sql_id,s.data_end AS trade_date,s.published_at_ms,
    s.manifest_path,s.manifest_sha256,s.job_id,
    json_extract(s.lineage_json,'$.market_snapshot_id') AS snapshot_id
    FROM dataset_snapshot s JOIN job j ON j.job_id=s.job_id
    WHERE s.module='daily_raw' AND s.state='published' AND s.price_basis='none'
      AND json_extract(s.lineage_json,'$.source')='fuyao'
      AND s.published_at_ms IS NOT NULL AND j.status IN (''' + TERMINAL + ')'


def local_time(value):
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError('来源时区待核')
    return parsed.astimezone(CHINA)


def local_stamp(value):
    return datetime.fromtimestamp(value / 1000, CHINA)


def opening(day):
    return datetime.combine(datetime.fromisoformat(day).date(), time(9, 30), CHINA)


def closing(day):
    return datetime.combine(datetime.fromisoformat(day).date(), time(15), CHINA)


def close_record(connection, day, *, generation=None, before=None):
    clause = ''
    args = [day, int(closing(day).timestamp() * 1000)]
    if generation is not None:
        clause += " AND json_extract(s.lineage_json,'$.market_snapshot_id')=?"
        args.append(generation)
    if before is not None:
        clause += ' AND s.published_at_ms<=?'
        args.append(int(before.timestamp() * 1000))
    return connection.execute(CLOSE_SQL + ''' AND s.data_end=? AND s.published_at_ms>=?''' + clause +
                              ' ORDER BY s.published_at_ms,s.snapshot_id LIMIT 1', args).fetchone()


def capture_record(connection, day, slot):
    table = 'market_noon_snapshot' if slot == 'noon' else 'market_intraday_capture'
    slot_column = "'noon' AS slot,s.recorded_at_ms" if slot == 'noon' else 's.slot'
    clause = '' if slot == 'noon' else ' AND s.slot=?'
    args = (day,) if slot == 'noon' else (day, slot)
    return connection.execute(f'''SELECT s.trade_date,s.snapshot_id,s.content_sha256,s.payload_json,s.job_id,
        {slot_column},j.requested_by,j.status,j.parameters_hash,j.parameters_json,j.finished_at_ms
        FROM {table} s JOIN job j ON j.job_id=s.job_id
        WHERE s.trade_date=? AND s.snapshot_id IS NOT NULL AND j.target_date=s.trade_date
          AND j.status IN ({TERMINAL})''' + clause, args).fetchone()


def capture_input(row):
    day, slot = row['trade_date'], row['slot']
    params = json.loads(row['parameters_json'])
    value = (_record_payload(row, 8 * 1024 * 1024) if slot == 'noon' else intraday.decode_snapshot(row))
    operation = 'noon_snapshot' if slot == 'noon' else 'intraday_snapshot'
    automatic = params.get('automation')
    if slot != 'noon' and (row['requested_by'] not in ('manual', 'automatic')
            or (row['requested_by'] == 'automatic') != (automatic is not None)
            or automatic is not None and (not isinstance(automatic, dict)
                or not SHA.fullmatch(str(automatic.get('calendar_sha256')))
                or type(automatic.get('revision')) is not int or automatic['revision'] < 1)):
        raise ValueError('原盘中任务授权待核')
    if (params.get('operation') != operation or params.get('source_id') != 'fuyao'
            or params.get('date') != day or params.get('version') != value['version']
            or value.get('date') != day or digest(params) != row['parameters_hash']):
        raise ValueError('任务冻结输入与原快照不符')
    start, end = (local_time(value[key]) for key in ('collected_start_at', 'collected_end_at'))
    available = max(end, local_stamp(row['finished_at_ms']))
    if not day == start.date().isoformat() == end.date().isoformat() == available.date().isoformat() or start > end:
        raise ValueError('原快照实际采集或留存时间待核')
    if slot == 'noon':
        if (value['version'] != 'noon-snapshot-v1' or not time(11, 30) <= start.time() <= end.time() < time(13)
                or not value.get('calendar', {}).get('verified')):
            raise ValueError('午间盘口时段或交易日历无法核验')
        value = {**value, 'slot': 'noon', 'id': row['snapshot_id'],
                 'comparison_input': {'stocks': value.get('stocks', ())}}
        checks = [item for item in value.get('sources', []) if item.get('source') == 'fuyao'
                  and item.get('state') == 'received' and SHA.fullmatch(str(item.get('sha256')))]
        market_checks = [item['sha256'] for item in checks if STOCK_CHECK.fullmatch(item.get('domain', ''))]
        cal = next((item['sha256'] for item in checks if item.get('domain') == 'calendar'), None)
    else:
        plan = next(item for item in intraday.slots_for_version(value['version']) if item['key'] == slot)
        if (params.get('slot') != slot or not time.fromisoformat(plan['start']) <= start.time()
                <= end.time() < time.fromisoformat(plan['end'])):
            raise ValueError('盘中盘口时段超出原冻结窗口')
        checks = [item for item in value.get('source_checks', []) if item.get('state') == 'accepted'
                  and SHA.fullmatch(str(item.get('response_sha256')))]
        market_checks = [item['response_sha256'] for item in checks if STOCK_CHECK.fullmatch(item.get('domain', ''))]
        cal = next((item['response_sha256'] for item in checks if item.get('domain') == 'calendar'), None)
    if not market_checks or not cal or slot != 'noon' and automatic and automatic['calendar_sha256'] != cal:
        raise ValueError('原盘口分页或交易日历凭证待核')
    quotes = value['comparison_input'].get('stocks', ())
    if not 0 < len(quotes) <= MAX_STOCKS:
        raise ValueError('股票报价范围超出原件边界')
    point = {'date': day, 'slot': slot, 'snapshot_id': row['snapshot_id'],
             'observed_at': end.isoformat(), 'available_at': available.isoformat()}
    return value, point, {'calendar_sha256': cal, 'quote_page_sha256': market_checks,
                          'sha256': row['content_sha256'], 'requested_by': row['requested_by'],
                          'collection_started_at': start.isoformat()}


def verify_sql_close(record):
    root = published_dir()
    path = safe_object(root, record['manifest_path'])
    size = path.stat().st_size
    if not 0 < size <= 2 * 1024 * 1024:
        raise ValueError('正式收盘目录清单超过验证容量')
    verify_immutable_file(path, record['manifest_sha256'], size)
    manifest = json.loads(path.read_bytes())
    if (manifest.get('snapshot_id') != record['sql_id'] or manifest.get('module') != 'daily_raw'
            or (manifest.get('lineage') or {}).get('market_snapshot_id') != record['snapshot_id']):
        raise ValueError('正式收盘发布清单身份待核')


def read_close(record, *, with_names=True, review_feedback=False):
    if record is None or not GENERATION.fullmatch(str(record['snapshot_id'])):
        raise ValueError('缺少指定日原正式发布回执')
    verify_sql_close(record)
    value = closing_data(record['trade_date'], record['snapshot_id'], allow_missing_pool=True,
                         with_names=with_names, review_feedback=review_feedback)
    stamp = local_stamp(record['published_at_ms'])
    if abs((local_time(value['published_at']) - stamp).total_seconds()) > 300:
        raise ValueError('正式收盘发布时点无法对账')
    return value, max(stamp, local_time(value['published_at']))


def read_frame_close(connection, frame, point, source, *, review_feedback=False):
    """Reopen only the original close, including its dated pools and publication time."""
    day, identity = point['date'], point['snapshot_id']
    if point['slot'] != 'close' or (day, 'close', identity, point['available_at']) != (
            frame['trade_date'], frame['slot'], frame['source_id'], frame['available_at']):
        raise ValueError('收盘留档身份不符')
    record = close_record(connection, day, generation=identity)
    if (not record or record['manifest_sha256'] != frame['source_sha256']
            or not source or source.get('sql_sha256') != frame['source_sha256']):
        raise ValueError('收盘发布回执不符')
    value, known = read_close(record, with_names=False, review_feedback=review_feedback)
    binding = value['source_binding']
    if (binding != source.get('close') or value['date'] != day or value['generation'] != identity
            or binding['content_sha256'] != source.get('sha256')
            or binding['collected_end_at'] != point['observed_at'] or known.isoformat() != point['available_at']):
        raise ValueError('原收盘代际或时点不符')
    return value


def _seal_names(value, quotes, heights, up):
    """Compact rows may omit names. Only use matching prices in the same capture."""
    names = {code: set() for code in heights if not up[code].get('name') and not quotes[code].get('name')}
    if not names:
        return
    rows = [value.get('sealed_stocks'), value.get('stocks')]
    boards, ladder = value.get('board_stocks'), value.get('ladder')
    if isinstance(boards, dict):
        rows.extend(group.get('items') for group in boards.values() if isinstance(group, dict))
    if isinstance(ladder, dict) and isinstance(ladder.get('groups'), list):
        rows.extend(group.get('items') for group in ladder['groups'] if isinstance(group, dict))
    for samples in rows:
        if not isinstance(samples, (list, tuple)):
            continue
        for sample in samples:
            if not isinstance(sample, dict):
                continue
            code, name = sample.get('instrument_id'), sample.get('name')
            if (isinstance(code, str) and code in names and isinstance(name, str) and name and name != code
                    and sample.get('change_pct') == quotes[code]['change_pct']):
                names[code].add(name)
    for code, matches in names.items():
        if len(matches) == 1:
            up[code] = {**up[code], 'name': matches.pop()}


def read_frame_slot(connection, frame, point, *, source=None, with_names=False):
    """Read the exact saved observation. Pool absence never substitutes for coverage."""
    day, slot, identity = (point[field] for field in ('date', 'slot', 'snapshot_id'))
    if slot not in SLOTS[:-1] or (day, slot, identity, point.get('available_at')) != (
            frame['trade_date'], frame['slot'], frame['source_id'], frame['available_at']):
        raise ValueError('所选盘中时点不符')
    record = capture_record(connection, day, slot)
    if (record is None or record['snapshot_id'] != identity
            or record['content_sha256'] != frame['source_sha256']):
        raise ValueError('原盘口留档身份不符')
    value, captured, proof = capture_input(record)
    if captured != point or source is not None and source.get('sha256') != proof['sha256']:
        raise ValueError('原盘口时点或来源不符')
    quotes = frame_quotes(value)
    pools = _pools(value)
    heights = sealed_heights(value, quotes, pools=pools)
    if with_names:
        _seal_names(value, quotes, heights, pools['limit_up'][0])
    return quotes, heights, pools


def read_frame_boards(connection, frame, point, *, source=None):
    """Return original quotes and positive seal heights for one archived observation."""
    try:
        if point['slot'] == 'close':
            value = read_frame_close(connection, frame, point, source)
            quotes = value['quotes']
            return quotes, {row['instrument_id']: row.get('continue_day_cnt')
                            for row in value['pools']['limit_up']['items'] if row['instrument_id'] in quotes}
        quotes, heights, _ = read_frame_slot(connection, frame, point, source=source)
        return quotes, heights
    except (HTTPException, OSError, KeyError, TypeError, ValueError):
        return {}, {}


def topic_index(rows, day):
    if not isinstance(rows, list) or len(rows) > MAX_TOPICS:
        raise ValueError('冻结归属目录超过有界容量')
    counts = Counter((row.get('source'), row.get('kind'), row.get('topic_code'))
                     for row in rows if isinstance(row, dict))
    topics = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        key = (row.get('source'), row.get('kind'), row.get('topic_code'))
        observed, symbols = row.get('observed_date'), row.get('instrument_ids')
        if (key[0] != 'fuyao' or key[1] not in ('industry', 'concept') or
                not TOPIC_CODE.fullmatch(str(key[2])) or counts[key] != 1
                or not isinstance(observed, str) or len(observed) != 10 or observed > day
                or not isinstance(symbols, list) or not 0 < len(symbols) <= MAX_MEMBERS
                or any(not isinstance(code, str) or not STOCK_CODE.fullmatch(code) for code in symbols)
                or len(symbols) != len(set(symbols))):
            continue
        name = row.get('name')
        if not isinstance(name, str) or not name or len(name) > 100:
            continue
        topic_key = ':'.join(key)
        topics[topic_key] = {'key': topic_key, 'source': key[0], 'kind': key[1], 'code': key[2],
                            'name': name, 'membership_date': observed, 'symbols': frozenset(symbols),
                            'membership_sha256': digest([key, observed, sorted(symbols)]),
                            'complete': row.get('members_complete') is True,
                            'historical_membership': row.get('historical_membership') is True}
    return topics


def _noon_topics(topics, value):
    frozen = value.get('sector_memberships', {}).get('items', {})
    result = {}
    for key, topic in topics.items():
        row = frozen.get(topic['code'], {})
        if (row.get('source'), row.get('kind'), row.get('members_observed_date')) != (
                topic['source'], topic['kind'], topic['membership_date']):
            continue
        symbols = row.get('instrument_ids', [])
        if not isinstance(symbols, list) or frozenset(symbols) != topic['symbols'] or len(symbols) != len(topic['symbols']):
            continue
        result[key] = {**topic, 'complete': topic['complete'] and row.get('members_complete') is True}
    return result


def verified_topics(generation, prior, before):
    with connect() as conn:
        records = conn.execute('''SELECT published_at_ms FROM dataset_snapshot
            WHERE module='topics' AND state='published' AND data_end=?
              AND json_extract(lineage_json,'$.market_snapshot_id')=? LIMIT 2''', (prior, generation)).fetchall()
    if len(records) != 1 or not records[0][0] or local_stamp(records[0][0]) > before:
        raise ValueError('盘口开始前缺少原归属目录发布时点')
    return _load_original_topics(generation, prior, prior)


def _intraday_market(value, point):
    day = point['date']
    if point['slot'] == 'noon':
        generation = value.get('sector_memberships', {}).get('source_snapshot_id')
        prior = value.get('calendar', {}).get('previous_day')
    else:
        identity = value.get('member_reference') or {}
        generation, prior = identity.get('generation'), identity.get('date')
        if value.get('relay_feedback', {}).get('prior_session', {}).get('date') != prior:
            raise ValueError('原采集回执与严格前一交易日不符')
    if not isinstance(prior, str) or prior >= day or not GENERATION.fullmatch(str(generation)):
        raise ValueError('原冻结的前日行情及归属来源待核')
    before = local_time(value['collected_start_at'])
    with connect() as conn:
        record = close_record(conn, prior, generation=generation, before=before)
        if record is None:
            raise ValueError('盘口开始前缺少冻结代际的正式回执')
    basis, known_at = read_close(record)
    if known_at > before:
        raise ValueError('原正式行情在采集开始后才可知')
    rows, reference_sha = verified_topics(generation, prior, before)
    topics = topic_index(rows, day)
    if point['slot'] == 'noon':
        topics = _noon_topics(topics, value)
    return basis, topics, reference_sha, known_at


def _same_slot(day, slot, current_start):
    try:
        with connect() as conn:
            record = capture_record(conn, day, slot)
        value, point, proof = capture_input(record) if record else ({}, {}, {})
        if value and local_time(point['available_at']) < current_start:
            quotes = frame_quotes(value)
            return ({code: quote['amount'] for code, quote in quotes.items() if (quote.get('amount') or 0) > 0},
                    {'snapshot_id': point['snapshot_id'], 'date': day, 'slot': slot, **proof})
    except (TypeError, ValueError, KeyError):
        pass
    return {}, None


def capture_frame(row):
    value, point, proof = capture_input(row)
    basis, topics, reference_sha, known = _intraday_market(value, point)
    previous = basis['date']
    same_slot, amount_proof = _same_slot(previous, point['slot'], local_time(proof['collection_started_at']))
    quotes = frame_quotes(value)
    pools = _pools(value)
    dates = basis['reference']['calendar']
    return {'point': point, 'proof': {
        **proof, 'previous_date': previous, 'previous_close': basis['source_binding'],
        'previous_close_known_at': known.isoformat(), 'membership_sha256': reference_sha,
        'membership_generation': basis['generation'], 'same_slot': amount_proof,
    }, 'topics': topics, 'quotes': quotes, 'prior_close': {
        code: quote['latest_price'] for code, quote in basis['quotes'].items()},
        'same_slot': same_slot, 'calendar': [*dates[-40:], point['date']],
        'sealed': quotes.keys() & pools['limit_up'][0].keys(),
        'broken': quotes.keys() & pools['limit_break'][0].keys(),
        'names': {code: item['name'] for code, item in basis['quotes'].items()},
        'planned': [item['key'] for item in intraday.slots_for_version(value['version'])] if point['slot'] != 'noon' else [],
        'declared': value.get('summary', {}).get('stock_declared') or len(value['comparison_input']['stocks'])}


def ma10_crossings(basis, symbols):
    """Two adjacent frozen MA10 values need eleven positive-volume raw closes."""
    day, generation = basis['date'], basis['generation']
    calendar = basis['reference']['calendar']
    days = calendar[max(0, calendar.index(day) - 10):calendar.index(day) + 1]
    if len(days) != 11 or not symbols or len(symbols) > MAX_MA_SYMBOLS:
        return {}
    root = published_dir()
    manifest = json.loads(safe_object(root, generation + '/manifest.json').read_bytes())
    summary = manifest['summary']
    from app.services.intraday_close import _action_days
    actions, action_sha = _action_days(root, generation, summary, symbols)
    if actions is None:
        return {}
    rows, descriptor_sha, price_shas = _prices(root, generation, summary, days, symbols=symbols)
    output = {}
    for code in symbols:
        if None in actions.get(code, ()) or any(days[0] <= ex <= day for ex in actions.get(code, ())):
            continue
        stock = [rows.get((at, code)) for at in days]
        if any(row is None for row in stock):
            continue
        prices = [row['close'] for row in stock]
        price, previous = prices[-1], prices[-2]
        ma, old_ma = sum(prices[1:]) / 10, sum(prices[:-1]) / 10
        if price < ma and previous >= old_ma:
            output[code] = {'price': price, 'previous_price': previous, 'ma10': ma, 'previous_ma10': old_ma,
                            'dates': days, 'price_basis': 'none', 'company_actions_sha256': action_sha,
                            'price_manifest_sha256': descriptor_sha, 'price_sha256': price_shas}
    return output


def formal_frame(row, symbols):
    basis, known = read_close(row)
    day = basis['date']
    dates = basis['reference']['calendar']
    previous = dates[dates.index(day) - 1] if dates.index(day) else None
    with connect() as conn:
        prior_record = close_record(conn, previous, before=opening(day)) if previous else None
    binding = basis['source_binding']
    try:
        prior, prior_known = read_close(prior_record)
        if prior_known > opening(day):
            raise ValueError('严格前日资料晚于开盘')
        # Keep the pre-open membership for today's trajectory, including at close.
        rows, reference_sha = verified_topics(prior['generation'], previous, opening(day))
    except (OSError, TypeError, ValueError, KeyError):
        point = {'date': day, 'slot': 'close', 'snapshot_id': basis['generation'],
                 'observed_at': binding['collected_end_at'], 'available_at': known.isoformat()}
        return {'point': point, 'proof': {'close': binding, 'previous_date': previous,
                    'membership_generation': None, 'sha256': binding['content_sha256']},
                'topics': {}, 'quotes': {}, 'prior_close': {}, 'same_slot': {},
                'calendar': dates[-40:], 'sealed': set(), 'broken': set(), 'names': {},
                'declared': len(basis['quotes']), 'reason': '严格前日原发布行情或归属待核，收盘日历已核'}
    topics = topic_index(rows, day)
    quotes = {code: quote for code, quote in basis['quotes'].items() if quote['change_pct'] is not None}
    try:
        ma10 = ma10_crossings(basis, symbols)
    except (OSError, ValueError, KeyError, TypeError):
        ma10 = {}
    return {'point': {'date': day, 'slot': 'close', 'snapshot_id': basis['generation'],
                      'observed_at': binding['collected_end_at'], 'available_at': known.isoformat()},
            'proof': {'sha256': binding['content_sha256'], 'close': binding, 'sql_sha256': row['manifest_sha256'],
                      'previous_date': previous, 'previous_close': prior['source_binding'],
                      'previous_close_known_at': prior_known.isoformat(),
                      'membership_sha256': reference_sha, 'membership_generation': prior['generation'],
                      'same_slot': {'date': previous, 'slot': 'close', 'snapshot_id': prior['generation']}},
            'topics': topics, 'quotes': quotes,
            'prior_close': {code: quote['latest_price'] for code, quote in prior['quotes'].items()},
            'same_slot': {code: quote['amount'] for code, quote in prior['quotes'].items() if quote.get('amount')},
            'calendar': dates[-40:], 'sealed': {item['instrument_id'] for item in basis['pools']['limit_up']['items']},
            'broken': {item['instrument_id'] for item in basis['pools']['limit_break']['items']},
            'names': {code: item['name'] for code, item in basis['quotes'].items()},
            'ma10': ma10, 'declared': len(basis['quotes'])}
