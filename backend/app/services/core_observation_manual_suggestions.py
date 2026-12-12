"""Candidate groups from archived, dated V2 direction evidence."""
from datetime import datetime
from math import isfinite
import re

from fastapi import HTTPException

from app.core import connect, digest
from app.services import core_observation_manual as manual, intraday_mainline as mainline

MAX_SUGGESTIONS = 6
MAX_MEMBERS = 16


def _as_of(day, cutoff, now):
    if cutoff is None:
        return now
    if not isinstance(cutoff, str) or not re.fullmatch(r'(?:[01][0-9]|2[0-3]):[0-5][0-9]', cutoff):
        raise HTTPException(422, '候选组截止时点使用北京时间 HH:MM')
    return min(now, datetime.fromisoformat(f'{day}T{cutoff}').replace(tzinfo=now.tzinfo))


def _visible(point, now):
    try:
        available = datetime.fromisoformat(point['available_at'])
        return available.tzinfo is not None and available <= now
    except (KeyError, TypeError, ValueError):
        return False


def _candidate_member_key(stock):
    """候选组固定按当档涨幅、首次可见时间和代码取样，独立于复盘名单的显示排序。"""
    change = stock.get('change_pct')
    known = type(change) is int or (isinstance(change, float) and isfinite(change))
    return (not known, -change if known else 0, stock['first_at']['available_at'], stock['instrument_id'])


def _candidate(connection, frame, point, catalog, row):
    item = mainline._unpack_direction(row)
    kind = mainline._early_event(item)
    if not kind:
        return None
    topic, observed = item['topic'], item['observation']
    if observed['at'] != point or point['slot'] == 'close':
        return None
    topic_members = catalog.get(topic['key'], {})
    if topic_members.get('topic') != topic:
        return None
    participants = mainline._participants(connection, row['participants_sha256'])
    codes = set(observed['independent']).intersection(topic_members['members'])
    ranked = sorted((p for key, p in participants.items() if key in codes
        and manual.STOCK_CODE.fullmatch(key) and p.get('instrument_id') == key
        and p.get('last_at') == point), key=_candidate_member_key)
    members = [{key: p[key] for key in ('instrument_id', 'name')} | {'change_pct': p.get('change_pct')}
        for p in ranked[:MAX_MEMBERS]]
    if len(members) < 2:
        return None
    identifier = digest([mainline.VERSION, point['snapshot_id'], topic['key'], row['round_id'], frame['source_sha256'], kind])
    return mainline._early_priority(item), {'id': identifier, 'name': topic['name'], 'topic_id': topic['key'], 'round_id': row['round_id'],
            'observed_at': point['observed_at'], 'available_at': point['available_at'], 'source_id': point['snapshot_id'],
            'source_sha256': frame['source_sha256'], 'projected_at_ms': frame['recorded_at_ms'], 'stage': 'early_candidate',
            'reason': f'当档有 {len(codes)} 只来源归属和相对活跃度可核的独立响应，来自主线{"初现" if kind == "found" else "复核"}留档',
            'members': members}


def _suggestions(connection, day, now, *, wanted=None, excluded_topics=(), excluded_names=(), frozen_head=None):
    frames = connection.execute('''SELECT * FROM intraday_mainline_frame
        WHERE version=? AND trade_date=? ORDER BY ordinal''', (mainline.VERSION, day)).fetchall()
    if not frames:
        return []
    by_frame, catalogs = {}, {}
    for frame in frames:
        try:
            body, point = mainline._frame_point(frame)
            if body.get('state') != 'available' or not _visible(point, now):
                continue
            if frozen_head is not None:
                source = body.get('source') or {}
                if (frame['recorded_at_ms'] > manual.timestamp(now)
                        or source.get('membership_generation') != frozen_head['market_snapshot_id']
                        or source.get('previous_date') != frozen_head['business_date']):
                    continue
            identity = body.get('membership_catalog')
            if identity not in catalogs:
                record = connection.execute('SELECT * FROM intraday_mainline_membership WHERE content_sha256=?',
                    (identity,)).fetchone()
                catalogs[identity] = mainline._unpack(record, mainline.MAX_MEMBERSHIP) or {}
            by_frame[frame['ordinal']] = (frame, point, catalogs[identity])
        except (KeyError, ValueError, TypeError, OSError, AttributeError):
            continue
    rows = connection.execute('''SELECT * FROM intraday_mainline_direction
        WHERE version=? AND trade_date=? AND event_count>0 ORDER BY ordinal,sort_score DESC,topic_key''',
        (mainline.VERSION, day))
    candidates = {}
    for row in rows:
        frame = by_frame.get(row['ordinal'])
        if frame is None or (not wanted and (row['topic_key'] in candidates or row['topic_key'] in excluded_topics
                or row['topic_name'].strip().casefold() in excluded_names)):
            continue
        try:
            candidate = _candidate(connection, *frame, row)
        except (KeyError, ValueError, TypeError, OSError, AttributeError):
            continue
        if candidate is None:
            continue
        _, item = candidate
        if wanted:
            if wanted == item['id']:
                return [item]
            continue
        candidates[row['topic_key']] = candidate
    result, covered = [], set()
    # 自动入池取最早可核的题材，后来的热度不能把原组挤掉。
    order = (lambda row: (row[1]['available_at'], row[0])) if frozen_head else (lambda row: row[0])
    for _, item in sorted(candidates.values(), key=order):
        symbols = {p['instrument_id'] for p in item['members']}
        if len(symbols & covered) / len(symbols) >= .60 and len(symbols - covered) < 2:
            continue
        covered.update(symbols)
        result.append(item)
        if len(result) == MAX_SUGGESTIONS:
            break
    return result


