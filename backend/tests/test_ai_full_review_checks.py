"""跨栏目复盘用纯合成回执核对，不能用另一档或另一只证券消除告警。"""
from copy import deepcopy

import pytest

from app.services import ai_answer_review as check, ai_facts

DAY = '2026-11-04'
PAGE = {'market_scope': 'full_review', 'observation': {'through': DAY}}


def data():
    evidence = {
        'overview': {'turnover': {
            'amount': 220_000_000_000, 'amount_change': -3_456_123_456,
            'amount_previous_date': '2026-11-03',
            'dates': {'trade_date': DAY, 'previous_date': '2026-11-03'},
            'metrics': {'amount_change': {'unit': 'CNY', 'value': -3_456_123_456}}}},
        'auction': {'auction_brief': {'summary': {'amount': 2_300_000_000, 'valid': 21}}},
        'intraday': {'slots': [{'slot': '0935', 'state': 'partial',
                                'turnover': {'amount': 67_890_000_000, 'valid': 4096}}]},
        'noon': {'noon_brief': {'amount': {'value': 146_700_000_000, 'valid': 4096}}},
        'close': {'closing_pools_brief': {'turnover': {'amount': 220_000_000_000, 'valid': 4096}}},
        'gainers': {'ranking': {'end': DAY}, 'stocks': {'items': [
            {'name': '合成甲', 'instrument_id': '000001.SZ', 'amount': 736_400_000}]}},
        'abnormal': {'monitor_scope': 'historical', 'monitor_observed_date': DAY,
                     'monitor_fetched_at': DAY+'T17:01:00+08:00', 'quote_as_of': DAY,
                     'stocks': {'items': [{'evidence_type': 'provider_monitor', 'name': '*合成乙',
                                 'event_type': '严重异动', 'instrument_id': '000002.SZ',
                                 'observed_date': DAY, 'start_date': '2026-11-05', 'end_date': '2026-11-18'}]}},
    }
    return {'tool_name': 'read_market_overview', 'date': DAY, 'state': 'partial', 'ok': True,
            'summary': {'modules': [{'module': k, 'state': 'partial'} for k in evidence]},
            'evidence': [{'kind': k, 'dates': {'trade_date': DAY}, 'data': value, 'evidence_id': 'qa-'+k}
                         for k, value in evidence.items()]}


def codes(text, source=None, anchor=PAGE):
    result = check.review(text, [source or data()], anchor)
    return {i['code'] for i in result['issues']}


def test_full_review_does_not_bind_one_total_reference_to_the_following_daily_difference():
    source = data()
    before = deepcopy(source)
    answer = """全市场累计成交额2200.00亿元〔F01〕，较11-03减少约34.56亿元（-1.55%）。
已核验21只异动样本，成交额23亿元。
09:35 成交678.90亿元。半日成交1467亿元。
榜首合成甲，成交7.36亿元。
已观察2只样本，例如*合成乙：严重异动，监控期2026-11-05至2026-11-18，当日收平。
## 八、下一交易日复核条件（11-05）"""
    review = check.review(answer, [source], PAGE)
    assert not review['issues'] and review['state'] == 'limited'
    assert review['referenced_ids'] == ['F01']
    assert review['facts'][0]['raw'] == '220000000000'
    assert any(r.get('raw') == '-3456123456' for r in review['facts'])
    assert source == before
    rows = ai_facts.model_rows([source])
    assert rows[0].startswith('F01 ') and sum(len(r.encode())+4 for r in rows) <= ai_facts.MAX_MODEL_BYTES


@pytest.mark.parametrize('text,code', [
    ('成交220.00亿元〔F01〕，较前日减少34.56亿元。', 'amount_unit'),
    ('成交2200亿元〔F01〕，较前日减少3.46亿元。', 'amount_unit'),
    ('成交2200亿元〔F01〕，较前日 +34.56亿元。', 'amount_sign'),
    ('较前日 +34.56亿元。', 'amount_sign'),
    ('成交1467亿元〔F01〕，午评成交1467亿元。', 'amount_unit'),
    ('收盘成交1467亿元。', 'amount_unmatched'),
    ('合成甲成交2200亿元。', 'amount_unmatched'),
    ('竞价成交7.36亿元。', 'amount_unmatched'),
    ('09:35 成交1467亿元。', 'amount_unmatched'),
    ('收盘成交7.36亿元。', 'amount_unmatched'),
    ('全市场成交额2,200亿元〔F99〕。', 'reference'),
])
def test_comparable_claims_are_checked_independently(text, code):
    assert code in codes(text)


def test_a_reference_next_to_an_amount_does_not_apply_across_clauses():
    assert not codes('全市场成交额2,200亿元〔F01〕，较11-03减少34.56亿元。')
    assert not codes('竞价成交23亿元，09:35 成交678.9亿元，午评成交1467亿元，收盘成交2200亿元。')
    assert not codes('成交2200亿元〔F01〕，同日另一项费用1.2万元。')
    assert 'amount_unit' in codes('成交2200亿元〔F01〕，另一项成交差34.56亿元〔F01〕。')


