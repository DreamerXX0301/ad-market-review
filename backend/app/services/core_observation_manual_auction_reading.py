"""Point-in-time previous-session evidence and terminal auction comparisons."""
from datetime import datetime, time, timedelta
from decimal import Decimal
import json

from app.core import digest
from app.services.core_observation_manual_auction import cutoff
from app.services.intraday_close import closing_data
from app.services.intraday_monitor_close import monitor_close_generations
from app.services.noon_collection import finite
from app.services.stock_limit_reference import price_tick
from app.services.stock_board_presentation import LARGE_LOSS_THRESHOLD_PCT, REPEATED_BREAK_THRESHOLD

VOLUME_EXPANSION_RATIO = 1.5


def read_inputs(connection, day, now, calendar, head, saved):
    """Choose the previous market session and local material, without file IO."""
    from app.services.core_observation_auction import _day
    from app.services.core_observation_sampling import _calendar

    end = min(cutoff(day) - 1, int(now.timestamp() * 1000))
    if not calendar and head:
        calendar = _calendar(connection, day, fallback_since=head['business_date'])
    days = calendar['days'] if calendar else []
    previous = days[days.index(day) - 1] if day in days and days.index(day) > 0 else None
    frozen = {}
    if saved:
        params = json.loads(saved['parameters_json'])
        if digest(params) == saved['parameters_hash']:
            frozen = params.get('frozen_inputs') or {}
    captured_previous = frozen.get('previous_date')
    if _day(captured_previous) and captured_previous < day:
        if previous and previous != captured_previous:
            return None
        previous = captured_previous
    if previous is None:
        return None
    source = (frozen.get('market_context') or {}).get('source_snapshot_id')
    generations = monitor_close_generations(connection, previous, head)
    if source and (frozen.get('market_context') or {}).get('data_end') == previous:
        generations = tuple(dict.fromkeys((source, *generations)))
    return previous, end, generations, _frozen_plans(connection, day, previous, end), source


def _frozen_plans(connection, day, previous, end):
    from app.services.core_observation_auction import _row_plan

    plans = {}
    for row in connection.execute('''SELECT * FROM core_observation_auction_plan
        WHERE target_date=? AND basis_date=? AND frozen_at_ms<=?
        ORDER BY frozen_at_ms DESC,plan_id DESC LIMIT 100''', (day, previous, end)):
        try:
            plan = _row_plan(row)
            if (plan['instrument_id'] == row['instrument_id'] and plan['basis_date'] == previous
                    and plan['target_date'] == day and plan['generated_at_ms'] <= end):
                plans.setdefault(row['instrument_id'], plan)
        except (KeyError, TypeError, ValueError):
            continue
    return plans


def next_inputs(connection, day, now, calendar, head):
    """Prepare next-session research from an official close, independently of collection."""
    from app.services import core_observation_manual as manual
    from app.services.core_observation_sampling import _calendar

    today = now.date().isoformat()
    head_day = (head or {}).get('business_date')
    basis = head_day if day == today and head_day and head_day < day else day
    if day > today or basis == today and now.time() < time(15):
        return None
    generations = monitor_close_generations(connection, basis, head)
    if not generations:
        return None
    current_scope = basis == head_day or basis == today
    cohort_end = (manual.timestamp(now) + 1 if current_scope else
                  manual.timestamp(datetime.fromisoformat(basis).replace(tzinfo=manual.CHINA) + timedelta(days=1)))
    pool = manual.pool(connection, before_ms=cohort_end)
    if not pool['items']:
        return None
    basis_calendar = _calendar(connection, basis, include_closed=True)
    recent_calendar = _calendar(connection, today, include_closed=True, fallback_since=basis)
    candidates = [receipt for receipt in (calendar, recent_calendar, basis_calendar)
                  if receipt and basis in receipt['days']]
    receipt = max(candidates, key=lambda value: value['date'], default=None)
    target = next((value for value in receipt['days'] if value > basis), None) if receipt else None
    end = manual.timestamp(now)
    if target:
        end = min(end, cutoff(target) - 1)
    scope = '当前观察池 · 盘前研究' if current_scope else '依据日留存的观察池 · 盘前研究'
    return basis, end, generations, target, pool, scope, _frozen_plans(connection, target, basis, end) if target else {}


