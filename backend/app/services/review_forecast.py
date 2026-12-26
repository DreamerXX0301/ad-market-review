"""Opt-in assistant forecasts. A receipt binds an answer to targets, never to a future label."""
import json
import re
import sqlite3

from app.core import digest, now_ms
from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import review_ledger as ledger

VERSION = 'review-forecast-v1'
INVALID = (ValueError, TypeError, KeyError, IndexError, AttributeError, ArithmeticError, OSError, sqlite3.Error)
PROMPT = (
    '用户已选择次日主线预测。只在本轮本地完整复盘的梯队有 forecast_card 时作答。'
    '目标是卡内今天原榜各排名的下一交易日收盘同轮延续概率，和个股涨跌、保留主观察、明日排名分开。'
    '同轮仍开放且无分歧，独立响应至少两只，强势广度超市场至少4.5个百分点，中位涨幅超市场至少0.15个百分点，'
    '同时有重复响应股或独立响应至少三只。结合 history 中相同模型已核误报和漏判的次数，说明风险与反证。'
    'history.partial 为真时注明仅覆盖部分记录。scored 为零时明确当前无已核样本，不能声称已经学会。证据不足可填待核。'
    '最后单独一行严格照抄 template，仅将每个问号换成0至100的整数百分数（不带百分号）或待核，'
    '不加 Markdown。50 按弃权。缺卡时只说明无法记录，不补造概率。'
)


def _local_day(stamp):
    return sources.local_stamp(stamp).date().isoformat()


def _window(conn, frame):
    rows = ledger.history(conn, frame, limit=60)
    if not rows or rows[-1]['date'] != frame['trade_date']:
        return [], False
    for i in range(len(rows) - 1, 0, -1):
        if rows[i].get('previous_date') != rows[i - 1]['date']:
            return rows[i:], True
    return rows, False


def _eligible(day, stamp):
    return (day.get('state') == 'available' and day['replay'] is False and 1 <= len(day['items']) <= 3
            and day['date'] == _local_day(stamp) and day['generated_at_ms'] <= stamp
            and sources.closing(day['date']) <= sources.local_time(day['available_at'])
            <= sources.local_stamp(day['recorded_at_ms']) <= sources.local_stamp(day['generated_at_ms']))


def _template(day):
    return '次日同轮 ' + day['date'] + ' ' + ' '.join(f"{v['rank']}=?" for v in day['items'])


def _targets(day):
    return [{'rank': r['rank'], 'name': r['name'], 'phase': r['phase'], 'independent': r['original_count'],
             'breadth_pp': round(r['breadth_excess'] * 100, 2), 'median_pp': round(r['median_excess'], 2)}
            for r in day['items']]


def _parse(text, day):
    lines = text.strip().splitlines()
    if not lines or sum(line.strip().startswith('次日同轮 ') for line in lines) != 1:
        return None
    pattern = re.escape(_template(day)).replace(r'\?', r'(100|[1-9]?[0-9]|待核)')
    matched = re.fullmatch(pattern, lines[-1].strip())
    if matched:
        return [None if value == '待核' else int(value) for value in matched.groups()]


def _score(rows, who):
    assessed = [(c, base) for c, base in rows if c['outcome'] in ('met', 'not_met')
                and c['probability'] not in (None, 50)]
    skipped = [c for c, _ in rows if c['probability'] in (None, 50)]
    n = len(assessed)
    met = sum(c['outcome'] == 'met' for c, _ in assessed)
    found = sum(c['probability'] > 50 and c['outcome'] == 'met' for c, _ in assessed)
    false = sum(c['probability'] > 50 and c['outcome'] != 'met' for c, _ in assessed)
    missed = met - found

    def loss(use_base):
        return round(sum(((b if use_base else c['probability']/100) - (c['outcome'] == 'met')) ** 2
                         for c, b in assessed) / n, 6) if n else None

    return {'provider': who[0], 'model': who[1], 'scored': n, 'met': met, 'found': found,
            'missed': missed, 'false_positive': false, 'correct': n - missed - false,
            'brier': loss(False), 'base_brier': loss(True),
            'abstained': len(skipped),
            'abstained_known': sum(c['outcome'] in ('met', 'not_met') for c in skipped),
            'abstained_met': sum(c['outcome'] == 'met' for c in skipped),
            **{k: sum(c['outcome'] == k and c['probability'] not in (None, 50) for c, _ in rows)
               for k in ('pending', 'unknown')}, 'cases': [c for c, _ in rows[:6]]}


