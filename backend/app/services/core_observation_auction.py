"""Dated close facts → frozen auction references → retained terminal comparison.

HTTP uses SQLite only. This module never opens MarketData or requests a quote.
Numerical opening expectations come only from retained comparable terminal
auctions; price-structure thresholds remain explicitly separate references.
"""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
from datetime import datetime, time
import json
import math
import re
from statistics import median

from fastapi import HTTPException

from app.core import connect, digest, dumps, new_id, now_ms
from app.services import core_observation_manual as manual, core_observation_manual_auction as manual_auction
from app.services import core_observation as domain
from app.services.increment_access import require_business_unlocked

VERSION = 'core-observation-auction-v1'
CONFIG_KEY = VERSION
MAX_PLANS = 30
MAX_CAPTURE = 5
MAX_HISTORY = 30
MIN_SAMPLES = 5
SHA = re.compile(r'[a-f0-9]{64}\Z')
SYMBOL = re.compile(r'[0-9]{6}\.(?:SH|SZ|BJ)\Z')
LABELS = {'repair': '日线修复', 'divergence': '分歧观察', 'acceleration': '连板加速观察',
          'negative_feedback': '转弱', 'ebb': '退潮风险', 'archived': '原假设退出',
          'focus': '强势结构保持', 'trial': '初步改善观察'}


def now_china():
    return datetime.now(domain.CHINA)


def _number(value, *, positive=False):
    try:
        return (value if isinstance(value, (int, float)) and not isinstance(value, bool)
                and math.isfinite(value) and (not positive or value > 0) else None)
    except OverflowError:
        return None


def _day(value):
    try:
        return isinstance(value, str) and datetime.strptime(value, '%Y-%m-%d').date().isoformat() == value
    except ValueError:
        return False


def _local(at):
    if not isinstance(at, datetime) or at.tzinfo is None:
        raise ValueError('竞价预案需要带时区的真实生成时刻')
    return at.astimezone(domain.CHINA)


def _config(c):
    row = c.execute('SELECT value_json FROM platform_setting WHERE key=?', (CONFIG_KEY,)).fetchone()
    value = json.loads(row[0]) if row else {'version': VERSION, 'enabled': False, 'revision': 0}
    if (not isinstance(value, dict) or set(value) != {'version', 'enabled', 'revision'}
            or value['version'] != VERSION or type(value['enabled']) is not bool
            or type(value['revision']) is not int or value['revision'] < 0):
        raise ValueError('核心竞价自动配置无效')
    return value


def _settings(c, day):
    from app.services import auction_automation as auction
    from app.services import core_observation_sampling as sampling
    config, global_config, minute = _config(c), auction._config(c), sampling._config(c)
    members, selection_reason = _minute_members(c, minute, day)
    return {**config, 'max_stocks': MAX_CAPTURE, 'auction_revision': global_config['revision'],
            'auction_enabled': global_config['mode'] == 'daily' and not auction._legacy_configuration(global_config),
            'instrument_ids': [p['instrument_id'] for p in members],
            'selection_reason': selection_reason,
            'scope': '自动竞价只跟随当期分钟名单最多5只；候选预案与自动采集范围分开。'}


def _minute_members(c, config, day):
    from app.services import core_observation_sampling as sampling
    try:
        return sampling._members(c, config, day)[:MAX_CAPTURE], None
    except ValueError as error:
        return [], str(error)


def read_settings():
    with connect() as c:
        c.execute('BEGIN')
        return _settings(c, domain.today())


def save_settings(payload):
    if (not isinstance(payload, dict) or set(payload) != {'enabled', 'expected_revision', 'expected_auction_revision'}
            or type(payload.get('enabled')) is not bool
            or any(type(payload.get(k)) is not int or payload[k] < 0
                   for k in ('expected_revision', 'expected_auction_revision'))):
        raise HTTPException(422, '请提交核心竞价开关和两项当前配置修订号')
    from app.services import auction_automation as auction
    with connect() as c:
        c.execute('BEGIN IMMEDIATE'); require_business_unlocked(c)
        config, shared = _config(c), auction._config(c)
        if config['revision'] != payload['expected_revision'] or shared['revision'] != payload['expected_auction_revision']:
            raise HTTPException(409, '竞价配置已变化，请重新读取后保存')
        if payload['enabled']:
            allowed, reason = auction._eligibility(c)
            if not allowed:
                raise HTTPException(409, reason)
        if config['enabled'] != payload['enabled']:
            value = {**config, 'enabled': payload['enabled'], 'revision': config['revision'] + 1}
            c.execute('''INSERT INTO platform_setting VALUES(?,?,?) ON CONFLICT(key) DO UPDATE
                SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms''',
                (CONFIG_KEY, dumps(value), now_ms()))
            # A config change withdraws admission for jobs that have not begun.
            # A later enable never revives their permanent daily slot.
            pending = c.execute('''SELECT r.job_id FROM core_observation_auction_run r JOIN job j USING(job_id)
                WHERE j.status='queued' ''').fetchall()
            for row in pending:
                c.execute("UPDATE job SET status='paused',phase='core_auction_authorization_changed',lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id=?", (row['job_id'],))
            c.execute("""UPDATE core_observation_auction_run SET state='paused',retry_after_at_ms=NULL,
                reason='核心竞价授权已改变，原未完成任务不自动继续',updated_at_ms=?
                WHERE state IN ('queued','waiting_retry')""", (now_ms(),))
    return read_settings()


def capture_authorization(c, day):
    """Freeze at new-job creation only; old tasks never acquire this scope."""
    config = _config(c)
    if not config['enabled']:
        return None
    from app.services import core_observation_sampling as sampling
    minute = sampling._config(c)
    members, _ = _minute_members(c, minute, day)
    return {'version': VERSION, 'revision': config['revision'],
            'sampling_revision': minute['revision'],
            'instrument_ids': [p['instrument_id'] for p in members]}


def capture_members(c, proof, day, previous, known_at):
    """Use only the new job's already frozen five, with pre-existing plans."""
    if not isinstance(proof, dict) or proof.get('version') != VERSION:
        return []
    config = _config(c)
    codes = proof.get('instrument_ids')
    if (not config['enabled'] or proof.get('revision') != config['revision']
            or not isinstance(codes, list) or len(codes) > MAX_CAPTURE
            or len(set(map(str, codes))) != len(codes)
            or any(not isinstance(s, str) or not SYMBOL.fullmatch(s) for s in codes)):
        return []
    result = []
    for symbol in codes:
        row = c.execute('''SELECT * FROM core_observation_auction_plan WHERE target_date=?
            AND basis_date=? AND instrument_id=? AND frozen_at_ms<=?
            ORDER BY frozen_at_ms DESC,plan_id DESC LIMIT 1''', (day, previous, symbol, known_at)).fetchone()
        if row:
            plan = _plan_payload(row)
            result.append({'instrument_id': symbol, 'name': row['name'], 'plan_id': row['plan_id'],
                           'plan_sha256': row['content_sha256'], 'previous_board_count': plan['close_summary']['board_count']})
    return result


def _clock(value):
    if not isinstance(value, str):
        return None
    text = value.strip()
    if re.fullmatch(r'\d{6}', text):
        text = ':'.join((text[:2], text[2:4], text[4:]))
    try:
        parsed = time.fromisoformat(text)
        return text if parsed.tzinfo is None and time(9, 25) <= parsed <= time(15) else None
    except ValueError:
        return None


def _clock_bounds(value):
    parsed = time.fromisoformat(value)
    start = ((parsed.hour*60+parsed.minute)*60+parsed.second)*1000000+parsed.microsecond
    if re.fullmatch(r'\d{2}:\d{2}', value): resolution = 60*1000000
    elif '.' in value: resolution = 10**max(0, 6-len(value.split('.', 1)[1]))
    else: resolution = 1000000
    return start, start+resolution, resolution


def _compatible_clock(values):
    """A minute timestamp can agree with an explicit second within that minute.

    Return the most precise *reported* value; never invent the missing seconds.
    Distinct non-overlapping observations remain a source conflict.
    """
    intervals = []
    for value in values:
        intervals.append((*_clock_bounds(value), value))
    if not intervals or max(v[0] for v in intervals) >= min(v[1] for v in intervals):
        return None
    return min(intervals, key=lambda v: (v[2], v[3]))[3]


