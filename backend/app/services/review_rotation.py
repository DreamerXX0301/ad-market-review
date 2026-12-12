"""Point-in-time rotation examples for the V2 close. No replay or live inputs."""
from functools import lru_cache
from math import isfinite
from sqlite3 import OperationalError
from zlib import error as ZlibError

from fastapi import HTTPException

from app import core
from app.analytics.market_storage import verify_immutable_file
from app.services import intraday_close as closing
from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as shortlist

INVALID = (OSError, ValueError, TypeError, KeyError, IndexError, EOFError, ZlibError, HTTPException)
MAX_PAIRS = 6
MAX_SYMBOLS = 64
LABELS = {
    'catch_up': '相对低位补涨候选', 'board_support': '同线首板助攻', 'assist': '后排助攻', 'late': '迟发响应',
    'together': '同步响应', 'lag_down': '滞后补跌线索', 'lag_watch': '补跌待核',
    'return': '同轮回流', 'switch_watch': '题材切换待核',
}


def _close(frame, body):
    point = body['point']
    source = body['source']
    binding = source['close']
    day = point['date']
    known = sources.local_time(point['available_at'])
    return (frame['version'] == archive.VERSION and frame['ordinal'] == sources.SLOTS.index('close')
            and frame['slot'] == point['slot'] == binding['slot'] == 'close'
            and day == frame['trade_date'] == binding['date'] == known.date().isoformat()
            and point['snapshot_id'] == frame['source_id'] == binding['snapshot_id']
            and point['available_at'] == frame['available_at']
            and sources.local_time(point['observed_at']) == sources.closing(day) <= known
            and source['sql_sha256'] == frame['source_sha256']
            and source['sha256'] == binding['content_sha256'] and shortlist._covered(body))


def _previous(conn, body):
    """Use the exact tracking ranking without computing yesterday's unrelated UI sections."""
    row, _ = shortlist._previous_close(conn, body, body['point'])
    if row is None:
        return None
    prior, point = archive._frame_point(row)
    if not _close(row, prior):
        return None
    current = shortlist._rows(conn, row)
    if prior['coverage'].get('tracked', len(current)) != len(current):
        return None
    history = shortlist._history(conn, row, prior, point, current, {})
    old, signals = shortlist._previous_close(conn, prior, point)

    @lru_cache(maxsize=archive.MAX_HISTORY)
    def lookup(*identity):
        return shortlist._bound_frame(conn, *identity)

    selected = shortlist._tracking_rows(conn, current, history, old, signals, point, lookup)
    keys = [entry['item']['topic']['key'] for entry in selected]
    return row, prior, current, keys, history


def _independent(item):
    return set(item['observation']['independent'])


def _identity(item):
    topic = item['topic']
    return {'topic_key': topic['key'], 'topic_name': topic['name'], 'round_id': item['round']['round_id']}


def _entry(kind, item, evidence, counter, **details):
    return {'kind': kind, 'label': LABELS[kind], **_identity(item), 'evidence': evidence,
            'counter': counter, **details}


def _stock(code, members, at, fallback=None):
    name = members.get(code, {}).get('name') or fallback or code
    return {'instrument_id': code, 'name': name[:100], 'at': at}


def _stamp(point):
    slot = point['slot']
    label = {'close': '收盘', 'noon': '午间'}.get(slot, slot[:2] + ':' + slot[2:])
    return point['date'][5:] + ' ' + label


def _same_round(old, item):
    return (old and item and old['round']['round_id'] == item['round']['round_id']
            and old['topic']['key'] == item['topic']['key']
            and old['round']['started_at'] == item['round']['started_at']
            and archive._basis_compatible(old, item['topic']))


def _comparable(old, item, previous):
    return (_same_round(old, item) and old['observation'] and old['observation']['at'] == previous
            and old['round']['confirmed_at'] == item['round']['confirmed_at']
            and shortlist._known(old['round']['confirmed_at'], previous)
            and old['round']['status'] == 'open' and item['round']['status'] != 'expired')