def _previous_close(previous, end, generations):
    for generation in generations:
        try:
            close = closing_data(previous, generation, allow_missing_pool=True, with_previous_volume=True)
            published = datetime.fromisoformat(close['published_at'])
            if (close['date'] == previous and close['generation'] == generation
                    and published.tzinfo is not None and int(published.timestamp() * 1000) <= end):
                return close
        except (KeyError, TypeError, ValueError, OSError):
            continue
    return None


def _seal_path(event):
    from app.services.core_observation_auction import _clock, _clock_bounds, _compatible_clock

    def reported(*fields):
        values = [_clock(event[field]) for field in fields if event.get(field) is not None]
        return _compatible_clock(values) if values and all(values) else None

    first = reported('first_limit_time', 'first_seal_time')
    last = reported('last_limit_time', 'last_seal_time')
    return (first, last) if first and last and _clock_bounds(first)[1] <= _clock_bounds(last)[0] else (None, None)


def _shape(previous, closing, quote, event, state):
    if not quote:
        return {'date': previous, 'label': '前日形态待核验', 'state': 'unknown',
                'reason': '缺少09:25前可核验的严格前一交易日未复权正式收盘'}
    prices = [price_tick(quote.get(key)) for key in ('open', 'high', 'low', 'close')]
    opening, high, low, close = prices
    complete = (all(value is not None for value in prices)
                and low <= min(opening, close) <= max(opening, close) <= high)
    one_price = complete and high == low
    spread = complete and high > low
    count = event.get('open_times')
    count = count if type(count) is int and count >= 0 else None
    ratio = quote.get('volume_ratio_previous')
    volume_expanded = finite(ratio) and ratio >= VOLUME_EXPANSION_RATIO
    change = quote.get('change_pct')
    prior_close = price_tick(quote.get('prev_close'))
    large_move = (finite(change) and prior_close is not None and close is not None
                  and abs(close - prior_close) * 100 >= abs(LARGE_LOSS_THRESHOLD_PCT) * prior_close)
    first, last = _seal_path(event) if state == 'sealed' and spread and count else (None, None)
    board_state = state
    if state == 'sealed' and one_price and (count is None or count == 0):
        state, label, reason = 'one_price', '一字涨停', '正式封板且未复权开、高、低、收为同一成交价'
    elif state == 'sealed' and spread and count:
        state, label, reason = 'divergence', '分歧回封涨停', f'正式封板，原涨停池记录开板{count}次且日线有价差'
        if count >= REPEATED_BREAK_THRESHOLD and first and time.fromisoformat(last) >= time(14, 30):
            state, label = 'late_reseal', '反复开板后回封（烂板观察）'
            reason = f'{reason}，来源首次封板 {first}、最后封板 {last}，满足至少3次且14:30后回封的观察口径'
    elif state == 'sealed':
        label = '非一字涨停' if spread else '收盘涨停'
        reason = '已核收盘封板；开板过程或完整日线未能交叉确认'
    else:
        label, reason = {
            'broken': ('炸板 · 触板未封', '原炸板池与同日未复权收盘一致'),
            'limit_down': ('收盘跌停', '原跌停池与同日未复权收盘一致'),
            'none': ('一般收盘', '同日正式板况资料完整，未见封板、炸板或跌停'),
        }.get(state, ('收盘形态待核', '已核正式收盘，板况来源未覆盖或存在冲突'))
        if state in ('none', 'unknown') and large_move:
            state, move = ('large_gain', '大涨') if change > 0 else ('large_loss', '大跌')
            label = move if board_state == 'none' else f'{move} · 板况待核'
            reason = f'{reason}；可比未复权收盘涨跌幅 {change:+.2f}%，达到幅度 5% 的项目观察门槛'
        elif state in ('none', 'unknown') and finite(change):
            state, label = ('advance', '上涨收盘') if change > 0 else ('decline', '下跌收盘') if change < 0 else ('none', '持平收盘')
            if board_state == 'unknown':
                label += ' · 板况待核'
    if board_state == 'sealed' and volume_expanded:
        label += ' · 放量板'
        reason += f'；成交量为严格前一可比交易日的 {ratio:.2f} 倍，达到 1.50 倍观察线'
    return {'date': previous, 'label': label, 'state': state, 'board_state': board_state, 'reason': reason,
            'open_count': count, 'first_limit_time': first, 'last_limit_time': last,
            **{key: quote.get(key) if complete else None for key in ('open', 'high', 'low')},
            'close': quote['close'] if finite(quote.get('close')) else None,
            'change_pct': change if finite(change) else None, 'ohlc_verified': complete,
            'volume_ratio_previous': ratio if finite(ratio) and ratio > 0 else None, 'source_id': closing['generation'],
            'published_at': closing['published_at']}


