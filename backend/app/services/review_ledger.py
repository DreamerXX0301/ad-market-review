"""Freeze V2 close hypotheses and append the next session's evidence in the sole worker."""
from datetime import date
from math import isfinite
import zlib

from app.core import connect, digest, now_ms
from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracker

VERSION = 'review-ledger-v1'
KEEP = 120
MAX_PAYLOAD = 32 * 1024
DAMAGED = (ValueError, KeyError, TypeError, IndexError, AttributeError, OSError, EOFError,
           OverflowError, ZeroDivisionError, zlib.error)
INVALID = '正式收盘原档或方向证据未通过核验'
MISSING = '严格下一交易日的收盘证据缺失，不能跨日补算'
COUNTER = ('若原轮结束、分歧未解除、独立响应少于两只，或仅两只且均为新成员，判断就不成立。'
           '强势股占比优势不足 4.5 个百分点或中位涨幅优势不足 0.15 个百分点也会推翻判断。')
RISK_NAMES = {'ma10_break': '跌破十日线', 'price_weak': '价格走弱', 'open_and_weak': '开板走弱'}


def _scope():
    return VERSION, archive.VERSION


def _next(conn):
    last = conn.execute('''SELECT trade_date FROM review_ledger_day
        WHERE version=? AND archive_version=? ORDER BY trade_date DESC LIMIT 1''', _scope()).fetchone()
    return conn.execute('''SELECT * FROM intraday_mainline_frame WHERE version=? AND slot='close'
        AND trade_date>? ORDER BY trade_date LIMIT 1''', (archive.VERSION, last[0] if last else '')).fetchone()


def _direction(conn, frame, key):
    row = conn.execute('''SELECT * FROM intraday_mainline_direction
        WHERE version=? AND topic_key=? AND trade_date=? AND ordinal=?''',
                       (archive.VERSION, key, frame['trade_date'], frame['ordinal'])).fetchone()
    if row is None:
        raise ValueError(INVALID)
    return archive._unpack_direction(row), row['content_sha256']


def _signal(item, point):
    signal = item['observation']
    count, total = signal['coverage']
    codes = signal['independent']
    if (signal['at'] != point or item['topic'].get('membership_date', '') > point['date']
            or not 2 <= count <= total or count < total * archive.rules.MIN_COVERAGE
            or len(set(codes)) != len(codes) or len(codes) > count
            or not all(isfinite(signal[field]) for field in ('median_excess', 'breadth_excess'))):
        raise ValueError(INVALID)
    return signal


def _freeze_item(conn, frame, body, rank, summary):
    key = summary['topic']['key']
    item, sha = _direction(conn, frame, key)
    signal = _signal(item, body['point'])
    compact = body['close_signals'][key]
    if (summary['round_id'] != item['round']['round_id'] or not tracker._strong(signal)
            or not archive._basis_compatible(compact, item['topic'])
            or any(compact['observation'][k] != signal[k] for k in
                   ('at', 'strong', 'independent', 'breadth_excess', 'median_excess'))):
        raise ValueError(INVALID)
    members = archive._participants(conn, item['participants_sha256'])
    cores = [{'code': code, 'name': (members.get(code, {}).get('name') or code)[:80]}
             for code in item['round'].get('core', [])[:2]]
    return {'key': key, 'name': item['topic']['name'], 'rank': rank, 'round_id': summary['round_id'],
            'membership_sha256': item['topic']['membership_sha256'], 'direction_sha256': sha,
            'membership_date': item['topic'].get('membership_date'), 'phase': summary['phase'],
            'predicted': True, 'judgment': f"{item['topic']['name']}下一交易日收盘仍能延续本轮强势。",
            'counter': COUNTER, 'original_count': len(signal['independent']), 'cores': cores,
            'coverage': signal['coverage'], 'median_excess': signal['median_excess'],
            'breadth_excess': signal['breadth_excess'], 'responders_sha256': digest(signal['independent'])}


def _previous_date(body):
    previous = body.get('source', {}).get('previous_date')
    if previous and date.fromisoformat(previous).isoformat() == previous < body['point']['date']:
        return previous
    return None