def _intraday(conn, item, point, members, lookup, old=None):
    """Compare original independent response times, never the last participant quote."""
    key = item['topic']['key']
    active = _independent(item)
    core_ids = item['round'].get('core', [])
    # At most nine slots, each decoded once even if hundreds of stocks responded.
    slots = {}

    def responses(at):
        slot = at['slot']
        if at['date'] != point['date'] or slot not in sources.SLOTS[:-1]:
            return set(), ()
        if slot not in slots:
            row = shortlist._bound_direction(conn, lookup, key, at, point)
            if (_same_round(row, item) and row['observation'] and row['observation']['at'] == at
                    and row['observation']['strong']):
                slots[slot] = (at, _independent(row), row['round'].get('core', ()))
            else:
                slots[slot] = (None, set(), ())
        bound, independent, core = slots[slot]
        return (independent, core) if bound == at else (set(), ())

    firsts = {}
    for code in sorted(active & members.keys()):
        at = members[code]['first_at']
        if code in responses(at)[0]:
            firsts[code] = at
    if old:
        for lead in active & _independent(old) & set(old['round'].get('core', ())):
            firsts[lead] = old['observation']['at']
    choices = []
    for lead in core_ids:
        start = firsts.get(lead)
        if not start:
            continue
        for code, at in firsts.items():
            if (code == lead or (code in core_ids and at != start) or at['date'] != point['date']
                    or sources.local_time(at['available_at']) < sources.local_time(start['available_at'])):
                continue
            ids, core = responses(at)
            if lead not in ids or lead not in core:
                continue
            same = at == start
            if (not same and start['date'] == at['date']
                    and sources.SLOTS.index(at['slot']) <= sources.SLOTS.index(start['slot'])):
                continue
            proof = next((p for p in members[code]['proofs'] if p['role'] == 'late'
                          and p['first_at'] == at and p['at']['date'] == point['date']
                          and shortlist._known(p['at'], point) and shortlist._known(at, p['at'])
                          and p['before_start']['at']['date'] == point['date']
                          and shortlist._known(p['before_start']['at'], at)
                          and sources.SLOTS.index(p['before_start']['at']['slot']) < sources.SLOTS.index(at['slot'])
                          < sources.SLOTS.index(p['at']['slot'])
                          and p['before_start']['excess'] <= .5 and p['before_start']['group_excess'] >= .5
                          and code in responses(p['at'])[0]), None)
            rank = (3 if code in core_ids else 2) if same else (0 if proof else 1)
            choices.append((rank, lead, code, proof))
    if not choices:
        return None
    rank, lead, code, proof = min(choices, key=lambda x: x[:3])
    start, at = firsts[lead], firsts[code]
    kind = ('late', 'assist', 'together', 'together')[rank]
    evidence = (f'两股均在{_stamp(at)}首次响应。' if kind == 'together' else
                f'核心在{_stamp(start)}先响应，后排在{_stamp(at)}加入。')
    metrics = {'independent_count': len(active)}
    if kind == 'late':
        before = proof['before_start']
        metrics.update(before_excess=before['excess'], group_excess=before['group_excess'])
        evidence += (f"加入前相对市场{before['excess']:+.2f}个百分点，同线中位数{before['group_excess']:+.2f}，"
                     f"{_stamp(proof['at'])}持续响应。")
    evidence += f'收盘两股仍在{len(active)}只独立响应中。'
    return _entry(kind, item, evidence, '同档看不出谁带动谁。' if kind == 'together' else
                  '响应顺序只说明先后，不能证明价格处于低位。',
                  original=_stock(lead, members, start), stock=_stock(code, members, at), metrics=metrics)