def read(date=None, cutoff=None):
    day, now = manual.day_value(date), manual.now_china()
    as_of = _as_of(day, cutoff, now)
    with connect() as connection:
        connection.execute('BEGIN')
        groups = manual.pool(connection)['groups']
        names = {group['name'].strip().casefold() for group in groups}
        adopted = {(group.get('origin') or {}).get('topic_id') for group in groups}
        items = (_suggestions(connection, day, as_of, excluded_topics=adopted, excluded_names=names)
                 if day <= now.date().isoformat() else [])
    return {'date': day, 'cutoff': cutoff, 'state': 'available' if items else 'empty', 'items': items,
            'reason': None if items else '截至所选时点没有尚未加入且具备独立多股响应证据的题材初期候选'}


def adopt(payload):
    fields = ('date', 'suggestion_id', 'name', 'instrument_ids')
    if isinstance(payload, dict) and 'cutoff' in payload:
        fields += ('cutoff',)
    manual._require_revision(payload, fields)
    day, now = manual.day_value(payload['date']), manual.now_china()
    as_of = _as_of(day, payload.get('cutoff'), now)
    wanted, symbols = payload['suggestion_id'], payload['instrument_ids']
    if (not isinstance(wanted, str) or len(wanted) != 64 or day > now.date().isoformat()
            or not isinstance(symbols, list) or not 1 <= len(symbols) <= MAX_MEMBERS
            or any(not isinstance(symbol, str) or not manual.STOCK_CODE.fullmatch(symbol) for symbol in symbols)
            or len(set(symbols)) != len(symbols)):
        raise HTTPException(422, '确认时须指定原建议及其中不重复的证券')
    with connect() as connection:
        connection.execute('BEGIN')
        candidates = _suggestions(connection, day, as_of, wanted=wanted)
    if not candidates:
        raise HTTPException(409, '原建议已不可核验，请重新读取观察日留档')
    original = candidates[0]
    known = {item['instrument_id']: item for item in original['members']}
    if set(symbols) - known.keys():
        raise HTTPException(422, '所选股票不在原建议冻结的成员中')

    def apply(items, groups):
        if any((group.get('origin') or {}).get('topic_id') == original['topic_id'] for group in groups):
            raise HTTPException(409, '该来源题材已有手动分组')
        group = manual._new_group(payload['name'], groups)
        group['origin'] = {key: original[key] for key in (
            'id', 'topic_id', 'round_id', 'source_id', 'source_sha256', 'observed_at', 'stage')
        } | {'date': day}
        by_symbol = {item['instrument_id']: item for item in items}
        for symbol in symbols:
            if symbol in by_symbol:
                by_symbol[symbol]['group_ids'].append(group['id'])
            else:
                items.append({'name': known[symbol]['name'], 'instrument_id': symbol, 'group_ids': [group['id']]})

    return manual.update_pool(payload['revision'], apply)


def stage_for_groups(day, now, groups):
    """Report the same origin round's actual milestones at this date only."""
    origins = {group['id']: group['origin'] for group in groups if group.get('origin')}
    if not origins:
        return {}
    stages = {}
    with connect() as connection:
        connection.execute('BEGIN')
        for key, origin in origins.items():
            row = connection.execute('''SELECT d.*,f.available_at,f.source_id,f.source_sha256
                FROM intraday_mainline_direction d JOIN intraday_mainline_frame f USING(version,trade_date,ordinal)
                WHERE d.version=? AND d.topic_key=? AND d.trade_date=?
                AND f.available_at<=? ORDER BY ordinal DESC LIMIT 1''',
                (mainline.VERSION, origin['topic_id'], day, now.isoformat())).fetchone()
            if row is None:
                continue
            try:
                direction = mainline._unpack_direction(row)
                record = direction['round']
                linked = record.get('second_wave') and record.get('previous_round_id') == origin['round_id']
                if record['round_id'] != origin['round_id'] and not linked:
                    continue
                phase = record['phase']
                milestone = direction.get('last_change') or {}
                state = {'found': 'early_candidate', 'tracking': 'breakout_pending', 'diffusion': 'diffusion',
                    'acceleration': 'acceleration', 'retreat': 'retreat'}.get(phase, 'unknown')
                if milestone.get('type') in ('divergence', 'repair_watch') and milestone.get('at', {}).get('date') == day:
                    state = 'adjustment_watch'
                if linked and phase == 'tracking':
                    state = 'second_wave'
                if record['status'] == 'expired' or (not direction.get('observation') and milestone.get('at', {}).get('date') != day):
                    state = 'unknown'
                point = milestone.get('at') or {}
                event_source = connection.execute('''SELECT source_sha256 FROM intraday_mainline_frame
                    WHERE version=? AND trade_date=? AND slot=? AND source_id=? AND available_at=?''',
                    (mainline.VERSION, day, point.get('slot'), point.get('snapshot_id'), point.get('available_at'))
                ).fetchone() if point.get('date') == day else None
                stages[key] = {'state': state, 'reason': '对应题材原盘中主线同轮或原件明确关联的再起留档',
                    'milestone': milestone.get('type'), 'as_of': row['available_at'],
                    'source_id': row['source_id'], 'source_sha256': row['source_sha256']}
                if event_source:
                    stages[key].update(milestone_at=point['available_at'], milestone_source_id=point['snapshot_id'],
                                       milestone_source_sha256=event_source['source_sha256'])
            except (KeyError, TypeError, ValueError, OSError):
                continue
    return stages