def test_missing_closing_pool_can_only_use_the_bound_currency_metric_without_renumbering():
    source = data()
    overview = source['evidence'][0]['data']['turnover']
    overview['metrics']['amount'] = {'value': overview['amount'], 'unit': 'CNY'}
    assert not list(ai_facts.supplemental_amounts([source], DAY, [r for r in ai_facts.ledger([source]) if r["kind"] == "amount"]))
    source['evidence'] = [item for item in source['evidence'] if item['kind'] != 'close']
    line = '日终成交额2,200亿元，较 11 月 3 日减少34.56亿元〔F01〕。'
    assert not codes(line, source)
    assert 'amount_sign' in codes(line.replace('减少', '增加'), source)
    assert 'amount_scope' in codes('收盘成交2200亿元〔F01〕', source)
    ledger = ai_facts.ledger([source])
    assert ledger[0]['measure'] == 'daily_change'
    for bad in ({'unit': 'USD'}, {'value': 0}, {'value': None}):
        invalid = deepcopy(source)
        invalid['evidence'][0]['data']['turnover']['metrics']['amount'].update(bad)
        assert not list(ai_facts.supplemental_amounts([invalid], DAY, ledger))
        assert ai_facts.ledger([invalid]) == ledger


def test_stock_reference_is_not_a_market_total_or_a_list_capture_clock():
    identifier = next(r['id'] for r in ai_facts.ledger([data()]) if r.get('symbol') == '000001.SZ')
    line = f'当日跌约0.65%，收盘10.00元，成交额7.36亿元〔{identifier}〕。'
    assert not codes(line)
    assert not codes('历史监控于 **11 月 4 日 17:01** 留存，合成甲' + line)
    assert 'amount_scope' in codes('全市场' + line)
    assert 'amount_scope' in codes('09:35 合成甲' + line)
    assert 'amount_unit' in codes(line.replace('7.36', '73.6'))


@pytest.mark.parametrize('tool', ['read_market_data', 'read_market_overview'])
def test_daily_breadth_needs_balanced_counts_from_one_observation(tool):
    counts = {'up_count': 2, 'down_count': 5, 'flat_count': 0, 'sample_count': 7,
              'unknown_count': 1, 'observed_count': 8}
    source = data()
    source['tool_name'] = tool
    evidence = source['evidence'][0]
    if tool == 'read_market_data':
        evidence.update(kind='market_distribution', data=counts)
    else:
        evidence['data']['market_distribution'] = counts
    def rows():
        return [r for r in ai_facts.ledger([source]) if r['kind'] == 'breadth']
    assert len(rows()) == 1 and rows()[0]['value'] == '涨2，跌5，平0，可比7，观察8，未知1'
    for key in counts:
        before = counts[key]
        for bad in (None, True, -1, before+1):
            counts[key] = bad
            assert not rows()
        counts[key] = before
    evidence['dates']['trade_date'] = '2026-11-03'
    assert not rows()


@pytest.mark.parametrize('problem', ['wrong_module_day', 'unknown', 'failed', 'unit', 'value', 'comparison_day'])
def test_missing_inputs_never_supply_a_comparable_close_difference(problem):
    source = data()
    overview = source['evidence'][0]
    change = overview['data']['turnover']
    if problem == 'wrong_module_day':
        overview['dates']['trade_date'] = '2026-11-05'
    elif problem == 'unknown':
        source['summary']['modules'][0]['state'] = 'unknown'
    elif problem == 'failed':
        source['ok'] = False
    elif problem == 'comparison_day':
        change['amount_previous_date'] = DAY
    else:
        change['metrics']['amount_change'][problem] = 'USD' if problem == 'unit' else 3456123456
    assert not any(r.get('raw') == '-3456123456' for r in ai_facts.ledger([source]))


PERIOD = '*合成乙：严重异动，监控期2026-11-05至2026-11-18'


@pytest.mark.parametrize('text', [
    PERIOD, PERIOD+'，当日-1.23%', '## 五、下一交易日复核条件（11-05）',
    '### 下一交易日复核条件（2026-11-05）',
])
def test_known_monitor_schedule_and_standalone_future_check_heading(text):
    assert not codes(text)


@pytest.mark.parametrize('text', [
    PERIOD.replace('合成乙', '合成丙'), PERIOD.replace('11-05', '11-06'), PERIOD.replace('11-18', '11-19'),
    PERIOD.replace('监控期', '监管期'), PERIOD+'已封板', PERIOD+'，11-06已经封板',
    '## 下一交易日复核条件（11-05）已涨停', '11-05已收盘', '11-18监控结束后已涨停',
    '## 下一交易日复核条件（11-05）\n11-05 收盘下跌',
])
def test_future_quotes_and_other_schedules_still_conflict(text):
    assert 'later_day' in codes(text)


@pytest.mark.parametrize('problem', ['wrong_key', 'newer', 'other_day', 'wrong_scope', 'unavailable', 'other_stock_day',
                                      'untyped', 'wrong_event', 'intraday', 'invalid_timestamp'])
