"""Pure evaluation of frozen daily references against retained minute samples."""
from decimal import Decimal
import math

VERSION = 'core-observation-5m-v1'
ACTION_REASON = '除权或公司行动待核验'
TICK_MARGIN = Decimal('0.005')


def _clock(minute):
    return f'{minute // 60:02d}:{minute % 60:02d}'


# Each group is a separate continuous trading session.
WINDOWS = tuple(
    (_clock(end), tuple(_clock(slot) for slot in range(end - 5, end)))
    for start in (570, 780)
    for end in range(start + 5, start + 121, 5)
)


def closed_windows(clock, completed_slots=()):
    """A terminal sampled final slot can close its window before the clock."""
    return [(end, slots) for end, slots in WINDOWS if end <= clock or slots[-1] in completed_slots]


def _price(value):
    return value if type(value) in (int, float) and math.isfinite(value) and value > 0 else None


def _above(price, level):
    return Decimal(str(price)) - Decimal(str(level)) > TICK_MARGIN


def _reference(item, scope):
    price = _price(item.get('price'))
    return {'price': price, 'source': scope, 'reference_date': item.get('reference_date')} if price else None


def daily_references(candidate, judgment, basis):
    quote = candidate.get('quote') or {}
    analysis = candidate.get('analysis') or {}
    close = _price(quote.get('close'))
    if not close or quote.get('date') != basis or analysis.get('basis_date') != basis:
        return {}
    conditions = {item['scope']: _reference(item, item['scope'])
                  for item in analysis.get('falsification', []) if isinstance(item, dict)
                  and item.get('scope') and item.get('reference_date') and item['reference_date'] <= basis}
    stage = analysis.get('stage') or {}
    failure = (stage.get('automatic_assessment') or stage).get('failure_reference') or {}
    if failure.get('state') == 'verified' and failure.get('anchor') == basis and failure.get('source_date'):
        conditions['原失败修复'] = _reference({**failure, 'reference_date': failure['source_date']}, '原失败修复')
    judgment = judgment if judgment.get('basis_date') == basis else {}
    pending = [ref for scope in ('修复', '原失败修复', '突破')
               if (ref := conditions.get(scope)) and ref['price'] >= close]
    key = _reference(judgment.get('key_condition') or {}, '日线主判断')
    if pending:
        mode, key = 'breakout', min(pending, key=lambda ref: ref['price'])
    elif key and close > key['price'] and judgment.get('scenario') in ('strength_continuation', 'repair_holding'):
        mode = 'holding'
    else:
        mode, key = None, None
    defense = (_reference(judgment.get('invalidation') or {}, '日线主判断失效位')
               or conditions.get('结构') or _reference({'price': quote.get('low'), 'reference_date': basis}, '依据日低点'))
    prior_high = _reference({'price': quote.get('high'), 'reference_date': basis}, '依据日前高')
    return {'basis_date': basis, 'basis_close': close, 'mode': mode, 'key': key, 'defense': defense,
            'prior_high': prior_high}


def evaluate(windows, samples, references, action_check, *, trade_date, unavailable=None):
    """Return the current view and the first confirmed pair in this session."""
    key = references.get('key')
    defense = references.get('defense')
    prior_high = references.get('prior_high')
    basis_close = references.get('basis_close')
    latest = max(samples.values(), key=lambda sample: sample['slot_key'], default=None)
    result = {
        'state': 'unverified', 'reason': None, 'mode': references.get('mode'),
        'key_level': key, 'defense_level': defense, 'prior_high': prior_high,
        'latest_sample': latest, 'window_end': windows[-1][0] if windows else None,
        'close_5m': None, 'window_state': 'unknown' if windows else None,
        'distance_pct': None, 'confirmation': None, 'action_verification': None,
    }
    if unavailable:
        return {**result, 'reason': unavailable}
    window_samples = [samples[slot] for slot in windows[-1][1] if slot in samples] if windows else []
    if window_samples:
        result.update(window_state='observed', close_5m=window_samples[-1]['latest_price'])
    legacy_plan = action_check is None
    action_check = action_check or {}
    action_known = (action_check.get('coverage_known') is True
                    and action_check.get('basis_date') == references.get('basis_date')
                    and action_check.get('trade_date') == trade_date
                    and action_check.get('action_dates') == [])

    def comparable(sample):
        previous = _price(sample.get('previous_close'))
        return bool(basis_close and previous is not None
                    and abs(Decimal(str(previous)) - Decimal(str(basis_close))) <= TICK_MARGIN)

    latest_comparable = bool(latest and comparable(latest))
    legacy_verified = legacy_plan and latest_comparable
    if (action_known or legacy_verified) and key and latest_comparable:
        result['distance_pct'] = (latest['latest_price'] / key['price'] - 1) * 100
    if not windows:
        return {**result, 'reason': '首个5分钟窗口尚未收口'}
    if not basis_close or not (action_known or legacy_verified):
        return {**result, 'reason': ACTION_REASON if references else '缺少可比日线关键位'}
    if not key or not defense:
        return {**result, 'reason': '缺少可比日线关键位'}
    if not window_samples:
        return {**result, 'reason': '最近收口窗口无有效样本'}
    if not all(comparable(sample) for sample in window_samples):
        return {**result, 'reason': ACTION_REASON}
    result['action_verification'] = 'previous_close_agreement' if legacy_verified else 'company_action_coverage'
    is_breakout = references['mode'] == 'breakout'
    upward = key if is_breakout else prior_high
    crossed_from_below = bool(upward and basis_close <= upward['price'])
    touch_sample = None
    up_previous = hold_previous = confirmation = None
    hold_band = Decimal(str(key['price'])) * Decimal('1.005')
    for end, slots in windows:
        # The market has no continuous pair across the lunch break.
        if slots[0] == '13:00':
            up_previous = hold_previous = None
        retained = [samples[slot] for slot in slots if slot in samples]
        if not retained or not all(comparable(sample) for sample in retained):
            up_previous = hold_previous = None
            if retained:
                crossed_from_below = False
                touch_sample = None
            continue
        sample = retained[-1]
        close = sample['latest_price']
        current = {'window_end': end, 'close_5m': close, 'sample': sample}
        up_now = bool(upward and crossed_from_below and _above(close, upward['price']))
        if not is_breakout:
            touch_sample = touch_sample or next((value for value in retained[:-1]
                if Decimal(str(value['latest_price'])) <= hold_band), None)
        hold_now = bool(touch_sample and _above(close, key['price']))
        if confirmation is None:
            if up_now and up_previous:
                confirmation = {'kind': 'breakout' if is_breakout else 'prior_high',
                                'reference': upward, 'windows': [up_previous, current]}
            elif hold_now and hold_previous:
                confirmation = {'kind': 'pullback', 'reference': key, 'touch_sample': touch_sample,
                                'windows': [hold_previous, current]}
        up_previous = current if up_now else None
        hold_previous = current if hold_now else None
        if upward and close <= upward['price']:
            crossed_from_below = True
        if not is_breakout and Decimal(str(close)) <= hold_band:
            touch_sample = touch_sample or sample

    result['confirmation'] = confirmation
    if _above(defense['price'], result['close_5m']):
        return {**result, 'state': 'invalidated_today'}
    return {**result, 'state': 'triggered' if confirmation else 'waiting'}