def source_board_process(proof, symbol, day, quote, close):
    """Reuse matched same-day raw pool evidence; do not infer a bar's path."""
    from app.services.stock_board_presentation import _event_matches
    from app.services.chart_limits import _pattern_dates_match, _quarantined
    base = {'date': day, 'state': 'unknown', 'open_count': None, 'first_limit_time': None,
            'last_limit_time': None, 'label': None, 'sources': [],
            'reason': '同日收盘匹配的开板次数和封板时刻未完整留存'}
    if (proof is None or not isinstance(close, dict) or close.get('date') != day
            or close.get('board_type') != 'sealed' or not isinstance(quote, dict)
            or quote.get('date') != day or close.get('price') != quote.get('close')):
        return base
    events = []
    for record, by_code, source, path, *_ in proof._records(day, 'up'):
        if (not isinstance(record, dict) or record.get('date', record.get('trade_date')) != day
                or not _pattern_dates_match(record, day) or _quarantined(record, symbol)
                or record.get('pool_kind') not in (None, 'limitup')):
            continue
        events.extend({**e, 'source': source, 'source_path': path} for e in by_code.get(symbol[:6], [])
                      if _event_matches(e, symbol, day, quote))
    for output, keys in (('open_count', ('open_times', 'open_num', 'break_count')),
                         ('first_limit_time', ('first_limit_time',)),
                         ('last_limit_time', ('last_limit_time',))):
        observations = []
        for event in events:
            for key in keys:
                if key not in event or event[key] is None:
                    continue
                value = event[key]
                valid = (int(value) if type(value) is int and value >= 0 else None) if output == 'open_count' else _clock(value)
                observations.append(valid)
                base['sources'].append({'source': event.get('source'), 'path': event.get('source_path'), 'field': key,
                                        'value': valid})
        if observations and None not in observations:
            if output == 'open_count' and len(set(observations)) == 1:
                base[output] = observations[0]
            elif output != 'open_count':
                base[output] = _compatible_clock(observations)
    # Some providers expose an undifferentiated limit_up_time. Retain the
    # reported fact as evidence, but do not turn it into first/last seal time.
    for event in events:
        if event.get('limit_up_time') is not None:
            base['sources'].append({'source': event.get('source'), 'path': event.get('source_path'),
                'field': 'limit_up_time', 'value': _clock(event['limit_up_time']),
                'role': 'reported_limit_time_unspecified'})
    if (base['first_limit_time'] and base['last_limit_time']
            and _clock_bounds(base['first_limit_time'])[0] >= _clock_bounds(base['last_limit_time'])[1]):
        base['first_limit_time'] = base['last_limit_time'] = None
    base['sources'] = base['sources'][:24]
    known = sum(base[k] is not None for k in ('open_count', 'first_limit_time', 'last_limit_time'))
    base['state'] = 'observed' if known == 3 else 'partial' if known else 'unknown'
    if base['open_count'] is not None:
        base['label'] = '反复开板' if base['open_count'] >= 3 else f'开板{base["open_count"]}次'
    return base


def build_close_summary(item, market=None, calendar=()):
    basis = item.get('basis_date')
    quote, analysis = item.get('quote') or {}, item.get('basis_analysis') or item.get('analysis') or {}
    stage = analysis.get('stage') or {}
    stage = stage.get('automatic_assessment') or stage
    valid = quote.get('date') == basis and all(_number(quote.get(k), positive=True) for k in ('open', 'high', 'low', 'close', 'volume'))
    board = item.get('board_status') or {}
    board_state = board.get('state') if board.get('date') == basis else None
    process = deepcopy(item.get('board_process') or {'date': basis, 'state': 'unknown', 'open_count': None,
                'first_limit_time': None, 'last_limit_time': None, 'label': None, 'reason': '开板次数和封板时刻未留存'})
    if process.get('date') != basis:
        process = {'date': basis, 'state': 'unknown', 'open_count': None, 'first_limit_time': None, 'last_limit_time': None,
                   'label': None, 'reason': '板过程日期与收盘依据日不一致'}
    rows = {r.get('date'): r for r in item.get('history') or [] if isinstance(r, dict) and _day(r.get('date'))}
    days = list(calendar) if isinstance(calendar, (list, tuple)) else []
    previous = days[days.index(basis)-1] if basis in days and days.index(basis) > 0 else None
    quality = item.get('history_quality') or {}
    comparable = quality.get('comparable') is True and quality.get('anchor') == basis
    prior = rows.get(previous) if comparable else None
    ratio = quote['volume'] / prior['volume'] if valid and prior and _number(prior.get('volume'), positive=True) else None
    # The published engine already computed the strict five-day median. The
    # exact ratio is also carried here only when those five dates are supplied.
    prior5 = days[max(0, days.index(basis)-5):days.index(basis)] if basis in days else []
    volumes = [rows[d]['volume'] for d in prior5 if d in rows and _number(rows[d].get('volume'), positive=True)]
    median_ratio = quote['volume'] / median(volumes) if valid and comparable and len(volumes) == len(prior5) == 5 else None
    code = stage.get('code') if stage.get('basis_date') == basis else 'unknown'
    if code == 'unknown' and stage.get('source_basis_date') == basis and stage.get('state') == 'observed':
        code = stage.get('code')
    label = LABELS.get(code, '收盘结构待核验')
    change = _number(quote.get('change_pct')) if valid else None
    facts = []
    if valid:
        facts.append(f'{basis}收{quote["close"]:.2f}元' + (f'（{change:+.2f}%）' if change is not None else '') + '。')
    if board_state == 'sealed':
        facts.append('正式收盘涨停' + (f'，{board["consecutive"]}连板' if type(board.get('consecutive')) is int and board['consecutive'] > 1 else '') + '。')
    elif board_state == 'limit_down':
        facts.append('正式收盘跌停。')
    if ratio is not None:
        facts.append(f'成交量为严格前一交易日的{ratio:.2f}倍（' + ('放量' if ratio > 1 else '缩量' if ratio < 1 else '平量') + '）。')
    if median_ratio is not None:
        facts.append(f'成交量为此前5交易日中位数的{median_ratio:.2f}倍。')
    if process.get('open_count') is not None:
        facts.append(f'来源开板{process["open_count"]}次' + ('（反复开板）' if process['open_count'] >= 3 else '') + '。')
    if process.get('first_limit_time'):
        facts.append(f'首次封板{process["first_limit_time"]}。')
    if process.get('last_limit_time'):
        facts.append(f'最后封板{process["last_limit_time"]}。')
    gaps = []
    if not valid: gaps.append('完整同日正成交量日线缺失。')
    if ratio is None: gaps.append('严格前日量能或公司行动可比覆盖不足。')
    if process.get('open_count') is None: gaps.append('开板次数未知，不能认定反复开板。')
    if process.get('last_limit_time') is None: gaps.append('最后封板时刻未知，不能认定尾盘回封或板质量。')
    emotion = (market or {}).get('stage') or {}
    emotion_label = emotion.get('label') if (market or {}).get('basis_date', (market or {}).get('date')) == basis else None
    conditions = [f['condition'] for f in analysis.get('falsification') or [] if isinstance(f, dict) and isinstance(f.get('condition'), str)][:3]
    height = board.get('consecutive') if board_state == 'sealed' else None
    if type(height) is int and height >= 2:
        acceleration = '已有连板高度，次日先看终态竞价是否相对昨收偏强，并核验开盘后的保持；不能先写成明天必加速。'
    elif height == 1:
        acceleration = '当前为已核首板，次日先看延续或分歧反馈；终态竞价偏强后仍需核验开盘保持，不预设连板加速。'
    else:
        acceleration = '次日先核对修复参照与风险位；未确认新结构前，不预设加速。'
    return {'basis_date': basis, 'state': 'observed' if valid else 'unknown', 'stage': code, 'label': label,
            'summary': f'{basis} {label}。' + ''.join(facts[:3]), 'facts': facts, 'gaps': gaps,
            'volume_ratio_previous': ratio, 'volume_ratio_median5': median_ratio, 'board_process': process,
            'board_state': board_state, 'board_count': board.get('consecutive') if board_state == 'sealed' else None,
            'market_emotion': {'label': emotion_label, 'basis_date': basis, 'scope': '沿用同日已发布市场背景，个股日线不反推全市场情绪'},
            'next_session_bias': acceleration, 'watch_next': conditions}


