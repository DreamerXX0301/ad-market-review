"""Pure, sampled intraday observations against already-frozen raw-price levels.

This module never reads a database or requests quotes. A snapshot is a point in
time, so cumulative daily highs/lows cannot prove an intervening price path.
These observations deliberately do not change any existing closing-price rule.
"""
from copy import deepcopy
from collections import Counter
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import math
import re


LEGACY_VERSION = 'intraday-monitor-rules-v3'
V4 = 'intraday-monitor-rules-v4'
VERSION = 'intraday-monitor-rules-v5'
CONFIRMED_VERSIONS = (V4, VERSION)
CHINA = timezone(timedelta(hours=8))
SLOTS = tuple(
    f'{minute // 60:02d}:{minute % 60:02d}'
    for start, end in ((570, 690), (790, 900))
    for minute in range(start, end + 1, 10)
)
SLOT_POSITIONS = {slot: index for index, slot in enumerate(SLOTS)}
CONTINUOUS_SAMPLES = 2
BUFFER_ABSOLUTE = 0.01
BUFFER_RATIO = 0.001
SOURCE_CLOCK_SKEW_MS = 5000
KINDS = {'support', 'resistance'}
SOURCES = {'manual_line', 'automatic_zone'}
OPPORTUNITY_TYPES = frozenset(('support_reclaim', 'pressure_breakout', 'breakout_pullback'))
CONFIRMATION_TYPES = OPPORTUNITY_TYPES - {'support_reclaim'}
TYPES = OPPORTUNITY_TYPES | {'touch_support', 'support_breakdown', 'pressure_fallback', 'risk_breakdown'}
WEAKNESS = {
    'support': ('support_breakdown', '盘中跌破支撑', 'lower'),
    'resistance': ('pressure_fallback', '盘中冲高回落', 'upper'),
}
TITLES = {
    'touch_support': '盘中采样触及支撑',
    'support_reclaim': '盘中回踩支撑后连续站回',
    'support_breakdown': '盘中采样支撑失守',
    'pressure_breakout': '盘中连续两档站上压力',
    'breakout_pullback': '突破回踩企稳',
    'pressure_fallback': '盘中采样回落压力区',
    'risk_breakdown': '盘中采样风险线失守',
}


