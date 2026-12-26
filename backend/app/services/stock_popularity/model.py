"""Time boundaries, publication format and scores shared by the worker and reader."""
from __future__ import annotations

import json
import re
from datetime import date, datetime

from app import core
from app.services.sync_clock import CHINA
from app.services.fuyao_review.fields import STOCK, check, text, unique

VERSION = 'stock-popularity-v1'
OPERATION = 'stock_popularity'
CONFIG = 'stock-popularity-plan-v1'
LABELS = {'ths': '同花顺', 'em': '东方财富', 'cls': '财联社'}
SOURCES = tuple(LABELS)
HOURS = tuple(f'{h:02d}:00' for h in range(24))
MAX_DAY_SLOTS = 2 * len(HOURS)  # At most one hour slot and one separate manual sample per hour.
WINDOW = 5
LIMIT = 30
MAX_SIZE = 512 * 1024


def validate_day(day):
    try:
        valid = date.fromisoformat(day).isoformat() == day
    except (TypeError, ValueError):
        valid = False
    check(valid, '请选择有效的热榜日期')
    return day


def current_slot(now):
    hour = now.strftime('%H:00')
    if hour in HOURS and now.minute < WINDOW:
        return hour
    return now.strftime('manual-%H')


def previous(slot):
    return HOURS[HOURS.index(slot) - 1] if slot in HOURS[1:] else None


def slot_key(day, slot):
    validate_day(day)
    check(slot in HOURS or re.fullmatch(r'manual-(?:[01][0-9]|2[0-3])', slot), '热榜档位无效')
    return f'{VERSION}:{day}:{slot}'


def checked_items(source, records):
    """Keep short prefixes for display, never infer a negative from a short list."""
    # Earlier Eastmoney archives and oversized replies still need full validation.
    limit = 100 if source == 'em' else LIMIT
    check(source in SOURCES and isinstance(records, list) and 1 <= len(records) <= limit,
          '榜单未返回可核验的股票名单')
    result = []
    for row in records:
        check(isinstance(row, dict), '榜单格式异常')
        symbol, rank = row.get('instrument_id'), row.get('rank')
        check(isinstance(symbol, str) and STOCK.fullmatch(symbol), '股票代码或交易所无法核验')
        check(type(rank) is int and 1 <= rank <= limit, '名次无效')
        heat = row.get('heat')
        if type(heat) is int and 0 <= heat < 10**20:
            heat = str(heat)
        check(heat is None or (source == 'ths' and isinstance(heat, str)
                               and re.fullmatch(r'[0-9]{1,20}(?:\.[0-9]{1,6})?', heat)), '热度值无效')
        result.append({'instrument_id': symbol, 'name': text(row.get('name'), 40),
                       'rank': rank, 'heat': heat})
    result.sort(key=lambda r: r['rank'])
    unique(result, 'instrument_id')
    check(all(r['rank'] == i for i, r in enumerate(result, 1)), '榜单名次不连续或重复')
    return result


def _path(sha):
    directory = core.published_dir() / VERSION
    check(isinstance(sha, str) and re.fullmatch('[a-f0-9]{64}', sha) and not directory.is_symlink())
    path = directory / (sha + '.json')
    check(not path.is_symlink())
    return path


def save(day, slot, mode, boards):
    doc = {'key': slot_key(day, slot), 'mode': mode, 'boards': boards}
    check(len(core.dumps(doc).encode()) < MAX_SIZE)
    sha = core.digest(doc)
    core.atomic_json(_path(sha), doc)
    return sha


def load(day, slot, sha):
    try:
        path = _path(sha)
        check(path.stat().st_size <= MAX_SIZE)
        doc = json.loads(path.read_bytes())
        check(doc['key'] == slot_key(day, slot) and core.digest(doc) == sha)
        check(set(doc['boards']) == set(SOURCES))
        for key, data in doc['boards'].items():
            if data['items']:
                check(checked_items(key, data['items']) == data['items'])
            if data.get('received_ms') is not None or data['items']:
                check(datetime.fromtimestamp(data['received_ms'] / 1000, CHINA).date().isoformat() == day)
        return doc
    except (AttributeError, KeyError, ValueError, TypeError, OSError, OverflowError, RecursionError):
        raise ValueError('热榜留档未通过校验，请核对本机文件') from None


def _points(rank):
    return LIMIT + 1 - rank if rank is not None and 1 <= rank <= LIMIT else 0


def _tenths(points, divisor=LIMIT):
    return (points * 1000 + divisor // 2) // divisor


def _entry(current, prior, now_complete, then_complete):
    points, preceding = _points(current), _points(prior)
    if points and preceding:
        delta = prior - current
        return ('up' if delta > 0 else 'down' if delta < 0 else 'same',
                delta, (_tenths(points) - _tenths(preceding)) / 10)
    if points and then_complete:
        return 'new', None, None
    if now_complete and preceding:
        return 'out', None, None
    return None, None, None


def compare(boards, prior):
    """Join by exchange-qualified code. Accumulate integer tenths before subtracting."""
    def index(group):
        return {key: {r['instrument_id']: r for r in group.get(key, {}).get('items', [])[:LIMIT]}
                for key in SOURCES}

    now, then = index(boards), index(prior)
    complete = all(len(items) >= LIMIT for items in now.values())
    prior_complete = all(len(items) >= LIMIT for items in then.values())
    symbols = dict.fromkeys(symbol for group in (now, then) for items in group.values() for symbol in items)
    result = []
    for symbol in symbols:
        ranks, names = {}, []
        current_sum = previous_sum = count = 0
        for key in SOURCES:
            item, old = now[key].get(symbol, {}), then[key].get(symbol, {})
            rank, previous_rank = item.get('rank'), old.get('rank')
            state, moves, delta = _entry(rank, previous_rank, len(now[key]) >= LIMIT, len(then[key]) >= LIMIT)
            current_sum += _points(rank)
            previous_sum += _points(previous_rank)
            count += int(bool(_points(rank)))
            names.append(item.get('name'))
            ranks[key] = {'rank': rank, 'previous_rank': previous_rank, 'heat': item.get('heat'),
                          'score': _tenths(_points(rank)) / 10 if _points(rank) else None,
                          'state': state, 'moves': moves, 'delta': delta}
        if not any(r['rank'] or r['state'] == 'out' for r in ranks.values()):
            continue
        score = _tenths(current_sum, LIMIT * len(SOURCES)) if complete and current_sum else None
        before = _tenths(previous_sum, LIMIT * len(SOURCES)) if prior_complete and previous_sum else None
        names.extend(then[key].get(symbol, {}).get('name') for key in SOURCES)
        result.append({'instrument_id': symbol, 'name': next(filter(bool, names), None), 'ranks': ranks,
                       'count': count, 'score': score / 10 if score is not None else None,
                       'delta': (score - before) / 10 if score is not None and before is not None else None,
                       'new': bool(complete and prior_complete and current_sum and not previous_sum),
                       'out': bool(complete and prior_complete and previous_sum and not current_sum)})
    return result