def _percentile(values, fraction):
    index = (len(values) - 1) * fraction
    lower = int(index); upper = min(lower + 1, len(values) - 1)
    return values[lower] + (values[upper] - values[lower]) * (index - lower)


def _event_key(state, height=None):
    if state in ('sealed', 'limit_up'):
        return 'limit_up_multi' if type(height) is int and height >= 2 else 'limit_up_first' if height == 1 else 'unknown'
    return 'limit_break' if state in ('broken', 'limit_break') else 'unknown'


def _validated_auction(row):
    from app.services.auction_integrity import validate_snapshot
    from app.services.auction_analysis import normalize_snapshot
    from app.services.noon_collection import trading_days
    payload = validate_snapshot(dict(row))
    evidence = {e['name']: e for e in payload['evidence']}
    calendar = trading_days(evidence['calendar']['body'])
    day = payload['date']
    if day not in calendar or calendar.index(day) == 0 or calendar[calendar.index(day)-1] != payload.get('previous_date'):
        raise ValueError('竞价严格前日与原日历不一致')
    raw = evidence['auction']
    codes = [i['instrument_id'] for i in payload['universe']['items']]
    quotes = normalize_snapshot(raw['body'], codes, day, raw['received_at'])
    if quotes != payload.get('quotes'):
        raise ValueError('竞价规范化正文与原终态来源不一致')
    return payload


def _history_index(c, basis, known_at):
    from app.services.auction_feedback import _events
    rows = c.execute('''SELECT * FROM market_auction_snapshot WHERE trade_date<=? AND recorded_at_ms<=?
        ORDER BY trade_date DESC LIMIT ?''', (basis, known_at, MAX_HISTORY))
    result = {}
    for row in rows:
        try:
            payload = _validated_auction(row)
        except (ValueError, KeyError, TypeError):
            continue
        events, _ = _events(payload, payload['previous_date'], [])
        for quote in payload['quotes']['items']:
            symbol = quote['instrument_id']; kind, event = events.get(symbol, ('unknown', {}))
            key = _event_key(kind, event.get('previous_board_count'))
            if key == 'unknown' or quote.get('state') != 'observed' or _number(quote.get('auction_pct')) is None:
                continue
            result.setdefault((symbol, key), []).append({'date': row['trade_date'], 'previous_date': payload['previous_date'],
                'auction_pct': quote['auction_pct'], 'event_key': key, 'snapshot_id': row['snapshot_id'],
                'content_sha256': row['content_sha256']})
    return result


def history_samples(c, symbol, basis, board_state, height, known_at, *, _index=None):
    key = _event_key(board_state, height)
    if key == 'unknown': return []
    index = _history_index(c, basis, known_at) if _index is None else _index
    return deepcopy(index.get((symbol, key), []))


def build_plan(item, *, target_date, generated_at, source, calendar, market=None, samples=()):
    at = _local(generated_at); basis = item.get('basis_date'); symbol = item.get('instrument_id')
    if (not _day(basis) or not _day(target_date) or basis >= target_date or not isinstance(symbol, str)
            or not SYMBOL.fullmatch(symbol) or not isinstance(source, dict) or not SHA.fullmatch(source.get('content_sha256', ''))):
        raise ValueError('竞价预案缺少明确日期、证券或冻结来源')
    days = calendar.get('days') if isinstance(calendar, dict) else None
    if (not isinstance(days, list) or days != sorted(set(days)) or not all(_day(d) for d in days)
            or basis not in days or target_date not in days or days.index(target_date) != days.index(basis)+1
            or calendar.get('state') != 'ready' or calendar.get('source_id') != 'fuyao'
            or not _day(calendar.get('date')) or calendar['date'] > at.date().isoformat()
            or not SHA.fullmatch(calendar.get('source_sha256', ''))):
        raise ValueError('竞价预案的严格相邻交易日未核验')
    cutoff = datetime.combine(datetime.strptime(target_date, '%Y-%m-%d').date(), time(9, 25), domain.CHINA)
    if at >= cutoff or at.date().isoformat() < basis:
        raise ValueError('首次竞价预案必须在目标交易日09:25前生成，不能事后补写预期')
    summary = build_close_summary(item, market, days)
    quote = item.get('quote') or {}; close = _number(quote.get('close'), positive=True) if quote.get('date') == basis else None
    analysis = item.get('basis_analysis') or item.get('analysis') or {}
    valid_samples = [deepcopy(s) for s in samples[:MAX_HISTORY] if isinstance(s, dict) and _day(s.get('date'))
                     and s['date'] <= basis and _number(s.get('auction_pct')) is not None
                     and s.get('event_key') == _event_key(summary['board_state'], summary['board_count'])
                     and SHA.fullmatch(s.get('content_sha256', ''))]
    counts = Counter(s['date'] for s in valid_samples)
    valid_samples = [s for s in valid_samples if counts[s['date']] == 1]
    values = sorted(s['auction_pct'] for s in valid_samples)
    reference = {'state': 'insufficient_history', 'method': 'same-stock-event-terminal-q25-q75-v1',
                 'label': '历史竞价区间不足', 'sample_count': len(values), 'minimum_samples': MIN_SAMPLES,
                 'lower_pct': None, 'upper_pct': None, 'median_pct': median(values) if values else None,
                 'reason': '仅采用本股同类前日事件的真实终态竞价；至少5例才列四分位观察区间。',
                 'samples': valid_samples, 'scope': '少样本历史参考，不是明日涨幅预测、盈利概率或买点'}
    if len(values) >= MIN_SAMPLES:
        reference.update(state='historical_reference', label='同股同类竞价历史参考', lower_pct=_percentile(values, .25),
                         upper_pct=_percentile(values, .75), reason='同股前日首板/连板/炸板类别一致；Q25–Q75线性插值，范围最多最近30份本地留存竞价。')
    thresholds = []
    if close is not None:
        thresholds.append({'kind': 'previous_close', 'label': '昨收', 'price': close, 'reference_date': basis,
                           'relative_pct': 0.0, 'basis': 'raw_previous_close', 'meaning': '高于0%为正向开局；低于0%为负向开局'})
        quality = item.get('history_quality') or {}
        if quality.get('comparable') is True and quality.get('anchor') == basis:
            for f in analysis.get('falsification') or []:
                price = _number(f.get('price'), positive=True) if isinstance(f, dict) else None
                if price is not None and _day(f.get('reference_date')) and f['reference_date'] <= basis:
                    thresholds.append({'kind': 'structure', 'label': f['scope'], 'price': price,
                        'reference_date': f['reference_date'], 'relative_pct': (price / close - 1) * 100,
                        'basis': 'basis_anchored_structure', 'meaning': f['condition']})
                if len(thresholds) >= 5: break
    if reference['state'] == 'historical_reference':
        lo, hi = reference['lower_pct'], reference['upper_pct']
        rule = f'竞价>{hi:+.2f}%：高于历史参考；{lo:+.2f}%至{hi:+.2f}%：参考区间内；低于{lo:+.2f}%：低于历史参考。'
    else:
        rule = '无足够真实竞价样本，不编高开预测；高于昨收为延续/修复开局观察，低于昨收为负向开局，再对照下列结构门槛。'
    return {'version': VERSION, 'instrument_id': symbol, 'candidate_id': item['candidate_id'], 'name': item['name'],
            'basis_date': basis, 'target_date': target_date, 'generated_date': at.date().isoformat(),
            'generated_at_ms': int(at.timestamp()*1000), 'source': deepcopy(source),
            'calendar': {k: deepcopy(calendar[k]) for k in ('date', 'state', 'source_id', 'source_sha256', 'days')},
            'basis_close': close, 'close_summary': summary, 'opening_reference': reference, 'thresholds': thresholds,
            'action_coverage_verified': (item.get('history_quality') or {}).get('comparable') is True
                and (item.get('history_quality') or {}).get('anchor') == basis,
            'scenarios': _scenarios(summary, reference, thresholds),
            'comparison_rule': rule, 'acceleration_watch': summary['next_session_bias'],
            'watch_next': ['09:25后查看终态竞价与本预案对照；开盘后再核对原结构能否保持。', *summary['watch_next']],
            'sampling_state': 'plan_only', 'sampling_reason': '预案档案不保证被采集；自动竞价另按当期分钟名单最多5只冻结。',
            'research_only': True}