def _cases(day, row, stamp):
    receipt = archive._unpack(row, 4096)
    issued = row['created_at_ms']
    if (receipt['version'] != VERSION or not _eligible(day, issued) or issued > stamp
            or receipt['issued_at_ms'] != issued or receipt['message_id'] != row['message_id']
            or receipt['provider'] != row['provider_id'] or receipt['model'] != row['model']
            or receipt['ledger'] != day['sha256'] or len(receipt['probabilities']) != len(day['items'])
            or not 0 < receipt['base'] < 1):
        raise ValueError('预测身份不符')
    for item, p in zip(day['items'], receipt['probabilities'], strict=True):
        if p is not None and not (type(p) is int and 0 <= p <= 100):
            raise ValueError('预测概率无效')
        outcome, reason = item['outcome'], item['reason']
        if outcome in ('met', 'not_met'):
            checked = item.get('checked_at_ms')
            if (item.get('next_replay') is not False or not checked or not issued < checked <= stamp
                    or _local_day(checked) != item['next_date'] or not item['next_date'] > day['date']):
                outcome, reason = 'unknown', '核验为事后回放或时间不符，未计分'
        case = {'date': day['date'], 'name': item['name'], 'rank': item['rank'], 'probability': p,
                'outcome': outcome, 'reason': reason, 'original_count': item['original_count']}
        for field in ('next_date', 'risk', 'retained'):
            case[field] = item.get(field) if outcome in ('met', 'not_met') else None
        yield case, receipt['base']


def _summary(conn, days, stamp, model=None):
    by_day = {d['date']: d for d in days}
    query = '''SELECT f.*, m.created_at_ms FROM review_ai_forecast f
        JOIN ai_message m ON m.message_id=f.message_id
        JOIN ai_session s ON s.session_id=m.session_id
        WHERE f.trade_date BETWEEN ? AND ? AND m.state='completed' AND m.role='assistant'
        AND s.as_of=f.trade_date AND s.provider_id=f.provider_id AND s.model=f.model
        AND (s.keep=1 OR s.expires_at_ms>?)'''
    args = [days[0]['date'], days[-1]['date'], stamp]
    if model:
        query += ' AND f.provider_id=? AND f.model=?'
        args.extend(model)
    groups, damaged = {}, False
    for index, row in enumerate(conn.execute(query + ' ORDER BY f.trade_date DESC, f.provider_id, f.model LIMIT 201', args)):
        if index == 200:
            damaged = True
            break
        try:
            values = list(_cases(by_day[row['trade_date']], row, stamp))
        except INVALID:
            damaged = True
            continue
        groups.setdefault((row['provider_id'], row['model']), []).extend(values)
    return [_score(rows, key) for key, rows in groups.items()], damaged


def build(conn, frame, body, tracking):
    days, gap = _window(conn, frame)
    base = {'as_of': frame['trade_date'], 'start': days[0]['date'] if days else None, 'days': len(days), 'models': []}
    if not days:
        return {**base, 'state': 'pending', 'reason': '等待收盘判断留档。'}
    models, damaged = _summary(conn, days, now_ms())
    if damaged or gap:
        reason = '收盘记录不连续，仅计最近连续区间。' if gap else ''
        if damaged:
            reason += '部分预测超出最近 200 条的范围或无法核对，已排除。'
        return {**base, 'state': 'partial' if models else 'unknown', 'models': models, 'reason': reason}
    if not models:
        return {**base, 'state': 'empty', 'reason': '当前留存范围没有可核对的 AI 预测。'}
    return {**base, 'state': 'available', 'models': models, 'reason': None}


def preflight(conn, date, model, stamp):
    """Bounded lookup before enqueue. The worker still verifies the exact published frame."""
    if _local_day(stamp) != date:
        return '所选日期仅供回看。次日预测只开放给当天已留档的正式收盘。'
    try:
        row = conn.execute('''SELECT * FROM review_ledger_day
            WHERE version=? AND archive_version=? AND trade_date=?''', (*ledger._scope(), date)).fetchone()
        if not row or not _eligible(ledger._day(row), stamp):
            return '当天尚无可预测的非回放收盘榜。'
        if conn.execute('SELECT 1 FROM review_ai_forecast WHERE trade_date=? AND provider_id=? AND model=?',
                        (date, *model)).fetchone():
            return '该模型今天已有预测记录。'
    except INVALID:
        return '无法核验当天的收盘榜。'
    return None