def _day(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def _number(value):
    try:
        return type(value) in (int, float) and value > 0 and math.isfinite(value)
    except OverflowError:
        return False


def _stamp_day(value):
    if not _number(value):
        return None
    try:
        return datetime.fromtimestamp(value / 1000, CHINA).date().isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def _empty_state(trade_date, slot_key, version):
    return {'version': version, 'trade_date': trade_date, 'slot_key': slot_key,
            'levels': {}, 'last_quote': None, 'weakness': None}


def _quote_view(quote):
    return {key: deepcopy(quote.get(key)) for key in (
        'instrument_id', 'latest_price', 'received_at_ms', 'source_time_ms',
        'quality', 'price_basis', 'trade_date', 'valid', 'change_pct')}


def _price_evidence(quote):
    prices = {f'{key}_price': quote[key] if _number(quote.get(key)) else None
              for key in ('open', 'high', 'low')}
    high, price = prices['high_price'], quote['latest_price']
    volume, turnover = quote.get('volume'), quote.get('turnover')
    vwap = turnover / volume if _number(turnover) and _number(volume) else None
    previous_close = quote.get('previous_close')
    return {**prices, 'previous_close': previous_close if _number(previous_close) else None,
            'vwap': vwap if _number(vwap) else None,
            'upper_wick_ratio': (high - price) / high if high is not None and high >= price else None}


def _level_error(level, trade_date):
    if not isinstance(level, dict):
        return '冻结价位格式无效'
    if not isinstance(level.get('key'), str) or not level['key'].strip():
        return '冻结价位缺少带版本的规则标识'
    if level.get('kind') not in KINDS or level.get('source_kind') not in SOURCES:
        return '冻结价位类型或来源未能核验'
    if not isinstance(level.get('source_id'), str) or not level['source_id']:
        return '冻结价位缺少来源标识'
    revision = level.get('revision')
    if (isinstance(revision, bool) or not isinstance(revision, (str, int))
            or isinstance(revision, int) and revision < 0
            or isinstance(revision, str) and not revision.strip()):
        return '冻结价位版本无效'
    if not _number(level.get('lower')) or not _number(level.get('upper')) or level['lower'] > level['upper']:
        return '冻结价位区间无效'
    if level.get('price_basis') != 'none':
        return '盘中规则只接受已换算到观察日的原价位'
    if not _day(level.get('baseline_date')) or level['baseline_date'] > trade_date:
        return '冻结价位基准日无效或晚于观察日'
    if not isinstance(level.get('evidence', {}), dict):
        return '冻结价位依据格式无效'
    return None


def _signature(level):
    values = {key: level.get(key) for key in (
        'kind', 'source_kind', 'source_id', 'revision', 'lower', 'upper',
        'baseline_date', 'price_basis')}
    return hashlib.sha256(json.dumps(values, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def level_buffer(lower, upper):
    return max(BUFFER_ABSOLUTE, (lower + upper) / 2 * BUFFER_RATIO)


def pressure_confirmation_buffer(upper):
    return max(.02, upper * .003)


def _position(price, lower, upper, buffer):
    if lower <= price <= upper:
        return 'inside'
    if price < lower - buffer:
        return 'below'
    if price > upper + buffer:
        return 'above'
    return 'buffer'


def _volume_evidence(quote, slot_key, average):
    cumulative = quote.get('volume')
    if not (_number(cumulative) or type(cumulative) in (int, float) and cumulative == 0):
        cumulative = None
    average = average if _number(average) else None
    elapsed = SLOT_POSITIONS[slot_key] * 10 / 240
    share = cumulative / average if cumulative is not None and average else None
    pace = 'unknown' if share is None else 'pace_matched' if share >= elapsed else 'pace_below'
    return {'cumulative_volume': cumulative, 'prev_5d_avg_volume': average,
            'daily_volume_share': share, 'elapsed_ratio': elapsed, 'volume_pace': pace}


def _weakening(kind, before, position):
    return (kind == 'support' and before in ('inside', 'above') and position == 'below'
            or kind == 'resistance' and before == 'above' and position in ('inside', 'below'))


def _confirmation_inputs(quote, prices, volume, context):
    fields = (('open_price', '今开'), ('high_price', '日高'), ('low_price', '日低'),
              ('vwap', '均价所需累计成交量额'), ('previous_close', '前收'))
    missing = [label for key, label in fields if prices[key] is None]
    if volume['prev_5d_avg_volume'] is None:
        missing.append('近5日可比均量')
    source_sha = quote.get('source_sha256')
    comparison = quote.get('previous_close_comparison')
    reference = comparison.get('published_previous_close') if isinstance(comparison, dict) else None
    if (not context or not isinstance(source_sha, str) or not re.fullmatch(r'[0-9a-f]{64}', source_sha)
            or quote.get('source_time_ms') is None or not _number(reference)):
        missing.append('冻结代际、来源或前收核验')
    if missing:
        return '待核验：' + '、'.join(missing)
    if abs(reference - prices['previous_close']) > .005 + 1e-9:
        return '来源前收与冻结原价不可比'
    low, high = prices['low_price'], prices['high_price']
    if prices['upper_wick_ratio'] is None or any(
            not low - .005 <= prices[key] <= high + .005 for key in ('open_price', 'vwap')):
        return '今开、均价或最新价与采样日内高低范围不一致'
    return None


def _comparable_samples(last, current):
    return all(last.get(key) == current.get(key) for key in ('quality', 'previous_close', 'open_price')) and all(
        _number(last.get(key)) and _number(current.get(key)) and current[key] >= last[key]
        for key in ('volume', 'turnover'))


def evaluate_snapshot(levels, quote, previous_state=None, *, trade_date, slot_key, prev_5d_avg_volume=None,
                      setup_stage='no_setup', ma10=None, rules_version=VERSION, context=None):
    """Evaluate valid raw-price samples in trading-slot order.

    A gap or buffer sample interrupts the two-slot confirmation. Earlier
    qualifying samples still count within the same day and level identity.
    """
    if rules_version not in (LEGACY_VERSION, *CONFIRMED_VERSIONS):
        raise ValueError('盘中监控规则版本不受支持')
    strict = rules_version in CONFIRMED_VERSIONS
    prior = deepcopy(previous_state) if isinstance(previous_state, dict) else _empty_state(trade_date, slot_key, rules_version)
    symbol = quote.get('instrument_id') if isinstance(quote, dict) else None

    def unknown(reason):
        if strict:
            prior.update(continuity='interrupted', confirmation_reason=reason)
        return {'state': prior, 'observations': [], 'unknowns': [
            {'instrument_id': symbol, 'rule_key': None, 'slot_key': slot_key, 'reason': reason}]}

    if not _day(trade_date) or slot_key not in SLOT_POSITIONS:
        return unknown('观察交易日或十分钟交易时隙无效')
    if not isinstance(levels, list):
        return unknown('冻结价位列表无效')
    if not isinstance(quote, dict) or quote.get('valid') is not True:
        return unknown((quote.get('reason') if isinstance(quote, dict) else None) or '本次没有可核验的盘中报价')
    if not isinstance(symbol, str) or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)', symbol):
        return unknown('盘中报价缺少明确的个股标识')
    if quote.get('price_basis') != 'none' or not _number(quote.get('latest_price')):
        return unknown('盘中最新价或原价口径未能核验')
    if quote.get('trade_date', None if strict else trade_date) != trade_date or _stamp_day(quote.get('received_at_ms')) != trade_date:
        return unknown('盘中报价交易日与本次观察日不一致')
    source_time = quote.get('source_time_ms')
    if quote.get('quality') not in ('quote_time', 'batch_time_only'):
        return unknown('盘中报价时间质量未能核验')
    if quote['quality'] == 'quote_time' and source_time is None:
        return unknown('逐股报价缺少来源时间')
    if source_time is not None and _stamp_day(source_time) != trade_date:
        return unknown('盘中来源时间与本次交易日不一致')
    if source_time is not None and source_time > quote['received_at_ms'] + SOURCE_CLOCK_SKEW_MS:
        return unknown('来源时间晚于本地接收时间，不能确认采样顺序')

    last = prior.get('last_quote')
    same_day = prior.get('version') == rules_version and prior.get('trade_date') == trade_date
    same_stock = isinstance(last, dict) and last.get('instrument_id') == symbol
    old_slot = SLOT_POSITIONS.get(prior.get('slot_key'))
    if same_day and same_stock and old_slot is not None:
        if SLOT_POSITIONS[slot_key] <= old_slot:
            return unknown('重复或倒序交易时隙不重复判断')
        if quote['received_at_ms'] <= (last.get('received_at_ms') or 0):
            return unknown('本地接收时间未前进，不能确认采样顺序')
        if source_time is not None and last.get('source_time_ms') is not None and source_time <= last['source_time_ms']:
            return unknown('来源时间重复或倒退，不能把旧报价当作新采样')
    same_session = (same_day and same_stock and
                    (not strict or prior.get('context') == context and last.get('quality') == quote['quality']))
    continuous = bool(same_session and old_slot is not None and SLOT_POSITIONS[slot_key] == old_slot + 1)
    if strict:
        continuous = continuous and slot_key != '13:10' and prior.get('continuity') != 'interrupted'
    old_levels = prior.get('levels') if same_session and isinstance(prior.get('levels'), dict) else {}
    weakness = prior.get('weakness') if same_session else None
    weakness_key = prior.get('weakness_rule_key') if weakness else None
    state = _empty_state(trade_date, slot_key, rules_version)
    price = quote['latest_price']
    price_evidence = _price_evidence(quote)
    volume_evidence = _volume_evidence(quote, slot_key, prev_5d_avg_volume)
    low, high = price_evidence['low_price'], price_evidence['high_price']
    vwap, opening, wick = (price_evidence[key] for key in ('vwap', 'open_price', 'upper_wick_ratio'))
    previous_close = price_evidence['previous_close']
    ma10 = ma10 if _number(ma10) else None
    prior_low = prior.get('session_low') if same_session else None
    session_low = min(price, low or price, prior_low or price)
    state['session_low'] = session_low
    state['last_quote'] = {**_quote_view(quote), **price_evidence, 'trade_date': trade_date}
    inputs_reason = None
    if strict:
        state['context'] = context
        state['last_quote'].update({key: deepcopy(quote.get(key)) for key in (
            'volume', 'turnover', 'source_sha256', 'previous_close_comparison')})
        inputs_reason = _confirmation_inputs(quote, price_evidence, volume_evidence, context)
        continuous = continuous and _comparable_samples(last, state['last_quote'])
        state['confirmation_reason'] = inputs_reason
    state['continuity'] = 'continuous' if continuous else 'reseeded'
    above_vwap = vwap is None or price >= vwap
    tight_wick = wick is not None and wick <= .015
    above_open = opening is None or price >= opening
    volume_pass = volume_evidence['prev_5d_avg_volume'] is None or volume_evidence['volume_pace'] == 'pace_matched'
    rebound_pass = (above_open and volume_pass and (ma10 is None or price >= ma10)
                    and (previous_close is None or price >= previous_close * 1.01))
    breakout_floor = previous_close * 1.015 if previous_close is not None else None
    # Recheck the prior price against the current frozen previous close.
    continuous_pressure = continuous and (breakout_floor is None or
                                          _number(last.get('latest_price')) and last['latest_price'] >= breakout_floor)
    observations, unknowns = [], []
    keys = [level['key'] for level in levels if isinstance(level, dict) and isinstance(level.get('key'), str)]
    duplicate_keys = {key for key, count in Counter(keys).items() if count > 1}
    seen = set()
    for level in levels:
        key = level.get('key') if isinstance(level, dict) and isinstance(level.get('key'), str) else None
        error = _level_error(level, trade_date)
        if key in duplicate_keys:
            error = '冻结价位规则标识重复，不能任取一条判断'
        if error:
            if key not in seen:
                unknowns.append({'instrument_id': symbol, 'rule_key': key, 'slot_key': slot_key, 'reason': error})
            seen.add(key)
            continue
        lower, upper = level['lower'], level['upper']
        buffer = level_buffer(lower, upper)
        position = _position(price, lower, upper, buffer)
        signature = _signature(level)
        old = old_levels.get(key, {})
        if not isinstance(old, dict) or old.get('signature') != signature:
            old = {}
        kind = level['kind']
        before = old.get('position')
        if weakness_key == key and (not old or position == 'above'):
            weakness, weakness_key = None, None
        if _weakening(kind, before, position):
            code, label, reference = WEAKNESS[kind]
            weakness = {'code': code, 'label': label, 'slot_key': slot_key,
                        'observed_at_ms': quote['received_at_ms'],
                        'level_label': level.get('label') or label, 'reference_price': level[reference]}
            weakness_key = key
        sample = {'slot_key': slot_key, 'position': position, 'quote': state['last_quote']}
        qualifying = old.get('qualifying_sample')
        retest = old.get('retest_sample')
        breakout = old.get('breakout_sample')
        deep_after_approach = old.get('deep_after_approach', False)
        retest_broken = old.get('retest_broken', False)
        pressure_buffer = pressure_confirmation_buffer(upper)
        retest_floor = upper - buffer
        if kind == 'resistance':
            new_low_below = (low is not None and low < lower - buffer
                             and (prior_low is None or low < prior_low))
            fell_below = new_low_below or position == 'below' and before in ('inside', 'above')
            deep_after_approach |= bool(qualifying and fell_below)
            new_low_below_retest = low is not None and low < retest_floor and (prior_low is None or low < prior_low)
            retest_broken |= bool(breakout and (price < retest_floor or new_low_below_retest))
            if (breakout and not retest_broken and retest is None and (not strict or inputs_reason is None)
                    and retest_floor <= price <= upper * 1.006
                    and price < breakout['quote']['latest_price']):
                retest = sample
            if (not strict and breakout is None and position == 'above' and high is not None and high >= upper * 1.006
                    and not new_low_below):
                breakout = sample
            if position in ('inside', 'below'):
                qualifying = sample
        else:
            if position == 'inside':
                qualifying = sample
            retest_broken = session_low < retest_floor
            prior_breakout = level.get('evidence', {}).get('prior_breakout')
            if strict and not (isinstance(prior_breakout, dict) and _day(prior_breakout.get('date'))
                               and prior_breakout['date'] <= level['baseline_date']
                               and _number(prior_breakout.get('close')) and prior_breakout['close'] > upper):
                prior_breakout = None
            if setup_stage != 'breakout_pullback' or not prior_breakout:
                retest = None
            elif (not retest_broken and (not strict or inputs_reason is None) and retest_floor <= price <= upper * 1.005
                    and (retest is None or position != 'above')):
                retest = sample

        pressure_above = (kind == 'resistance' and price >= upper + pressure_buffer
                          and above_open and above_vwap and tight_wick
                          and (breakout_floor is None or price >= breakout_floor))
        retest_above = (retest is not None and retest is not sample and not retest_broken
                        and position == 'above' and vwap is not None and above_vwap and tight_wick)
        if strict:
            pressure_above = pressure_above and inputs_reason is None
            retest_above = (retest_above and inputs_reason is None and above_open and ma10 is not None
                            and price >= ma10 and previous_close is not None and price >= previous_close * 1.01)
        streak = 1 + (old.get('above_streak', 0) if continuous else 0) if position == 'above' else 0
        pressure_streak = 1 + (old.get('pressure_streak', 0) if continuous_pressure else 0) if pressure_above else 0
        retest_streak = 1 + (old.get('retest_streak', 0) if continuous else 0) if retest_above else 0
        current = {
            'signature': signature, 'position': before if position == 'buffer' else position,
            'observed_position': position, 'qualifying_sample': qualifying, 'above_streak': streak,
            'pressure_streak': pressure_streak, 'deep_after_approach': deep_after_approach,
            'breakout_sample': breakout, 'retest_sample': retest, 'retest_broken': retest_broken,
            'retest_streak': retest_streak, 'emitted': old.get('emitted', []),
        }
        state['levels'][key] = current
        opening_sample = None
        if rules_version == VERSION and kind == 'resistance' and continuous:
            # Carry the verified first quote only across the two opening comparisons.
            # The cumulative low has no timestamp within a sampling interval.
            if (slot_key == '09:40' and pressure_above and prior.get('confirmation_reason') is None
                    and opening <= upper and quote['previous_close_comparison']['published_previous_close'] <= upper
                    and (before == 'above' or before == 'below' and deep_after_approach)):
                current['opening_sample'] = {'slot_key': '09:30', 'position': before, 'quote': last}
            elif (slot_key == '09:50' and pressure_streak >= CONTINUOUS_SAMPLES and volume_pass
                  and low == last['low_price']):
                opening_sample = old.get('opening_sample')
        event = None
        if slot_key >= '09:50':
            if retest_streak >= CONTINUOUS_SAMPLES and rebound_pass:
                event, qualifying = 'breakout_pullback', retest
            elif (kind == 'resistance' and qualifying and not deep_after_approach and not retest_broken
                  and retest is None and pressure_streak >= CONTINUOUS_SAMPLES and volume_pass):
                event = 'pressure_breakout'
            elif opening_sample is not None:
                event, qualifying = 'pressure_breakout', opening_sample
            elif (kind == 'support' and qualifying and (retest is None or retest_broken)
                  and streak >= CONTINUOUS_SAMPLES
                  and (strict or rebound_pass and above_vwap and wick is not None and wick <= .02)):
                event = 'support_reclaim'
        if strict:
            if event == 'support_reclaim':
                current['support_observation'] = {'approach': qualifying, 'previous': last, 'current': sample}
                event = None
            if event == 'pressure_breakout' and breakout is None and opening_sample is None:
                breakout = current['breakout_sample'] = sample
            confirmations = {}
            for name, passing in (('pressure_breakout', pressure_streak >= CONTINUOUS_SAMPLES and volume_pass),
                                  ('breakout_pullback', retest_streak >= CONTINUOUS_SAMPLES and rebound_pass)):
                previous = old.get('confirmations', {}).get(name)
                if name == event or (previous and passing):
                    confirmations[name] = 'active'
                elif previous:
                    confirmations[name] = ('faded' if price <= upper or previous == 'faded' else
                                           'pending' if inputs_reason or not continuous or previous == 'pending' else 'active')
            current['confirmations'] = confirmations
            current['confirmation_reason'] = (
                None if event in CONFIRMATION_TYPES else inputs_reason
                or ('完整日线MA10待核验' if retest is not None and ma10 is None else None)
                or ('确认档量能未达近5日节奏' if not volume_pass else None)
                or ('支撑回收仅作观察' if 'support_observation' in current else '等待同一时段的连续有效量价与同位依据'))
        if event and event not in current['emitted'] and not (
                not strict and kind == 'support' and any(item in current['emitted'] for item in ('support_reclaim', 'breakout_pullback'))):
            current['emitted'] = [*current['emitted'], event]
            evidence = {
                'rules_version': rules_version, 'sampling_only': True, 'quality': quote['quality'],
                'baseline_date': level['baseline_date'], 'price_basis': 'none',
                'level_evidence': deepcopy(level.get('evidence', {})),
                'qualifying_sample': deepcopy(qualifying),
                'previous_slot_key': prior['slot_key'],
                'previous_sample': deepcopy(last), 'current_sample': deepcopy(state['last_quote']),
                'previous_position': before, 'position': position,
                'touch_observed': qualifying['position'] == 'inside',
                'approach': qualifying['position'],
                'breakout_sample': deepcopy(breakout) if event == 'breakout_pullback' else None,
                'setup_stage': setup_stage,
                'ma10': ma10,
                'parameters': {'buffer_absolute': BUFFER_ABSOLUTE, 'buffer_ratio': BUFFER_RATIO,
                               'applied_buffer': buffer, 'inside_uses_original_bounds': True,
                               'pressure_buffer': pressure_buffer,
                               'source_clock_skew_ms': SOURCE_CLOCK_SKEW_MS,
                               'continuous_samples': CONTINUOUS_SAMPLES},
                **price_evidence, **volume_evidence,
            }
            if strict:
                evidence.update(confirmation='confirmed', context=context, level_signature=signature,
                                confirmation_reason=current['confirmation_reason'])
            if opening_sample is not None:
                first_above = opening_sample['position'] == 'above'
                evidence.update(
                    opening_path='first_quote_above_pressure' if first_above else 'below_to_above_pressure',
                    opening_sample=deepcopy(opening_sample),
                    reason=('首档已越过压力，09:30 报价在压力区上方' if first_above else '早盘下侧转强，09:30 报价在压力区下方')
                        + '。前收和今开均不高于上沿。09:40 和 09:50 连续两档确认，两档累计日低相同。档内高低价与越线的先后未知。')
            observations.append({
                'instrument_id': symbol, 'trade_date': trade_date, 'slot_key': slot_key,
                'type': event, 'phase': 'observed', 'episode': slot_key,
                'observed_at_ms': quote['received_at_ms'], 'source_time_ms': source_time,
                'price': quote['latest_price'], 'lower': level['lower'], 'upper': level['upper'],
                'source_kind': level['source_kind'], 'source_id': level['source_id'],
                'rule_key': key, 'label': level.get('label') or TITLES[event], 'title': TITLES[event],
                'revision': level['revision'], 'sampling_only': True, 'evidence': evidence,
            })
    if weakness_key in state['levels']:
        state.update(weakness=weakness, weakness_rule_key=weakness_key)
    return {'state': state, 'observations': observations, 'unknowns': unknowns}


def merge_observations(observations):
    """Group compatible sampled reasons without discarding any source evidence.

    Intersecting bounds keep unrelated price levels in separate groups.
    """
    valid, seen = [], set()
    for item in observations:
        if (not isinstance(item, dict) or item.get('type') not in TYPES
                or item.get('phase') not in ('observed', 'holding')
                or not isinstance(item.get('instrument_id'), str)
                or not _number(item.get('lower')) or not _number(item.get('upper'))
                or item['lower'] > item['upper']):
            continue
        identity = (item.get('instrument_id'), item.get('trade_date'), item.get('rule_key'),
                    item.get('revision'), item.get('type'), item.get('phase'),
                    item.get('episode'), item.get('observed_at_ms'))
        if identity in seen:
            continue
        seen.add(identity)
        valid.append(deepcopy(item))
    valid.sort(key=lambda item: (
        item['instrument_id'], str(item.get('trade_date') or ''), item['type'], item['phase'],
        item['lower'], item['upper'], str(item.get('rule_key') or ''), item.get('observed_at_ms') or 0))
    groups = []
    for item in valid:
        group = next((group for group in groups
                      if (group['instrument_id'], group.get('trade_date'), group['type'], group['phase'])
                      == (item['instrument_id'], item.get('trade_date'), item['type'], item['phase'])
                      and max(group['lower'], item['lower']) <= min(group['upper'], item['upper'])), None)
        if group is None:
            group = {key: deepcopy(item.get(key)) for key in (
                'instrument_id', 'trade_date', 'type', 'phase', 'episode', 'observed_at_ms',
                'source_time_ms', 'price', 'lower', 'upper', 'title')}
            group.update(sources=[], sampling_only=True)
            groups.append(group)
        group['lower'] = max(group['lower'], item['lower'])
        group['upper'] = min(group['upper'], item['upper'])
        group['episode'] = min(str(group.get('episode') or item.get('episode') or ''), str(item.get('episode') or ''))
        group['sources'].append(item)
        times = [source['observed_at_ms'] for source in group['sources'] if _number(source.get('observed_at_ms'))]
        group['first_observed_at_ms'] = min(times) if times else None
        group['last_observed_at_ms'] = max(times) if times else None
    return groups