def _condition(identifier, kind, operator=None, value=None, *, description, reference_date=None, unit=None):
    return {'id': identifier, 'type': kind, 'operator': operator, 'value': value,
            'description': description, 'reference_date': reference_date, 'unit': unit,
            'status': 'pending', 'evidence': []}


def _scenarios(summary, reference, thresholds):
    basis = summary['basis_date']
    known = {t['label']: t for t in thresholds}
    repair = known.get('原失败修复') or known.get('修复')
    floor = known.get('结构') or known.get('趋势')
    positive = _condition('positive_open', 'percent', '>', 0, description='终态竞价高于冻结依据日昨收', reference_date=basis, unit='percent')
    data = _condition('auction_data', 'data_availability', description='同股同日终态、原始前收和公司行动口径通过核验')
    hold = _condition('opening_hold', 'minute_hold', description='开盘后另核验原参照保持；竞价结果无法确认连续承接')
    volume = _condition('auction_volume', 'volume', description='竞价成交量额单位核验，并显示来源占昨日量；未设未经验证的放量阈值')
    direction = _condition('direction_feedback', 'direction', description='同来源同日期方向及对照股反馈需另行核验，单股高开不确认题材共振')
    continuation = [_condition('auction_data', 'data_availability', description=data['description']), positive]
    if reference['state'] == 'historical_reference':
        continuation.append(_condition('above_history', 'percent', '>', reference['upper_pct'],
                            description=f'竞价高于本股同类历史Q75 {reference["upper_pct"]:+.2f}%才列高于参考的加速观察', reference_date=basis, unit='percent'))
    result = [{'label': '延续 / 加速观察', 'thesis': summary['next_session_bias'], 'trigger_operator': 'all',
               'trigger_conditions': continuation, 'confirmation_conditions': [deepcopy(hold), deepcopy(volume), deepcopy(direction)],
               'invalidation_conditions': [_condition('negative_open', 'percent', '<=', 0,
                    description='竞价未高于冻结昨收，取消本次正向开局分支', reference_date=basis, unit='percent')],
               'watch_next': ['先对照真实竞价，再看开盘后能否保持；竞价高于参考不等于完成加速。'],
               'evidence': [], 'status': 'pending'}]
    repair_trigger = [_condition('auction_data', 'data_availability', description=data['description'])]
    if repair:
        repair_trigger.append(_condition('reclaim_reference', 'price', '>', repair['price'],
            description=f'竞价收复冻结{repair["label"]}参照{repair["price"]:.2f}元（相对昨收{repair["relative_pct"]:+.2f}%）',
            reference_date=repair['reference_date'], unit='CNY'))
        repair_invalid = [_condition('lose_reference', 'price', '<=', repair['price'],
            description=f'竞价未收复{repair["price"]:.2f}元，原修复分支仍不成立', reference_date=repair['reference_date'], unit='CNY')]
    else:
        repair_trigger.append(_condition('repair_reference_missing', 'data_availability', description='冻结修复价位缺失，不能认证修复触发'))
        repair_invalid = [_condition('repair_invalidation_unknown', 'data_availability', description='补齐原失败或修复价位后才能确定失效边界')]
    result.append({'label': '修复观察', 'thesis': '收复原参照后还需保持，开盘反抽单独留证。', 'trigger_operator': 'all',
        'trigger_conditions': repair_trigger, 'confirmation_conditions': [deepcopy(hold), deepcopy(volume), deepcopy(direction)],
        'invalidation_conditions': repair_invalid, 'watch_next': ['原失败记录保留，后来的改善不覆盖旧证伪。'], 'evidence': [], 'status': 'pending'})
    risk_trigger = [_condition('negative_open', 'percent', '<', 0, description='竞价低于冻结昨收，先观察负向开局和修复需要', reference_date=basis, unit='percent')]
    if floor:
        risk_trigger.append(_condition('below_structure', 'price', '<=', floor['price'],
            description=f'竞价位于冻结{floor["label"]}参照{floor["price"]:.2f}元及以下（相对昨收{floor["relative_pct"]:+.2f}%）',
            reference_date=floor['reference_date'], unit='CNY'))
    result.append({'label': '转弱风险观察', 'thesis': '负向开局或参照失守需防继续走弱，盘中修复另行确认。', 'trigger_operator': 'any',
        'trigger_conditions': risk_trigger, 'confirmation_conditions': [deepcopy(hold)],
        'invalidation_conditions': [_condition('risk_repaired', 'minute_hold', description='后续重新收复并保持原参照，才另评估本次风险是否缓和')],
        'watch_next': ['观察是否继续下破或收复原位；没有分钟证据时不提前宣布止跌。'], 'evidence': [], 'status': 'pending'})
    return result


def _plan_payload(row):
    value = json.loads(row['payload_json'])
    if digest(value) != row['content_sha256'] or value.get('version') != VERSION:
        raise ValueError('核心竞价预案SHA不一致')
    return value


def _source_projection(c, projection, source):
    """Only a just-published SQL projection can become a frozen expectation."""
    if source.get('snapshot_id'):
        row = c.execute('''SELECT projection_json,file_json FROM core_observation_snapshot WHERE snapshot_id=?
            UNION ALL SELECT projection_json,file_json FROM core_observation_session_plan WHERE snapshot_id=?''',
            (source['snapshot_id'], source['snapshot_id'])).fetchone()
        if row is None or json.loads(row['projection_json']) != projection:
            raise ValueError('竞价预案来源不是已发布的同一份核心投影')
        file = json.loads(row['file_json'])
        if source.get('content_sha256') != file.get('sha256') or digest(projection) != file.get('sha256'):
            raise ValueError('竞价预案来源投影SHA不一致')
    elif source.get('kind') == 'research_background':
        row = c.execute('SELECT value_json FROM platform_setting WHERE key=?', (domain.BACKGROUND_KEY,)).fetchone()
        if row is None or json.loads(row[0]) != projection:
            raise ValueError('竞价预案背景尚未持久化或已改变')
        body = {k: v for k, v in projection.items() if k != 'content_sha256'}
        if digest(body) != source.get('content_sha256') or projection.get('content_sha256') != source['content_sha256']:
            raise ValueError('竞价预案背景SHA不一致')
    else:
        raise ValueError('竞价预案缺少持久化来源身份')


def _calendar_for_projection(projection, supplied):
    source = projection.get('source') or {}
    receipt = supplied or source.get('calendar_receipt') or source.get('next_session_calendar_receipt')
    basis = projection.get('basis_date')
    days = receipt.get('days') if isinstance(receipt, dict) else None
    if (not isinstance(days, list) or not all(_day(d) for d in days) or days != sorted(set(days))
            or basis not in days or receipt.get('state') != 'ready' or receipt.get('source_id') != 'fuyao'
            or not isinstance(receipt.get('source_sha256'), str) or not SHA.fullmatch(receipt['source_sha256'])):
        return None, None
    target = next((d for d in days if d > basis), None)
    return receipt, target