def test_monitor_schedule_requires_bound_same_day_evidence(problem):
    source = data()
    anchor = deepcopy(PAGE)
    evidence = source['evidence'][-1]
    detail = evidence['data']
    row = detail['stocks']['items'][0]
    if problem == 'wrong_key':
        source['tool_name'] = 'read_news_events'
    elif problem == 'intraday':
        anchor['observation']['stage'] = '1430'
    elif problem == 'unavailable':
        source['summary']['modules'][-1]['state'] = 'unknown'
    elif problem == 'newer':
        detail['monitor_fetched_at'] = '2026-11-05T09:12:10+08:00'
    elif problem == 'other_day':
        detail['monitor_observed_date'] = '2026-11-03'
    elif problem == 'wrong_scope':
        detail['monitor_scope'] = 'latest'
    elif problem == 'other_stock_day':
        row['observed_date'] = '2026-11-03'
    elif problem == 'untyped':
        row.pop('evidence_type')
    elif problem == 'wrong_event':
        row['event_type'] = '其他异动'
    else:
        detail['monitor_fetched_at'] = 'unknown'
    assert 'later_day' in codes(PERIOD, source, anchor)



@pytest.mark.parametrize('text,code', [
    ('10:30 成交2200亿元。', 'amount_unmatched'),
    ('09:35 合成甲成交7.36亿元。', 'amount_unmatched'),
    ('半日合成甲成交7.36亿元。', 'amount_unmatched'),
    ('09:35 成交2200亿元〔F01〕。', 'amount_scope'),
    ('合成甲成交2200亿元〔F01〕。', 'amount_scope'),
    ('较昨日成交增加34.56亿元。', 'amount_sign'),
    ('收盘成交2200亿元〔F01〕，成交较昨日减少2200亿元〔F01〕。', 'amount_scope'),
    ('收盘成交2200亿元，较昨日减少2200亿元。', 'amount_unmatched'),
])
def test_wrong_stage_instrument_direction_or_delta_cannot_reuse_another_total(text, code):
    assert code in codes(text)


def test_missing_prior_comparison_or_auction_does_not_fall_back_to_today():
    source = data()
    source['summary']['modules'][0]['state'] = 'unknown'
    source['summary']['modules'][1]['state'] = 'unknown'
    for claim in ['竞价成交2200亿元', '较昨日减少2200亿元']:
        assert codes(claim, source) == {'amount_unmatched'}
    assert not codes('今日放量成交2200亿元〔F01〕', source)
    assert not codes('今日放量成交2200亿元')


def test_schedules_can_only_remove_their_own_date_tokens():
    assert 'later_day' in codes('2026-11-05已收盘，'+PERIOD)
    assert 'later_day' in codes(PERIOD+'，当日收平，2026-11-19涨停')
    assert 'later_day' in codes(PERIOD+'，已收盘')
    assert 'later_day' in codes('## 下一交易日复核条件（11-05）\n'+PERIOD.replace('11-18','11-13'))


def test_main_scope_reference_and_signed_change_in_same_line():
    rows = ai_facts.ledger([data()])
    ref = next(r['id'] for r in rows if r.get('measure') == 'daily_change')
    assert not codes(f'成交额2,200.00亿元〔F01〕，较上日减少34.56亿元〔{ref}〕。')
    assert not codes(f'全日收盘成交2200亿元〔F01〕及日差额-34.56亿元〔{ref}〕。')
    assert 'amount_unit' in codes(f'全日收盘成交2200亿元〔F01〕及日差额-3.46亿元〔{ref}〕。')


@pytest.mark.parametrize('subject', ['合成甲', '000001', '000001.SZ', '合成甲（000001）'])
@pytest.mark.parametrize('detail', [
    '，当日-1.79%、收盘10.00元、',
    '较前一日走低，标签待复查，跟踪期仍未结束，当日收盘10.00元、',
    '，排名靠前，来源为留存样本，涨跌幅+2.51%，收盘10.00元、',
])
def test_full_review_stock_identity_survives_intervening_clauses(subject, detail):
    source = data()
    facts = ai_facts.ledger([source])
    identifier = next(r['id'] for r in facts if r.get('symbol') == '000001.SZ')
    statement = f'榜首{subject}{detail}成交7.36亿元〔{identifier}〕'
    for stocks in (True,False):
        def issues(text):
            review = check.review(text,[source],PAGE,include_stocks=stocks)
            return {i['code'] for i in review['issues']}
        assert not issues(statement)
        assert 'amount_unit' in issues(statement.replace('7.36亿元','73.64亿元'))
        assert 'amount_scope' in issues(statement.replace(f'〔{identifier}〕','〔F01〕'))
        assert 'amount_scope' in issues(statement.replace(subject,'全市场'))
        assert not issues(f'前一项见〔F01〕，{statement}，全市场另列')
        assert not issues(f'{subject}见〔{identifier}〕，全市场成交2200亿元〔F01〕')