def _recovery(conn, item, summary, point, lookup):
    for change in summary['tracking']['changes']:
        at = change['at']
        if change['type'] != 'same_wave_repair' or at['date'] != point['date']:
            continue
        origin = shortlist._bound_direction(conn, lookup, item['topic']['key'], at, point)
        if not _same_round(origin, item):
            continue
        event = next((event for event in origin['events']
                      if event['type'] == 'same_wave_repair' and event['at'] == at), None)
        if not event or not shortlist._strong(origin['observation']):
            continue
        common = len(_independent(origin) & _independent(item))
        if common >= 2:
            count = len(_independent(origin))
            return _entry('return', item, f'{_stamp(at)}分歧后修复，当档{count}只独立响应，'
                          f'其中{common}只在收盘仍有响应。', '仅为原轮修复，若只剩单股响应，回流证据减弱。',
                          at=at, metrics={'repair_count': count, 'retained': common})
    return None


def _switch(old, now, earlier, point, fresh):
    change = shortlist._observed_comparison(old, now, earlier, point)
    if (not change or len(_independent(now)) >= 2 or now['observation']['median_excess'] > 0
            or now['round']['status'] == 'expired'):
        return None
    for other in fresh:
        if (other['topic']['name'] == old['topic']['name'] or
                other['round']['confirmed_at']['date'] != point['date']):
            continue
        unique = _independent(other) - set(old['observation']['support']) - set(now['observation']['support'])
        if len(unique) < 2:
            continue
        before, after = len(_independent(old)), len(_independent(now))
        at = other['round']['confirmed_at']
        return _entry('switch_watch', other,
                      f"{old['topic']['name']}独立响应由前日{before}只降至{after}只，"
                      f"今收盘中位涨幅相对市场{now['observation']['median_excess']:+.2f}个百分点。"
                      f"新方向在{_stamp(at)}首次确认，扣除原方向两日共同股后仍有{len(unique)}只。",
                      '若原方向恢复或新方向只剩单股，切换证据减弱。不能据此推断资金流向。',
                      previous_topic=_identity(old), at=at,
                      metrics={'previous_count': before, 'current_count': after, 'exclusive': len(unique)})
    return None


def _history(prior, symbols):
    day, generation = prior['date'], prior['generation']
    calendar = prior['reference']['calendar']
    end = calendar.index(day) + 1
    dates = calendar[max(0, end - 21):end]
    if len(dates) < 21:
        dates = dates[-6:]
    if len(dates) < 6 or len(symbols) > MAX_SYMBOLS:
        raise ValueError('原交易日或样本范围待核')
    binding = prior['source_binding']
    root = core.published_dir()
    path, summary, _, _ = closing._closing_manifest(root, generation, day)
    verify_immutable_file(path, binding['content_sha256'], path.stat().st_size)
    actions, action_sha = closing._action_days(root, generation, summary, symbols)
    if actions is None or action_sha != binding['actions_sha256']:
        raise ValueError('公司行动资料待核')
    try:
        prices, descriptor, hashes = closing._prices(root, generation, summary, dates, symbols=symbols)
    except (OSError, ValueError):
        # A missing earlier month may only affect the independent 20-session check.
        if len(dates) < 21 or dates[0][:7] == dates[-6][:7]:
            raise
        dates = dates[-6:]
        prices, descriptor, hashes = closing._prices(root, generation, summary, dates, symbols=symbols)
    if (descriptor != binding['price_manifest_sha256']
            or any(hashes.get(at) != sha for at, sha in binding['price_sha256'].items())):
        raise ValueError('日价原件不符')

    def gain(code, n):
        window = dates[-n - 1:]
        if (len(window) != n + 1 or any(ex is None or window[0] <= ex <= day for ex in actions.get(code, ()))
                or any((at, code) not in prices for at in window)):
            return None
        return round((prices[day, code]['close'] / prices[window[0], code]['close'] - 1) * 100, 8)

    return {code: (gain(code, 5), gain(code, 20)) for code in symbols}, dates


