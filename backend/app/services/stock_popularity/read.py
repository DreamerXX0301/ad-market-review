"""HTTP-side projection. No provider calls or data creation."""
from __future__ import annotations

from datetime import datetime
import json

from app import core
from app.services import sync_clock
from app.services.fuyao_review import store
from app.services.fuyao_review.jobs import source_state
from app.services.fuyao_review.fields import check
from app.services.sync_clock import CHINA
from . import history, jobs
from .model import (HOURS, LIMIT, MAX_DAY_SLOTS, SOURCES, VERSION, compare, current_slot, load,
                    previous, slot_key, validate_day)


def state(day):
    jobs.local()
    validate_day(day)
    now = sync_clock.local_now()
    actual = current_slot(now)
    today = now.date().isoformat()
    prefix = VERSION + ':' + day + ':'
    with core.connect() as db:
        db.execute('BEGIN')
        records = db.execute('SELECT key,value_json FROM platform_setting WHERE key GLOB ? LIMIT ?',
                             (prefix + '*', MAX_DAY_SLOTS)).fetchall()
        plan = jobs.config(db)
        cal = jobs.receipt(db, today)
        _, gap = source_state(db)
        pending = jobs.job_for(db, day, actual) if day == today else None
        last = db.execute("""SELECT key FROM platform_setting WHERE key GLOB ?
                            ORDER BY key DESC LIMIT 1""", (VERSION + ':????-??-??:*',)).fetchone()
        dates = [row[0] for row in db.execute(
            'SELECT trade_date FROM market_noon_snapshot ORDER BY trade_date DESC LIMIT 10')]
        daily_ref = store.head(db, store.slot('day', day)).get('sha')
    saved, warnings = {}, []
    for key, value in records:
        slot = key[len(prefix):]
        try:
            info = json.loads(value)
            check(slot_key(day, slot) == key and isinstance(info, dict))
            check(info['mode'] in ('manual', 'auto', 'archive') and isinstance(info['sha'], str))
            check(type(info['at_ms']) is int and datetime.fromtimestamp(
                info['at_ms'] / 1000, CHINA).date().isoformat() == day)
            saved[slot] = info
        except (ValueError, TypeError, OSError, OverflowError, KeyError, RecursionError):
            warnings.append('有一份热榜的时段或留档记录无法核验，已跳过')
    return {
        'date': day, 'today': today, 'warnings': list(dict.fromkeys(warnings)), 'hours': HOURS, 'plan': plan, 'current_slot': actual,
        'trading': today in cal['days'] if cal else None, 'ths_gap': gap, 'job': pending,
        'can_capture': day == today and not pending and all(k != prefix + actual for k, _ in records),
        'noon_dates': dates, 'last_date': last[0].split(':')[1] if last else None,
        'saved': saved, 'daily_ref': daily_ref,
    }


def _read(day, slot, saved, warnings):
    if not slot or slot not in saved:
        return {}
    try:
        return load(day, slot, saved[slot]['sha'])['boards']
    except (ValueError, KeyError, TypeError):
        warnings.append(slot + ' 的热榜留档未通过校验')
        return {}


def _label(key, record):
    if key in HOURS:
        return key
    time = datetime.fromtimestamp(record['at_ms'] / 1000, CHINA).strftime('%H:%M')
    return time + ' 手动'


def read(day, slot=None):
    result = state(day)
    warnings = result.pop('warnings')
    saved = result.pop('saved')
    ref = result.pop('daily_ref')
    daily = None
    if ref:
        try:
            daily = history.daily(day, ref)
        except (ValueError, KeyError, TypeError):
            warnings.append('同花顺自然日榜未通过校验')
    market = core.get_market()
    status = market.status()
    sessions = [d for d in market.calendar() if d <= day and d <= status['data_end']] if status.get('ready') else []
    days = list(sessions)
    if not days or days[-1] != day:
        days.append(day)
    noon = history.noon_records(days[-7:], warnings)
    slots = [{'id': key, 'label': _label(key, saved[key]), 'mode': saved[key]['mode'],
              'status': saved[key].get('status')}
             for key in sorted(saved, key=lambda k: saved[k]['at_ms'], reverse=True)]
    if day in noon:
        slots.append({'id': 'noon', 'label': '午评留档', 'mode': 'noon'})
    if daily:
        slots.append({'id': 'day', 'label': '自然日榜', 'mode': 'day'})
    if slot is not None:
        check(slot in HOURS or any(option['id'] == slot for option in slots), '所选热榜档位不存在')
    elif slots:
        slot = slots[0]['id']

    prior_slot = previous(slot)
    before = _read(day, prior_slot, saved, warnings)
    if slot == 'noon':
        boards = {'ths': noon[day]}
        if len(days) > 1 and days[-2] in noon:
            prior_slot = days[-2] + ' 午间'
            before = {'ths': noon[days[-2]]}
    elif slot == 'day':
        boards = {'ths': daily}
    else:
        boards = _read(day, slot, saved, warnings)
    # Prices are actual published closes, never the later close of an intraday observation.
    same_close = (slot == 'day' or (slot in HOURS and slot >= '15:00')
                  or (slot and slot.startswith('manual-') and slot >= 'manual-15'))
    history_days = [d for d in sessions if d < day or same_close]
    if slot not in ('day', 'noon') and day in noon:
        observed = saved.get(slot, {}).get('at_ms', 0)
        if noon[day]['received_ms'] > observed:
            days.pop()
    if days and days[-1] not in noon and days[-1] not in sessions:
        days.pop()
    # Keep empty dates on the noon axis. The sixth day is comparison-only.
    noon_history = history.noon_history(days[-6:], noon)
    noon_sessions = [{'date': d, 'total': len(noon[d]['items']) if d in noon else None}
                     for d in days[-5:]]
    rows = compare(boards, before) if any(board['items'] for board in boards.values()) else []
    for row in rows:
        row.update(name=row['name'] or None, close=None, change_pct=None, events=[], chart_available=False,
                   noon_history=noon_history.get(row['instrument_id'], []))
    coverage = []
    if rows and history_days:
        try:
            coverage = history.enrich(market, status, rows, history_days, warnings)
        except (ValueError, OSError, KeyError, TypeError):
            warnings.append('本机行情或异动暂时无法核验，仍显示来源排名')
    elif rows:
        warnings.append('所选时点之前没有已发布收盘行情')
    for row in rows:
        row['name'] = row['name'] or row['instrument_id']
    info = {}
    for key in SOURCES:
        source = boards.get(key, {})
        entries = source.get('items', [])[:LIMIT]
        info[key] = {**{k: source.get(k) for k in ('source_ms', 'source_display', 'received_ms', 'source_sha256', 'error')},
                     'total': len(entries), 'complete': len(entries) >= LIMIT,
                     'previous_complete': len(before.get(key, {}).get('items', [])) >= LIMIT}
    return {**result, 'source_order': SOURCES, 'slots': slots, 'slot': slot, 'previous': prior_slot,
            'boards': info, 'items': rows, 'warnings': warnings, 'coverage': coverage,
            'noon_sessions': noon_sessions,
            'quote_date': history_days[-1] if history_days else None, 'snapshot_id': status.get('snapshot_id')}
