"""Read the preceding market sessions' sealed stocks for one retained observation."""
from collections import defaultdict
import json

from fastapi import HTTPException

from app.core import connect
from app.services.automatic_tasks import MAX_CALENDAR_DAYS
from app.services.auction_topic_summary import _day
from app.services.intraday_close import closing_calendar, closing_data
from app.services.intraday_discovery import SECTOR_LISTS
from app.services.intraday_mainline_sources import (
    GENERATION, TOPIC_CODE, capture_input, capture_record, close_record, local_stamp,
    local_time, topic_index, verified_topics, verify_sql_close,
)
from app.services.intraday_service import AUTOMATION_CALENDAR_KEY, MAX_BOARDS, day_value
from app.services.sentiment_context import valid_market_calendar


EXPECTED_DAYS = 7
SOURCE = 'fuyao'
SOURCE_ERRORS = (OSError, TypeError, ValueError, KeyError, AttributeError)
WINDOW_GAP = '原留档所对应的市场交易日历未完整覆盖前 7 个交易日'
CALENDAR_CONFLICT = '盘中日历回执与正式发布交易日历不一致'
MISSING_CLOSE = '采集开始前缺少指定日正式收盘发布回执'
INVALID_CLOSE = '指定日正式收盘回执、日历或来源文件未通过核验'
PARTIAL_POOL = '同日正式涨停池覆盖不完整或存在待核记录'
MISSING_MEMBERS = '缺少同一正式代际可核验的板块冻结成员'
PARTIAL_MEMBERS = '同日冻结成员覆盖不完整'


def _directions(snapshot):
    """The archive's ranking and discovery inputs share the capture's verified provider."""
    identities = defaultdict(set)
    groups = [snapshot.get(field) for field in (*SECTOR_LISTS, 'rotation_sectors')]
    groups.append((snapshot.get('comparison_input') or {}).get('sectors'))
    for group in groups:
        if not isinstance(group, list):
            continue
        for row in group:
            if not isinstance(row, dict):
                continue
            code = row.get('instrument_id')
            source = row.get('quote_source') or row.get('source') or SOURCE
            if (isinstance(code, str) and TOPIC_CODE.fullmatch(code)
                    and row.get('topic_code', code) == code
                    and isinstance(source, str)
                    and row.get('kind') in ('industry', 'concept')):
                identities[code].add((source, row['kind']))
    if len(identities) > MAX_BOARDS:
        return {}
    return {code: f'{source}:{kind}:{code}' for code, claims in identities.items()
            if len(claims) == 1 for source, kind in claims if source == SOURCE}


def _receipt(day, reason):
    return {'date': day, 'snapshot_id': None, 'published_at': None, 'source': SOURCE,
            'reference_sha256': None, 'membership_sha256': None, 'pool_state': 'unknown', 'reason': reason}


def _official_generation(day, record):
    if record is None or not GENERATION.fullmatch(str(record['snapshot_id'])) or record['trade_date'] != day:
        raise ValueError(MISSING_CLOSE)
    verify_sql_close(record)
    return record['snapshot_id']


def _known_close(record, file_known, cutoff):
    sql_known = local_stamp(record['published_at_ms'])
    known = max(sql_known, file_known)
    if abs((file_known - sql_known).total_seconds()) > 300 or known > cutoff:
        raise ValueError(INVALID_CLOSE)
    return known.isoformat()


def _read_close(day, record, cutoff):
    if record is None:
        return _receipt(day, MISSING_CLOSE), None
    try:
        generation = _official_generation(day, record)
        close = closing_data(day, generation, allow_missing_pool=True, pool_only=True)
        known = _known_close(record, local_time(close['published_at']), cutoff)
    except SOURCE_ERRORS:
        return _receipt(day, INVALID_CLOSE), None
    pool = close['pools']['limit_up']
    receipt = _receipt(day, None if pool['state'] == 'observed' else PARTIAL_POOL)
    receipt.update(snapshot_id=close['generation'], published_at=known,
                   reference_sha256=close['source_binding']['reference_sha256'], pool_state=pool['state'])
    return receipt, close


def _official_calendar(day, record, cutoff):
    try:
        calendar, published = closing_calendar(day, _official_generation(day, record))
        _known_close(record, published, cutoff)
        return calendar
    except SOURCE_ERRORS:
        return []


def _capture_calendar(day, proof, cutoff):
    with connect() as connection:
        row = connection.execute('SELECT value_json FROM platform_setting WHERE key=?',
                                 (AUTOMATION_CALENDAR_KEY,)).fetchone()
    if row is None:
        return []
    try:
        receipt = json.loads(row['value_json'])
        calendar = receipt.get('days')
        if ((receipt.get('date'), receipt.get('source_id'), receipt.get('state'), receipt.get('source_sha256'))
                == (day, SOURCE, 'ready', proof['calendar_sha256'])
                and isinstance(calendar, list) and len(calendar) <= MAX_CALENDAR_DAYS
                and valid_market_calendar(calendar, day) and local_time(receipt['fetched_at']) <= cutoff):
            return [session for session in calendar if session < day]
    except SOURCE_ERRORS:
        pass
    return []