def publish_plans(projection, *, source, calendar_receipt=None, at=None, guard=None):
    """Worker-only offline work; no SQL transaction spans source preparation.

    This may freeze a newly written pre-auction plan from the strict previous
    close. Its actual generation date is preserved; it is never backdated into
    an earlier after-close judgment.
    """
    observed = _local(at or now_china()); check = guard or (lambda: None)
    receipt, target = _calendar_for_projection(projection, calendar_receipt)
    if not target:
        return {'state': 'calendar_unknown', 'created': 0}
    if observed >= datetime.combine(datetime.strptime(target, '%Y-%m-%d').date(), time(9, 25), domain.CHINA):
        return {'state': 'past_freeze_window', 'created': 0}
    # Keep the analysis source bound to the same market generation that the
    # eventual auction task can freeze, rather than just a matching price.
    source = {**source, 'market_snapshot_id': projection.get('market_snapshot_id'),
              'source_fingerprint': projection.get('source_fingerprint')}
    check()
    with connect() as c:
        c.execute('BEGIN')
        _source_projection(c, projection, source)
        active_ids = {p['candidate_id'] for p in domain.pool_at(c, observed.date().isoformat())}
        from app.services import core_observation_sampling as sampling
        minute = sampling._config(c)
        members, _ = _minute_members(c, minute, observed.date().isoformat())
        sampled = {p['instrument_id'] for p in members}
        candidates = sorted([p for p in projection.get('candidates') or [] if p.get('candidate_id') in active_ids],
            key=lambda p: (p['instrument_id'] not in sampled, p.get('observation_priority') != 'focus',
                           p.get('lifecycle') == 'archived', p['instrument_id']))[:MAX_PLANS]
        covered = {r[0] for r in c.execute('''SELECT instrument_id FROM core_observation_auction_plan WHERE target_date=?
            AND json_extract(payload_json,'$.source.content_sha256')=?
            AND json_extract(payload_json,'$.calendar.source_sha256')=?''',
            (target, source['content_sha256'], receipt['source_sha256']))}
        candidates = [p for p in candidates if p['instrument_id'] not in covered]
        if not candidates:
            return {'state': 'ready', 'target_date': target, 'created': 0}
        plans = []
        history_index = _history_index(c, projection['basis_date'], int(observed.timestamp()*1000)) if candidates else {}
        for item in candidates:
            summary = build_close_summary(item, projection.get('market'), receipt['days'])
            samples = history_samples(c, item['instrument_id'], item['basis_date'],
                                      summary['board_state'], summary['board_count'], int(observed.timestamp()*1000), _index=history_index)
            plan = build_plan(item, target_date=target, generated_at=observed, source=source,
                              calendar=receipt, market=projection.get('market'), samples=samples)
            key = digest({'version': VERSION, 'symbol': item['instrument_id'], 'target': target,
                'source': source, 'calendar': receipt['source_sha256'], 'candidate_revision': item.get('revision'),
                'samples': samples})
            plans.append((plan, key))
    check()
    finished = observed if at is not None else _local(now_china())
    if finished >= datetime.combine(datetime.strptime(target, '%Y-%m-%d').date(), time(9, 25), domain.CHINA):
        return {'state': 'past_freeze_window', 'created': 0}
    created = 0
    with connect() as c:
        c.execute('BEGIN IMMEDIATE'); require_business_unlocked(c)
        atomic = getattr(guard, 'check_connection', None)
        if callable(atomic): atomic(c)
        _source_projection(c, projection, source)
        for plan, key in plans:
            if c.execute('SELECT 1 FROM core_observation_auction_plan WHERE target_date=? AND instrument_id=? AND source_key=?',
                         (target, plan['instrument_id'], key)).fetchone():
                continue
            encoded = dumps(plan)
            if len(encoded.encode()) > 65536:
                raise ValueError('核心竞价预案超过64KiB容量')
            identifier = 'core-auction-plan-' + key[:32]
            c.execute('''INSERT INTO core_observation_auction_plan VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
                (identifier, plan['candidate_id'], plan['instrument_id'], plan['name'], plan['basis_date'], target,
                 plan['generated_date'], plan['generated_at_ms'], key, digest(plan), encoded))
            created += 1
    return {'state': 'ready', 'target_date': target, 'created': created}


def _evaluate(condition, quote, comparable):
    result = deepcopy(condition); kind = condition['type']; actual = None
    if not comparable:
        result.update(status='unknown', reason='原预案与本次终态的日期、来源或前收口径未通过核验', actual=None)
        return result
    if kind == 'data_availability':
        if condition['id'] == 'auction_data':
            result.update(status='met', reason='同股同日真实终态与原预案基准一致', actual=True)
            return result
    elif kind == 'price': actual = quote.get('auction_price')
    elif kind == 'percent': actual = quote.get('auction_pct')
    elif kind == 'volume':
        known = (quote.get('unit_check') or {}).get('state') == 'verified'
        result.update(status='met' if known else 'unknown', actual={k: quote.get(k) for k in
            ('auction_volume', 'auction_amount', 'auction_yesterday_ratio_pct', 'auction_volume_ratio')},
            reason='量额单位已核验；这里只确认资料可用，不把量值直接变成承接信号' if known else '竞价量额缺失或单位核验未通过')
        return result
    if actual is not None and _number(actual) is not None and condition.get('operator') in ('>', '>=', '<', '<=', '==') and _number(condition.get('value')) is not None:
        expected = condition['value']; op = condition['operator']
        met = {'>': actual > expected, '>=': actual >= expected, '<': actual < expected,
               '<=': actual <= expected, '==': actual == expected}[op]
        result.update(status='met' if met else 'not_met', actual=actual, reason='按原预案冻结门槛与本次终态逐项对照')
    else:
        reasons = {'minute_hold': '竞价没有开盘后的连续时序；后续保持或止跌尚未核验',
                   'direction': '缺同一终态可比方向及对照股确认，单股竞价不能证明共振',
                   'data_availability': '本预案没有已核验的原参照，不能自动触发'}
        result.update(status='unknown', actual=None, reason=reasons.get(kind, '所需证据未留存'))
    return result


def compare_result(plan, payload, *, snapshot_id, source_sha256):
    """Compare only a genuinely retained terminal snapshot to its old plan."""
    symbol, target = plan['instrument_id'], plan['target_date']
    rows = [q for q in (payload.get('quotes') or {}).get('items') or [] if q.get('instrument_id') == symbol]
    quote = rows[0] if len(rows) == 1 else {}
    start = payload.get('collected_start_at')
    try: start_ms = int(datetime.fromisoformat(start).timestamp()*1000)
    except (ValueError, TypeError): start_ms = 0
    reasons = []
    if payload.get('date') != target or payload.get('previous_date') != plan['basis_date']:
        reasons.append('竞价日或严格前一交易日与原预案不一致')
    if plan['generated_at_ms'] >= start_ms:
        reasons.append('没有竞价采集开始前已冻结的原预案')
    if (payload.get('market_context') or {}).get('source_snapshot_id') != plan['source'].get('market_snapshot_id'):
        reasons.append('竞价冻结的前日行情来源代际与原预案不一致')
    if quote.get('state') != 'observed' or _number(quote.get('auction_price'), positive=True) is None or _number(quote.get('auction_pct')) is None:
        reasons.append('原竞价冻结范围未覆盖本股或本股终态报价未通过核验')
    previous = _number(quote.get('pre_close_price'), positive=True)
    close = _number(plan.get('basis_close'), positive=True)
    if previous is None or close is None or abs(previous-close) > 1e-7:
        reasons.append('本次真实前收与原预案未复权收盘基准不一致，未事后换参照')
    if plan.get('action_coverage_verified') is not True:
        reasons.append('原预案公司行动或价格口径覆盖未核验')
    comparable = not reasons
    reference = plan['opening_reference']; actual = quote.get('auction_pct') if comparable else None
    state, label = 'unknown', '竞价资料待核验'
    if comparable:
        if reference['state'] == 'historical_reference':
            state = ('above_reference' if actual > reference['upper_pct'] else
                     'below_reference' if actual < reference['lower_pct'] else 'within_reference')
            label = {'above_reference': '高于历史参考', 'within_reference': '历史参考区间内', 'below_reference': '低于历史参考'}[state]
        else:
            state = 'positive_open' if actual > 0 else 'negative_open' if actual < 0 else 'flat_open'
            label = {'positive_open': '正向开局，保持待确认', 'negative_open': '负向开局，观察修复', 'flat_open': '平开，方向待确认'}[state]
    scenarios = []
    for original in plan['scenarios']:
        scenario = deepcopy(original)
        for group in ('trigger_conditions', 'confirmation_conditions', 'invalidation_conditions'):
            scenario[group] = [_evaluate(v, quote, comparable) for v in original[group]]
        triggered = [v['status'] for v in scenario['trigger_conditions']]
        invalidated = any(v['status'] == 'met' for v in scenario['invalidation_conditions'])
        if invalidated: status = 'invalidated'
        elif scenario['trigger_operator'] == 'any' and 'met' in triggered: status = 'awaiting_confirmation'
        elif 'unknown' in triggered: status = 'unknown'
        elif scenario['trigger_operator'] == 'all' and 'not_met' in triggered: status = 'not_triggered'
        elif scenario['trigger_operator'] == 'any' and 'met' not in triggered: status = 'not_triggered'
        else: status = 'awaiting_confirmation'
        scenario['status'] = status
        scenarios.append(scenario)
    actual_quote = {k: quote.get(k) for k in ('auction_price', 'auction_pct', 'pre_close_price', 'auction_volume',
                    'auction_amount', 'auction_yesterday_ratio_pct', 'auction_volume_ratio', 'unit_check')}
    return {'version': VERSION, 'plan_id': plan['plan_id'], 'instrument_id': symbol, 'name': plan['name'],
            'target_date': target, 'basis_date': plan['basis_date'], 'state': state, 'label': label,
            'summary': f'{plan["name"]}：{label}。' + (f'实际竞价{actual:+.2f}%，按原预案逐项核对。' if comparable else '；'.join(reasons) + '。'),
            'comparison_allowed': comparable, 'reasons': reasons, 'actual': actual_quote,
            'opening_reference': deepcopy(reference), 'thresholds': deepcopy(plan['thresholds']), 'scenarios': scenarios,
            'source_snapshot_id': snapshot_id, 'source_sha256': source_sha256,
            'source_timestamp': deepcopy((payload.get('quotes') or {}).get('source_timestamp')),
            'observed_at_ms': start_ms, 'watch_next': plan['watch_next'], 'research_only': True}


def _row_plan(row):
    return {**_plan_payload(row), 'plan_id': row['plan_id'], 'content_sha256': row['content_sha256'], 'frozen_at_ms': row['frozen_at_ms']}


def revision_token(c, selected):
    return {'plans': list(c.execute('''SELECT count(*),max(plan_id),max(frozen_at_ms) FROM core_observation_auction_plan
        WHERE target_date=? OR generated_date=?''', (selected, selected)).fetchone()),
        'results': list(c.execute('''SELECT count(*),max(result_id),max(recorded_at_ms) FROM core_observation_auction_result WHERE target_date=?''', (selected,)).fetchone()),
        'config': _config(c)}


def read_view(day=None):
    selected = domain.valid_day(day) if day is not None else domain.today()
    with connect() as c:
        c.execute('BEGIN')
        rows = c.execute('''SELECT p.* FROM core_observation_auction_plan p WHERE p.target_date=?
            AND NOT EXISTS(SELECT 1 FROM core_observation_auction_plan n WHERE n.target_date=p.target_date
                AND n.instrument_id=p.instrument_id AND (n.frozen_at_ms>p.frozen_at_ms OR
                    (n.frozen_at_ms=p.frozen_at_ms AND n.plan_id>p.plan_id)))
            ORDER BY p.instrument_id LIMIT ?''', (selected, MAX_PLANS)).fetchall()
        upcoming_date = c.execute('''SELECT min(target_date) FROM core_observation_auction_plan
            WHERE target_date>? AND generated_date<=?''', (selected, selected)).fetchone()[0]
        upcoming = c.execute('''SELECT p.* FROM core_observation_auction_plan p WHERE p.target_date=? AND p.generated_date<=?
            AND NOT EXISTS(SELECT 1 FROM core_observation_auction_plan n WHERE n.target_date=p.target_date AND n.instrument_id=p.instrument_id
                AND n.generated_date<=? AND (n.frozen_at_ms>p.frozen_at_ms OR (n.frozen_at_ms=p.frozen_at_ms AND n.plan_id>p.plan_id)))
            ORDER BY p.instrument_id LIMIT ?''', (upcoming_date, selected, selected, MAX_PLANS)).fetchall() if upcoming_date else []
        results = []
        for row in c.execute('SELECT * FROM core_observation_auction_result WHERE target_date=? ORDER BY instrument_id LIMIT ?', (selected, MAX_PLANS)):
            value = json.loads(row['payload_json'])
            if digest(value) != row['content_sha256']: raise ValueError('竞价结果SHA不一致')
            results.append({**value, 'result_id': row['result_id']})
        settings = _settings(c, domain.today())
        run = c.execute('SELECT * FROM core_observation_auction_run WHERE target_date=?', (selected,)).fetchone()
        frozen = c.execute("SELECT json_extract(payload_json,'$.universe.items') FROM market_auction_snapshot WHERE trade_date=?", (selected,)).fetchone()
        frozen_codes = {q['instrument_id'] for q in json.loads(frozen[0] or '[]')} if frozen else None
    def decorate(row):
        plan = _row_plan(row)
        if plan['target_date'] == selected and frozen_codes is not None:
            state = 'captured' if plan['instrument_id'] in frozen_codes else 'not_in_frozen_universe'
        elif plan['target_date'] < domain.today():
            state = 'not_retained'
        elif plan['target_date'] == domain.today() and now_china().strftime('%H:%M') >= '09:30':
            state = 'not_retained'
        elif not settings['enabled']: state = 'disabled'
        elif plan['instrument_id'] in settings['instrument_ids']: state = 'selected_for_next_capture'
        else: state = 'plan_only'
        plan['sampling_state'] = state
        return plan
    reason = ('已按真实生成时刻冻结竞价预案；终态结果与触发、失效条件分别核对。' if rows or upcoming else
              '尚无已核相邻交易日的冻结竞价预案；先看收盘事实与结构准备，目标交易日09:25前取得严格前日与日历证据后才能冻结。')
    return {'version': VERSION, 'date': selected, 'settings': settings, 'plans': [decorate(r) for r in rows],
            'next_target_date': upcoming_date, 'next_plans': [decorate(r) for r in upcoming], 'results': results,
            'run': dict(run) if run else None,
            'reason': reason}


def creation_authorization(c, context, day):
    from app.services import auction_automation as shared
    shared.require_worker_creation(context)
    manual_mode = context.get('manual_core') is True
    config = manual.switch(c, 'auction') if manual_mode else _config(c)
    if not config['enabled'] or context.get('revision') != config['revision'] or not shared.in_window(day, now_china()):
        raise HTTPException(409, '核心竞价独立授权已改变或不在本日窗口')
    global_config = shared._config(c)
    if global_config['mode'] == 'daily' or not manual_mode and global_config['mode'] != 'off':
        raise HTTPException(409, '既有全局竞价计划优先，核心只在其新冻结范围内按容量并入')
    from app.services.sync_progress import require_unlocked
    require_unlocked(c)
    if c.execute("SELECT 1 FROM job WHERE status IN ('running','queued') LIMIT 1").fetchone():
        raise HTTPException(409, '唯一worker已有任务，核心竞价不抢占')
    if c.execute('SELECT 1 FROM market_auction_capture WHERE trade_date=?', (day,)).fetchone():
        raise HTTPException(409, '当天已有竞价原任务，核心只读取原范围，不重复取数')
    allowed, reason = shared._eligibility(c)
    if not allowed: raise HTTPException(409, reason)
    if manual_mode:
        proof = manual_auction.freeze(c, day)
        if not proof:
            raise HTTPException(409, '缺少09:25前手动股票池授权、非空名单或当日交易日历')
        return proof
    proof = capture_authorization(c, day)
    # No plan created at/after 09:25 can enter the collection.
    before = int(datetime.combine(datetime.strptime(day, '%Y-%m-%d').date(), time(9, 25), domain.CHINA).timestamp()*1000)
    plans = []
    for symbol in proof['instrument_ids']:
        row = c.execute('''SELECT * FROM core_observation_auction_plan WHERE target_date=? AND instrument_id=? AND frozen_at_ms<?
            ORDER BY frozen_at_ms DESC,plan_id DESC LIMIT 1''', (day, symbol, before)).fetchone()
        if row:
            plans.append({'instrument_id': symbol, 'plan_id': row['plan_id'], 'plan_sha256': row['content_sha256']})
    if not plans: raise HTTPException(409, '本日09:25前没有可采集的已冻结核心竞价预案')
    row = c.execute("SELECT value_json FROM platform_setting WHERE key='source-credential-revision:fuyao'").fetchone()
    return {**proof, 'instrument_ids': [p['instrument_id'] for p in plans], 'plans': plans,
            'source_version': 'auction-snapshot-v1', 'credential_revision': json.loads(row[0]) if row else 'legacy',
            'date': day, 'manual_takeover': False}


def bind_created(c, job_id, proof, day, stamp):
    c.execute('''INSERT INTO core_observation_auction_run(target_date,job_id,revision,state,attempts,created_at_ms,updated_at_ms)
        VALUES(?,?,?,'queued',0,?,?)''', (day, job_id, proof['revision'], stamp, stamp))


def guard_capture(job, *, require_window=False):
    from app.services import task_service as tasks
    from app.services import auction_automation as shared
    parameters = json.loads(job['parameters_json'])
    proof = parameters.get('core_auction_authorization')
    if proof is None: return
    with connect() as c:
        if proof.get('version') == manual.AUCTION_VERSION:
            allowed = manual_auction.authorized(c, proof, job['target_date'], job_id=job['job_id'])
        else:
            config = _config(c)
            row = c.execute("SELECT value_json FROM platform_setting WHERE key='source-credential-revision:fuyao'").fetchone()
            credential = json.loads(row[0]) if row else 'legacy'
            allowed = (config['enabled'] and proof.get('version') == VERSION and proof.get('revision') == config['revision']
                and proof.get('credential_revision') == credential and proof.get('source_version') == 'auction-snapshot-v1'
                and proof.get('date') == job['target_date'] and proof.get('manual_takeover') is False
                and isinstance(proof.get('instrument_ids'), list) and 1 <= len(proof['instrument_ids']) <= MAX_CAPTURE)
        if not allowed and proof.get('version') == manual.AUCTION_VERSION:
            manual_auction.pause_scope(c, job['job_id'])
    if not allowed:
        raise tasks.TaskPaused()
    if require_window and not shared.in_task_window(job['target_date'], parameters, now_china()):
        from app.services.auction_collection import WindowExpired
        raise WindowExpired('核心竞价已过合法终态窗口，不能用盘中价补采')


def begin_attempt(job):
    from app.services import task_service as tasks
    guard_capture(job, require_window=True)
    stamp = int(now_china().timestamp()*1000)
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        run = c.execute('SELECT * FROM core_observation_auction_run WHERE job_id=?', (job['job_id'],)).fetchone()
        state = c.execute('SELECT status,lease_owner FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
        if not run or not state or state['status'] != 'running' or state['lease_owner'] != job.get('lease_owner'):
            raise tasks.TaskCancelled()
        if run['last_attempt_owner'] == job.get('lease_owner') and run['state'] == 'running': return True
        if run['attempts'] >= 3: raise tasks.TaskPaused()
        c.execute('''UPDATE core_observation_auction_run SET state='running',attempts=attempts+1,last_attempt_owner=?,
            retry_after_at_ms=NULL,outcome=NULL,updated_at_ms=? WHERE job_id=?''', (job['lease_owner'], stamp, job['job_id']))
        tasks.append_event(c, job['job_id'], 'core_auction_attempt', '按独立核心竞价授权核验原冻结范围')
    return True


def record_outcome(job, outcome):
    from app.services import auction_automation as shared
    observed = now_china(); stamp = int(observed.timestamp()*1000)
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        run = c.execute('SELECT * FROM core_observation_auction_run WHERE job_id=?', (job['job_id'],)).fetchone()
        if run is None or run['last_attempt_owner'] != job.get('lease_owner'): return
        parameters = json.loads(job['parameters_json'])
        proof = parameters.get('core_auction_authorization') or {}
        config = manual.switch(c, 'auction') if proof.get('version') == manual.AUCTION_VERSION else _config(c)
        state = c.execute('SELECT status,lease_owner FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
        if not state: return
        if state['status'] in ('paused', 'cancelled'):
            status, retry, reason = state['status'], None, '原任务已停止，不自动恢复'
        elif state['status'] != 'running' or state['lease_owner'] != job.get('lease_owner'):
            return
        elif outcome == 'available': status, retry, reason = 'available', None, '原冻结核心竞价已留存'
        elif outcome == 'skipped': status, retry, reason = 'skipped', None, '来源确认非交易日，未请求股票竞价'
        elif (outcome == 'not_ready' and run['attempts'] < 3 and config['enabled'] and config['revision'] == run['revision']
              and shared.in_task_window(job['target_date'], parameters, observed)):
            status, retry, reason = 'waiting_retry', stamp+(10000 if run['attempts'] == 1 else 20000), '原终态未就绪，窗口内最多3次原任务尝试'
        else: status, retry, reason = 'failed', None, '原终态未完成或已过窗口，不以盘中报价补造'
        c.execute('''UPDATE core_observation_auction_run SET state=?,outcome=?,retry_after_at_ms=?,reason=?,updated_at_ms=? WHERE job_id=?''',
                  (status, outcome, retry, reason, stamp, job['job_id']))


def tick_automatic(*, manual_mode=False):
    """Idle worker admission only; no source access and no global switch edits."""
    from app.services import auction_automation as shared
    from app.services import task_service as tasks
    observed = _local(now_china()); day = observed.date().isoformat(); stamp = int(observed.timestamp()*1000)
    context = None
    with connect() as c:
        c.execute('BEGIN IMMEDIATE'); require_business_unlocked(c)
        run = c.execute('SELECT * FROM core_observation_auction_run WHERE target_date=?', (day,)).fetchone()
        if run:
            job = c.execute('SELECT * FROM job WHERE job_id=?', (run['job_id'],)).fetchone() if run['job_id'] else None
            parameters = json.loads(job['parameters_json']) if job else {}
            proof = parameters.get('core_auction_authorization') or {}
            config = manual.switch(c, 'auction') if proof.get('version') == manual.AUCTION_VERSION else _config(c)
            retained = c.execute('SELECT 1 FROM market_auction_snapshot WHERE trade_date=?', (day,)).fetchone()
            if retained:
                c.execute("UPDATE core_observation_auction_run SET state='available',retry_after_at_ms=NULL,updated_at_ms=? WHERE target_date=?", (stamp, day))
            elif job and job['status'] in ('paused', 'cancelled'):
                c.execute('UPDATE core_observation_auction_run SET state=?,retry_after_at_ms=NULL,updated_at_ms=? WHERE target_date=?', (job['status'], stamp, day))
            elif (job and job['status'] == 'failed' and run['state'] == 'waiting_retry' and run['revision'] == config['revision']
                  and config['enabled'] and shared.in_task_window(day, parameters, observed) and run['attempts'] < 3
                  and run['retry_after_at_ms'] <= stamp):
                from app.services.sync_progress import lock_record
                if lock_record(c) or c.execute("SELECT 1 FROM job WHERE status IN ('running','queued') LIMIT 1").fetchone(): return None
                c.execute("UPDATE job SET status='queued',phase='queued',error_summary=NULL,finished_at_ms=NULL,lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id=? AND status='failed'", (job['job_id'],))
                c.execute("UPDATE core_observation_auction_run SET state='queued',retry_after_at_ms=NULL,updated_at_ms=? WHERE target_date=?", (stamp, day))
                tasks.append_event(c, job['job_id'], 'core_auction_retry', '仅对原冻结终态未就绪任务作窗口内有界重试')
            elif job and run['state'] == 'waiting_retry' and not shared.in_task_window(day, parameters, observed):
                c.execute("UPDATE core_observation_auction_run SET state='expired',retry_after_at_ms=NULL,reason='已过终态窗口，不补采',updated_at_ms=? WHERE target_date=?", (stamp, day))
            return None
        config = manual.switch(c, 'auction') if manual_mode else _config(c)
        global_config = shared._config(c)
        global_active = global_config['mode'] == 'daily' or not manual_mode and global_config['mode'] != 'off'
        if not config['enabled'] or global_active or not shared.in_window(day, observed): return None
        if c.execute('SELECT 1 FROM market_auction_capture WHERE trade_date=?', (day,)).fetchone(): return None
        from app.services.sync_progress import lock_record
        if lock_record(c) or c.execute("SELECT 1 FROM job WHERE status IN ('running','queued') LIMIT 1").fetchone(): return None
        context = {'revision': config['revision'], 'core_only': True, 'manual_core': manual_mode}
    from app.services.auction_service import create_capture
    try:
        with shared.worker_creation_scope(context):
            return create_capture({'date': day, 'request_key': f'core-auction:{config["revision"]}:{day}'}, core_automation=context)
    except HTTPException as error:
        if error.status_code != 409: raise
        return None


def worker_results(*, at=None, frozen_only=False):
    """Consume one current-day retained result, then append immutable bell events."""
    observed = _local(at or now_china()); day = observed.date().isoformat(); stamp = int(observed.timestamp()*1000)
    if observed.weekday() >= 5 or observed.time().replace(tzinfo=None) < time(9, 25, 30):
        return {'state': 'outside_result_window', 'created': 0}
    with connect() as c:
        c.execute('BEGIN')
        if frozen_only and not c.execute('''SELECT 1 FROM market_auction_snapshot s JOIN job j USING(job_id)
            WHERE s.trade_date=? AND coalesce(json_extract(j.parameters_json,'$.core_auction_authorization.version'),
            json_extract(j.parameters_json,'$.automation.core_observation.version'))=?''', (day, VERSION)).fetchone():
            return {'state': 'no_legacy_authorization', 'created': 0}
        config = _config(c)
        if not config['enabled']: return {'state': 'disabled', 'created': 0}
        from app.services import core_observation_sampling as sampling
        minute = sampling._config(c)
        members, _ = _minute_members(c, minute, day)
        codes = [p['instrument_id'] for p in members]
        # A tiny ledger check precedes decoding any auction body. Once all
        # plans have a result, heartbeat ticks do not reread the multi-MiB raw
        # evidence. Non-sampled candidates remain local plan archives.
        pending = c.execute('''SELECT instrument_id FROM core_observation_auction_plan p WHERE target_date=?
            AND NOT EXISTS(SELECT 1 FROM core_observation_auction_result r WHERE r.target_date=p.target_date
                AND r.instrument_id=p.instrument_id) GROUP BY instrument_id LIMIT ?''', (day, MAX_PLANS)).fetchall()
        if not pending: return {'state': 'no_pending_plan', 'created': 0}
        snapshot_meta = c.execute('SELECT snapshot_id,job_id FROM market_auction_snapshot WHERE trade_date=?', (day,)).fetchone()
        if snapshot_meta:
            original = c.execute('''SELECT coalesce(json_extract(parameters_json,'$.core_auction_authorization'),
                json_extract(parameters_json,'$.automation.core_observation')) FROM job WHERE job_id=?''', (snapshot_meta['job_id'],)).fetchone()
            proof = json.loads(original[0]) if original and original[0] else None
            if frozen_only and (not isinstance(proof, dict) or proof.get('version') != VERSION):
                return {'state': 'no_legacy_authorization', 'created': 0}
            if isinstance(proof, dict) and proof.get('version') == VERSION:
                frozen_codes = proof.get('instrument_ids')
                if isinstance(frozen_codes, list) and 0 < len(frozen_codes) <= MAX_CAPTURE:
                    codes = list(frozen_codes)
        if frozen_only and not snapshot_meta:
            return {'state': 'no_legacy_authorization', 'created': 0}
        plans = []
        for code in codes:
            row = c.execute('''SELECT p.* FROM core_observation_auction_plan p WHERE target_date=? AND instrument_id=?
                AND NOT EXISTS(SELECT 1 FROM core_observation_auction_result r WHERE r.target_date=p.target_date AND r.instrument_id=p.instrument_id)
                ORDER BY frozen_at_ms DESC,plan_id DESC LIMIT 1''', (day, code)).fetchone()
            if row: plans.append(_row_plan(row))
        snapshot = c.execute('SELECT * FROM market_auction_snapshot WHERE snapshot_id=?', (snapshot_meta['snapshot_id'],)).fetchone() if plans and snapshot_meta else None
    if not plans: return {'state': 'no_pending_plan', 'created': 0}
    if snapshot is None and observed.time().replace(tzinfo=None) < time(9, 30):
        return {'state': 'waiting_terminal', 'created': 0}
    payload, invalid = None, None
    if snapshot:
        try: payload = _validated_auction(snapshot)
        except (ValueError, KeyError, TypeError) as error: invalid = str(error)
    results = []
    for plan in plans:
        if payload is not None:
            result = compare_result(plan, payload, snapshot_id=snapshot['snapshot_id'], source_sha256=snapshot['content_sha256'])
        else:
            reason = '真实竞价原件未通过终态/日期/来源闭包核验' if invalid else '本日没有留存合法终态竞价；可能休眠、忙碌、未核日历或已过窗，不以盘中价补造'
            result = {'version': VERSION, 'plan_id': plan['plan_id'], 'instrument_id': plan['instrument_id'], 'name': plan['name'],
                'target_date': day, 'basis_date': plan['basis_date'], 'state': 'unknown' if invalid else 'missed',
                'label': '竞价资料待核验' if invalid else '竞价未留存', 'summary': f'{plan["name"]}：{reason}。',
                'comparison_allowed': False, 'reasons': [reason], 'actual': None, 'source_snapshot_id': snapshot['snapshot_id'] if snapshot else None,
                'source_sha256': snapshot['content_sha256'] if snapshot else None, 'observed_at_ms': stamp,
                'scenarios': [], 'watch_next': plan['watch_next'], 'research_only': True}
        results.append((plan, result))
    created = 0
    with connect() as c:
        c.execute('BEGIN IMMEDIATE'); require_business_unlocked(c)
        if _config(c) != config: return {'state': 'configuration_changed', 'created': 0}
        from app.services.core_observation_alerts import _record
        for plan, result in results:
            if c.execute('SELECT 1 FROM core_observation_auction_result WHERE target_date=? AND instrument_id=?', (day, plan['instrument_id'])).fetchone(): continue
            identifier = new_id('core-auction-result')
            c.execute('INSERT INTO core_observation_auction_result VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                (identifier, plan['plan_id'], day, plan['instrument_id'], result['source_snapshot_id'], result['source_sha256'],
                 result['state'], result['observed_at_ms'] or stamp, stamp, digest(result), dumps(result)))
            event = {'type': 'auction_comparison' if result['comparison_allowed'] else 'auction_data_status',
                'severity': 'risk' if result['state'] in ('below_reference', 'negative_open') else 'watch' if result['state'] in ('above_reference', 'positive_open') else 'info' if result['comparison_allowed'] else 'data',
                'title': f'{plan["name"]} · {result["label"]}', 'detail': result['summary'], 'watch_next': result['watch_next'],
                'evidence': {'plan_id': plan['plan_id'], 'plan_sha256': plan['content_sha256'], 'basis_date': plan['basis_date'],
                    'source_snapshot_id': result['source_snapshot_id'], 'source_sha256': result['source_sha256'],
                    'actual': result['actual'], 'state': result['state'], 'comparison_allowed': result['comparison_allowed'],
                    'source_label': '原冻结预案与真实竞价终态对照' if result['comparison_allowed'] else '竞价资料状态',
                    'evidence_strength': 'terminal_auction' if result['comparison_allowed'] else 'data_status'},
                'dedupe_key': f'core-auction:{day}:{plan["instrument_id"]}'}
            _record(c, day, event, source_key=f'core-auction-plan:{plan["plan_id"]}', stamp=stamp, candidate=plan)
            created += 1
    return {'state': 'ready', 'created': created}
