"""Two reading positions over frozen V2 observations. Never persist or advance a round."""
from functools import lru_cache
from math import isfinite
from zlib import error as ZlibError

from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as v2
from app.services import intraday_service as intraday

ROLE_LIMIT = 5
ROLES = ('leader', 'early', 'late', 'capacity')
BAD_PROOF = (KeyError, TypeError, ValueError, OSError, EOFError, IndexError, AttributeError, ArithmeticError, ZlibError)


def _close(frame, body):
    point = body['point']
    source = body['source']
    binding = source['close']
    known = sources.local_time(point['available_at'])
    return (frame['ordinal'] == sources.SLOTS.index('close')
            and binding['slot'] == point['slot'] == frame['slot'] == 'close'
            and frame['trade_date'] == point['date'] == binding['date'] == known.date().isoformat()
            and frame['source_id'] == point['snapshot_id'] == binding['snapshot_id']
            and sources.local_time(point['observed_at']) == sources.closing(point['date']) <= known
            and source['sql_sha256'] == frame['source_sha256']
            and binding['content_sha256'] == source['sha256'])


def _matches(item, compact):
    return (archive._basis_compatible(compact, item['topic'])
            and all(compact['observation'][k] == item['observation'][k]
                    for k in ('at', 'strong', 'independent', 'breadth_excess', 'median_excess')))


def _previous_lead(conn, body, point, lookup):
    # Use exactly the tracking ranking, without loading representatives, related
    # sources or the intraday slot comparison just to recover the first place.
    frame, signals = v2._previous_close(conn, body, point)
    if frame is None:
        return None, None, {}
    saved, origin = archive._frame_point(frame)
    if not _close(frame, saved):
        return None, None, {}
    current = v2._rows(conn, frame)
    if len(current) != saved['coverage'].get('tracked', len(current)):
        return None, None, {}
    history = v2._history(conn, frame, saved, origin, current, {})
    prior, earlier = v2._previous_close(conn, saved, origin)
    ranked = v2._tracking_rows(conn, current, history, prior, earlier, origin, lookup)
    return origin, ranked[0]['item'] if ranked else None, signals


def _metric(item):
    signal = item['observation']
    state = item['round']
    if (not _within(state['confirmed_at'], signal['at'])
            or not all(isfinite(signal[k]) for k in ('median_excess', 'breadth_excess'))
            or len(set(signal['independent'])) != len(signal['independent'])):
        raise ValueError('收盘响应或首确时间待核')
    return {**v2._identity(item), 'confirmed_at': state['confirmed_at'],
            'phase': state['phase'], 'second_wave': state['second_wave'],
            'independent_count': len(signal['independent']), 'coverage': signal['coverage'],
            'median_excess': signal['median_excess'], 'breadth_excess': signal['breadth_excess']}


def _review(conn, old, item, signals, point, lookup):
    """The previous close's first place can still qualify outside today's top three."""
    previous = _metric(old)
    result = {**previous, 'current_count': None, 'current_median_excess': None, 'repeated_count': None}

    def verdict(outcome, reason):
        return {**result, 'outcome': outcome, 'reason': reason}

    if not item:
        return verdict('unknown', '今日缺少该方向的收盘原档')
    state, obs = item['round'], item['observation']
    if state['round_id'] != previous['round_id']:
        return verdict('changed', '二波另起新轮' if state['second_wave'] else '轮次已切换')
    if not archive._basis_compatible(old, item['topic']):
        return verdict('unknown', '冻结归属已变化，无法按原轮比较')
    if state['confirmed_at'] != previous['confirmed_at']:
        return verdict('unknown', '首确原档不一致')
    if obs and obs['at'] == point:
        result.update(current_count=len(obs['independent']), current_median_excess=obs['median_excess'],
                      repeated_count=len(set(obs['independent']).intersection(old['observation']['independent'])))
    if state['status'] == 'expired':
        return verdict('expired', '跟踪到期，未据此判退潮')
    if state['status'] == 'exited' and state['phase'] == 'retreat':
        return verdict('retreat', '连续两次收盘走弱且有核心负反馈，原轮退潮')
    if state['status'] != 'open' or result['current_count'] is None:
        return verdict('unknown', '缺少同轮可比收盘证据')
    if state['review']:
        return verdict('divergence', '原轮分歧待核')
    if not v2._strong(obs):
        return verdict('insufficient', '独立响应不足两只' if len(obs['independent']) < 2 else '强势广度或中位超额未达标')
    compact = signals.get(item['topic']['key'])
    if not _matches(old, compact):
        return verdict('unknown', '前日收盘摘要与方向原档无法对账')
    if v2._continues(conn, lookup, item['topic']['key'], item, compact['observation'], point):
        return verdict('retained', '同轮延续，保留主观察')
    if not v2._repeats(obs, compact['observation']):
        return verdict('insufficient', '两日无共同响应，今日独立响应不足三只')
    return verdict('unknown', '同轮延续原档未通过核验')