def _move(code, prior, current):
    old = prior['quotes'].get(code)
    now = current['quotes'].get(code)
    if (old and now and now.get('prev_close') and abs(now['prev_close'] - old['close']) < .005
            and (now.get('amount') or 0) > 0 and now.get('change_pct') is not None
            and isfinite(now['change_pct'])):
        return round(now['change_pct'], 6)
    return None


def _catchups(pairs, prior, current, notes):
    pool, today = prior['pools']['limit_up'], current['pools']['limit_up']
    if pool['state'] != 'observed' or today['state'] != 'observed':
        notes.add('两日涨停池未完整核验，无法确认首板配对。')
        return []
    previous = {s['instrument_id']: s['continue_day_cnt'] for s in pool['items']}
    heights = {code: h for code, h in previous.items() if type(h) is int and h >= 3}
    firsts = {s['instrument_id'] for s in today['items']
              if s['continue_day_cnt'] == 1 and s['instrument_id'] not in previous}
    if None in previous.values() or any(s['continue_day_cnt'] is None for s in today['items']):
        notes.add('部分涨停高度缺失，仅配对已核首板和高标。')
    candidates, symbols = [], set()
    for old, now, members, _ in pairs:
        high, first = _independent(old) & heights.keys(), _independent(now) & firsts
        if high and first:
            candidates.append((old, now, members, high, first))
            symbols.update(high | first)
    if not symbols:
        return []
    try:
        gains, dates = _history(prior, symbols)
    except INVALID:
        notes.add('原代际五日行情、公司行动或样本范围未通过核验，低位待核。')
        return []
    results = []
    for old, now, members, high, first in candidates:
        if any(gains[c][0] is None for c in high | first):
            notes.add('部分首板或高标五日缺价、停牌或涉及除权，未作低位判断。')
        ranked = sorted((c for c in high if gains[c][0] is not None),
                        key=lambda c: (-heights[c], -gains[c][0], c))
        if not ranked:
            continue
        lead = ranked[0]
        ahead = gains[lead][0]
        for code in sorted(first, key=lambda c: (gains[c][0] is None, gains[c][0], c)):
            before, twenty = gains[code]
            if before is None:
                continue
            gap = round(ahead - before, 8)
            low = before <= 10 and gap >= 15
            if not low and len(_independent(now)) < 2:
                continue
            if _move(code, prior, current) is None:
                notes.add('首板前收与原档无法对账，跳过该配对。')
                continue
            move = _move(lead, prior, current)
            risk = ('原股当日涨跌待核。' if move is None else
                    f'原股当日{move:+.2f}%。' if move > -5 else f'原股当日{move:+.2f}%，前排已有明显回撤。')
            if twenty is None:
                risk += '首板前20日缺价或公司行动待核。'
                notes.add('部分候选的20日位置无法复核。')
            else:
                risk += f'首板前20日{twenty:+.2f}%' + ('，近期已有大涨。' if twenty >= 20 else '。')
            threshold = ('短期相对低位不保证续板。' if low else
                         '首板前5日涨幅超过10%，不列低位。' if before > 10 else
                         '未落后高标至少15个百分点，不列低位。')
            results.append(_entry('catch_up' if low else 'board_support', now,
                f"前日{heights[lead]}板与当日首板同线。到{dates[-1][5:]}收盘，"
                f"前5日分别{ahead:+.2f}%、{before:+.2f}%，高标减首板为{gap:+.2f}个百分点。",
                risk + threshold,
                original=_stock(lead, members, old['observation']['at'], prior['quotes'][lead]['name']),
                stock=_stock(code, members, now['observation']['at'], current['quotes'][code]['name']),
                metrics={'height': heights[lead], 'original_5d': ahead, 'stock_5d': before,
                         'gap_pp': gap, 'stock_20d': twenty, 'original_day': move},
                window={'start_5d': dates[-6], 'end': dates[-1], 'start_20d': dates[0] if len(dates) == 21 else None}))
            break
    return results


