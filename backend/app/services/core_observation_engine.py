"""Pure, as-known research projections; never market access or an order signal.

The worker supplies one named market generation, a dated research pool and
prices already verified in that generation. Daily evidence, price hypotheses,
minute process and participation eligibility remain separate. The reducer does
not turn a high open, a daily high or a technical indicator into a fill.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from copy import deepcopy
from datetime import date
from hashlib import sha256
import json
import math
from statistics import median

VERSION = 'core-observation-v1'
BLOCKED_LIFECYCLES = {'negative_feedback', 'ebb', 'archived'}
LIFECYCLE_LABELS = {'trial': '初期试错', 'focus': '重点观察', 'divergence': '分歧观察',
                    'acceleration': '加速', 'repair': '修复观察', 'negative_feedback': '负反馈', 'ebb': '退潮观察',
                    'archived': '退出重点，档案保留'}


def _day(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except (ValueError, TypeError):
        return False


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _positive(value):
    return _number(value) and value > 0


def _price(value):
    return f'{value:.2f}' if _positive(value) else '待核'


def _percent(value):
    return f'{value:+.2f}%' if _number(value) else '涨幅待核'


def _quote(row, basis):
    if not isinstance(row, dict) or row.get('date') != basis:
        return None
    if not all(_positive(row.get(k)) for k in ('open', 'high', 'low', 'close', 'volume')):
        return None
    if not row['low'] <= min(row['open'], row['close']) <= max(row['open'], row['close']) <= row['high']:
        return None
    return {key: row.get(key) for key in ('date', 'open', 'high', 'low', 'close', 'volume', 'change_pct')}


def _history(item, basis):
    quality = item.get('history_quality') or {}
    comparable = (quality.get('comparable') is True and quality.get('anchor') == basis
                  and quality.get('price_basis') == 'forward_event_affine')
    counts = Counter(r['date'] for r in item.get('history', []) if isinstance(r, dict) and _day(r.get('date')))
    rows = {}
    for row in item.get('history', []):
        if not isinstance(row, dict) or not _day(row.get('date')) or row['date'] > basis:
            continue
        if counts[row['date']] != 1 or _quote(row, row['date']) is None:
            continue
        rows[row['date']] = {key: row.get(key) for key in ('date', 'open', 'high', 'low', 'close', 'volume', 'change_pct')}
    return rows, comparable


def _window(rows, calendar, end, length, offset=0):
    if end not in calendar:
        return None
    stop = calendar.index(end) + 1 - offset
    dates = calendar[max(0, stop - length):stop]
    return [rows[d] for d in dates] if len(dates) == length and all(d in rows for d in dates) else None


def _falsification(scope, condition, basis, consequence, *, price=None, status='待后续核验', confirmation=None):
    value = {'scope': scope, 'condition': condition, 'reference_date': basis,
             'consequence': consequence, 'status': status,
             'confirmation': confirmation or '仅盘后日线可核验；分钟过程尚未接入判断'}
    if _positive(price):
        value['price'] = price
    return value


def _facts(item, basis):
    result = deepcopy(item.get('facts') or {})
    # A current/source date is explicit even when the page is today's session
    # plan using yesterday's close. Unknown metrics are never replaced by zero.
    result['basis_date'] = basis
    return result


def automatic_stage(item, basis, calendar, *, market=None, peers=()):
    """Dated daily research stage; never reconstructs intraday crossings.

    Missing comparable sessions suspend judgement. A failed episode needs two
    complete consecutive closes above its frozen reference before repair; an
    archived record never revives itself. All inputs must already be frozen.
    """
    quote = _quote(item.get('quote'), basis)
    rows, comparable = _history(item, basis)
    if quote and rows.get(basis) and abs(rows[basis]['close'] - quote['close']) > .005:
        comparable = False
    prior = _window(rows, calendar, basis, 1, 1) if comparable else None
    prior5 = _window(rows, calendar, basis, 5, 1) if comparable else None
    prior20 = _window(rows, calendar, basis, 20, 1) if comparable else None
    ten = _window(rows, calendar, basis, 10) if comparable else None
    previous = prior[0] if prior else None
    meta = item.get('automation') or {}
    previous_stage = meta.get('stage') if meta.get('basis_date', basis) < basis else meta.get('previous')
    failure = deepcopy(meta.get('failure'))
    if not isinstance(failure, dict) or not _day(failure.get('date')) or failure['date'] > basis:
        failure = None
    if failure is None and previous_stage in ('negative_feedback', 'ebb'):
        failure = {'date': meta.get('basis_date') if _day(meta.get('basis_date')) else basis,
                   'reference': None, 'reference_anchor': None, 'reason': '旧负反馈缺少冻结失败参照'}
    board = item.get('board_status') or {}
    board_state = board.get('state') if board.get('date') == basis else None
    height = board.get('consecutive') if board_state == 'sealed' else None
    reference_evaluation = None
    def failure_record(reason):
        raw = next((r for r in item.get('history', []) if previous and r.get('date') == previous['date']), {})
        return {'date': basis, 'reference': previous['high'] if previous else None,
                'reference_date': previous['date'] if previous else None, 'reference_anchor': basis,
                'reference_raw_high': raw.get('raw_high'), 'failure_low': quote['low'] if quote else None,
                'failure_raw_low': next((r.get('raw_low') for r in item.get('history', []) if r.get('date') == basis), None),
                'reason': reason}
    code, reasons = 'unknown', []
    if item.get('lifecycle') == 'archived':
        code, reasons = 'archived', ['该持续档案已退出重点；自动发现或单次反弹不恢复旧轮次。']
        if item.get('management') == 'automatic' and meta.get('stage') == 'archived' and meta.get('basis_date') == basis:
            reasons = deepcopy(meta.get('reasons') or reasons)
            reference_evaluation = deepcopy(meta.get('failure_reference'))
    elif quote and board_state == 'limit_down':
        code, reasons = 'negative_feedback', ['同日正式来源与原价确认收盘跌停，原保持假设失效。']
        failure = (failure if failure and not failure.get('repaired_date') else None) or failure_record('正式收盘跌停')
    elif quote is None:
        reasons = ['依据日缺完整正成交量日线，阶段待核验；不沿用其他日期报价。']
    elif not comparable or previous is None or prior5 is None or ten is None:
        reasons = ['同锚复权、严格前日或固定窗口覆盖不足，阶段待核验。']
    elif failure and (failure.get('repaired_date') is None or failure.get('repaired_date') == basis):
        reference = failure.get('reference')
        anchor, reference_date = failure.get('reference_anchor'), failure.get('reference_date')
        if anchor != basis:
            raw = [r for r in item.get('history', []) if r.get('date') == reference_date]
            raw_high = raw[0].get('raw_high') if len(raw) == 1 else None
            original_raw = failure.get('reference_raw_high')
            reference = (rows[reference_date]['high'] if reference_date in rows and _positive(original_raw)
                         and _positive(raw_high) and abs(original_raw - raw_high) < 1e-8 else None)
        failure_low = failure.get('failure_low')
        if anchor != basis:
            failed_rows = [r for r in item.get('history', []) if r.get('date') == failure['date']]
            failed_raw_low = failed_rows[0].get('raw_low') if len(failed_rows) == 1 else None
            original_low = failure.get('failure_raw_low')
            failure_low = (rows[failure['date']]['low'] if failure['date'] in rows and _positive(original_low)
                           and _positive(failed_raw_low) and abs(original_low - failed_raw_low) < 1e-8 else None)
        reference_evaluation = {'source_date': reference_date, 'original_anchor': anchor,
                                'original_price': failure.get('reference'), 'anchor': basis, 'price': reference,
                                'state': 'verified' if _positive(reference) else 'unknown',
                                'failure_low': failure_low, 'failure_low_original': failure.get('failure_low'),
                                'failure_low_state': 'verified' if _positive(failure_low) else 'unknown'}
        two = _window(rows, calendar, basis, 2)
        ma10 = sum(r['close'] for r in ten) / 10
        repaired = (_positive(reference) and two is not None and failure['date'] < two[0]['date']
                    and all(r['close'] > reference and r['close'] > ma10 for r in two))
        elapsed = [d for d in calendar if failure['date'] < d <= basis]
        complete = elapsed and all(d in rows for d in elapsed)
        if not _positive(reference):
            code, reasons = 'unknown', ['原失败没有可比的冻结参照，不能认定已修复或按未修复天数归档，等待独立证据。']
        elif repaired:
            code, reasons = 'repair', ['失败记录保留；此后两个连续完整市场日收盘均收复原冻结参照及本次MA10，转入独立修复观察。']
            failure['repaired_date'] = basis
        elif (complete and len(elapsed) >= 5 and two is not None and _positive(failure_low)
              and all(r['close'] < failure_low for r in two)):
            code, reasons = 'archived', ['失败后至少5个完整市场日，最近两个连续完整收盘仍低于原失败日冻结低点，结构持续失守，退出重点并保留档案。']
        else:
            code, reasons = 'ebb', ['原失败参照尚未取得双日收复证据；反弹不恢复旧资格，降级观察。']
    elif quote['close'] < min(r['low'] for r in prior5):
        code, reasons = 'negative_feedback', ['收盘失守严格此前5市场日结构低点，原结构保持假设失效。']
        failure = (failure if failure and not failure.get('repaired_date') else None) or failure_record(reasons[0])
    elif previous_stage == 'divergence' and quote['close'] > previous['high']:
        code, reasons = 'repair', ['收盘收复严格前日高点，转入日线修复观察；分钟保持仍待核验。']
    elif type(height) is int and height >= 2:
        code, reasons = 'acceleration', [f'同日正式来源确认收盘封板及{height}连板高度，列日线加速观察；不证明分钟加速或可成交。']
    elif quote['close'] < previous['close']:
        code, reasons = 'divergence', ['同锚收盘较严格前收走弱、尚未失守此前5日结构低点，列分歧观察；承接与时序未知。']
    elif (prior20 and quote['close'] > max(r['high'] for r in prior20)
          or 'trend' in (item.get('paths') or []) and quote['close'] > sum(r['close'] for r in ten) / 10):
        code, reasons = 'focus', ['已核日线保持趋势参照，列重点观察；核心地位与后续延续仍需核验。']
    else:
        code, reasons = 'trial', ['现有事实尚不足以归为加速或已确认修复，保留初期试错观察。']
    labels = {**LIFECYCLE_LABELS, 'unknown': '待核验'}
    known = [p for p in peers if _number((p.get('facts') or {}).get('change_pct'))]
    return {'code': code, 'label': labels.get(code, '待核验'),
            'state': 'pending' if code == 'unknown' else 'observed', 'basis_date': basis,
            'reasons': reasons, 'evidence': [{'date': basis, 'title': '自动日线阶段核验', 'detail': ' '.join(reasons)}],
            'previous': previous_stage, 'failure': failure, 'failure_reference': reference_evaluation,
            'context': {'market_stage': deepcopy((market or {}).get('stage')),
                        'market_entry_gate': deepcopy((market or {}).get('entry_gate')),
                        'direction_sample_count': len(peers), 'direction_known_count': len(known),
                        'direction_negative_count': sum(p['facts']['change_pct'] < 0 for p in known),
                        'notice': '市场、已列方向样本与个股阶段分别核验；样本不代表全题材或带动因果。'},
            'boundary': '规则用于有据研究分层，未做收益验证；日线阶段不确认盘中买点或弱转强。'}


def _analyse(item, day, basis, calendar, peers, market):
    quote = _quote(item.get('quote'), basis)
    rows, comparable = _history(item, basis)
    last = rows.get(basis)
    if quote and last and abs(last['close'] - quote['close']) > .005:
        comparable = False
    previous = _window(rows, calendar, basis, 1, 1) if comparable else None
    previous = previous[0] if previous else None
    prior20 = _window(rows, calendar, basis, 20, 1) if comparable else None
    prior5 = _window(rows, calendar, basis, 5, 1) if comparable else None
    ten = _window(rows, calendar, basis, 10) if comparable else None
    pressure = max(prior20, key=lambda r: (r['high'], r['date'])) if prior20 else None
    floor = min(prior5, key=lambda r: (r['low'], r['date'])) if prior5 else None
    ma10 = sum(r['close'] for r in ten) / 10 if ten else None
    volume_ratio = quote['volume'] / median(r['volume'] for r in prior5) if quote and prior5 else None
    paths = item.get('paths') or []
    life = item.get('lifecycle', 'trial')
    board = item.get('board_status') or {}
    board_state = board.get('state') if board.get('date') == basis else None
    height = board.get('consecutive') if board_state == 'sealed' else None
    why, support, counter, falsify = [], [], [], []
    unknown = ['竞价终态、分钟承接、穿越先后及成交可得性未核验。']
    thesis, hypothesis = '证据尚不齐，先保留研究身份并等待可核验事实。', 'unknown'
    process = {'state': 'not_verified', 'label': '分钟过程待核验', 'daily_result': '收盘结果待核验',
               'evidence': [], 'source_date': basis}
    if quote:
        change = quote.get('change_pct')
        why.append(f'{basis}收{_price(quote["close"])}（{_percent(change)}），开{_price(quote["open"])}。')
        if previous:
            opening = (quote['open'] / previous['close'] - 1) * 100
            why[0] = why[0][:-1] + f'；相对同锚前收开{opening:+.2f}%。'
        if pressure:
            relation = '高于' if quote['close'] > pressure['high'] else '尚未收复'
            why.append(f'收盘{relation}此前20市场日高点{_price(pressure["high"])}（{pressure["date"]}形成）。')
        if volume_ratio is not None:
            why.append(f'成交量为严格此前5市场日中位数的{volume_ratio:.2f}倍。')
        if len(why) < 2:
            why.append(f'日高{_price(quote["high"])}、日低{_price(quote["low"])}；单日高低不能还原盘中顺序。')
        if 'trend' in paths and pressure and quote['close'] > pressure['high']:
            thesis, hypothesis = '检验收复前高后的趋势延续；重点是能否保持突破结构。', 'breakout_candidate'
        elif previous and quote['close'] > previous['high']:
            thesis, hypothesis = '检验收复严格前日高点后的修复保持，不能只因高开确认弱转强。', 'repair_candidate'
        elif 'emotion' in paths and type(height) is int and height >= 2:
            thesis, hypothesis = '检验连板辨识度与加速后的分歧反馈；封板高度不单独证明龙头。', 'acceleration_candidate'
        elif 'trend' in paths and ma10 and quote['close'] > ma10:
            thesis, hypothesis = '检验均线参照上方的趋势保持，回撤与再修复分别留证。', 'trend_candidate'
        elif _number(change) and change > 0:
            thesis, hypothesis = '检验当日改善能否延续；反弹本身尚未证明原结构修复。', 'rebound_candidate'
        else:
            thesis, hypothesis = '当前先研究负反馈和原结构是否仍失效，等待新的独立修复证据。', 'weak_observation'
        support.extend(why[:2])
        if ma10:
            displacement = (quote['close'] / ma10 - 1) * 100
            counter.append(f'收盘较生成日MA10 {_price(ma10)}偏离{displacement:+.2f}%；这是风险参照，不是已验证交易阈值。')
        if quote['high'] > quote['close']:
            counter.append(f'日高至收盘回落{(1 - quote["close"] / quote["high"]) * 100:.2f}%；日线不能说明回落发生时段。')
        if board_state == 'limit_down' and previous and quote['high'] > previous['close']:
            process.update(label='曾走高，最终收盘跌停，未保持强势', daily_result='failed_to_hold',
                           evidence=[f'日高{_price(quote["high"])}曾高于同锚前收{_price(previous["close"])}，最终收{_price(quote["close"])}且正式来源确认跌停。',
                                     '缺分钟证据，不能将其写为尾盘才跌停或推定低吸时刻。'])
            counter.insert(0, '盘中曾走高但收盘跌停，不能继续采用本轮强势保持理由。')
        elif board_state == 'limit_down':
            process.update(daily_result='limit_down_at_close',
                           evidence=['正式来源确认收盘跌停；是否曾反抽、何时失守及承接强弱仍缺分钟证据。'])
            counter.insert(0, '正式收盘跌停构成已核负反馈，取消原轮次参与分支；独立修复须重新留证。')
        elif board_state == 'sealed':
            process.update(daily_result='sealed_at_close', evidence=['正式来源确认收盘封板；不证明盘中条件已满足或可以成交。'])
        elif previous and quote['high'] > previous['close'] and quote['close'] <= previous['close']:
            process.update(daily_result='rebound_not_held', evidence=['日高曾高于可比前收，收盘未保持；分钟过程仍待核验。'])
        else:
            process.update(daily_result='daily_only', evidence=['仅有盘后日线结果，尚无连续分钟确认。'])
        reference = previous['high'] if previous else quote['low'] if comparable else None
        reference_date = previous['date'] if previous else basis
        if reference:
            held = quote['close'] > reference
            text = (f'后续收复并保持{_price(reference)}后若再次失守，取消这一轮价格修复分支。'
                    if not held else f'后续有效报价跌回{_price(reference)}及以下，取消这一轮价格保持分支。')
            if not held:
                text = f'当前尚未收复{_price(reference)}；先取得收复保持证据。' + text
            falsify.append(_falsification('修复', text, reference_date, '取消本轮价格分支，不永久删除档案', price=reference,
                                         status='当前未收复' if not held else '尚待后续核验'))
        if pressure:
            held = quote['close'] > pressure['high']
            falsify.append(_falsification('突破', f'收盘不能保持在{_price(pressure["high"])}上方时，不采用已收复此前20日压力的理由。',
                                         pressure['date'], '撤销本轮突破保持假设', price=pressure['high'],
                                         status='尚未反证' if held else '当前未收复', confirmation='按后续已核验正式收盘复核'))
        if ma10:
            label = '仅该均线参照未破，不恢复原参与资格' if life in BLOCKED_LIFECYCLES and quote['close'] > ma10 else '尚未反证' if quote['close'] > ma10 else '当前已在参照下方'
            falsify.append(_falsification('趋势', f'收盘不能保持在生成日MA10 {_price(ma10)}上方，则该固定趋势保持假设减弱；不随日后均线下移改写原参照。',
                                         basis, '降级观察，保留原轮次', price=ma10, status=label, confirmation='正式日线收盘核验'))
        if floor:
            falsify.append(_falsification('结构', f'以后收盘跌破原5市场日结构低点{_price(floor["low"])}且修复失败时，不继续沿用原结构完整假设。',
                                         floor['date'], '结合修复失败证据撤销旧结构假设', price=floor['low'],
                                         confirmation='价格破位与修复失败分别留证；单一价位不认证全市场见顶'))
    else:
        why = [f'{basis}没有可核验的完整正成交量日线，不沿用其他日期报价。',
               '当前只保留有日期的研究理由与历史档案，不能据缺报判断承接或强弱。']
        counter.append('缺少依据日有效报价，不形成价格参与分支。')
    if not comparable:
        unknown.append('本地前复权或公司行动可比覆盖未核验，价格结构参照保持未知。')
    role = []
    ranked = [p for p in peers if _number((p.get('facts') or {}).get('change_pct'))]
    ranked.sort(key=lambda p: (-(p.get('facts') or {})['change_pct'], p['instrument_id']))
    mine = next((i + 1 for i, p in enumerate(ranked) if p['instrument_id'] == item['instrument_id']), None)
    if mine is not None:
        role.append(f'在本次{len(ranked)}只人工同方向可比样本中，当日涨跌幅排第{mine}；不是全题材或全市场排名。')
    if type(height) is int and height > 0:
        role.append('正式来源高度为首板。' if height == 1 else f'正式来源高度为{height}连板；非连续N天M板不由高度推定。')
    role.append('方向标签与维护批次是研究组织方式，不据共同涨跌证明带动关系。')
    peer_ids = [p for p in peers if p['instrument_id'] != item['instrument_id']]
    if peer_ids:
        names = '、'.join(p['name'] for p in peer_ids[:4])
        falsify.append(_falsification('方向', f'固定研究对照（{names}）反馈走弱或关键覆盖不足时，不采用同方向协同保持理由。',
                                     basis, '减弱方向支持；个股独立结构另行复核', confirmation='只比较同口径同档样本，不据单股上涨恢复全题材'))
    falsify.append(_falsification('市场', '同口径负反馈扩大或原市场支持不足时，重新复核环境；少量跌停变化不能单独触发个股买卖闸门。',
                                 basis, '降低环境支持，不能单凭此取消或恢复个股资格',
                                 confirmation='沿用独立已发布市场背景，未验证阈值不硬编码为订单规则'))
    for condition in item.get('falsification') or []:
        falsify.append(_falsification('人工研究', str(condition), item.get('observed_date') or day,
                                     '按原研究条件复核；不覆盖已经冻结的失败轮次', confirmation='需要对应真实来源，文字条件不自动等同于程序触发'))
    structural_failure = bool(quote and floor and quote['close'] < floor['low'])
    if structural_failure:
        counter.insert(0, f'收盘已经失守严格此前5日结构低点{_price(floor["low"])}；原结构分支不再成立，新修复另行复核。')
    blocked = life in BLOCKED_LIFECYCLES or quote is None or board_state == 'limit_down' or process['daily_result'] == 'failed_to_hold' or structural_failure
    identity = item.get('identity') or {}
    if identity.get('is_st') is True:
        blocked = True
        counter.append('当前冻结目录ST身份代理，不是完整历史ST档；不纳入常规核心参与分支。')
    participation = {'state': 'none' if blocked else 'conditional_research',
                     'label': '暂不参与原计划' if blocked else '等待确认，满足明确条件才重新评估',
                     'reasons': ['原假设或证据条件不足；留档不等于持续看多。' if blocked else '观察身份不等于新买资格，竞价与分钟确认尚未核验。']}
    retention = {'why': ('旧假设不再适用，档案保留用于追溯失败与识别独立新修复。' if blocked
                         else '持续保留以检验当前具体假设，不因固定天数或暂未连板移出。'),
                 'what_changed': ' '.join(why[:2])}
    return {'basis_date': basis, 'selection': {'thesis': thesis, 'hypothesis_state': hypothesis, 'why_now': why,
                 'role_evidence': role, 'not_established': unknown + ['未认证市场公认龙头、上涨主因或已执行买卖。']},
            'retention': retention, 'falsification': falsify, 'participation': participation,
            'support': support, 'counter': counter, 'process': process}, rows


def _plan(item, day, basis, calendar, analysis, peers, source):
    session = source.get('kind') == 'session_plan'
    target = day if session else next((d for d in calendar if d > day), None)
    quote = _quote(item.get('quote'), basis)
    close = quote['close'] if quote else None
    references = [f for f in analysis['falsification'] if 'price' in f]
    reference_text = '；'.join(f'{f["scope"]}参照{_price(f["price"])}（{f["reference_date"]}）' for f in references[:3]) or '价格参照尚待核验'
    no_entry = analysis['participation']['state'] == 'none'
    scenarios = []
    for label, conditions, handling in (
        ('偏强候选', [f'合法竞价终态相对依据日收盘{_price(close)}偏强，再核对开盘后能否保持；高开本身不确认弱转强。', reference_text],
         ['当前无新参与计划，只观察是否出现独立新修复。' if no_entry else '等待原结构保持与同方向可比反馈，满足条件才重新评估。']),
        ('分歧待确认', ['围绕冻结参照分清回撤保持、尚未收复和收复后再失守；不把反抽直接标为修复成功。'],
         ['对照原证伪与来源时刻；缺档或单股时刻未知，不累计连续保持。']),
        ('低于预期', ['高开后走弱、关键参照再次失守或负反馈扩大；已失效的旧参照先标尚未收复。'],
         ['取消相应参与分支，保留失败轮次；后来拉升须另开有据的修复研究记录。']),
    ):
        scenarios.append({'label': label, 'name': label, 'conditions': conditions, 'condition': ' '.join(conditions),
                          'confirmation': ['真实竞价与开盘后有效同档报价分别核验，当前未确认。'],
                          'invalidation': [f['condition'] for f in analysis['falsification'][:3]], 'handling': handling})
    action = analysis['participation']['label']
    return {'generated_date': day, 'basis_date': basis, 'source_date': basis, 'target_date': target,
            'state': analysis['participation']['state'], 'status': analysis['participation']['state'],
            'action': action, 'handling': action, 'scenarios': scenarios,
            'confirm': ['先取得同股合法竞价终态，再检验开盘后保持；不能用日线高低回填分钟过程。'],
            'invalidate': deepcopy(analysis['falsification']),
            'peers': [{'instrument_id': p['instrument_id'], 'name': p['name'],
                       'relation': '同方向人工研究对照，非完整成员或资金带动证明'} for p in peers if p['instrument_id'] != item['instrument_id']],
            'position_boundary': '未提供真实持仓与风险预算，不生成买卖数量；重点观察不默认获得仓位。',
            'execution_boundary': 'A股新买遵守T+1；封板或触及参照不证明可成交。本模块不自动下单。',
            'signal_status': 'not_verified', 'target_date_reason': None if target else '现有真实日历未列出下一交易日，不按星期猜测。'}


def _directions(candidates, day, basis):
    groups = defaultdict(list)
    for item in candidates:
        groups[(item['scope'], item['direction'])].append(item)
    result = []
    for (scope, name), items in sorted(groups.items()):
        changes = [(c.get('facts') or {}).get('change_pct') for c in items]
        known = [v for v in changes if _number(v)]
        up, down = sum(v > 0 for v in known), sum(v < 0 for v in known)
        exited = sum(c.get('lifecycle') in BLOCKED_LIFECYCLES for c in items)
        unanimous = len(items) >= 2 and len(known) == len(items) and up == len(items)
        state = 'weak' if exited == len(items) else 'strong' if unanimous else 'divided' if known else 'unknown'
        result.append({'id': sha256(json.dumps([scope, name], ensure_ascii=False).encode()).hexdigest()[:24],
            'name': name, 'scope': scope, 'members': [c['instrument_id'] for c in items], 'state': state,
            'basis': [f'{basis}已列{len(items)}只研究样本：{up}涨、{down}跌、{len(items)-len(known)}未知；不代表全题材。',
                      '已列可比样本一致收涨，下一日应防分化和兑现，但不能据此预知必跌。' if unanimous else '只对比已留存样本，未认证完整题材情绪阶段。'],
            'watch': [{'instrument_id': c['instrument_id'], 'name': c['name'], 'role': LIFECYCLE_LABELS.get(c.get('lifecycle'), '待核验')} for c in items],
            'confirm': ['比较合法竞价终态、个股原结构与开盘后同档关联反馈；单股高开不证明新周期。'],
            'deny': ['旧候选失效不由另一只股票上涨抵消；覆盖不足转待核验，原失败记录保留。'],
            'old_new_cycle': {'old': f'已列负反馈/退潮/归档样本{exited}只，原轮次分别保留。',
                              'new': '新批次身份与同股再修复分开核验；人工批次标签不自动认证新周期。',
                              'boundary': '市场、题材、个股阶段独立，不能用研究池推断全市场。'}, 'source_date': basis})
    return result


def build_observation_snapshot(day, candidates, market, calendar, *, source=None, sampling=None):
    """Build only deterministic, bounded explanatory content from frozen inputs."""
    if not _day(day) or not isinstance(candidates, list) or len(candidates) > 200:
        raise ValueError('核心观察日期或研究池容量无效')
    source = deepcopy(source or {})
    basis = source.get('basis_date') or day
    if not _day(basis) or basis > day or source.get('kind') == 'session_plan' and not basis < day:
        raise ValueError('核心观察行情依据日无效')
    days = sorted(set(d for d in calendar if _day(d)))
    bounded = []
    seen = set()
    for original in candidates:
        item = deepcopy(original)
        symbol = item.get('instrument_id')
        if not isinstance(symbol, str) or symbol in seen or item.get('scope') not in ('mainboard_core', 'growth_arbitrage'):
            raise ValueError('核心观察身份重复或研究范围无效')
        seen.add(symbol)
        for key in ('knowledge_date', 'observed_date', 'effective_date'):
            if item.get(key) is not None and (not _day(item[key]) or item[key] > day):
                raise ValueError('研究记录晚于观察日，不能回填历史计划')
        for evidence in item.get('evidence') or []:
            if not isinstance(evidence, dict) or not _day(evidence.get('date')) or evidence['date'] > day:
                raise ValueError('研究证据超出观察日')
        item['facts'] = _facts(item, basis)
        item['quote'] = _quote(item.get('quote'), basis)
        item['basis_date'] = basis
        bounded.append(item)
    for item in bounded:
        peers = [p for p in bounded if (p['scope'], p['direction']) == (item['scope'], item['direction'])]
        stage = automatic_stage(item, basis, days, market=market, peers=peers)
        override = item.get('manual_override_date')
        if item.get('management') == 'automatic' and _day(override) and basis <= override <= day:
            stage = {**stage, 'automatic_assessment': deepcopy(stage),
                     'code': item['lifecycle'], 'label': LIFECYCLE_LABELS[item['lifecycle']] + '（人工纠正）',
                     'state': 'manual_override',
                     'reasons': [f'{override}人工纠正：{item["reason"]}；系统评估另列，当前标签来自该修订。'],
                     'evidence': [], 'manual_evidence': deepcopy(item.get('evidence') or []),
                     'manual_override': {'date': override, 'code': item['lifecycle'], 'reason': item['reason']}}
        analytical_item = deepcopy(item)
        if (item.get('management') == 'automatic' and stage['state'] == 'observed'
                and item.get('manual_override_date') != day):
            analytical_item['lifecycle'] = stage['code']
        analysis, history = _analyse(analytical_item, day, basis, days, peers, market)
        analysis['stage'] = stage
        item['analysis'] = analysis
        item['plan'] = _plan(item, day, basis, days, analysis, peers, source)
        item['history'] = [history[d] for d in sorted(history)][-8:]
        item['history_scope'] = '最近8个实际报价；完整K线从原不可变行情接口按basis_date打开。'
        item['lifecycle_label'] = LIFECYCLE_LABELS.get(item.get('lifecycle'), '待核验')
        item['participation_eligible'] = False
    directions = _directions(bounded, day, basis)
    session = source.get('kind') == 'session_plan'
    target = day if session else next((d for d in days if d > day), None)
    core = [c['instrument_id'] for c in bounded if c['scope'] == 'mainboard_core']
    growth = [c['instrument_id'] for c in bounded if c['scope'] == 'growth_arbitrage']
    return {'version': VERSION, 'date': day, 'basis_date': basis, 'candidates': bounded,
            'mainboard_core': core, 'growth_arbitrage': growth, 'directions': directions,
            'market': deepcopy(market), 'source': source,
            'sampling': deepcopy(sampling or {'state': 'not_enabled', 'minute_signals_verified': False}),
            'close_result': None if session else {'date': basis, 'state': 'published_daily',
                             'reason': '正式日线结果独立于未核验分钟过程，不将日线反弹冒充盘中修复。'},
            'next_session_plan': {'generated_date': day, 'basis_date': basis, 'target_date': target,
                'action': '先核对市场与方向，再按各股冻结条件复核；没有自动买卖资格。',
                'basis': [f'价格与指标截至{basis}，研究身份知识截至{day}。',
                          '盘中反抽、回封、再次失守与收盘结果分别留证，后续改善不抹除旧失败。'],
                'directions': directions, 'signal_status': 'not_verified'}, 'research_only': True}