def _freeze(conn, frame):
    day = frame['trade_date']
    value = {'date': day, 'version': VERSION, 'archive_version': archive.VERSION,
             'snapshot_id': frame['source_id'], 'frame_sha256': frame['content_sha256'],
             'source_sha256': frame['source_sha256'], 'recorded_at_ms': frame['recorded_at_ms'],
             'available_at': None, 'observed_at': None, 'previous_date': None,
             'items': [], 'state': 'unknown', 'reason': INVALID}
    try:
        body, point = archive._frame_point(frame)
        known = sources.local_time(point['available_at'])
        source = body['source']
        close = source['close']
        if (frame['ordinal'] != sources.SLOTS.index('close') or known.date().isoformat() != day
                or sources.local_time(point['observed_at']) != sources.closing(day)
                or not sources.closing(day) <= known <= sources.local_stamp(frame['recorded_at_ms'])
                or frame['recorded_at_ms'] > now_ms()
                or (close['date'], close['slot'], close['snapshot_id']) != (day, 'close', frame['source_id'])
                or close['collected_end_at'] != point['observed_at']
                or (close.get('published_at') and sources.local_time(close['published_at']) > known)
                or close['content_sha256'] != source['sha256']):
            raise ValueError(INVALID)
        value.update(available_at=point['available_at'], observed_at=point['observed_at'],
                     previous_date=_previous_date(body))
        if not tracker._covered(body):
            value['reason'] = '收盘可比报价、归属或同档量能覆盖不足'
            return value, None
        if source['sql_sha256'] != frame['source_sha256']:
            raise ValueError(INVALID)
        count = conn.execute('''SELECT count(*) FROM intraday_mainline_direction
            WHERE version=? AND trade_date=? AND ordinal=?''',
                             (archive.VERSION, day, frame['ordinal'])).fetchone()[0]
        if count != body['coverage']['tracked']:
            raise ValueError(INVALID)
        shortlist = tracker.summarize(conn, frame, body)['items'][:3]
        items = [_freeze_item(conn, frame, body, i, item) for i, item in enumerate(shortlist, 1)]
        value.update(items=items, state='available' if items else 'empty', reason=None)
        return value, body
    except DAMAGED:
        # A bad day is a durable gap. It cannot block replay of later sessions.
        return value, None


def _empty_result(outcome, reason):
    return dict(outcome=outcome, reason=reason, next_date=None, next_count=None, shown_next=None,
                next_coverage=None, retained=None, retained_examples=None, added=None, lost=None,
                risk=None, risk_events=None, risk_reason=None, change_reason=None,
                next_median_excess=None, next_breadth_excess=None, next_replay=None)


def _risk(conn, item, current, point):
    """Only original cores and same-round V2 events through this close, including intraday deduplication."""
    codes = {stock['code'] for stock in item['cores']}
    if not codes:
        return None, None, '原轮次未留存核心'
    events = {}
    rows = conn.execute('''SELECT f.*, d.payload_gzip,d.content_sha256 AS direction_sha,
            d.topic_key,d.round_id,d.participants_sha256
        FROM intraday_mainline_direction d JOIN intraday_mainline_frame f
        USING(version,trade_date,ordinal)
        WHERE d.version=? AND d.topic_key=? AND d.trade_date=? AND d.event_count>0
        AND d.ordinal BETWEEN 0 AND ? ORDER BY d.ordinal''',
                        (archive.VERSION, item['key'], point['date'], sources.SLOTS.index('close')))
    for row in rows:
        body, at = archive._frame_point(row)
        if not tracker._covered(body) or not tracker._known(at, point) or row['round_id'] != item['round_id']:
            continue
        direction = archive._unpack_direction({**row, 'content_sha256': row['direction_sha']})
        if not archive._basis_compatible(direction, current['topic']):
            continue
        for event in direction['events']:
            code = event.get('instrument_id')
            if event['type'] == 'leader_risk' and event['at'] == at and code in codes:
                events[code] = {'code': code, 'slot': at['slot'], 'snapshot_id': at['snapshot_id'],
                                'cause': RISK_NAMES[event['evidence']['reason']]}
    if events:
        return True, list(events.values()), None
    signal = current['observation']
    if (current['round'].get('last_core_risk', {}).get('date') == point['date']
            or not codes.issubset(current['round'].get('core', []))
            or current['round']['status'] != 'open' and current['round'].get('exit_at') != point
            or signal['coverage'][0] != signal['coverage'][1] and not codes.issubset(signal['support'])):
        return None, None, '原核心已更替或报价与事件覆盖不足'
    return False, [], None


