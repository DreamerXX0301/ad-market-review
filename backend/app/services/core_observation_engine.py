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
        role.append(f'在本次{len(ranked)}只已列研究分组可比样本中，当日涨跌幅排第{mine}；不是全题材或全市场排名。')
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
        research_scope = '人工纠正' if item.get('manual_override_date') else '来源观察' if item.get('management') == 'automatic' else '人工研究'
        falsify.append(_falsification(research_scope, str(condition), item.get('observed_date') or day,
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
            'falsification_reference': 'basis_analysis.falsification' if item.get('background_only') else 'analysis.falsification',
            'peers': [{'instrument_id': p['instrument_id'], 'name': p['name'],
                       'relation': '同组已列研究对照，非完整成员或资金带动证明'} for p in [p for p in peers if p['instrument_id'] != item['instrument_id']][:4]],
            'peer_count':sum(p['instrument_id'] != item['instrument_id'] for p in peers),
            'peers_truncated':len(peers)>5,
            'peer_group':{'scope':item['scope'],'direction':item['direction'],'member_count':len(peers),'source':'directions'},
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


def _stabilization_observation(item, basis, calendar, stage):
    """A complete two-session comparison is a clue, never a bottom signal."""
    rows, comparable = _history(item, basis)
    quote = _quote(item.get('quote'), basis)
    if not quote or basis not in rows or abs(rows[basis]['close'] - quote['close']) > .005:
        comparable = False
    pair = _window(rows, calendar, basis, 2) if comparable else None
    board = item.get('board_status') or {}
    if board.get('date') == basis and board.get('state') == 'limit_down':
        return {'state': 'not_observed', 'label': '尚无止跌证据', 'reason': '正式来源确认收盘跌停，不能把盘中曾走高当作止跌。', 'basis_date': basis}
    if pair is None:
        return {'state': 'unknown', 'label': '止跌迹象待核验', 'reason': '缺同锚可比的连续两个完整市场日报价，不能用缺档或旧价判断止跌。', 'basis_date': basis}
    previous, current = pair
    improved = current['close'] > previous['close']
    held_low = current['low'] >= previous['low']
    actual_stage = stage.get('automatic_assessment') or stage
    three = _window(rows, calendar, basis, 3)
    prior_weakness = (bool(actual_stage.get('failure') and not actual_stage['failure'].get('repaired_date'))
                      or actual_stage.get('previous') in ('divergence', 'negative_feedback', 'ebb')
                      or bool(three and three[1]['close'] < three[0]['close']))
    if improved and held_low and not prior_weakness:
        state, label = 'structure_holding', '低点与收盘保持改善'
        reason = (f'较严格前日{previous["date"]}，收盘改善且日低未再下移；当前没有已核验的此前转弱背景，'
                  '只列结构保持，不把强势延续改称止跌。')
    elif improved and held_low:
        state, label = 'candidate', '出现日线止跌线索，尚待延续'
        reason = (f'较严格前日{previous["date"]}，收盘由{_price(previous["close"])}改善至{_price(current["close"])}，'
                  f'日低{_price(current["low"])}未低于前日低点{_price(previous["low"])}；一日改善尚不能确认跌势结束。')
        if stage.get('failure') and not stage['failure'].get('repaired_date'):
            reason += '原失败仍未完成独立修复，局部改善不恢复旧假设。'
    elif improved:
        state, label = 'not_observed', '收盘改善，低点仍下移'
        reason = (f'虽较严格前收改善，但日低{_price(current["low"])}低于前日低点{_price(previous["low"])}，'
                  '只记录反弹，尚不采用低点止跌的理由。')
    else:
        state, label = 'not_observed', '尚无收盘止跌改善'
        reason = (f'收盘{_price(current["close"])}未高于严格前收{_price(previous["close"])}；'
                  '仍需后续完整报价核对低点是否守住以及收盘能否改善。')
    return {'state': state, 'label': label, 'reason': reason, 'basis_date': basis,
            'reference_date': previous['date'], 'prior_low': previous['low'], 'current_low': current['low'],
            'confirm': ['后续完整报价继续核验低点是否守住，再对照冻结修复参照；盘中承接须另有时序证据。']}


PRIMARY_JUDGMENT_VERSION = 'core-primary-judgment-v1'
PRIMARY_SCENARIOS = {'repair_holding': '修复保持', 'strength_continuation': '强势延续',
    'risk_defense': '风险防守', 'stabilization_watch': '等待止跌', 'unverified': '待核验'}


def _judgment_condition(text, level=None):
    return {'state': 'conditional' if level else 'unavailable', 'text': text,
        'price': level['price'] if level else None,
        'reference_date': level['reference_date'] if level else None,
        'confirmation': 'daily_close' if level else 'evidence_required'}


def _frozen_levels(analysis, evidence_day, stage_for_levels):
    levels = []
    for level in (analysis.get('falsification') or [])[:32]:
        if (isinstance(level, dict) and _positive(level.get('price')) and _day(level.get('reference_date'))
                and evidence_day is not None and level['reference_date'] <= evidence_day):
            levels.append({key: deepcopy(level.get(key)) for key in ('scope', 'price', 'reference_date', 'status', 'condition')})
    failure_reference = stage_for_levels.get('failure_reference') or {}
    if (failure_reference.get('state') == 'verified' and failure_reference.get('anchor') == evidence_day
            and _positive(failure_reference.get('price')) and _day(failure_reference.get('source_date'))
            and failure_reference['source_date'] <= evidence_day):
        levels.insert(0, {'scope': '原失败修复', 'price': failure_reference['price'],
            'reference_date': failure_reference['source_date'], 'status': '原轮次冻结参照，修复保持另验',
            'condition': '旧失败后须取得独立收复保持证据；不以新一日较低参照替换原失败价位。'})
    return levels


def _primary_judgment(item, analysis, levels, basis, day, *, verified):
    """Choose one daily research question; never compare live raw/old adjusted prices."""
    quote = _quote(item.get('quote'), basis) if verified else None
    stage = analysis.get('stage') or {}
    stage = stage.get('automatic_assessment') or stage
    stage_known = (_day(basis) and analysis.get('basis_date') == basis
        and stage.get('basis_date') == basis and stage.get('state') == 'observed')
    code = stage.get('code') if stage_known else 'unknown'
    rows, comparable = _history(item, basis) if _day(basis) else ({}, False)
    comparable = bool(comparable and analysis.get('basis_date') == basis and quote
        and basis in rows and abs(rows[basis]['close'] - quote['close']) <= .005)
    by_scope = {level['scope']: level for level in levels} if comparable else {}
    failure = stage.get('failure') or {}
    repaired = _day(basis) and _day(failure.get('repaired_date')) and failure['repaired_date'] <= basis
    active_failure = bool(failure and not repaired)
    original = by_scope.get('原失败修复')
    if (original is None and comparable and failure.get('reference_anchor') == basis
            and _positive(failure.get('reference')) and _day(failure.get('reference_date'))
            and failure['reference_date'] <= basis):
        original = {'price': failure['reference'], 'reference_date': failure['reference_date']}
    repair = original or (by_scope.get('修复') if not active_failure else None)
    board = item.get('board_status') or {}
    limit_down = bool(quote and board.get('date') == basis and board.get('state') == 'limit_down')
    stabilization = analysis.get('stabilization') or {}
    prior_weakness = (stage.get('previous') in ('divergence', 'negative_feedback', 'ebb')
        or stabilization.get('basis_date') == basis and stabilization.get('state') == 'candidate')
    scenario = 'unverified'
    if quote and (limit_down or stage_known and code in ('negative_feedback', 'ebb', 'archived')):
        scenario = 'risk_defense'
    elif comparable and stage_known:
        if code == 'repair' and not active_failure:
            scenario = 'repair_holding'
        elif code in ('focus', 'acceleration') and not active_failure:
            scenario = 'strength_continuation'
        elif code in ('divergence', 'trial') and prior_weakness:
            scenario = 'stabilization_watch'
    reason = ' '.join(str(v) for v in (stage.get('reasons') or [])[:2]) if stage_known else ''
    level = None
    if scenario == 'repair_holding':
        level = repair
        if level and quote['close'] <= level['price']:
            scenario = 'unverified'
        else:
            summary = '已有日线修复证据，下一步只检验修复参照能否继续保持。'
            watch = (f'后续完整收盘继续高于{_price(level["price"])}元，保留本轮修复保持观察。' if level else
                '先补齐原修复参照与同锚换算，再检验后续完整收盘能否保持；不借较低新价替代。')
            invalidation = (f'后续完整收盘回到{_price(level["price"])}元及以下，取消本轮修复保持判断；旧失败仍留档。' if level else
                '修复参照未核验前，不作数值保持判断；新事实不足或出现负反馈时重新评估。')
    if scenario == 'strength_continuation':
        # A strong close is continuation, even when it also clears yesterday's
        # high. Prefer the actual held breakout/trend branch, not generic repair.
        scope = next((scope for scope in ('突破', '趋势', '结构')
            if scope in by_scope and quote['close'] > by_scope[scope]['price']), None)
        level = by_scope.get(scope)
        summary = '已核日线保持强势结构，下一步先检验延续参照能否守住。'
        watch = (f'后续完整收盘继续高于{_price(level["price"])}元，保留本轮{scope}延续观察。' if level else
            '先取得可比的突破、趋势或结构参照，再核验完整收盘能否继续保持。')
        invalidation = (f'后续完整收盘回到{_price(level["price"])}元及以下，取消本轮{scope}保持判断并重评。' if level else
            '缺少可比参照时，不用封板或单次上涨维持延续判断；完整来源补齐后重评。')
    elif scenario == 'risk_defense':
        level = original
        summary = ('该档案已退出重点，先复核旧假设；继续留档不恢复原轮次。' if code == 'archived' and not failure else
            '已核负反馈仍在，当前以风险防守为主，原轮次假设不继续沿用。')
        watch = ((f'完整收盘仍未收复{_price(level["price"])}元原失败参照时，继续按风险防守观察。'
            if quote['close'] <= level['price'] else
            f'单日收盘虽已高于{_price(level["price"])}元，尚未取得失败后双日收复及同锚MA10证据，继续风险观察。') if level else
            '先核验原失败参照与公司行动换算；未取得独立修复证据前维持风险防守。')
        invalidation = (f'此后两个连续完整市场日收盘均高于{_price(level["price"])}元及本次同锚MA10，才重评风险防守判断；不恢复原失败轮次。' if level else
            '原失败参照补齐并取得独立收复证据后重评风险；不以更低的新参照宣称旧失败已修复。')
    elif scenario == 'stabilization_watch':
        level = {'price': quote['low'], 'reference_date': basis}
        summary = '已有此前转弱背景，先等低点与收盘改善延续，当前不判断修复完成。'
        watch = f'后续完整日低点不低于{_price(level["price"])}元，且收盘较严格前收改善，才继续止跌观察。'
        invalidation = f'后续完整日低点再低于{_price(level["price"])}元，取消本轮低点保持观察，重新评估走弱风险。'
    if scenario == 'unverified':
        level = None
        summary = '当前证据不足，先补齐同日可比事实，再决定主要观察方向。'
        watch = '先取得明确依据日的完整日线、同锚参照与系统阶段证据，再提出具体价位条件。'
        invalidation = '同日完整证据补齐后重新分类；缺报、旧涨幅或单次采样本身不构成强弱判断。'
        reason = reason or '未取得匹配依据日的完整系统事实，不用研究身份或人工阶段补成已核结论。'
    reason = reason or (f'{basis}正式来源确认收盘跌停，原保持假设失效。' if limit_down else
        f'仅按{basis}已冻结的日线阶段与同锚参照解释，不确认后续走势。')
    evidence_state = 'unknown' if quote is None else 'background_only' if basis != day else 'verified_daily'
    if evidence_state == 'background_only':
        summary = f'截至{basis}的背景：' + summary
    return {'version': PRIMARY_JUDGMENT_VERSION, 'scenario': scenario, 'label': PRIMARY_SCENARIOS[scenario],
        'summary': summary, 'reason': reason, 'basis_date': basis if _day(basis) else None,
        'evidence_state': evidence_state, 'interpretation': 'frozen_evidence',
        'key_condition': _judgment_condition(watch, level), 'invalidation': _judgment_condition(invalidation, level)}


def candidate_primary_judgment(item, basis, day):
    """Derive a session judgment from the candidate's retained daily evidence."""
    analysis = item.get('analysis') or {}
    stage = analysis.get('stage') or {}
    levels = _frozen_levels(analysis, basis, stage.get('automatic_assessment') or stage)
    return _primary_judgment(item, analysis, levels, basis, day, verified=True)


def append_primary_judgment_compat(stored, derived):
    """Append a dated explanation to old text; never rewrite its historical view."""
    result = deepcopy(stored)
    def append(items, fresh):
        by_symbol = {item['instrument_id']: item for item in fresh if isinstance(item, dict) and item.get('instrument_id')}
        for item in items:
            if not isinstance(item, dict) or 'primary_judgment' in item:
                continue
            candidate = by_symbol.get(item.get('instrument_id'), {})
            judgment = candidate.get('primary_judgment')
            if not judgment or judgment.get('basis_date') != item.get('evidence_date'):
                judgment = _primary_judgment({}, {}, [], item.get('evidence_date'), derived['date'], verified=False)
            item['primary_judgment'] = {**deepcopy(judgment), 'interpretation': 'retained_evidence'}
    for period, section in result.get('sections', {}).items():
        fresh = derived.get('sections', {}).get(period, {})
        append(section.get('items', []), fresh.get('items', []))
        if 'gaps' not in section and fresh.get('gaps'):
            section['gaps'] = deepcopy(fresh['gaps'])
    append(result.get('retained_risks', []), derived.get('retained_risks', []))
    return result


def _primary_group_summary(items):
    groups = []
    for scenario, label in PRIMARY_SCENARIOS.items():
        names = '、'.join(item['name'] for item in items if item['primary_judgment']['scenario'] == scenario)
        if names:
            groups.append(f'{label}：{names}')
    return '；'.join(groups) + '。' if groups else '当前没有可核验的重点对象。'


def build_observation_briefing(view, *, basis_snapshot=None, discovery=None, sampling=None, retained_evidence=False):
    """Explain already frozen projections with bounded, dated research scenarios.

    This pure reader also serves old immutable projections. It never grants a
    signal, fills a missing session, or turns today's research identities into
    yesterday's knowledge. Price comparisons are completed by the strict daily
    engine; this formatter only carries their verified levels and explanations.
    """
    day = view.get('date')
    if not _day(day):
        raise ValueError('自动观察总结需要明确观察日期')
    no_snapshot = view.get('kind') == 'no_snapshot'
    kind = view.get('kind') or (view.get('source') or {}).get('kind') or 'daily_close'
    basis = view.get('basis_date')
    if not _day(basis) or basis > day:
        basis = None if no_snapshot else day
    old = basis_snapshot if isinstance(basis_snapshot, dict) else view.get('basis_snapshot') or {}
    old_day = old.get('basis_date') or old.get('date')
    if not _day(old_day) or old_day > day:
        old = {}; old_day = None
    discovery = discovery if isinstance(discovery, dict) else view.get('discovery') or {}
    discovery_day = discovery.get('basis_date') or discovery.get('date')
    if not _day(discovery_day) or discovery_day > day:
        discovery = {}; discovery_day = None
    suggestions = {s.get('instrument_id'): s for s in (discovery.get('suggestions') or [])[:30]
                   if isinstance(s, dict) and _day(s.get('source_date')) and s['source_date'] <= day}
    old_candidates = {c.get('instrument_id'): c for c in (old.get('candidates') or [])[:200] if isinstance(c, dict)}
    candidates = (view.get('observation_summary') or view.get('research_pool') or []) if no_snapshot else view.get('candidates') or []
    known = []
    for item in candidates[:200]:
        if not isinstance(item, dict) or item.get('scope') not in ('mainboard_core', 'growth_arbitrage'):
            continue
        if any(item.get(key) is not None and (not _day(item[key]) or item[key] > day)
               for key in ('knowledge_date', 'effective_date', 'observed_date')):
            continue
        known.append(item)
    def focused(item):
        return (item.get('lifecycle') != 'archived' and item.get('system_observation_priority',item.get('observation_priority')) != 'retained'
                and item.get('background_role') != 'retained_risk')
    ordered = sorted([item for item in known if focused(item)],
                     key=lambda item: (item.get('scope') != 'mainboard_core',
                         tuple(item.get('attention_order') or (3,item.get('instrument_id','')))))
    selected, count = [], {'mainboard_core': 0, 'growth_arbitrage': 0}
    for item in ordered:
        scope = item['scope']
        if count[scope] < (5 if scope == 'mainboard_core' else 2):
            selected.append(item); count[scope] += 1
    # A newly added candidate still receives a dated research summary while
    # waiting for focus qualification. This does not grant a minute slot.
    if not selected:
        selected = sorted([item for item in known if item.get('lifecycle') not in BLOCKED_LIFECYCLES],
            key=lambda item: tuple(item.get('attention_order') or (5,item['instrument_id'])))[:5]
    selected_ids = {item['instrument_id'] for item in selected}
    def risk_state(item):
        observed = (item.get('analysis') or {}).get('stage') or {}
        observed = observed.get('automatic_assessment') or observed
        return item.get('lifecycle') in BLOCKED_LIFECYCLES or observed.get('code') in BLOCKED_LIFECYCLES
    risk_candidates = sorted([item for item in known if item['instrument_id'] not in selected_ids
                              and (item.get('observation_priority') == 'retained' or item.get('lifecycle') == 'archived'
                                   or item.get('background_role') == 'retained_risk')
                              and risk_state(item)],
        key=lambda item: (item['scope'] != 'mainboard_core', item.get('lifecycle') == 'archived',
                          -int((item.get('effective_date') or item.get('observed_date') or '0000-00-00').replace('-', '')),
                          item['instrument_id']))[:3]
    risk_ids = {item['instrument_id'] for item in risk_candidates}
    market = view.get('market') or {}
    market_stage = market.get('stage') or {}
    market_label = market_stage.get('label') if isinstance(market_stage.get('label'), str) else None
    items = []
    for item in [*selected, *risk_candidates]:
        symbol, name = item['instrument_id'], item.get('name') or item['instrument_id']
        direction = item.get('direction') or '方向归属待核验'
        analysis = item.get('analysis') or {}
        stage = analysis.get('stage') or {}
        automatic = stage.get('automatic_assessment') if stage.get('state') == 'manual_override' else None
        system_stage = automatic or stage
        stage_code = system_stage.get('code', 'unknown')
        evidence_day = basis
        current = not no_snapshot and _quote(item.get('quote'), basis) is not None
        if no_snapshot:
            source_meta = item.get('automation') or {}
            suggested = suggestions.get(symbol, {})
            candidate_old = old_candidates.get(symbol, {})
            evidence_day = suggested.get('source_date') or source_meta.get('basis_date') or old_day
            if not _day(evidence_day) or evidence_day > day:
                evidence_day = None
            # Only a matched frozen old candidate can supply old numerical
            # levels. Today's name/reason alone cannot reconstruct a price.
            analysis = (candidate_old.get('analysis') or {}) if old_day == evidence_day else {}
            stage_code = 'unknown'
        else:
            suggested = {}
        stage_for_levels = (analysis.get('stage') or {}) if no_snapshot else system_stage
        levels = _frozen_levels(analysis, evidence_day, stage_for_levels)
        by_scope = {level['scope']: level for level in levels}
        repair_level, floor, trend = by_scope.get('原失败修复') or by_scope.get('修复'), by_scope.get('结构'), by_scope.get('趋势')
        peers = [{'instrument_id': p['instrument_id'], 'name': p.get('name') or p['instrument_id'],
                  'relation': '同一留存研究分组中的对照，不代表完整题材或带动因果'}
                 for p in selected if p['instrument_id'] != symbol and p['scope'] == item['scope'] and p.get('direction') == item.get('direction')][:3]
        peer_names = '、'.join(p['name'] for p in peers)
        repair_confirm = ([f'先核对能否收复并保持{_price(repair_level["price"])}（{repair_level["reference_date"]}形成的冻结修复参照）。']
                          if repair_level else ['先补齐当期可比前收、前日高点和公司行动口径，再建立修复参照。'])
        if stage_for_levels.get('failure') and '原失败修复' not in by_scope:
            repair_confirm = ['先核验原失败的冻结参照与公司行动换算；缺这一证据时，不能用更低的新参照宣称旧修复已完成。']
        downside_confirm = ([f'若后续完整收盘失守{_price(floor["price"])}（{floor["reference_date"]}形成的结构低点），继续下跌风险加重，撤销对应结构假设。']
                            if floor else ['先核对最新有效收盘与此前完整结构低点，缺参照时不把旧强势视作低风险。'])
        if trend:
            downside_confirm.append(f'同时复核生成日固定MA10 {_price(trend["price"])}，不随以后均线下移改写原参照。')
        if peer_names:
            repair_confirm.append(f'同档对照{peer_names}能否共同保持；单股反弹不证明方向共振。')
        else:
            repair_confirm.append('同方向对照尚不足，先核验方向归属与有效样本，不能用名字相似补齐。')
        failed = stage_code in ('negative_feedback', 'ebb', 'archived') or (analysis.get('process') or {}).get('daily_result') in ('failed_to_hold', 'limit_down_at_close')
        failure = system_stage.get('failure') or {}
        if not current:
            reasons = []
            height = suggested.get('board_count')
            if type(height) is int and height > 0:
                reasons.append(f'旧来源{evidence_day}记录{height}板辨识度')
            strength = suggested.get('return_30d_pct')
            if _number(strength):
                reasons.append(f'旧来源固定30市场日相对强度{strength:+.2f}%')
            if not reasons:
                paths = item.get('paths') or []
                reasons.append('沿趋势结构与情绪反馈两路持续核验' if len(paths) > 1 else
                               '沿趋势结构保持路径持续核验' if 'trend' in paths else '沿情绪接力反馈路径持续核验')
            why = '；'.join(reasons) + '，因此继续保留观察身份；这些旧依据不代表当日走势。'
            assessment = f'{name}：先核验当期结构和负反馈，暂不能判断已修复、已止跌或风险解除。'
            repair = {'state': 'unknown', 'label': '修复预期需要当期证据',
                      'reason': f'{why} 下一步先看新报价能否收复有效参照，再看保持与方向反馈。', 'confirm': repair_confirm}
            downside = {'state': 'unknown', 'label': '继续下跌风险尚未核清',
                        'reason': '缺指定日行情，不能因旧来源入选就认为下跌风险较小；应先核对低点、收盘和旧失败条件。', 'confirm': downside_confirm}
            stabilization = {'state': 'unknown', 'label': '是否止跌待新证据',
                             'reason': '需要最新两个连续完整市场日的低点与收盘，核对低点是否继续下移、收盘是否改善；缺档不能算止跌。',
                             'confirm': ['先取得可比日线，再用有效盘中采样检查改善是否仍在；采样不等于连续承接。']}
        else:
            stage_reason = ' '.join(str(r) for r in (system_stage.get('reasons') or [])[:2])
            thesis = (analysis.get('selection') or {}).get('thesis') or '继续核验原结构是否保持'
            why = f'{basis}已核日线：{thesis}'
            if failed:
                assessment = f'{name}：旧结构或修复仍有负反馈，先看独立修复，继续下跌风险尚未解除。'
                repair = {'state': 'unconfirmed', 'label': '原修复未成立，观察新修复条件',
                          'reason': stage_reason or '已核负反馈仍在，单次反弹不能恢复旧假设。', 'confirm': repair_confirm}
                downside = {'state': 'elevated', 'label': '继续走弱风险尚未解除',
                            'reason': ' '.join(str(r) for r in (analysis.get('counter') or [])[:2]) or stage_reason,
                            'confirm': downside_confirm}
            elif stage_code == 'repair':
                assessment = f'{name}：已出现日线修复证据，接下来检验保持；尚不能确认盘中承接或旧风险消失。'
                repair = {'state': 'daily_observed', 'label': '日线修复已有证据，保持待检验', 'reason': stage_reason, 'confirm': repair_confirm}
                downside = {'state': 'conditional', 'label': '再失守风险仍需跟踪', 'reason': '收复后的再次失守与原失败分别留证；新修复不抹除旧负反馈。', 'confirm': downside_confirm}
            elif stage_code in ('focus', 'acceleration'):
                assessment = f'{name}：目前先看强势结构能否延续，同时防范分歧后失守，不能只凭收涨或封板认定可参与。'
                repair = {'state': 'holding_watch', 'label': '先看结构保持，分歧后再核修复', 'reason': stage_reason or thesis, 'confirm': repair_confirm}
                downside = {'state': 'conditional', 'label': '分歧与兑现风险需要核验', 'reason': '当前强势事实不保证下一交易日延续；重点看冻结参照与同方向反馈是否同时转弱。', 'confirm': downside_confirm}
            else:
                assessment = f'{name}：当前修复和结构仍待确认；下一步核对参照保持与低点变化，不急于认定止跌或方向重新转强。'
                repair = {'state': 'unconfirmed', 'label': '修复仍需确认', 'reason': stage_reason or thesis, 'confirm': repair_confirm}
                downside = {'state': 'conditional', 'label': '未收复与再下探风险继续核验', 'reason': '先区分尚未收复和收复后再失守；收盘改善不足以单独排除下探风险。', 'confirm': downside_confirm}
            stabilization = deepcopy(analysis.get('stabilization') or {'state': 'unknown', 'label': '止跌迹象尚无完整核验',
                'reason': '旧投影未冻结连续两市场日的低点与收盘核验，不借局部涨幅补成止跌结论。', 'confirm': ['核对下一完整交易日的低点和收盘能否延续改善。']})
        primary = _primary_judgment(item, analysis, levels, evidence_day, day, verified=current)
        if retained_evidence:
            primary['interpretation'] = 'retained_evidence'
        watch = [primary['key_condition']['text'], primary['invalidation']['text']]
        if peer_names:
            watch.append(f'对照{peer_names}的同档强弱；个股和方向分别判断。')
        else:
            watch.append(f'核对“{direction}”的有据同方向样本；归属和覆盖未知时保留独立观察。')
        if failure:
            watch.append('旧失败记录继续保留；后来的改善单独核验，不恢复原失败轮次。')
        base = {'instrument_id': symbol, 'name': name, 'scope': item['scope'], 'direction': direction,
                'priority': item.get('system_observation_priority',item.get('observation_priority', 'focus')), 'assessment': assessment, 'why_watch': why,
                'close_summary':deepcopy(item.get('close_summary')),
                'repair': repair, 'downside': downside, 'stabilization': stabilization,
                'primary_judgment': primary,
                'watch_next': watch, 'levels': levels, 'peers': peers, 'evidence_date': evidence_day,
                'current_evidence': current and basis == day, 'basis_evidence_verified': current, 'assessment_source': 'system', 'minute_signals_verified': False}
        if stage.get('state') == 'manual_override':
            base['manual_note'] = '另有人工纠正记录；本总结先列系统按来源核验的证据，人工说明单独保留。'
        if symbol in risk_ids:
            base['observation_role'] = 'retained_risk'
            base['priority'] = 'retained'
            base['summary'] = base['assessment']
            base['watch_next'].append('已降级或退出重点，旧失败继续留档；独立修复须重新核验，本复核不恢复重点身份。')
        items.append(base)
    risk_items = [item for item in items if item['instrument_id'] in risk_ids]
    items = [item for item in items if item['instrument_id'] in selected_ids]
    names = '、'.join(item['name'] for item in items if item['scope'] == 'mainboard_core')
    groups = []
    for scope, direction in dict.fromkeys((item['scope'], item['direction']) for item in items):
        members = [item for item in items if item['scope'] == scope and item['direction'] == direction]
        groups.append({'scope': scope, 'name': direction, 'members': [item['instrument_id'] for item in members],
                       'watch': '、'.join(item['name'] for item in members),
                       'summary': '分别核对核心是否守住参照、同组是否一起改善；研究分组不等于完整题材。'})
    sample_status = sampling if isinstance(sampling, dict) else view.get('sampling') or {}
    usable_samples = {}
    if sample_status.get('date') == day:
        for sample in (sample_status.get('samples') or [])[:5]:
            if not isinstance(sample, dict):
                continue
            quote = sample.get('quote') or {}
            if (sample.get('current_valid') is True and quote.get('trade_date') == day and quote.get('valid') is True
                    and _positive(quote.get('latest_price')) and (sample.get('state') or {}).get('valid') is True):
                usable_samples[quote.get('instrument_id')] = quote
    background_dates = [d for d in (old_day, discovery_day) if _day(d)]
    background_basis = max(background_dates) if background_dates else None
    next_plan = view.get('next_session_plan') or {}
    known_next = next_plan.get('next_trade_date')
    known_next = known_next if _day(known_next) and known_next > day else None
    sections = {}
    titles = {'intraday': '盘中观察', 'after_close': '盘后总结', 'next_session': '下一交易日预案'}
    for section, title in titles.items():
        section_items = []
        for original in items:
            item = deepcopy(original)
            quote = usable_samples.get(item['instrument_id']) if section == 'intraday' else None
            if section == 'intraday':
                if quote:
                    item['assessment'] = (f'{item["name"]}：当期有效采样报价{_price(quote["latest_price"])}；'
                        '先核对原参照的同口径换算和下一批反馈，不能据一个采样认定修复保持。')
                    item['sample'] = {key: quote.get(key) for key in ('latest_price', 'source_time_ms', 'received_at_ms', 'quote_time_ms')}
                    item['sample']['clock_quality'] = 'security_time' if quote.get('quote_time_ms') is not None else 'batch_time_only'
                    if quote.get('quote_time_ms') is None:
                        item['assessment'] += '来源仅有批次时刻，单股报价时刻未知。'
                else:
                    item['assessment'] = f'{item["name"]}：先核验原结构是否仍在、是否继续下探；当前缺可用的当期盘中样本。'
                item['watch_next'] = ['先核验报价对应日、来源时刻与缺档，随后读取实际同档反馈。', *item['watch_next']]
            elif section == 'next_session':
                item['assessment'] = f'{item["name"]}：{item["primary_judgment"]["summary"]}'
            section_items.append(item)
        next_plan = view.get('next_session_plan') or {}
        target = (next_plan.get('next_trade_date') or next_plan.get('target_date')) if section == 'next_session' else None
        target = target if _day(target) and target > day else None
        if no_snapshot:
            if not names:
                summary = '当前没有可核验的主板重点对象；先补齐本地正式来源和可知观察池，系统再生成具体观察。'
            elif section == 'intraday':
                summary = f'盘中先核验{names}的有效报价、低点和原参照，再看改善能否保持；目前仅有旧来源，不能给出今日承接结论。'
            elif section == 'after_close':
                summary = f'所选日盘后资料尚缺；{names}需逐只对账收盘、低点与旧失败参照，才能区分已修复、仍走弱和仅反弹。'
            else:
                summary = _primary_group_summary(section_items)
            status = 'data_gap'
        elif section == 'intraday':
            summary = (f'重点跟踪{names}。已有有效当期采样的先比来源时刻和后续反馈；缺档对象先核验，日线改善不直接当作盘中修复。'
                       if usable_samples else f'围绕{names or "已列观察对象"}核对修复参照和下跌风险；当前未取得可用当期盘中证据，先按冻结日线列核验清单。')
            status = 'sample_observed' if usable_samples else 'awaiting_intraday_evidence'
        elif section == 'after_close' and kind == 'session_plan':
            summary = f'当日收盘总结尚未形成；目前只依据{basis}收盘核对{names or "已列对象"}，收盘后由新事实重新检验修复、风险与止跌线索。'
            status = 'awaiting_close'
        elif section == 'after_close':
            summary = f'{basis}盘后主要判断：' + _primary_group_summary(section_items)
            status = 'observed'
        else:
            summary = _primary_group_summary(section_items)
            status = 'conditional_plan' if target else 'target_calendar_unknown'
        sections[section] = {'title': title, 'status': status, 'summary': summary, 'items': section_items,
                             'basis_date': basis if not no_snapshot else background_basis, 'target_date': target}
        if section == 'next_session':
            if not no_snapshot and kind == 'daily_close' and basis == day and known_next:
                auction_check = f'在已核下一交易日{known_next}竞价前，复核本次{basis}收盘作为该日严格前收及公司行动，再比较竞价；高开不直接确认修复。'
            else:
                auction_check = '竞价前先取得目标交易日严格前一市场日的已核收盘及公司行动，再核对竞价；旧依据仅作研究背景，不能自动当作该日实际前收。'
            sections[section]['gaps'] = [auction_check]
    if risk_items:
        risk_names = '、'.join(item['name'] for item in risk_items)
        sections['after_close']['summary'] += f' 已降级或退出重点的{risk_names}继续单列风险复核，具体修复条件和原价位见下方风险记录。'
    gaps = []
    if no_snapshot:gaps.append('所选日尚无事实投影；重点对象来自当时已知持续池，旧来源日期单列，不补造当日强弱。')
    if not usable_samples:gaps.append('缺有效当期盘中样本，承接、持续保持和先后顺序尚不能核验。')
    if sections['next_session']['target_date'] is None:gaps.append('下一交易日未取得正式日历确认，预案保留条件，不猜测日期。')
    if not items:gaps.append('当前没有满足重点展示条件的对象；已降级风险如有则另列，系统不预置个股案例。')
    return {'version': 'core-observation-briefing-v1', 'date': day, 'basis_date': background_basis if no_snapshot else basis,
            'state': 'data_gap' if no_snapshot or not any(item['basis_evidence_verified'] for item in [*items, *risk_items]) else 'ready',
            'headline': (f'重点观察{names}，按各股主要判断核验' if names else
                         '当前暂无主板重点，先复核已降级对象的旧失败与下跌风险' if risk_items else '等待有据核心观察对象'),
            'focus': [{key: item[key] for key in ('instrument_id', 'name', 'scope', 'direction', 'priority')} for item in items if item['priority']=='focus'],
            'directions': groups, 'sections': sections, 'gaps': gaps,
            'market_context': {'label': market_label, 'notice': '市场环境、研究方向和个股分别核验，不由少数对象推断全市场周期。'},
            'retained_risks': risk_items,
            'source_notice': '系统依据已留存证据自动总结；事实日期与实际发布时间分别留存，后来解释不改写历史观点。条件预案不等于已发生的走势，不确认买点或成交。',
            'requires_manual_writing': False, 'minute_signals_verified': False}

def build_research_background_briefing(view, *, sampling=None, retained_evidence=False):
    """Explain verified older facts without promoting them to current facts."""
    background = deepcopy(view)
    for item in background.get('candidates', []):
        if item.get('basis_analysis'):
            item['analysis'] = deepcopy(item['basis_analysis'])
    result = build_observation_briefing(background, sampling=sampling, retained_evidence=retained_evidence)
    basis = background['basis_date']
    result['state'] = 'background_only'
    result['source_notice'] = f'当前研究身份与截至{basis}的真实背景分别标注；不代表今日行情、当日阶段或已发生的修复。'
    result['gaps'].insert(0, '尚无所选日完整行情；以下价位与结构仅为明确来源日的研究背景。')
    for key, section in result['sections'].items():
        if key == 'after_close':
            section['status'] = 'background_only'
        section['summary'] = f'截至{basis}的研究背景：' + section['summary']
        for item in section['items']:
            item.update(current_evidence=False, background_only=True)
            item['assessment'] = f'{basis}背景：' + item['assessment']
    for item in result['retained_risks']:
        item.update(current_evidence=False, background_only=True)
        item['summary'] = f'{basis}背景：' + item['summary']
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
        analysis['stabilization'] = _stabilization_observation(item, basis, days, stage)
        item['analysis'] = analysis
        if source.get('kind') == 'session_plan':
            item['primary_judgment'] = candidate_primary_judgment(item, basis, day)
        item['plan'] = _plan(item, day, basis, days, analysis, peers, source)
        item['history'] = [history[d] for d in sorted(history)][-8:]
        item['history_scope'] = '最近8个实际报价；完整K线从原不可变行情接口按basis_date打开。'
        item['lifecycle_label'] = LIFECYCLE_LABELS.get(item.get('lifecycle'), '待核验')
        item['participation_eligible'] = False
        from app.services.core_observation_policy import assess, attention_order
        priority, assessment, assessed_stage = assess(item,item,basis)
        item['system_observation_priority'] = priority
        item['attention_assessment'] = assessment
        item['attention_order'] = list(attention_order({**item,'observation_priority':priority,
            'automation':{'stage':(assessed_stage or {}).get('code'),'assessment':assessment}}))
    directions = _directions(bounded, day, basis)
    session = source.get('kind') == 'session_plan'
    target = day if session else next((d for d in days if d > day), None)
    core = [c['instrument_id'] for c in bounded if c['scope'] == 'mainboard_core']
    growth = [c['instrument_id'] for c in bounded if c['scope'] == 'growth_arbitrage']
    result = {'version': VERSION, 'date': day, 'basis_date': basis, 'candidates': bounded,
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
    result['next_session_plan']['next_trade_date'] = next((d for d in days if d > day), None)
    result['briefing'] = build_observation_briefing(result)
    return result