def _range_state(value, lower, upper):
    return 'below' if value < lower else 'above' if value > upper else 'within'


def _compare(shape, plan, actual, captured_source):
    close = price_tick(shape.get('close'))
    reference = (plan or {}).get('opening_reference') or {}
    low, high = reference.get('lower_pct'), reference.get('upper_pct')
    has_range = (reference.get('state') == 'historical_reference' and finite(low) and finite(high) and low <= high)
    state = shape['state']
    weak = state in ('late_reseal', 'broken', 'limit_down', 'large_loss')
    strength = price_tick(shape.get('low' if weak else 'high')) if shape.get('ohlc_verified') is True else None
    if not (strength is not None and close is not None and (strength < close if weak else strength > close)):
        strength = None
    direction = {
        'one_price': ('一字后的延续 · 开盘溢价',
                      '先核验有没有开盘溢价；平开或低开表示溢价未延续。仅高一档也只达到高开门槛，强度仍需参考和开盘保持。'),
        'divergence': ('分歧回封后的修复',
                       '终态高于昨收（>0%）是修复的第一步；平开或低开，竞价修复待确认。开盘后再看能否守住前日封板价。'),
        'late_reseal': ('晚回封后的弱开观察',
                        '先防竞价低于昨收。竞价回到前日封板价上方是初步修复，开盘后另核能否站稳。'),
        'sealed': ('涨停后的延续 · 高开观察', '终态高于昨收（>0%）观察延续；开盘后再看保持。'),
        'broken': ('炸板后的弱开观察', '先防竞价低于昨收，若竞价反而越过昨收，再观察修复能否保持。'),
        'limit_down': ('跌停后的弱开观察', '先防竞价低于昨收。竞价升回昨收之上是修复线索，开盘后再看承接。'),
        'large_gain': ('大涨后的延续', '先看竞价能否维持昨收上方，开盘后再核验是否进一步收复或越过依据日高点。'),
        'large_loss': ('大跌后的弱势延续观察', '先防竞价低于昨收。高于昨收只提供初步止弱线索，是否保持须看开盘承接。'),
        'advance': ('上涨后的承接', '终态高于昨收观察承接，平开或低开时注意依据日涨幅能否保持。'),
        'decline': ('下跌后的回稳', '终态高于昨收观察初步回稳，低于昨收则仍低于昨日收盘基准。'),
    }.get(state)
    if has_range:
        expectation = {'kind': 'range', 'label': '同股同类终态历史参考', 'lower_pct': low, 'upper_pct': high,
                       'reason': reference.get('reason'), 'sample_count': reference.get('sample_count'),
                       'source_id': plan['plan_id'], 'source_type': '09:25前冻结预案'}
    elif close is not None:
        label, reason = direction or ('昨收强弱分界', '终态高于昨收偏强，低于昨收偏弱，平开待观察承接。')
        ratio = shape.get('volume_ratio_previous')
        if shape.get('board_state') == 'sealed' and finite(ratio) and ratio >= VOLUME_EXPANSION_RATIO:
            reason += ' 前日放量封板，开盘后观察封板价附近能否承接前日成交筹码。'
        expectation = {'kind': 'directional', 'label': label, 'reference_pct': 0,
                       'reference_price': float(close), 'reference_operator': '<' if weak else '>' if direction else None,
                       'reason': reason,
                       'source_id': shape['source_id'], 'source_type': '前日正式收盘 · 昨收门槛'}
        if strength is not None and direction:
            expectation.update(strength_reference_price=float(strength),
                               strength_reference_label='依据日低点' if weak else '依据日高点',
                               strength_reference_operator='<' if weak else '>')
    else:
        expectation = {'kind': 'unknown', 'label': '盘前参考待核验', 'reason': shape['reason']}

    comparison = {'state': 'unknown', 'label': '待核验', 'reason': actual.get('reason') or '缺少可核验的竞价终态'}
    change = actual.get('auction_pct')
    if actual.get('state') != 'observed' or not finite(change):
        return expectation, comparison
    auction_price = price_tick(actual.get('auction_price'))
    if auction_price is None:
        comparison['reason'] = '终态竞价缺少可核验的正数分价报价'
        return expectation, comparison
    basis_close = price_tick(plan.get('basis_close')) if has_range else close
    if basis_close is None or price_tick(actual.get('pre_close_price')) != basis_close:
        comparison['reason'] = '竞价来源前收与严格前日未复权基准不一致或缺失'
        return expectation, comparison
    if auction_price > basis_close and change < 0 or auction_price < basis_close and change > 0:
        comparison['reason'] = '来源竞价涨跌幅与竞价分价相对前收的方向冲突'
        return expectation, comparison
    if has_range and (plan.get('action_coverage_verified') is not True or not captured_source
                      or (plan.get('source') or {}).get('market_snapshot_id') != captured_source):
        comparison['reason'] = '竞价与原冻结预案的行情代际或公司行动口径未通过核验'
        return expectation, comparison
    if has_range:
        tag = _range_state(change, low, high)
        price_change = (auction_price - basis_close) * 100
        if tag != _range_state(price_change, basis_close * Decimal(str(low)), basis_close * Decimal(str(high))):
            comparison['reason'] = '来源涨幅和按成交分价计算的涨幅跨越参考区间边界，对照待核验'
            return expectation, comparison
        label = {'below': '低于参考', 'above': '高于参考', 'within': '符合区间'}[tag]
        reason = f'终态涨跌幅 {change:+.2f}%，对照同股同类冻结区间 {low:+.2f}% 至 {high:+.2f}%。'
    elif not direction:
        relation = '高于' if auction_price > basis_close else '低于' if auction_price < basis_close else '等于'
        return expectation, {'state': 'unknown', 'label': '仅可对照昨收',
                             'reason': f'终态 {auction_price:.2f} 元{relation}前收 {basis_close:.2f} 元，前一交易日没有可核验的方向预期或历史区间。'}
    elif weak:
        if strength is not None and auction_price < strength:
            tag, label = 'below', '低于下方参照'
            reason = f'竞价跌破依据日低点 {strength:.2f} 元，弱开幅度超过下方参照。'
        elif auction_price < basis_close:
            tag, label = 'within', '符合弱开条件'
            reason = f'竞价低于前收 {basis_close:.2f} 元，达到弱开门槛。'
        elif auction_price > basis_close:
            tag, label = 'above', '强于弱开预期'
            reason = f'原先观察弱开，竞价反而高于前收 {basis_close:.2f} 元，开盘后再观察修复能否保持。'
        else:
            tag, label = 'flat', '平开 · 未触发弱开'
            reason = f'竞价与前收 {basis_close:.2f} 元持平，未触发弱开条件。'
    elif strength is not None and auction_price > strength:
        tag, label = 'above', '高于上方参照'
        reason = f'竞价越过依据日高点 {strength:.2f} 元，超过高开门槛。'
    elif auction_price > basis_close:
        tag, label = 'within', '符合高开条件'
        reason = f'竞价高于前收 {basis_close:.2f} 元，达到高开门槛。'
    elif auction_price < basis_close:
        tag, label = 'below', '低于高开条件'
        reason = f'竞价低于前收 {basis_close:.2f} 元，原有高开预期落空。'
    else:
        tag, label = 'flat', '平开 · 未达高开条件'
        reason = f'竞价与前收 {basis_close:.2f} 元持平，未达到高开门槛。'
    return expectation, {'state': tag, 'label': label, 'reason': reason}