def _weak(move, median):
    return move is not None and move <= -3 and round(move - median, 6) <= -2


def _close_risk(event, point):
    if event['at'] == point and event['type'] == 'leader_risk':
        return event['evidence'].get('change_pct')
    return None


def _lag(pair, earlier, body, prices):
    old, now, members, risks = pair
    point = body['point']
    market = body['coverage']['market_median_pct']
    previous = earlier['point']
    for event in risks:
        lead = event['instrument_id']
        before = _close_risk(event, previous)
        if prices:
            previous_quote = prices[0]['quotes'].get(lead, {})
            before = previous_quote.get('change_pct') if (previous_quote.get('amount') or 0) > 0 else None
        if not _weak(before, earlier['coverage']['market_median_pct']):
            continue
        resisted = _independent(old) - {lead}
        if not resisted:
            continue
        changes = {e['instrument_id']: _close_risk(e, point) for e in now['events']
                   if e['type'] == 'leader_risk' and e['instrument_id'] in resisted}
        if prices:
            changes.update((code, _move(code, *prices)) for code in resisted)
        active = _independent(now)
        fell = sorted((move, code) for code, move in changes.items() if code not in active and _weak(move, market))
        if fell:
            move, code = fell[0]
            return _entry('lag_down', now,
                f"前日核心收跌{abs(before):.2f}%，同线另一股仍独立走强。相隔1个交易日，"
                f"该股收跌{abs(move):.2f}%，落后市场{market - move:.2f}个百分点。",
                '仅确认同轮先后转弱，若后排恢复，需重新核验弱势是否延续。',
                original=_stock(lead, members, event['at']), stock=_stock(code, members, point),
                metrics={'lag_sessions': 1, 'original_previous': before, 'stock_day': move,
                         'stock_excess': round(move - market, 6)})
        unknown = sorted(code for code in resisted - _independent(now) if changes.get(code) is None)
        if unknown and len(_independent(now)) < 2 and now['observation']['median_excess'] <= -.4:
            return _entry('lag_watch', now,
                f'前日核心收跌{abs(before):.2f}%，原先抗跌的同线股今日退出独立响应，'
                f"方向只余{len(_independent(now))}只独立响应。",
                '该股当日可比收盘涨跌幅待核。退出响应不能证明已经下跌。',
                original=_stock(lead, members, event['at']), stock=_stock(unknown[0], members, point),
                metrics={'lag_sessions': 1, 'original_previous': before, 'stock_day': None})
    return None


def _result(state, reason, *, items=(), previous=None):
    return {'state': state, 'reason': reason, 'previous_date': previous, 'items': list(items)}