def _failure(current, earlier):
    state = current['round']
    signal = current['observation']
    if state['status'] != 'open':
        return '原轮次已到期' if state['status'] == 'expired' else '原轮次已退出'
    if state['review']:
        return '原轮次的分歧尚未解除'
    if len(signal['independent']) < 2:
        return '独立响应不足两只'
    if signal['breadth_excess'] < .045:
        return '强势股占比优势不足 4.5 个百分点'
    if signal['median_excess'] < .15:
        return '中位涨幅优势不足 0.15 个百分点'
    if not tracker._repeats(signal, earlier):
        return '仅两只响应且与原队伍没有交集'
    return None


def _check_item(conn, original, item, frame, body, today):
    old, sha = _direction(conn, original, item['key'])
    current, current_sha = _direction(conn, frame, item['key'])
    point = body['point']
    if (sha != item['direction_sha256'] or old['round']['round_id'] != item['round_id']
            or current['round']['round_id'] != item['round_id']
            or not archive._basis_compatible(old, current['topic'])):
        return _empty_result('unknown', '轮次或冻结成员已变化，不能把另一轮算进本轮')
    observed = _signal(current, point)
    earlier = old['observation']
    proof = tracker.direction_continuation(conn, body, current)
    failure = _failure(current, earlier)
    if (proof and (proof['at'] != earlier['at'] or failure)) or (not proof and not failure):
        return _empty_result('unknown', '同轮延续依据无法对账')
    result = _empty_result('met' if proof else 'not_met', failure)
    result.update(next_date=point['date'], next_replay=today['replay'], next_direction_sha256=current_sha,
                  next_count=len(observed['independent']), next_coverage=observed['coverage'],
                  next_breadth_excess=observed['breadth_excess'], next_median_excess=observed['median_excess'],
                  shown_next=any(row['key'] == item['key'] and row['round_id'] == item['round_id']
                                 for row in today['items']))
    if tracker._observed_comparison(old, current, earlier['at'], point):
        before, after = set(earlier['independent']), set(observed['independent'])
        result.update(retained=len(before & after), retained_examples=sorted(before & after)[:5],
                      added=len(after - before), lost=len(before - after))
    else:
        result['change_reason'] = '两日可比报价交集下界不足 98%，不比较成员变化'
    try:
        result['risk'], result['risk_events'], result['risk_reason'] = _risk(conn, item, current, point)
    except DAMAGED:
        result['risk_reason'] = '原核心事件证据待核'
    return result


def _day(row):
    value = archive._unpack(row, MAX_PAYLOAD)
    if ((value['version'], value['archive_version'], value['date']) != (*_scope(), row['trade_date'])
            or len(value['items']) > 3):
        raise ValueError(INVALID)
    return value


