"""Beijing cadence, verified dates and independent local consent for news."""
from __future__ import annotations

from bisect import bisect_left
from datetime import date, datetime, time, timedelta
import json
import re

from fastapi import HTTPException

from app.core import connect, dumps, now_ms, published_dir
from app.services.sync_clock import CHINA

CONFIG_KEY = 'news-rolling-config-v1'
CALENDAR_KEYS = ('automatic-review-calendar-v1', 'intraday-automation-calendar-v1', 'news-trading-calendar-v1')
LOOKBACK = 7 * 86400
OVERLAP = 300


def settings(db):
    row = db.execute('SELECT value_json FROM platform_setting WHERE key=?', (CONFIG_KEY,)).fetchone()
    if not row:
        return {'enabled': False, 'revision': 0}
    value = json.loads(row[0])
    if (not isinstance(value, dict) or set(value) != {'revision', 'enabled'}
            or type(value['enabled']) is not bool or type(value['revision']) is not int
            or not 0 <= value['revision'] < 2**53):
        raise ValueError('滚动快讯配置校验失败，禁止自动收录')
    return value


def worker_info(db, stamp):
    # API and worker may have different environments. Only the active worker's
    # heartbeat can attest to the source opt-in. Do not export its owner or key.
    row = db.execute("SELECT value_json FROM platform_setting WHERE key='worker_heartbeat'").fetchone()
    try:
        info = json.loads(row[0]) if row else {}
    except (TypeError, ValueError):
        info = {}
    at = info.get('at_ms') if isinstance(info, dict) else None
    online = type(at) is int and 0 <= stamp - at <= 45000
    grant = info.get('news_authorized') if online else None
    return {'worker_online': online, 'worker_busy': bool(online and info.get('task_id')),
            'source_authorized': grant if type(grant) is bool else None}


def read_settings():
    with connect() as db:
        return {**settings(db), **worker_info(db, now_ms())}


def configure(payload):
    if (not isinstance(payload, dict) or set(payload) != {'expected_revision', 'enabled'}
            or type(payload['enabled']) is not bool or type(payload['expected_revision']) is not int
            or not 0 <= payload['expected_revision'] < 2**53 - 1):
        raise HTTPException(422, '请提交独立的滚动开关和当前配置版本')
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        from app.services.increment_access import require_business_unlocked
        require_business_unlocked(db)
        current = settings(db)
        if current['revision'] != payload['expected_revision']:
            raise HTTPException(409, '快讯采集设置已经变化，请重新读取')
        if current['enabled'] != payload['enabled']:
            current = {'enabled': payload['enabled'], 'revision': current['revision'] + 1}
            db.execute('''INSERT INTO platform_setting(key,value_json,updated_at_ms) VALUES(?,?,?)
                ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms''',
                       (CONFIG_KEY, dumps(current), now_ms()))
        return {**current, **worker_info(db, now_ms())}


def valid_days(days, day):
    if not isinstance(day, str) or not isinstance(days, list) or not 0 < len(days) <= 4096:
        return False
    try:
        return (all(isinstance(d, str) and date.fromisoformat(d).isoformat() == d for d in days)
                and days[0] <= day <= days[-1] and all(a < b for a, b in zip(days, days[1:])))
    except ValueError:
        return False


def verified_calendar(saved, day):
    return (isinstance(saved, dict) and saved.get('state') == 'ready' and saved.get('source_id') == 'fuyao'
            and isinstance(saved.get('source_sha256'), str)
            and re.fullmatch('[0-9a-f]{64}', saved['source_sha256']) is not None
            and valid_days(saved.get('days'), day))


def receipt_days(db, day):
    for row in db.execute('''SELECT value_json FROM platform_setting WHERE key IN (?,?,?)
            AND length(value_json)<=131072 ORDER BY updated_at_ms DESC''', CALENDAR_KEYS):
        try:
            saved = json.loads(row[0])
        except (TypeError, ValueError):
            continue
        if verified_calendar(saved, day):
            return saved['days']
        if isinstance(saved, dict) and verified_calendar(saved.get('last_ready'), day):
            return saved['last_ready']['days']
    return None


def published_days(db, day):
    """Bounded historical fallback. Only read the immutable calendar field."""
    row = db.execute("""SELECT s.lineage_json,a.object_key,a.sha256,a.byte_count
        FROM dataset_snapshot s JOIN snapshot_artifact a USING(snapshot_id)
        LEFT JOIN snapshot_gc g USING(snapshot_id)
        WHERE s.module='calendar' AND s.state='published' AND s.data_end>=?
        AND a.role='reference.json' AND (g.state IS NULL OR g.state='available')
        ORDER BY s.published_at_ms DESC LIMIT 1""", (day,)).fetchone()
    if not row or row['byte_count'] > 2 * 1024 * 1024:
        return None
    from app.services.market_history import _artifact, _read_reference_fields
    try:
        value = _artifact(row, published_dir().resolve())
        if value:
            _, path, signature = value
            days = _read_reference_fields(path, signature, ('calendar',)).get('calendar')
            if valid_days(days, day):
                return days
    except (ValueError, OSError, TypeError, KeyError):
        pass
    return None


def session(db, day):
    stamp = day.isoformat()
    days = receipt_days(db, stamp) or published_days(db, stamp)
    if days:
        index = bisect_left(days, stamp)
        previous = date.fromisoformat(days[index - 1]) if index else None
        return (days[index] == stamp), previous
    # A snapshot confirms this trading day, never its predecessor or the
    # status of unobserved dates between two publication receipts.
    known = db.execute("""SELECT 1 FROM market_auction_snapshot WHERE trade_date=?
        UNION ALL SELECT 1 FROM market_noon_snapshot WHERE trade_date=?
        UNION ALL SELECT 1 FROM market_intraday_capture WHERE trade_date=? AND snapshot_id IS NOT NULL
        UNION ALL SELECT 1 FROM market_news_snapshot WHERE trade_date=? LIMIT 1""", (stamp,) * 4).fetchone()
    return (True if known else None), None


def phase(when, trading):
    if trading is None:
        return 'unknown'
    if not trading:
        return 'closed'
    clock = when.time()
    if clock < time(9, 30):
        return 'before'
    if time(11, 30) <= clock < time(13):
        return 'noon'
    return 'during' if clock < time(15) else 'after'


def interval(when, trading):
    if not trading or not time(7) <= when.time() < time(22):
        return 60
    return 5 if phase(when, trading) == 'during' else 15


def next_check(when, trading):
    step = interval(when, trading)
    return when.replace(second=0, microsecond=0) + timedelta(minutes=step - when.minute % step)


def overnight(day, trading, previous):
    if not trading or previous is None:
        return None
    distance = (day - previous).days
    weekend = distance == 3 and previous.weekday() == 4 and day.weekday() == 0
    return {'kind': 'weekend' if weekend else 'holiday' if distance > 1 else 'overnight',
            'start': datetime.combine(previous, time(15), CHINA).isoformat(),
            'end': datetime.combine(day, time(9, 30), CHINA).isoformat()}


def stamp(second):
    return datetime.fromtimestamp(second, CHINA)


def iso(second):
    return stamp(second).isoformat() if second is not None else None