def _within(at, end):
    return bool(at and at.get('slot') in sources.SLOTS and v2._known(at, end)
                and (at['date'], sources.SLOTS.index(at['slot'])) <=
                (end['date'], sources.SLOTS.index(end['slot'])))


def _events(conn, item, point, lookup):
    # Core changes are events, not differences inferred from two stock lists.
    state, topic = item['round'], item['topic']
    days = {point['date']}
    changed = state.get('last_core_change_day')
    if changed and state['started_at']['date'] <= changed < point['date']:
        days.add(changed)
    events = {}
    for day in sorted(days):
        last = sources.SLOTS.index(point['slot']) if day == point['date'] else len(sources.SLOTS) - 1
        rows = conn.execute('''SELECT * FROM intraday_mainline_direction
            WHERE version=? AND topic_key=? AND trade_date=? AND round_id=? AND event_count>0 AND ordinal<=?
            ORDER BY ordinal''', (archive.VERSION, topic['key'], day, state['round_id'], last))
        for row in rows:
            original = archive._unpack_direction(row)
            if not archive._basis_compatible(original, topic):
                continue
            for event in original['events']:
                kind, at = event['type'], event['at']
                if kind not in ('core_change', 'same_wave_repair') or not _within(at, point):
                    continue
                bound = lookup(day, at['slot'], at['snapshot_id'])
                if bound and bound[0]['ordinal'] == row['ordinal'] and bound[1] == at:
                    events[kind] = event
    return events


def _roles(conn, item, eligible, change, point, lookup):
    state, topic = item['round'], item['topic']
    members = archive._participants(conn, item['participants_sha256'])
    choices = []
    for code in eligible & members.keys():
        stock = members[code]
        role, last = stock['role'], stock['last_at']
        if (role not in ROLES or stock['instrument_id'] != code or not stock['independent']
                or stock.get('under_review') or not _within(last, point) or not isfinite(stock['change_pct'])):
            continue
        proof = next((p for p in stock['proofs'] if p['role'] == role), None)
        if not proof or not _within(proof['at'], last) or not _within(state['started_at'], proof['at']):
            continue
        core = code in state.get('core', ())
        replaced = change['at'] if core and change and code == change['instrument_id'] else None
        choices.append({'instrument_id': code, 'name': stock['name'][:100], 'role': role, 'core': core,
                        'role_at': proof['at'], 'last_at': last, 'change_pct': stock['change_pct'],
                        'replacement_at': replaced})
    choices.sort(key=lambda s: (not s['replacement_at'], not s['core'], ROLES.index(s['role']), s['instrument_id']))

    @lru_cache(maxsize=ROLE_LIMIT * 2)
    def evidence(day, slot, identity):
        bound = lookup(day, slot, identity)
        if not bound:
            return None, {}
        original = v2._bound_direction(conn, lookup, topic['key'], bound[1], point)
        if (not archive._basis_compatible(original, topic) or original['round']['round_id'] != state['round_id']
                or not original['observation'] or original['observation']['at'] != bound[1]):
            return None, {}
        return original['observation'], archive._participants(conn, original['participants_sha256'])

    def original(at, code):
        signal, stocks = evidence(at['date'], at['slot'], at['snapshot_id'])
        if signal and signal['at'] == at and code in signal['independent']:
            return stocks.get(code)
        return None

    roles = []
    for stock in choices[:ROLE_LIMIT]:
        # A carried participant can predate a membership change. Anchor the
        # role to independent response in its own frame and original round.
        code = stock['instrument_id']
        first = original(stock['role_at'], code)
        last = original(stock['last_at'], code)
        if (not first or not last or last['last_at'] != stock['last_at'] or last['change_pct'] != stock['change_pct']
                or not any(p['at'] == stock['role_at'] and p['role'] == stock['role'] for p in first['proofs'])):
            continue
        stock['early_at'] = next((p['at'] for p in first['proofs'] if p['role'] == 'early'
                                  and p['at'] == state['started_at'] and _within(p['at'], stock['role_at'])), None)
        roles.append(stock)
    return roles