def card(conn, date, snapshot_id, model, stamp, *, frame_sha256):
    """Model sees a fixed slate and anonymous statistics only. No messages cross conversations."""
    if _local_day(stamp) != date:
        return None
    frame = archive._read_frame(conn, date, 'close', snapshot_id)
    if frame is None or frame['content_sha256'] != frame_sha256:
        return None
    days, gap = _window(conn, frame)
    if not days or not _eligible(days[-1], stamp):
        return None
    day = days[-1]
    if conn.execute('SELECT 1 FROM review_ai_forecast WHERE trade_date=? AND provider_id=? AND model=?',
                    (date, *model)).fetchone():
        return None
    scores, damaged = _summary(conn, days, stamp, model)
    stats = {key: scores[0][key] if scores else 0 for key in ('scored', 'met', 'missed', 'false_positive')}
    stats['partial'] = damaged or gap
    return {'template': _template(day), 'targets': _targets(day), 'history': stats,
            'binding': digest([VERSION, *model, day['sha256']])[:24]}


def remember(conn, task, message_id, text, stamp, runtime, response_model=None):
    """In the worker's message commit. Never parse ordinary chat or infer a prediction from prose."""
    try:
        request = json.loads(task['request_json'])
        scope = request.get('semantic_scope') or {}
        anchor = request.get('page_anchor') or {}
        day = anchor.get('as_of')
        if (request.get('review_forecast') is not True or not request.get('initial_market_overview_read')
                or request.get('scope_denied') or scope.get('resources_allowed') is not True
                or scope.get('semantic_purpose') != 'market_review' or anchor.get('market_scope') != 'full_review'
                or task['cancel_requested'] or not task['sent_at_ms'] or not task['sent_at_ms'] <= stamp
                or _local_day(task['sent_at_ms']) != day or _local_day(stamp) != day):
            return 'not_eligible'
        tools = [r for r in runtime['tool_results'] if r.get('tool_name') == 'read_market_overview'
                 and r.get('ok') and r['date'] == day]
        if len(tools) != 1:
            return 'missing_overview'
        raw = tools[0]
        cards = [e['data']['forecast_card'] for e in raw['evidence']
                 if e['kind'] == 'ladder' and e['data'].get('forecast_card')]
        if len(cards) != 1:
            return 'no_card'
        issued = cards[0]
        provider, model = task['provider_id'], task['model']
        row = conn.execute('''SELECT * FROM review_ledger_day
            WHERE version=? AND archive_version=? AND trade_date=?''', (*ledger._scope(), day)).fetchone()
        original = ledger._day(row)
        binding = raw['source_bindings']['overview']
        if (not _eligible(original, stamp)
                or original['snapshot_id'] != binding['market_snapshot_id']
                or binding['module_sources']['ladder']['forecast_sha256'] != digest(issued)
                or issued['binding'] != digest([VERSION, provider, model, row['content_sha256']])[:24]
                or issued['targets'] != _targets(original) or issued['template'] != _template(original)):
            return 'binding_changed'
        pred = _parse(text, original)
        if pred is None:
            return 'invalid_format'
        hist = issued['history']
        if (not all(type(hist[k]) is int and hist[k] >= 0 for k in ('met', 'scored', 'missed', 'false_positive'))
                or not hist['missed'] <= hist['met'] <= hist['scored'] <= 180
                or hist['false_positive'] > hist['scored'] - hist['met']):
            return 'unverified'
        base = (hist['met'] + 1) / (hist['scored'] + 2)
        receipt = {'version': VERSION, 'ledger': row['content_sha256'], 'issued_at_ms': stamp,
                   'message_id': message_id, 'provider': provider, 'model': model,
                   'response_model': response_model, 'probabilities': pred, 'base': base}
        inserted = conn.execute('''INSERT INTO review_ai_forecast VALUES (?,?,?,?,?,?)
            ON CONFLICT(trade_date,provider_id,model) DO NOTHING''',
                     (day, provider, model, message_id, *archive._pack(receipt, 4096)))
        return 'registered' if inserted.rowcount == 1 else 'duplicate'
    except INVALID:
        # An unverified forecast must not break the original conversation or its accounting.
        return 'unverified'
