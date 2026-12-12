"""Single-day data-center receipts. Never read all minute or constituent history."""
from collections import Counter
import json

from fastapi import HTTPException

from app.core import connect, now_ms
from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_service as intraday
from app.services import market_service

_NAMES = {'auction': '竞价', 'noon': '午评', 'close': '收盘'}
_UNVERIFIED = (ValueError, KeyError, TypeError, AttributeError, OverflowError, OSError, HTTPException)


def _mainline(frame, day, slot, identity, observed, now):
    """Only comparable coverage of the very same retained point may be displayed."""
    if frame is None:
        return {'reason': '竞价单独核验' if slot == 'auction' else '该档主线未留存'}
    try:
        value, point = archive._frame_point(frame)
        available = sources.local_time(point['available_at'])
        if ((point['date'], point['slot'], point['snapshot_id']) != (day, slot, identity)
                or slot not in sources.SLOTS or frame['ordinal'] != sources.SLOTS.index(slot)
                or sources.local_time(point['observed_at']) != observed
                or available < observed or available.date().isoformat() != day
                or max(available.timestamp() * 1000, frame['recorded_at_ms']) > now):
            raise ValueError('主线与盘口日期、身份或可知时间不一致')
        counts = value['coverage']
        comparable, scanned = counts.get('topics_comparable'), counts.get('topics_scanned')
        result = {'available_at': point['available_at']}
        if (value['state'] != 'available' or counts.get('amount_ok') is not True
                or type(comparable) is not int or type(scanned) is not int or not 0 <= comparable <= scanned):
            return {**result, 'reason': value.get('reason') or '主线可比范围待核验'}
        return {**result, 'topics_comparable': comparable, 'topics_scanned': scanned}
    except _UNVERIFIED:
        return {'reason': '主线原帧、身份或时间未通过核验'}


def _quote_receipt(raw):
    """Validate the saved scope, not a later recomputation of the same slot."""
    pulse = raw.get('market_pulse') or {}
    breadth = pulse.get('breadth') if isinstance(pulse, dict) else None
    if not isinstance(breadth, dict):
        return None
    scope = 'requested' if raw['slot'] == 'auction' else 'total' if raw['slot'] == 'close' else 'observed'
    comparable, total = breadth.get('valid'), breadth.get(scope)
    counts = [breadth.get(k) for k in ('up', 'flat', 'down')]
    if (not all(type(n) is int and n >= 0 for n in [comparable, total, *counts])
            or total <= 0 or sum(counts) != comparable or comparable > total):
        return None
    return {'scope': scope, 'valid': comparable, 'total': total}


def _times(day):
    # Minute snapshots still go through the standard hash/identity checks.
    # For the three anchors use the same frozen headers as the brief reader.
    now = now_ms()
    with connect() as conn:
        conn.execute('BEGIN')
        plan = intraday.planned_slots_for_day(conn, day)
        captures = {r['slot']: r for r in conn.execute(
            """SELECT c.*,j.finished_at_ms FROM market_intraday_capture c JOIN job j USING(job_id)
               WHERE c.trade_date=? AND c.snapshot_id IS NOT NULL AND j.status IN ('partial','succeeded')
               AND j.finished_at_ms<=?""", (day, now))}
        anchors = {r['slot']: r['body_json'] for r in conn.execute(
            """SELECT slot,body_json FROM market_intraday_brief WHERE trade_date=?
               AND slot IN ('auction','noon','close') AND generated_at_ms<=?""", (day, now))}
        frames = {r['slot']: r for r in conn.execute(
            'SELECT * FROM intraday_mainline_frame WHERE version=? AND trade_date=?', (archive.VERSION, day))}
    slots = {slot['key']: slot for slot in plan}
    slots.update({slot['key']: slot for slot in intraday.LEGACY_SLOTS if slot['key'] in captures})
    ordered = sorted(slots, key=lambda k: slots[k]['start'])
    result = []
    for key in ('auction', *(k for k in ordered if slots[k]['start'] < '12:00'), 'noon',
                *(k for k in ordered if slots[k]['start'] >= '12:00'), 'close'):
        row = {'slot': key, 'label': _NAMES.get(key) or slots[key]['label']}
        result.append(row)
        if key not in captures and key not in anchors:
            row['reason'] = '未留存该档记录'
            continue
        try:
            raw = (json.loads(anchors[key])['anchor'] if key in _NAMES
                   else intraday.decode_snapshot(captures[key]))
            observed = sources.local_time(raw['collected_end_at'])
            if ((raw['date'], raw['slot']) != (day, key) or not raw['id']
                    or observed.date().isoformat() != day or observed.timestamp() * 1000 > now):
                raise ValueError('盘口身份不符')
            row.update(snapshot_id=raw['id'], collected_end_at=raw['collected_end_at'],
                       quality=raw['quality'] if raw['quality'] in ('partial', 'complete') else 'unknown',
                       mainline=_mainline(frames.get(key), day, key, raw['id'], observed, now))
            if quotes := _quote_receipt(raw):
                row['quotes'] = quotes
            gaps = (raw.get('summary') or {}).get('gaps') if isinstance(raw.get('summary'), dict) else None
            if isinstance(gaps, list):
                reasons = [g.get('reason') if isinstance(g, dict) else g for g in gaps]
                notes = list(dict.fromkeys(t.strip()[:180] for t in reasons if isinstance(t, str) and t.strip()))
                if notes:
                    row['notes'] = notes[:6]
        except _UNVERIFIED:
            row['reason'] = '该档来源或时间未通过核验'
    return result


def read(date):
    if not date:
        raise HTTPException(422, '请选择已发布交易日')
    market, status, day = market_service.context(date)
    local, evidence = market_service.resolve_reference('sectors', day, status, market.reference())
    members = {'reason': evidence.get('notice') or '未确认选择日的成员存档'}
    if evidence.get('selected_date_available') and evidence.get('source_snapshot_day') == day:
        dates = Counter(t['observed_date'] for t in local.get('topics', [])
                        if t.get('observed_date') and t['observed_date'] <= day
                        and isinstance(t.get('instrument_ids'), list))
        members.update(snapshot_day=day, count=sum(dates.values()),
                       dates=[{'date': k, 'count': dates[k]} for k in sorted(dates, reverse=True)])
    rows = _times(day)
    if market.status().get('snapshot_id') != status['snapshot_id']:
        raise HTTPException(409, '行情已发布新版本，请重新读取留存范围')
    return {'version': 'desk-coverage-v1', 'date': day, 'snapshot_id': status['snapshot_id'],
            'membership': members, 'slots': rows}