def _position(conn, item, point, rank, selection, eligible, continuation, lookup):
    state = item['round']
    risk = state.get('last_core_risk')
    phase_at = state.get('accelerated_at') or state.get('diffused_at') or state['confirmed_at']
    if not _within(state['started_at'], state['confirmed_at']) or not _within(phase_at, point):
        raise ValueError('阶段时点待核')
    row = {**_metric(item), 'selection': selection, 'rank': rank, 'net_count': len(eligible),
           'continuation': continuation, 'started_at': state['started_at'],
           'previous_round_id': state['previous_round_id'], 'next_check': state['next_check'],
           'phase_at': phase_at, 'core_risk_at': None,
           'repair_at': None, 'core_change_at': None, 'roles': [], 'role_gap': None}
    try:
        if _within(risk, point):
            at_risk = v2._bound_direction(conn, lookup, item['topic']['key'], risk, point)
            if (archive._basis_compatible(at_risk, item['topic'])
                    and at_risk['round']['round_id'] == state['round_id']
                    and at_risk['round'].get('last_core_risk') == risk):
                row['core_risk_at'] = risk
        events = _events(conn, item, point, lookup)
        repair = events.get('same_wave_repair')
        if repair and repair['at']['date'] == point['date']:
            row['repair_at'] = repair['at']
        change = events.get('core_change')
        if change:
            row['core_change_at'] = change['at']
        row['roles'] = _roles(conn, item, eligible, change, point, lookup)
        if not row['roles']:
            label = '收盘' if point['slot'] == 'close' else '当档'
            row['role_gap'] = label + '响应股缺少可核的角色原档'
    except BAD_PROOF:
        row['role_gap'] = '角色或变更原档未通过核验'
    return row