def describe(auction, inputs):
    if not auction['items']:
        return
    previous, end, generations, plans, source = inputs or (None, 0, (), {}, None)
    closing = _previous_close(previous, end, generations)
    evidence = {}
    if closing:
        for pool, state in (('limit_up', 'sealed'), ('limit_break', 'broken'), ('limit_down', 'limit_down')):
            evidence.update((item['instrument_id'], (state, item)) for item in closing['pools'][pool]['items'])
        complete = all(pool['state'] == 'observed' for pool in closing['pools'].values())
    for row in auction['items']:
        symbol = row['instrument_id']
        quote = closing['quotes'].get(symbol) if closing else None
        state, event = evidence.get(symbol, ('unknown', {}))
        if closing and symbol in closing['conflicts']:
            state, event = 'unknown', {}
        elif closing and symbol not in evidence and complete:
            state = 'none'
        shape = _shape(previous, closing, quote, event, state)
        expected, comparison = _compare(shape, plans.get(symbol), row['auction'], source)
        row['auction'].update(previous_session=shape, expectation=expected, comparison=comparison)
    return closing


def close_comparison(day, symbol, actual, auction_source, closing):
    """Compare the two retained endpoints on the same unadjusted previous close."""
    if (not auction_source or not actual or actual.get('state') != 'observed'
            or actual.get('scope_state') != 'included' or not closing or closing['date'] != day):
        return None
    raw = closing['quotes'].get(symbol, {})
    if (raw.get('date') != day or raw.get('instrument_id') != symbol or raw.get('source') != 'fuyao'
            or raw.get('price_basis') != 'none' or raw.get('currency') != 'CNY'):
        return None
    previous, auction, close = map(price_tick, (actual.get('pre_close_price'), actual.get('auction_price'), raw.get('close')))
    if (None in (previous, auction, close) or previous != price_tick(raw.get('prev_close'))
            or auction != price_tick(raw.get('open'))):
        return None
    start, end = (auction - previous) * 100 / previous, (close - previous) * 100 / previous
    change = end - start
    points = f'{abs(change):.2f} 个百分点'
    if close == auction:
        verdict = '收盘与竞价终态持平'
    elif start > 0 and end > 0:
        verdict = f'竞价溢价{"扩大" if change > 0 else "回吐"} {points}'
    elif start < 0 and end < 0:
        verdict = f'低开后跌幅{"收窄" if change > 0 else "扩大"} {points}'
    else:
        opening = '高开' if start > 0 else '低开' if start < 0 else '平开'
        finish = '收涨' if end > 0 else '收跌' if end < 0 else '收平'
        verdict = f'{opening}后{finish}，较竞价{"抬升" if change > 0 else "回落"} {points}'
    detail = f'竞价 {auction:.2f} 元（{start:+.2f}%）→ 收盘 {close:.2f} 元（{end:+.2f}%）。{verdict}。'
    return {'previous_close': float(previous), 'auction_price': float(auction), 'close_price': float(close),
            'auction_pct': float(start), 'close_pct': float(end), 'change_pp': float(change),
            'auction_snapshot_id': auction_source, 'close_generation': closing['generation'],
            'verdict': verdict, 'detail': detail}


def describe_next(inputs):
    if inputs is None:
        return None
    basis, end, generations, target, pool, scope, plans = inputs
    reason = ('查看已核依据日收盘形成的盘前研究参考；同日终态可用后在该交易日竞价留档中核对。' if target else
              '下一交易日日期待核验；可先查看依据日收盘形态和盘前参考。')
    view = {'basis_date': basis, 'target_date': target, 'scope': scope, 'state': 'unknown', 'reason': reason,
            'groups': pool['groups'], 'items': [{**member, 'auction': {'state': 'unknown',
                'reason': '等目标交易日同日有效终态核对' if target else '下一交易日待核验，终态未留档'}}
                for member in pool['items']]}
    closing = describe(view, (basis, end, generations, plans, None))
    if closing:
        view.update(state='ready', source_snapshot_id=closing['generation'], as_of=closing['published_at'])
    else:
        view['reason'] = '该依据日的正式收盘资料待核验。'
    return view