def _checks(conn, frame, body, today, today_sha):
    previous = today['previous_date']
    if previous is None:
        return None
    row = conn.execute('''SELECT * FROM review_ledger_day
        WHERE version=? AND archive_version=? ORDER BY trade_date DESC LIMIT 1''', _scope()).fetchone()
    if not row or row['trade_date'] != previous:
        return None
    try:
        origin = _day(row)
    except DAMAGED:
        return None
    prior = None
    if body and origin['items']:
        try:
            prior, _ = tracker._previous_close(conn, body, body['point'])
            if prior and (prior['content_sha256'], prior['source_id'], prior['source_sha256']) != (
                    origin['frame_sha256'], origin['snapshot_id'], origin['source_sha256']):
                prior = None
        except DAMAGED:
            prior = None
    results = []
    for item in origin['items']:
        if prior is None:
            result = _empty_result('unknown', today['reason'] or '前日正式收盘代际、可知时间或原档未通过核验')
        else:
            try:
                result = _check_item(conn, prior, item, frame, body, today)
            except DAMAGED:
                result = _empty_result('unknown', '原轮次方向或当日量价证据缺失，无法核验')
        results.append({'key': item['key'], 'round_id': item['round_id'], **result})
    return (*_scope(), previous, today['date'], *archive._pack({
        'original_sha256': row['content_sha256'], 'next_sha256': today_sha, 'items': results,
        'generated_at_ms': now_ms()}, MAX_PAYLOAD))


def _replay(conn, frame, stamp):
    day = frame['trade_date']
    if sources.local_stamp(stamp).date().isoformat() != day:
        return True
    if not int(sources.closing(day).timestamp() * 1000) <= frame['recorded_at_ms'] <= stamp:
        return True
    # An upgrade may take place on the same evening as an existing archive.
    if conn.execute('PRAGMA user_version').fetchone()[0] >= 57:
        installed = conn.execute("SELECT applied_at_ms FROM _schema_migration WHERE name='057_review_ledger.sql'").fetchone()
        if installed and frame['recorded_at_ms'] < installed[0]:
            return True
    return False


def step():
    """Worker only. Decode one close outside the write transaction, then commit both rows or neither."""
    with connect() as conn:
        conn.execute('BEGIN')
        frame = _next(conn)
        if frame is None:
            return False
        today, body = _freeze(conn, frame)
        stamp = now_ms()
        day = today['date']
        today.update(generated_at_ms=stamp, replay=_replay(conn, frame, stamp))
        packed, sha = archive._pack(today, MAX_PAYLOAD)
        checks = _checks(conn, frame, body, today, sha)
    with connect() as conn:
        conn.execute('BEGIN IMMEDIATE')
        if _next(conn) != frame:
            return False
        conn.execute('INSERT INTO review_ledger_day VALUES (?,?,?,?,?)', (*_scope(), day, packed, sha))
        if checks:
            conn.execute('INSERT INTO review_ledger_check VALUES (?,?,?,?,?,?)', checks)
        conn.execute('''DELETE FROM review_ledger_day WHERE version=? AND archive_version=? AND trade_date=(
            SELECT trade_date FROM review_ledger_day WHERE version=? AND archive_version=?
            ORDER BY trade_date DESC LIMIT 1 OFFSET ?)''', (*_scope(), *_scope(), KEEP))
    return True


# Read side. Only persisted summaries in the caller's read transaction are eligible.
def _selected(frame):
    return bool(frame and frame['version'] == archive.VERSION and frame['slot'] == 'close'
                and frame['ordinal'] == sources.SLOTS.index('close'))


def _matches(day, frame):
    return (day['snapshot_id'], day['frame_sha256'], day['source_sha256'], day['available_at']) == (
        frame['source_id'], frame['content_sha256'], frame['source_sha256'], frame['available_at'])


def _results(row, day, following, cutoff):
    if day['date'] == cutoff:
        return [_empty_result('pending', '等待下一交易日正式收盘') for _ in day['items']]
    if following is None or following['previous_date'] != day['date'] or row['next_date'] != following['date']:
        return [_empty_result('unknown', MISSING) for _ in day['items']]
    try:
        check = archive._unpack({'payload_json': row['check_payload'], 'content_sha256': row['check_sha']},
                                MAX_PAYLOAD)
        if (check['original_sha256'] != row['content_sha256'] or check['next_sha256'] != following['sha256']
                or len(check['items']) != len(day['items'])):
            raise ValueError(INVALID)
        for item, result in zip(day['items'], check['items']):
            if ((item['key'], item['round_id']) != (result['key'], result['round_id'])
                    or result['next_date'] not in (None, following['date'])):
                raise ValueError(INVALID)
        return [{**result, 'checked_at_ms': check['generated_at_ms']} for result in check['items']]
    except DAMAGED:
        return [_empty_result('unknown', '次日核验摘要损坏，保留原判断') for _ in day['items']]