def _project(conn, frame, body, ranking):
    result = _blank()
    point = body['point']

    @lru_cache(maxsize=archive.MAX_HISTORY)
    def lookup(day, slot, identity):
        if (day, slot, identity) == (point['date'], point['slot'], point['snapshot_id']):
            return frame, point
        return v2._bound_frame(conn, day, slot, identity)

    ranked = ranking[:v2.LIMIT]
    claimed = set()
    closing = point['slot'] == 'close'
    retained = gap = origin = old = None
    # The intraday order is the selected slot's ranking. Never read the final
    # ranking or promote the previous day's leader ahead of today's close.
    if closing:
        try:
            origin, old, signals = _previous_lead(conn, body, point, lookup)
        except BAD_PROOF:
            origin, old, signals = None, None, {}
        result['previous_at'] = origin
        gap = None if origin else '严格前一交易日收盘原档或发布回执待核'
        if old:
            try:
                current = v2._bound_direction(conn, lookup, old['topic']['key'], point, point)
                previous = _review(conn, old, current, signals, point, lookup)
            except BAD_PROOF:
                previous = _review(conn, old, None, signals, point, lookup)
            result['previous'] = previous
            if previous['outcome'] == 'retained':
                retained = current
            elif previous['outcome'] == 'unknown':
                gap = previous['reason']

        if retained:
            key = retained['topic']['key']
            if not _matches(retained, body['close_signals'].get(key)):
                raise ValueError('前日首位与当档摘要不符')
            rank = next((n for n, row in enumerate(ranked, 1) if row['topic']['key'] == key), None)
            claimed = set(retained['observation']['independent'])
            result['primary'] = _position(conn, retained, point, rank, 'retained', claimed,
                                          {'at': origin, 'independent_count': previous['independent_count']}, lookup)

    for rank, row in enumerate(ranked, 1):
        key = row['topic']['key']
        if retained and key == retained['topic']['key']:
            continue
        response = set(row['observation']['independent'])
        eligible = response - claimed
        if len(eligible) < 2 or result['challenger']:
            reason = '扣除主观察重叠后不足两只' if len(eligible) < 2 else '已有更靠前的合格挑战者'
            result['excluded'].append({'topic': row['topic'], 'round_id': row['round_id'], 'rank': rank,
                                       'net_count': len(eligible), 'independent_count': len(response), 'reason': reason})
            continue
        item = v2._bound_direction(conn, lookup, key, point, point)
        if (not archive._basis_compatible(item, row['topic']) or item['round']['round_id'] != row['round_id']
                or item['observation'] != row['observation'] or item['observation']['at'] != point
                or (closing and not _matches(item, body['close_signals'].get(key)))):
            raise ValueError('跟踪方向与原档身份不符')
        main = result['primary'] is None
        continuation = row['tracking']['continuation']
        if closing and continuation and continuation['at'] != origin:
            continuation = None
        result['primary' if main else 'challenger'] = _position(
            conn, item, point, rank, 'first' if main else 'challenge', eligible, continuation, lookup)
        if main:
            claimed = response

    primary, challenger = result['primary'], result['challenger']
    if challenger:
        # Reserve space for two challenger roles, returning unused places to either side.
        primary['roles'] = primary['roles'][:ROLE_LIMIT - min(2, len(challenger['roles']))]
        challenger['roles'] = challenger['roles'][:ROLE_LIMIT - len(primary['roles'])]
    if gap:
        result.update(state='partial' if primary or old else 'unknown', reason=gap)
    elif not primary:
        reason = '前日首位未延续，今日跟踪榜为空' if old else '两日跟踪榜均为空'
        result.update(state='empty', reason=reason if closing else '本档跟踪榜为空，暂无符合条件的主观察')
    return result


def _blank(state='available', reason=None):
    return {'state': state, 'reason': reason, 'previous_at': None, 'previous': None,
            'primary': None, 'challenger': None, 'excluded': []}


def build_slot(conn, frame, body) -> dict:
    """A point-in-time view of the bounded intraday tracking projection."""
    try:
        point = body['point']
        if not v2._covered(body):
            return _blank('unknown', body.get('reason') or '本档量价覆盖待核')
        known = sources.local_time(point['available_at'])
        observed = sources.local_time(point['observed_at'])
        if (frame['version'] != archive.VERSION or point['slot'] not in sources.SLOTS[:-1]
                or frame['ordinal'] != sources.SLOTS.index(point['slot'])
                or body['source']['sha256'] != frame['source_sha256']
                or not sources.opening(point['date']) <= observed <= known < sources.closing(point['date'])):
            return _blank('unknown', '本档来源或时点不符')
        if max(known, sources.local_stamp(frame['recorded_at_ms'])) > intraday.now_china():
            return _blank('pending', '尚未到达本档留存的可知时间')
        expected = body['coverage'].get('tracked')
        if expected is not None:
            total = conn.execute('SELECT COUNT(*) FROM intraday_mainline_direction WHERE ' + v2.DIRECTION_SCOPE,
                                 (archive.VERSION, point['date'], frame['ordinal'])).fetchone()[0]
            if total != expected:
                return _blank('unknown', '本档方向数量与原档不符')
        return _project(conn, frame, body, body['items'])
    except BAD_PROOF:
        return _blank('unknown', '本档方向或原档身份未通过核验')


def build(conn, frame, body, tracking) -> dict:
    """Project only the selected published close in the caller's read transaction."""
    try:
        point = body['point']
        if frame['version'] != archive.VERSION or point['slot'] != 'close' or frame['slot'] != 'close':
            return _blank('pending', '等待所选交易日正式收盘档')
        if not v2._covered(body):
            return _blank('unknown', body.get('reason') or '收盘量价覆盖待核')
        if not _close(frame, body):
            return _blank('unknown', '正式收盘来源或时点不符')
        return _project(conn, frame, body, tracking['items'])
    except BAD_PROOF:
        return _blank('unknown', '收盘方向或原档身份未通过核验')
