"""Pure same-session sampling clues; no prices, tasks, files or SQL are fetched.

A provider batch clock dates a response, not every security's quote. Batch-only
clues therefore describe two retained readings and explicitly leave the
security clock unverified. Even security-timed pairs do not prove what happened
between samples, a repaired daily structure, or a tradable signal.
"""
from __future__ import annotations

from datetime import date, datetime
import math
import re
from zoneinfo import ZoneInfo
from app.services.core_observation_sample_clock import SOURCE_BOUNDARY_TOLERANCE_MS, source_clock_lower_bound

VERSION = 'core-observation-price-clues-v1'
CHINA = ZoneInfo('Asia/Shanghai')
TYPES = frozenset(('price_reclaim_clue', 'price_loss_clue', 'price_low_risk_clue'))
SYMBOL = re.compile(r'(?:(?:000|001|002|003)\d{3}\.SZ|(?:600|601|603|605)\d{3}\.SH)')
HALF_TICK = .005


def _price(value):
    try:
        return type(value) in (int, float) and math.isfinite(value) and value > 0
    except OverflowError:
        return False


def _stamp(value):
    return type(value) is int and value > 0


def _day(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def _slot_start(day, slot):
    if not _day(day) or not isinstance(slot, str) or not re.fullmatch(r'\d{2}:\d{2}', slot):
        return None
    try:
        hour, minute = map(int, slot.split(':'))
        minutes = hour * 60 + minute
        if not (0 <= minute < 60 and (570 <= minutes < 690 or 780 <= minutes < 900)):
            return None
        return int(datetime.fromisoformat(f'{day}T{slot}:00').replace(tzinfo=CHINA).timestamp() * 1000)
    except (ValueError, OverflowError):
        return None


def _fmt(value):
    return f'{value:.2f}'


def _side(price, reference):
    if price > reference + HALF_TICK:
        return 'above'
    if price < reference - HALF_TICK:
        return 'below'
    return 'at'


def _dedupe(day, symbol, source, kind):
    # Per type/security/source/day is intentionally stricter than per-reference
    # throttling. A plan edit or re-enable cannot replay the same day's clue.
    return VERSION + ':' + day + ':' + symbol + ':' + source + ':' + kind


def _reference(kind, price, quote, sample):
    return {'kind': kind, 'price': price, 'trade_date': sample['trade_date'],
            'instrument_id': sample['instrument_id'], 'source_id': sample['source_id'],
            'price_basis': 'none', 'formed_at_ms': quote['received_at_ms'],
            'source_time_ms': quote['source_time_ms'], 'quote_time_ms': quote.get('quote_time_ms')}


def _safe_reference(value, identity, observed):
    if not isinstance(value, dict):
        return None
    if (value.get('kind') not in ('previous_close', 'open', 'observed_high', 'observed_low')
            or not _price(value.get('price')) or value.get('price_basis') != 'none'
            or not _stamp(value.get('formed_at_ms')) or value['formed_at_ms'] > observed
            or not _stamp(value.get('source_time_ms'))
            or value.get('quote_time_ms') is not None and not _stamp(value['quote_time_ms'])
            or any(value.get(key) != identity[key] for key in ('trade_date', 'instrument_id', 'source_id'))):
        return None
    try:
        formed = datetime.fromtimestamp(value['formed_at_ms'] / 1000, CHINA)
        if formed.date().isoformat() != identity['trade_date']:
            return None
        start = _slot_start(identity['trade_date'], formed.strftime('%H:%M'))
        if (start is None or not start <= value['formed_at_ms'] < start + 20000
                or not source_clock_lower_bound(start) <= value['source_time_ms'] < start + 20000
                or value['source_time_ms'] > value['formed_at_ms'] + SOURCE_BOUNDARY_TOLERANCE_MS
                or value.get('quote_time_ms') is not None and (not source_clock_lower_bound(start) <= value['quote_time_ms'] < start + 20000
                    or value['quote_time_ms'] > min(value['source_time_ms'], value['formed_at_ms']))):
            return None
    except (ValueError, OverflowError, OSError):
        return None
    return {key: value.get(key) for key in ('kind', 'price', 'trade_date', 'instrument_id', 'source_id',
            'price_basis', 'formed_at_ms', 'source_time_ms', 'quote_time_ms')}


def _proof(quote, scheduled):
    return {'latest_price': quote['latest_price'], 'scheduled_at_ms': scheduled,
            'source_time_ms': quote['source_time_ms'], 'received_at_ms': quote['received_at_ms'],
            'quote_time_ms': quote.get('quote_time_ms')}


def _safe_proof(value, identity, slot):
    if not isinstance(value, dict):
        return None
    scheduled = _slot_start(identity['trade_date'], slot)
    if scheduled is None or value.get('scheduled_at_ms') != scheduled or not _price(value.get('latest_price')):
        return None
    source, received, own = (value.get(k) for k in ('source_time_ms', 'received_at_ms', 'quote_time_ms'))
    if (not _stamp(source) or not _stamp(received) or not source_clock_lower_bound(scheduled) <= source < scheduled + 20000
            or not scheduled <= received < scheduled + 20000 or source > received + SOURCE_BOUNDARY_TOLERANCE_MS
            or own is not None and (not _stamp(own) or not source_clock_lower_bound(scheduled) <= own < scheduled + 20000
                or own > min(source, received))):
        return None
    return {key: value.get(key) for key in ('latest_price', 'scheduled_at_ms', 'source_time_ms', 'received_at_ms', 'quote_time_ms')}


def _run(value):
    return value if type(value) is int and 0 <= value <= 2 else 0


def _event(kind, reference, first, second, identity, name, observed, strength, capture_context):
    names = {'previous_close': '当日来源前收参照', 'open': '当日开盘参照',
             'observed_high': '此前已采样盘中高点参照', 'observed_low': '此前已采样盘中低点'}
    label = names[reference['kind']]
    price = _fmt(reference['price'])
    pairs = f'{_fmt(first["latest_price"])}、{_fmt(second["latest_price"])}'
    batch = strength == 'batch_time_only'
    if kind == 'price_reclaim_clue':
        title = f'两批采样价位于{label}上方' if batch else f'采样价收复{label}'
        summary = f'此前记录过参照下方读数，相邻两批采样价{pairs}均高于{price}元。'
        watch = ['核对证券报价时刻及后续有效读数，观察能否仍在该参照上方；日线原失败与新修复另行核验。']
    elif kind == 'price_loss_clue':
        title = f'收复线索后，两批采样价回到参照下方' if batch else '采样价再次低于盘中参照'
        summary = f'本轮已有收复观察线索，随后相邻两批采样价{pairs}均低于{label}{price}元。'
        watch = ['先复核原参照下方读数是否有效，再看后续能否重新收复；不把本条提醒当作已成交或日线结构失效。']
    else:
        title = '两批采样价低于此前盘中低点' if batch else '采样价低于此前已采样盘中低点'
        summary = f'相邻两批采样价{pairs}均低于此前已冻结的同日采样低点{price}元。'
        watch = ['核对当前有效报价与低点变化，观察下探风险；该同日参照不是此前五日结构低点。']
    if batch:
        title += '（时刻待核验）'
        boundary = '证券报价时刻未知；这里只记录两批来源读数，不能证明证券价格真实先后、连续承接或修复保持。'
    else:
        boundary = '两个有效证券时刻只证明这两次采样读数，不能证明期间连续承接或旧结构已修复。'
    return {'type': kind, 'severity': 'risk' if kind != 'price_reclaim_clue' else 'watch',
            'title': title, 'detail': (name + '：' if name else '') + summary + ' ' + boundary,
            'watch_next': watch, 'dedupe_key': _dedupe(identity['trade_date'], identity['instrument_id'], identity['source_id'], kind),
            'evidence': {'evidence_strength': strength, 'capture_context': capture_context, 'source_label': '扶摇盘中快照' if identity['source_id'] == 'fuyao' else '盘中采样来源',
                'basis_date': identity['trade_date'], 'observed_at_ms': observed,
                'quote_time_ms': second['quote_time_ms'], 'source_time_ms': second['source_time_ms'],
                'received_at_ms': second['received_at_ms'], 'reference_price': reference['price'],
                'reference_at_ms': reference['formed_at_ms'], 'reference_kind': reference['kind'],
                'reference': dict(reference), 'samples': [dict(first), dict(second)], 'summary': summary,
                'security_time_verified': not batch, 'minute_signals_verified': False,
                'signal_status': 'observation_only', 'notice': boundary}}


def evaluate_alert_sample(quote, sample_state, previous_state=None, *, context=None):
    """Return a bounded state and at most three observation-only event records.

    ``context.capture_context`` binds the head, source and calendar digests;
    ``context.observed_at_ms`` is required and must belong to this capture's
    minute. The saved validity flag cannot turn historical replay into a new
    notification. Missing/late/reordered clocks break runs, while accepted
    clock high-water marks and same-day emitted types survive these breaks.
    """
    quote = quote if isinstance(quote, dict) else {}
    sample = sample_state if isinstance(sample_state, dict) else {}
    previous = previous_state if isinstance(previous_state, dict) else {}
    context = context if isinstance(context, dict) else {}
    capture_context = context.get('capture_context')
    capture_valid = isinstance(capture_context, str) and bool(re.fullmatch(r'[a-f0-9]{64}', capture_context))
    identity = {key: sample.get(key) for key in ('trade_date', 'instrument_id', 'source_id')}
    same_day = (previous.get('version') == VERSION
                and all(previous.get(key) == identity[key] for key in identity))
    prior = previous if same_day else {}
    emitted = sorted({v for v in prior.get('emitted', []) if isinstance(v, str)} & TYPES) if isinstance(prior.get('emitted'), list) else []
    state = {'version': VERSION, **identity, 'config_revision': sample.get('config_revision'),
             'plan_signature': sample.get('plan_signature'), 'capture_context': capture_context if capture_valid else None, 'valid': False, 'reason': None,
             'slot_key': sample.get('slot_key'), 'clock_quality': 'unknown',
             'last_source_time_ms': prior.get('last_source_time_ms') if _stamp(prior.get('last_source_time_ms')) else None,
             'last_received_at_ms': prior.get('last_received_at_ms') if _stamp(prior.get('last_received_at_ms')) else None,
             'last_quote_time_ms': prior.get('last_quote_time_ms') if _stamp(prior.get('last_quote_time_ms')) else None,
             'reference': None, 'low_reference': None, 'anchor_fields': {}, 'seen_below': False, 'reclaimed': False,
             'above_run': 0, 'below_run': 0, 'low_run': 0, 'last_sample': None, 'emitted': emitted}
    observed = context.get('observed_at_ms')
    scheduled = _slot_start(identity['trade_date'], sample.get('slot_key'))
    revision, signature = sample.get('config_revision'), sample.get('plan_signature')
    reason = None
    if (not _day(identity['trade_date']) or not isinstance(identity['instrument_id'], str)
            or not SYMBOL.fullmatch(identity['instrument_id']) or not isinstance(identity['source_id'], str)
            or not re.fullmatch(r'[a-z0-9-]{1,60}', identity['source_id']) or type(revision) is not int or revision < 1
            or not isinstance(signature, str) or not 1 <= len(signature) <= 200 or scheduled is None):
        reason = 'invalid_sample_identity'
    elif not capture_valid:
        reason = 'invalid_capture_context'
    elif not _stamp(observed) or not scheduled <= observed < scheduled + 60000:
        reason = 'not_current_sample_minute'
    elif (sample.get('valid') is not True or quote.get('valid') is not True
            or any(quote.get(key) != identity[key] for key in identity) or quote.get('price_basis') != 'none'
            or not _price(quote.get('latest_price'))):
        reason = 'invalid_quote'
    source, received, own = (quote.get(key) for key in ('source_time_ms', 'received_at_ms', 'quote_time_ms'))
    if reason is None and (not _stamp(source) or not _stamp(received)
            or not source_clock_lower_bound(scheduled) <= source < scheduled + 20000 or not scheduled <= received < scheduled + 20000
            or source > min(received + SOURCE_BOUNDARY_TOLERANCE_MS, observed + SOURCE_BOUNDARY_TOLERANCE_MS) or received > observed):
        reason = 'invalid_batch_clock'
    if reason is None and own is not None and (not _stamp(own) or not source_clock_lower_bound(scheduled) <= own < scheduled + 20000
            or own > min(source, received, observed)):
        reason = 'invalid_security_clock'
    if reason is None and any(sample.get(key) != quote.get(key)
            for key in ('source_time_ms', 'received_at_ms', 'quote_time_ms')):
        reason = 'sample_clock_mismatch'
    if reason is None and (state['last_source_time_ms'] is not None and source <= state['last_source_time_ms']
            or state['last_received_at_ms'] is not None and received <= state['last_received_at_ms']
            or own is not None and state['last_quote_time_ms'] is not None and own <= state['last_quote_time_ms']):
        reason = 'duplicate_or_reordered_clock'
    for key in ('open', 'high', 'low', 'previous_close'):
        if reason is None and quote.get(key) is not None and not _price(quote[key]):
            reason = 'invalid_reference_fields'
    if reason is None and ((_price(quote.get('high')) and quote['latest_price'] > quote['high'] + HALF_TICK)
            or (_price(quote.get('low')) and quote['latest_price'] < quote['low'] - HALF_TICK)
            or (_price(quote.get('low')) and _price(quote.get('high')) and quote['low'] > quote['high'])):
        reason = 'inconsistent_price_range'
    same_context = (same_day and capture_valid and prior.get('capture_context') == capture_context
                    and prior.get('config_revision') == revision and prior.get('plan_signature') == signature)
    if same_context and _stamp(observed):
        state['reference'] = _safe_reference(prior.get('reference'), identity, observed)
        state['low_reference'] = _safe_reference(prior.get('low_reference'), identity, observed)
        anchor = prior.get('anchor_fields') if isinstance(prior.get('anchor_fields'), dict) else {}
        state['anchor_fields'] = {key: anchor.get(key) for key in ('previous_close', 'open') if _price(anchor.get(key))}
        if state['reference']:
            state['seen_below'] = prior.get('seen_below') is True
            state['reclaimed'] = prior.get('reclaimed') is True
    if reason is not None:
        if quote.get('price_basis') != 'none':
            state.update(reference=None, low_reference=None, anchor_fields={}, seen_below=False, reclaimed=False)
        state['reason'] = reason
        return {'state': state, 'events': []}
    quality = 'security_time' if own is not None else 'batch_time_only'
    state.update(valid=True, clock_quality=quality, last_source_time_ms=source, last_received_at_ms=received,
                 last_quote_time_ms=own if own is not None else state['last_quote_time_ms'])
    current = _proof(quote, scheduled)
    last = _safe_proof(prior.get('last_sample'), identity, prior.get('slot_key')) or {}
    consecutive = (same_context and prior.get('valid') is True and prior.get('clock_quality') == quality
                   and type(last.get('scheduled_at_ms')) is int and scheduled - last['scheduled_at_ms'] == 60000
                   and last.get('source_time_ms') == prior.get('last_source_time_ms')
                   and last.get('received_at_ms') == prior.get('last_received_at_ms')
                   and (quality != 'security_time' or last.get('quote_time_ms') == prior.get('last_quote_time_ms')))
    reference = state['reference']
    # A provider correction of either raw session anchor ends comparability,
    # even if the other field supplied the selected reference. Ordinary moving
    # intraday lows do not touch these frozen anchors or the earlier low.
    anchor = state['anchor_fields']
    reference_changed = any(_price(quote.get(key)) and key in anchor
        and abs(quote[key] - anchor[key]) > HALF_TICK for key in ('previous_close', 'open'))
    if reference_changed:
        reference = state['reference'] = None
        state['low_reference'] = None
        state['reason'] = 'session_anchor_reseeded'
        anchor = {}
        consecutive = False
    state['anchor_fields'] = {**anchor, **{key: quote[key] for key in ('previous_close', 'open') if _price(quote.get(key))}}
    if reference is None:
        for field, kind in (('previous_close', 'previous_close'), ('open', 'open'), ('high', 'observed_high')):
            if _price(quote.get(field)):
                reference = state['reference'] = _reference(kind, quote[field], quote, sample)
                break
    if state['low_reference'] is None and _price(quote.get('low')):
        state['low_reference'] = _reference('observed_low', quote['low'], quote, sample)
    if reference:
        side = _side(quote['latest_price'], reference['price'])
        state['seen_below'] = bool((same_context and not reference_changed and prior.get('seen_below') is True) or side == 'below')
        state['reclaimed'] = bool(same_context and not reference_changed and prior.get('reclaimed') is True)
        state['above_run'] = min(2, _run(prior.get('above_run')) + 1) if consecutive and side == 'above' else int(side == 'above')
        state['below_run'] = min(2, _run(prior.get('below_run')) + 1) if consecutive and side == 'below' else int(side == 'below')
    low = state['low_reference']
    if low:
        below_low = _side(quote['latest_price'], low['price']) == 'below'
        state['low_run'] = min(2, _run(prior.get('low_run')) + 1) if consecutive and below_low else int(below_low)
    events = []
    changed_price = consecutive and abs(quote['latest_price'] - last['latest_price']) > HALF_TICK
    pair_usable = consecutive and (quality == 'security_time' or changed_price)
    def emit(kind, ref):
        if kind in state['emitted']:
            return
        events.append(_event(kind, ref, last, current, identity, str(context.get('name') or '')[:80], observed, quality, capture_context))
        state['emitted'] = sorted([*state['emitted'], kind])
    if pair_usable and reference:
        if state['seen_below'] and state['above_run'] >= 2:
            state['reclaimed'] = True
            emit('price_reclaim_clue', reference)
        elif state['reclaimed'] and state['below_run'] >= 2:
            emit('price_loss_clue', reference)
    if pair_usable and low and state['low_run'] >= 2:
        emit('price_low_risk_clue', low)
    state['last_sample'] = current
    return {'state': state, 'events': events}