def _project(conn, frame, body, tracking, selected_close):
    if not frame or not body or not _close(frame, body):
        return _result('unknown', '缺少指定日可核验的 V2 正式收盘量价。')
    point = body['point']
    notes = set()
    try:
        prior = _previous(conn, body)
    except INVALID:
        prior = None
    if prior:
        row, earlier, old_rows, old_keys, history = prior
    else:
        old_keys = []
        notes.add('严格前一交易日的同口径收盘原档待核，未作跨日判断。')
    selected = {s['topic']['key']: s for s in tracking['items'][:shortlist.LIMIT]}
    current, members = {}, {}
    for key in dict.fromkeys([*selected, *old_keys]):
        stored = conn.execute('''SELECT * FROM intraday_mainline_direction
            WHERE version=? AND topic_key=? AND trade_date=? AND ordinal=?''',
                              (archive.VERSION, key, point['date'], frame['ordinal'])).fetchone()
        try:
            item = archive._unpack_direction(stored)
            if not item or not item['observation'] or item['observation']['at'] != point:
                raise ValueError('缺少可比收盘')
            if key in selected:
                summary = selected[key]
                if (summary['round_id'] != item['round']['round_id']
                        or not archive._basis_compatible(item, summary['topic'])
                        or summary['observation'] != item['observation']
                        or not shortlist._strong(item['observation'])
                        or not shortlist._known(item['round']['confirmed_at'], point)
                        or item['round']['status'] != 'open' or item['round']['review']):
                    raise ValueError('当日榜单与原档不符')
            members[key] = archive._participants(conn, item['participants_sha256'])
            current[key] = item
        except INVALID:
            notes.add('部分方向的收盘、轮次或成员原档未通过核验。')
            members[key] = {}

    @lru_cache(maxsize=len(sources.SLOTS))
    def lookup(*identity):
        return shortlist._bound_frame(conn, *identity)

    timing, rotation, pairs = [], [], []
    fresh = [current[k] for k in selected if k not in old_keys and k in current]
    for key, item in current.items():
        old = old_rows.get(key) if prior else None
        comparable = prior and _comparable(old, item, earlier['point'])
        if key in selected:
            try:
                timing.append(_intraday(conn, item, point, members[key], lookup, old if comparable else None))
                rotation.append(_recovery(conn, item, selected[key], point, lookup))
            except INVALID:
                notes.add('部分盘中响应或修复时点待核。')
        if not prior or (not old and item['round']['started_at']['date'] == point['date']):
            continue
        if not comparable:
            notes.add('部分方向的轮次、冻结归属或前日确认不连续，未跨日配对。')
            continue
        if key in old_keys and key not in selected:
            rotation.append(_switch(old, item, earlier['point'], point, fresh))
        risks = [event for event, origin in history[key] if event['type'] == 'leader_risk'
                 and _same_round(origin, old) and event['at']['date'] == earlier['point']['date']]
        pairs.append((old, item, members[key], risks))

    prices = None
    catchups = []
    if pairs and any(risks or old['observation']['sealed_count'] and now['observation']['sealed_count']
                     for old, now, _, risks in pairs):
        try:
            previous = sources.read_frame_close(conn, row, earlier['point'], earlier['source'])
            today = selected_close() if selected_close else sources.read_frame_close(conn, frame, point, body['source'])
            calendar = today['reference']['calendar']
            index = calendar.index(point['date'])
            if index == 0 or calendar[index - 1] != previous['date']:
                raise ValueError('日历不连续')
            prices = previous, today
            catchups = _catchups(pairs, previous, today, notes)
        except (*INVALID, OperationalError):
            notes.add('原发布收盘价或涨停池无法核验，未判定相对低位。')
    elif any(old['observation']['independent'] and now['observation']['independent'] for old, now, _, _ in pairs):
        notes.add('未同时核到两日独立响应股封板，无法对照首板和高标。')

    lag = [_lag(pair, earlier, body, prices) for pair in pairs if pair[-1]]
    examples, seen = [], set()
    catchups.sort(key=lambda item: item['kind'] != 'catch_up')
    for example in [*catchups, *lag, *rotation, *timing]:
        if example is None:
            continue
        symbol = example.get('stock', {}).get('instrument_id')
        if symbol and symbol in seen:
            continue
        if symbol:
            seen.add(symbol)
        examples.append(example)
        if len(examples) >= MAX_PAIRS:
            break
    reason = ''.join(sorted(notes)) or None
    if not examples and not reason:
        reason = '两日榜单范围内未见符合条件的配对或方向切换。'
    state = ('partial' if notes else 'available') if examples else ('unknown' if notes else 'empty')
    return _result(state, reason, items=examples, previous=earlier['point']['date'] if prior else None)


def build(conn, frame, body, tracking, selected_close=None) -> dict:
    try:
        return _project(conn, frame, body, tracking, selected_close)
    except INVALID:
        return _result('unknown', 'V2 原档身份、可知时点或来源证据无法核验。')