def _read_members(receipt, cutoff):
    if receipt['snapshot_id'] is None:
        return {}
    day = receipt['date']
    try:
        rows, members_sha = verified_topics(receipt['snapshot_id'], day, cutoff)
        indexed = topic_index(rows, day)
    except SOURCE_ERRORS:
        return {}
    receipt['membership_sha256'] = members_sha
    return {identity: member for identity, member in indexed.items() if _day(member['membership_date'])}


def _daily_count(receipt, sealed, members):
    count = len(sealed & members['symbols']) if members else 0
    observed = members['membership_date'] if members else None
    reasons = [receipt['reason']] if receipt['reason'] else []
    if not members:
        reasons.append(MISSING_MEMBERS)
    elif not members['complete']:
        reasons.append(PARTIAL_MEMBERS)
    state = 'exact' if not reasons else 'lower_bound' if count else 'unknown'
    return {'date': receipt['date'], 'state': state, 'count': count if state != 'unknown' else None,
            'reason': '；'.join(reasons) if reasons else None, 'membership_observed_date': observed}


def _seven(daily, window_reason):
    exact_days = sum(day['state'] == 'exact' for day in daily)
    count = sum(day['count'] or 0 for day in daily)
    state = 'exact' if exact_days == EXPECTED_DAYS else 'lower_bound' if count else 'unknown'
    return {'state': state, 'count': count if state != 'unknown' else None,
            'reason': (None if state == 'exact' else window_reason or '部分交易日的成员或正式涨停池待核验'),
            'exact_days': exact_days}


def _window(snapshot, date, proof, cutoff):
    saved_previous = (snapshot.get('relay_feedback') or {}).get('prior_session', {}).get('date')
    previous = saved_previous if _day(saved_previous) and saved_previous < date else None
    capture_window = _capture_calendar(date, proof, cutoff)[-EXPECTED_DAYS:]
    if capture_window and previous and capture_window[-1] != previous:
        return None, [], {}, CALENDAR_CONFLICT
    if capture_window:
        previous = capture_window[-1]
    if not previous:
        return None, [], {}, WINDOW_GAP

    with connect() as connection:
        record = close_record(connection, previous, before=cutoff)
    prior_receipt, prior_close = _read_close(previous, record, cutoff)
    calendar = (prior_close['reference']['calendar'] if prior_close else
                _official_calendar(previous, record, cutoff))
    official_window = [day for day in calendar if day <= previous][-EXPECTED_DAYS:]
    overlap = min(len(official_window), len(capture_window))
    if overlap and official_window[-overlap:] != capture_window[-overlap:]:
        return None, [], {}, CALENDAR_CONFLICT
    dates = max(official_window, capture_window, [previous], key=len)
    with connect() as connection:
        records = {day: close_record(connection, day, before=cutoff) for day in dates if day != previous}
    closes = {day: _read_close(day, row, cutoff) for day, row in records.items()}
    closes[previous] = prior_receipt, prior_close
    return previous, dates, closes, WINDOW_GAP if len(dates) < EXPECTED_DAYS else None


def read(date, slot, snapshot_id):
    day_value(date)
    if slot in ('auction', 'noon', 'close'):
        raise HTTPException(409, '该档不是已留存的盘中方向快照')
    with connect() as connection:
        capture = capture_record(connection, date, slot)
    if capture is None or capture['snapshot_id'] != snapshot_id:
        raise HTTPException(409, '所选时段快照已失效或来源已变化，请刷新盘中时间线')
    try:
        snapshot, point, proof = capture_input(capture)
        cutoff = local_time(proof['collection_started_at'])
    except SOURCE_ERRORS as error:
        raise HTTPException(409, '盘中快照或采集回执未通过核验') from error

    previous, dates, closes, window_reason = _window(snapshot, date, proof, cutoff)
    daily_sources = []
    for day in dates:
        receipt, close = closes[day]
        sealed = {item['instrument_id'] for item in close['pools']['limit_up']['items']} if close else set()
        daily_sources.append((receipt, sealed, _read_members(receipt, cutoff)))
    rows = {}
    for code, identity in _directions(snapshot).items():
        source, kind, _ = identity.split(':')
        daily = [_daily_count(receipt, sealed, members.get(identity)) for receipt, sealed, members in daily_sources]
        previous_result = (daily[-1] if previous else
                           {'count': None, 'state': 'unknown', 'reason': window_reason})
        rows[code] = {'source': source, 'kind': kind, 'topic_code': code,
                      'previous': {key: previous_result[key] for key in ('state', 'count', 'reason')},
                      'seven': _seven(daily, window_reason), 'daily': daily}
    return {'date': date, 'slot': slot, 'snapshot_id': snapshot_id, 'observed_at': point['observed_at'],
            'previous_date': previous, 'dates': dates, 'expected_days': EXPECTED_DAYS, 'reason': window_reason,
            'receipts': [receipt for receipt, _, _ in daily_sources], 'rows': rows}