def history(conn, frame, limit=60):
    """Ascending close days including empty days. Never load a later verdict, even in retrospective views."""
    if not _selected(frame) or limit <= 0:
        return []
    cutoff = frame['trade_date']
    rows = conn.execute('''SELECT d.*, c.next_date, c.payload_json AS check_payload,
               c.content_sha256 AS check_sha FROM review_ledger_day d
        LEFT JOIN review_ledger_check c ON c.version=d.version AND c.archive_version=d.archive_version
            AND c.trade_date=d.trade_date AND c.next_date<=?
        WHERE d.version=? AND d.archive_version=? AND d.trade_date<=?
        ORDER BY d.trade_date DESC LIMIT ?''', (cutoff, *_scope(), cutoff, min(limit, 60)))
    newest_first = []
    for row in rows:
        try:
            day = _day(row)
            if day['date'] == cutoff and day['state'] != 'unknown' and not _matches(day, frame):
                raise ValueError(INVALID)
            day['sha256'] = row['content_sha256']
            results = _results(row, day, newest_first[-1] if newest_first else None, cutoff)
            day['items'] = [{**item, **result} for item, result in zip(day['items'], results)]
        except DAMAGED:
            day = {'date': row['trade_date'], 'replay': True, 'items': [], 'state': 'unknown',
                   'previous_date': None, 'reason': '收盘判断摘要损坏或快照身份不符'}
        newest_first.append(day)
    return newest_first[::-1]


def build(conn, frame, body, tracking):
    """Yesterday's frozen shortlist, verified today, plus today's still-open questions."""
    base = {'version': VERSION, 'previous_date': None, 'origin': None, 'today': None, 'items': []}
    if not _selected(frame):
        return {**base, 'state': 'pending', 'reason': '等待所选交易日正式收盘'}
    try:
        point = body['point']
        if (point['date'], point['slot'], point['snapshot_id'], point['available_at']) != (
                frame['trade_date'], 'close', frame['source_id'], frame['available_at']):
            return {**base, 'state': 'unknown', 'reason': '所选快照与正式收盘原档不符'}
        previous = _previous_date(body)
    except DAMAGED:
        return {**base, 'state': 'unknown', 'reason': '正式收盘日期或快照待核'}
    base['previous_date'] = previous
    days = history(conn, frame, limit=2)
    if not days or days[-1]['date'] != frame['trade_date']:
        return {**base, 'state': 'pending', 'reason': '收盘已留档，等待本地生成复核记录'}
    today = days[-1]
    if today['state'] == 'unknown' and not today.get('available_at'):
        return {**base, 'state': 'unknown', 'reason': today['reason']}
    base['today'] = today
    if not previous or len(days) < 2 or days[0]['date'] != previous or today['previous_date'] != previous:
        return {**base, 'state': 'unknown', 'reason': '严格前一交易日的判断缺档，未用更早名单替代'}
    origin = days[0]
    if origin['state'] == 'unknown':
        return {**base, 'state': 'unknown', 'reason': origin['reason']}
    base['origin'] = {k: v for k, v in origin.items() if k != 'items'}
    base['items'] = origin['items']
    if not base['items']:
        return {**base, 'state': 'empty', 'reason': '前一交易日收盘没有方向入选'}
    gaps = [item for item in base['items'] if item['outcome'] == 'unknown']
    if gaps:
        state = 'unknown' if len(gaps) == len(base['items']) else 'partial'
        return {**base, 'state': state, 'reason': today['reason'] or '部分证据缺失，未知项不计为未达'}
    if any(item['risk'] is None or item['retained'] is None for item in base['items']):
        return {**base, 'state': 'partial', 'reason': '延续条件已核对，部分成员变化或原核心反馈缺少证据'}
    return {**base, 'state': 'available', 'reason': None}
