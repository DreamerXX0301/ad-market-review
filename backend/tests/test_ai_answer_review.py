"""Contradiction fixtures for local observations, no user prompts or market data."""
from copy import deepcopy
import json

import httpx
import pytest

from app.services import ai_answer_review as check, ai_facts, ai_read_tools
from app.services.ai_runtime import AIRuntime
from test_ai_agent_round import modern_agent_client as client, create, complete, final, function, mock_network
from test_ai_semantic_round import planned
from test_ai_service import drive, enable, fake

DAY = '2026-11-04'
PAGE = {'as_of':DAY, 'observation':{'through':DAY,'stage':'0945','cutoff_at':DAY+'T09:45:33+08:00'}}


def synthetic(slot='0945', diff=-2_945_529_175.04):
    result = ai_read_tools._result('read_intraday_data', DAY)
    result['state'] = 'available'
    result['evidence'].append({'kind':'intraday:'+slot, 'evidence_id':'qa-'+slot,
        'dates':{'collected_end_at':DAY+'T'+ai_facts.label_for(slot)+':33+08:00'},
        'data':{'turnover':{'amount':200_000_000_000,'valid':100,
                           'amount_comparison':{'previous_amount':50_000_000_000,
                             'comparison_amount':50_000_000_000 + diff,'change_from_previous':diff,'comparable_count':99}},
                'indices':[{'instrument_id':'000001.SH','name':'合成综合','change_pct':0.45 if slot=='0945' else 0.31}],
                'previous_limit_up_feedback':{'total':50,'priced':50,'promotion_count':11},
                'breadth':{'up':50,'down':48,'flat':1,'valid':99,'observed':100},
                **({'baseline_slot':'0935','interval_amount':{'change_from_previous':-10_700_464_629.03,
                    'previous_amount':90_000_000_000,'comparison_amount':79_299_535_370.97,
                    'comparable_count':100, 'previous_comparable_count':99}} if slot=='0945' else {})}})
    return result


def samples():
    return [synthetic('0935', 7_754_935_453.99),synthetic()]


def test_decimal_conversions_preserve_the_two_denominators_and_four_endpoint_evidence():
    results = samples()
    original = deepcopy(results)
    rows = ai_facts.ledger(results)
    assert results == original
    assert [r['value'].split('，')[0] for r in rows if r.get('measure') in ('cumulative','interval')] == [
        '+77.55亿元','-29.46亿元','-107.00亿元']
    interval = next(r for r in rows if r.get('measure')=='interval')
    assert '四端点' in interval['label'] and '100只' in interval['value'] and '99只' in interval['value']
    assert interval['evidence_id']=='qa-0945' and interval['raw']=='-10700464629.03'
    assert ai_facts.model_rows(results)[0].startswith('F01')
    assert next(r for r in rows if r['kind']=='index_change')['direction']==1
    source = synthetic()
    source['evidence'][0]['data']['turnover']['amount_comparison']['previous_amount'] += 88
    assert check.review('保留未知',[source],PAGE)['state']=='conflict'


def test_interval_claims_bind_to_the_named_denominator_and_stage():
    source = synthetic()
    source['evidence'][0]['data']['interval_amount']['amount'] = 80_000_000_000
    rows = ai_facts.ledger([source])
    interval = next(row for row in rows if row.get('measure') == 'interval')
    assert interval['id'] == 'F03'
    assert '当日两端点100只 800.00亿元' in interval['value']
    assert '四端点99只 当日793.00亿元、前日900.00亿元' in interval['value']
    for line in ('四端点同批证券区间成交793.00亿元', '四端点前日成交额900亿元',
                 '当日两端点区间成交800亿元', '四端点成交差-107.00亿元'):
        assert not check.review(line+'〔F03〕', [source], PAGE)['issues']
    for line in ('四端点核验的同批证券区间成交约 **800.00亿元**', '两端点成交793亿元',
                 '四端点前日成交额793亿元', '四端点区间成交差800亿元'):
        assert check.review(line+'〔F03〕', [source], PAGE)['state'] == 'conflict'
    del source['evidence'][0]['data']['interval_amount']['amount']
    assert '100只 未知' in ai_facts.ledger([source])[2]['value']
    assert check.review('当日两端点成交800亿元〔F03〕', [source], PAGE)['state'] == 'conflict'


def test_adjacent_references_allow_only_the_value_for_the_named_slot():
    results = samples()
    ids = {r['stage']: r['id'] for r in ai_facts.ledger(results) if r.get('measure') == 'cumulative'}
    refs = f'〔{ids["09:35"]}〕 【{ids["09:45"]}】'
    assert not check.review('09:45较前交易日同档少29.46亿元'+refs, results, PAGE)['issues']
    assert check.review('09:45较前交易日同档多77.55亿元'+refs, results, PAGE)['state'] == 'conflict'
    assert check.review('09:45较前交易日同档少29.46亿元'+refs.split(' ')[0], results, PAGE)['state'] == 'conflict'


def test_chained_interval_operands_and_directions_are_checked_against_the_same_slot():
    source = synthetic()
    interval = source['evidence'][0]['data']['interval_amount']
    interval['amount'] = 80_000_000_000
    earlier = synthetic('0935')
    earlier['evidence'][0]['data'].update(baseline_slot='auction', interval_amount={
        **interval, 'amount': 110_000_000_000, 'previous_amount': 91_000_000_000,
        'comparison_amount': 80_299_535_370.97})
    results = [earlier, source]
    text = '09:45四端点可比成交额793.00亿元，前日同期为900亿元，减少107.00亿元'
    assert not check.review(text, results, PAGE)['issues']
    for wrong in (text.replace('900', '910'), text.replace('减少', '增加'), text.replace('107', '110')):
        assert check.review(wrong, results, PAGE)['state'] == 'conflict'
    line = '09:45 区间成交约800亿元，低于前一段约1,100亿元'
    assert not check.review(line, results, PAGE)['issues']
    assert check.review(line.replace('1,100', '800'), results, PAGE)['state'] == 'conflict'


def test_only_a_matching_ladder_reference_disambiguates_counts_that_look_like_a_time():
    source = synthetic()
    source['evidence'][0]['data']['ladder'] = {
        'sealed_count': 23, 'highest_board': 4, 'first_board_count': 15, 'multi_board_count': 8}
    ref = next(r['id'] for r in ai_facts.ledger([source]) if r['kind'] == 'ladder')
    line = f'| 09:45 | 23：15 / 8〔{ref}〕 |'
    assert not check.review(line, [source], PAGE)['issues']
    for wrong in (line.replace(ref, 'F01'), line.replace('8', '9', 1), line+' 10:00 |', '23:15 已收盘'):
        assert 'later_time' in {e['code'] for e in check.review(wrong, [source], PAGE)['issues']}


def test_interval_sample_and_comparison_survive_commas_without_mixing_denominators():
    source = synthetic()
    source['evidence'][0]['data']['interval_amount']['amount'] = 80_000_000_000
    line = '两端点区间成交800亿元；跨日四端点固定99只，当日793亿元、昨日900亿元，减少 **107.00亿元**。〔F03〕'
    assert not check.review(line, [source], PAGE)['issues']
    for wrong in (line.replace('99只', '100只'), line.replace('793亿元', '800亿元'),
                  line.replace('900亿元', '793亿元'), line.replace('减少', '增加')):
        assert check.review(wrong, [source], PAGE)['state'] == 'conflict'
    for valid in ('两档间同日可比100只成交800亿元；用两日四端点都可比的99只比较，则是793亿元对前一日同期900亿元，少107亿元〔F03〕。',
                  '以09:35档为基准，当日两端点可比100只，区间成交800亿元；四端点均可比的99只比较，则为793亿元对900亿元，少107亿元〔F03〕。',
                  '四端点可比口径下，09:35—09:45成交793亿元，比前日同区间少107亿元。'):
        assert not check.review(valid, [source], PAGE)['issues']
        assert check.review(valid.replace('793亿元', '800亿元'), [source], PAGE)['state'] == 'conflict'
    assert not check.review('09:35—09:45成交793亿元。', [source], PAGE)['issues']
    assert check.review('09:30—09:45成交793亿元。', [source], PAGE)['issues']
    source['evidence'][0]['data']['interval_amount']['comparable_count'] = 1234
    line = '从实际09:35到09:45，两端均有报价的 1,234 只成交 **800 亿元**。'
    assert not check.review(line, [source], PAGE)['issues']
    assert check.review(line.replace('1,234', '1,244'), [source], PAGE)['state'] == 'conflict'


def test_a_citation_after_the_full_stop_cannot_pin_the_next_sample():
    source, page = _briefs()
    inputs = [synthetic(), source]
    text = '09:45 累计成交2000亿元。〔F01〕竞价候选成交约23亿元。'
    review = check.review(text, inputs, page)
    assert not review['issues'] and review['referenced_ids'] == ['F01']
    for wrong in (text.replace('2000', '200'), text.replace('23', '2000'), text.replace('F01', 'F70')):
        assert check.review(wrong, inputs, page)['issues']


@pytest.mark.parametrize('qualifier', ['均可比', '都可比', '均有报价'])
def test_short_endpoint_names_still_bind_sample_and_all_three_amounts(qualifier):
    source = synthetic()
    source['evidence'][0]['data']['interval_amount']['amount'] = 80_000_000_000
    text = (f'区间内当日两端{qualifier}的100只成交800亿元；再限定为两日四端{qualifier}的99只，'
            '当日793亿元、前日同期900亿元，少107亿元〔F03〕。')
    assert not check.review(text, [source], PAGE)['issues']
    for old, wrong in (('100只', '99只'), ('99只', '100只'), ('800亿元', '793亿元'),
                       ('793亿元', '800亿元'), ('900亿元', '793亿元'), ('少107', '多107')):
        assert check.review(text.replace(old, wrong), [source], PAGE)['state'] == 'conflict'


@pytest.mark.parametrize('two,four', [
    ('两档间当日100只可比证券', '两天四个时点都有报价的99只'),
    ('两档之间同日 100 只可比股票', '两个交易日 4 个时间点均有报价的 99 只'),
    ('两档间当日可比的100只', '四个时点都可比的99只'),
    ('当日两个时点都有报价的100只', '两天四份快照均有报价的99只'),
])
def test_interval_sample_can_precede_or_follow_the_comparability_label(two, four):
    source = synthetic()
    source['evidence'][0]['data']['interval_amount']['amount'] = 80_000_000_000
    text = f'{two}成交800亿元；严格限定{four}，当日793亿元、前日同期900亿元，减少107亿元〔F03〕。'
    assert not check.review(text, [source], PAGE)['issues']
    for old, wrong in (('100', '99'), ('99', '100'), ('800', '793'), ('793', '800'), ('900', '793')):
        assert check.review(text.replace(old, wrong), [source], PAGE)['state'] == 'conflict'


@pytest.mark.parametrize('label', ['成交', '成交额为', '合计成交约', '区间成交额', '当日', '当日共成交', ''])
@pytest.mark.parametrize('sample,amount,wrong', [
    ('当日两端点可比100只', '800', '793'),
    ('当日两个时点有报价的100只', '800', '793'),
    ('跨日四端点可比99只', '793', '800'),
    ('两个交易日4个时点都有报价的99只', '793', '800'),
])
def test_interval_labels_follow_the_sample_and_slot_across_short_clauses(label, sample, amount, wrong):
    source = synthetic()
    source['evidence'][0]['data']['interval_amount']['amount'] = 80_000_000_000
    text = f'09:35至09:45，{sample}，{label}{amount}亿元。'
    assert not check.review(text, [source], PAGE)['issues']
    # An unread baseline cannot establish a confirmed price conflict.
    assert 'amount_scope' in {v['code'] for v in check.review(text.replace('09:35', '09:30'), [source], PAGE)['issues']}
    for invalid in (text.replace(amount, wrong), text.replace('只', '0只'), text.replace('亿元', '亿元〔F01〕')):
        assert check.review(invalid, [source], PAGE)['state'] == 'conflict'


@pytest.mark.parametrize('span', [
    '09:35:37—09:45:33', '09:35:37 到 09:45', '09：35：37–09：45：33', '09:35至09:45:33',
])
def test_two_clocks_with_seconds_bind_their_hours_and_minutes(span):
    source = synthetic()
    source['evidence'][0]['data']['interval_amount']['amount'] = 80_000_000_000
    text = f'关键段 **{span}**：当日两端点100只成交800亿元。'
    assert not check.review(text, [source], PAGE)['issues']
    for wrong in (text.replace('35', '32'), text.replace('45', '44')):
        assert 'amount_scope' in {v['code'] for v in check.review(wrong, [source], PAGE)['issues']}
    assert check.review(text.replace('800', '793'), [source], PAGE)['state'] == 'conflict'


def test_cutoff_compares_seconds_only_when_measured():
    def late(line, page=PAGE):
        return 'later_time' in {i['code'] for i in check.review(line, samples(), page)['issues']}
    assert not late('截至09:45:33已核对。')
    assert not late('09:45：50只股票上涨。')
    assert late('截至09:45:34已核对。')
    assert late('09：35：37—09：45：34上涨。')
    assert late('档位1：09:46上涨。')
    assert not late('截至09:45:34已核对。', {'as_of':DAY,'observation':{'through':DAY,'stage':'0945'}})
    for recorded, allowed in [('09:45:37.998995', True), ('09:45:37.5', True),
                              ('09:45:37.499999', False), ('09:45', True)]:
        page = deepcopy(PAGE)
        page['observation']['cutoff_at'] = DAY+'T'+recorded+'+08:00'
        assert late('09:45档实际留存于09:45:38。', page) is not allowed
        assert late('09:46档已确认。', page)


def test_interval_sample_does_not_cross_an_unrelated_subject_or_stage():
    source = synthetic()
    source['evidence'][0]['data']['interval_amount']['amount'] = 80_000_000_000
    for other in ('收盘总成交额', '合成甲成交额', '10:00 成交额', '全市场累计成交额'):
        assert check.review(f'两端点可比100只，{other}800亿元。', [source], PAGE)['issues']
    assert check.review('当日两端点可比100只，其他证券，成交800亿元。', [source], PAGE)['issues']


@pytest.mark.parametrize('origin', [
    '以09:35档为基准', '从09:35实际留存时点算起', '自 09:35 起', '从09:35档起算',
    '以09:35为起点', '从09:35档位开始', '以 **09:35** 为基点', '以09:35:37为起点',
])
def test_interval_origin_is_a_baseline_not_a_total_or_an_end_slot(origin):
    source = synthetic()
    source['evidence'][0]['data']['interval_amount']['amount'] = 80_000_000_000
    results = [source, synthetic('0935')]
    for text in (f'{origin}，当日两端点可比100只成交800亿元。',
                 f'{origin}，截至09:45，四个时点都可比的99只，当日成交793亿元。'):
        assert not check.review(text, results, PAGE)['issues']
        assert check.review(text.replace('09:35', '09:30'), results, PAGE)['issues']
    for bad in (f'{origin}，截至10:00，当日两端点可比100只成交800亿元。',
                f'{origin}，累计成交800亿元。', f'{origin}，当日两端点可比100只成交793亿元。'):
        assert check.review(bad, results, PAGE)['issues']


def test_sector_delta_is_scoped_to_the_named_index_and_its_actual_interval():
    source = synthetic()
    evidence = source['evidence'][0]
    evidence['dates']['trade_date'] = DAY
    sectors = [{'name':'合成方向', 'instrument_id':'900001.TI', 'kind':'industry', 'amount_delta':955821700}]
    evidence['data']['sector_samples'] = sectors
    line = '合成方向较09:35回落0.1个百分点，区间成交增加约9.56亿元。'
    assert not check.review(line, [source], PAGE)['issues']
    heading = line.replace('合成方向', '**合成方向：边际回落。**板块')
    assert not check.review(heading, [source], PAGE)['issues']
    for bad in (line.replace('增加', '减少'), line.replace('9.56', '95.6'),
                line.replace('09:35', '10:30'), '全市场区间成交增加约9.56亿元。'):
        assert check.review(bad, [source], PAGE)['issues']
    sectors.append({**sectors[0], 'instrument_id':'900002.TI'})
    assert check.review(line, [source], PAGE)['issues']
    evidence['dates']['trade_date'] = '2026-11-03'
    assert not list(ai_facts.supplemental_amounts([source], DAY, []))


def test_query_date_is_only_metadata_when_it_matches_the_actual_request():
    for line in ('行情截止日为2026-11-04，本次资料查询日为2026-11-05。',
                 '行情截止日为2026年11月4日，资料查询日为2026年11月5日（北京时间）。',
                 '本次资料查询日：2026-11-05 (北京时间)。',
                 '截至 11 月 5 日查询时，所选条目只有日程，没有报告数值或实际发布时间。'):
        assert not check.review(line, [], PAGE, request_date='2026-11-05')['issues']
        for query in (None, DAY, '2026-11-06'):
            assert check.review(line, [], PAGE, request_date=query)['state'] == 'conflict'
    for line in ('截至 11 月 5 日查询时，报告已经公布。', '资料查询日为2026-11-05，当天已经收盘。',
                 '资料查询日为2026-11-05（北京时间），当天正式收盘。',
                 '行情截止日为2026-11-05（北京时间）。', '资料查询日为2026-11-05（纽约时间）。',
                 '资料查询日为2026-11-05（北京时间已公布）。', '资料查询日为2026-11-05（北京时间)。',
                 '11月6日实际成交，资料查询日为2026-11-05（北京时间）。',
                 '资料查询日为2026-11-05。11 月 6 日正式发布。'):
        assert check.review(line, [], PAGE, request_date='2026-11-05')['state'] == 'conflict'


def _briefs():
    source = ai_read_tools._result('read_market_data', DAY)
    cutoff = DAY+'T15:00:00+08:00'
    published = DAY+'T17:02:05+08:00'
    source.update(state='partial', source_bindings={'closing_pools': {
        'date': DAY, 'slot': 'close', 'collected_end_at': cutoff, 'published_at': published}},
        summary={'close_context': {'cutoff_at': cutoff, 'published_at': published}})
    for kind, sample, clock in (
            ('auction_brief', {'summary': {'amount': 2_300_000_000, 'valid': 15}}, '09:26'),
            ('noon_brief', {'amount': {'value': 63_000_000_000, 'valid': 1000}}, '11:35'),
            ('noon_close_brief', {'amount': {'state': 'partial', 'delta': 15_000_000_000, 'valid_count': 950}}, '11:35')):
        key = 'noon_collected_end_at' if kind == 'noon_close_brief' else 'collected_end_at'
        source['evidence'].append({'kind': kind, 'evidence_id': 'qa-'+kind, 'dates': {key: DAY+'T'+clock+':22+08:00'},
                                   'data': {'state': 'partial', **sample}})
    return source, {'observation': {'through': DAY, 'stage': 'close', 'cutoff_at': cutoff}}


def test_brief_amounts_and_close_publication_are_distinct_from_quote_clocks_and_totals():
    source, page = _briefs()
    line = '竞价样本成交23亿元。午评成交额630亿元。同股可核验成交增量约150亿元。收盘资料虽于 17:02 发布。'
    saved = deepcopy(source)
    review = check.review(line, [source], page)
    assert not review['issues'] and not review['facts'] and source == saved
    for wrong in (line.replace('23亿元', '630亿元'), line.replace('630亿元', '150亿元'),
                  line.replace('150亿元', '23亿元'), line.replace('17:02', '17:03'), '17:02 收盘',
                  line+'收盘成交150亿元。', line+'收盘资料17:02:05发布，17:04 报价。'):
        assert check.review(wrong, [source], page)['issues']
    assert not check.review('收盘资料17:02:05发布。', [source], page)['issues']
    source['summary']['close_context']['published_at'] = None
    assert check.review(line, [source], page)['state'] == 'conflict'
    assert len(list(ai_facts.supplemental_amounts([source], DAY, []))) == 2


@pytest.mark.parametrize('problem', ['date', 'unbound', 'unknown', 'empty', 'unpublished', 'timezone'])
def test_brief_amount_requires_a_verified_same_day_sample(problem):
    source, _ = _briefs()
    item = source['evidence'][0]
    source['evidence'] = [item]
    assert len(list(ai_facts.supplemental_amounts([source], DAY, []))) == 1
    if problem == 'date':
        item['dates']['collected_end_at'] = '2026-11-03T09:26:22+08:00'
    elif problem == 'unbound':
        item.pop('evidence_id')
    elif problem == 'unknown':
        item['data']['state'] = 'unknown'
    elif problem == 'empty':
        item['data']['summary']['valid'] = 0
    elif problem == 'unpublished':
        source['state'] = 'missing'
    else:
        item['dates']['collected_end_at'] = DAY+'T09:26:22Z'
    assert not list(ai_facts.supplemental_amounts([source], DAY, []))


def test_negating_an_inference_does_not_hide_another_assertion():
    assert not check.review('新入池不是首次封板，不能据此还原首封先后。', samples(), PAGE)['issues']
    line = '新入池并非首次封板，但这只股票首次出现即首封。'
    assert 'first_seen' in [issue['code'] for issue in check.review(line, samples(), PAGE)['issues']]
    assert not check.review('**新入池个股的实际首封时间和先后**：资料不足。未使用10:00及以后资料。', samples(), PAGE)['issues']
    assert not check.review('1. **新入池个股的实际首封时间和先后**：09:35 新入池，不等于这时首次涨停。',
                            samples(), PAGE)['issues']
    for line in ('首次出现即首次封板时间：09:35。', '新入池就是首封时间：09:35。',
                 '**新入池个股的实际首封时间和先后**：09:35 新入池即首封。'):
        assert 'first_seen' in [issue['code'] for issue in check.review(line, samples(), PAGE)['issues']]
    assert check.review('未使用10:00及以后资料，10:30 已经封板。', samples(), PAGE)['state'] == 'conflict'


def test_tentative_future_event_must_match_the_selected_calendar_record():
    result = ai_read_tools._result('read_news_events', DAY)
    result['evidence'].append({'kind':'calendar_event', 'data':{'status':'tentative'},
                               'dates':{'observation_date': DAY, 'event_date':'2026-11-06'}})
    line = '报告预定于 2026 年 11 月 6 日发布，状态为暂定。'
    assert not check.review(line, [result], PAGE)['issues']
    for text in (line.replace('6 日', '7 日'), '报告 11 月 6 日已经公布，原状态为暂定。'):
        assert check.review(text, [result], PAGE)['state'] == 'conflict'
    result['evidence'][0]['dates']['observation_date'] = '2026-11-07'
    assert check.review(line, [result], PAGE)['state'] == 'conflict'


@pytest.mark.parametrize(('statement','code'),[
    ('09:35 成交额比前日多 7.75 亿元。','amount_unit'),
    ('09:45 成交差 −2.9 亿元。','amount_unit'),
    ('区间差 -10.7 亿元。','amount_unit'),
    ('09:45 较昨日同档 +29.46 亿元。','amount_sign'),
    ('09:45 开盘半小时，走势良好。','elapsed'),
    ('除合成成长外，其余指数涨幅均收窄。','index_change'),
    ('共50只昨涨停，41只续板，39只断板。','cohort_total'),
    ('14:48 封板，当日收盘价证明走势。','later_time'),
    ('次日除息导致今天下跌。','later_event'),
    ('11月5日的实际价格已反映。','later_day'),
    ('本档首次出现即首封。','first_seen'),
    ('合成公司带动了其他方向走强。','causal'),
    ('我可以主动联网补查研究。','capability'),
    ('已有资料〔F99〕。','reference'),
])
def test_flag_unsafe_or_unsupported_statements_without_rewriting_text(statement,code):
    review = check.review(statement, samples(), PAGE)
    assert review['state'] in {'review','conflict'}
    assert code in {i['code'] for i in review['issues']}
    assert statement not in json.dumps(review,ensure_ascii=False)


def test_conservative_checks_keep_valid_values_unknowns_and_conditional_ideas():
    statement = ('09:35 成交差 +77.55 亿元〔F02〕。09:45 开盘后15分钟，同档差 -29.46 亿元。'
                 '区间差 -107.00 亿元。次日若有催化可能带动相关公司，仍待核验。'
                 '首次出现不等于首封。50只昨涨停，11只续板，39只断板。')
    review = check.review(statement,samples(),PAGE)
    assert review['state']=='linked' and not review['issues']
    assert check.review('暂无可用资料',[],{})['state']=='unverified'
    assert check.review('缺少个别报价',[{'ok':False,'state':'not_read','gaps':[{}]}],{})['state']=='limited'


@pytest.mark.parametrize('question', [
    '观察高标是否带动同题材后排', '午后能否重新带动广度改善', '上午哪个板块率先带动',
    '由哪些股票带动', '同档出现不是带动证据', '不据此认定封板或带动', '不确认带动',
    '这是响应描述，不是带动证明', '同档出现不是带动的证据', '跟踪标记不是封板或带动证据',
    '反驳的是“高标已带动同方向形成连续接力”', '现有证据反对“合成甲带动整个方向”',
    '还可观察总体变化是由少数行业带动，还是多个行业共同改善或走弱',
    '判断总体变化是普遍改善还是由少数行业带动',
    '仍需核对上涨是普遍回暖，还是主要由合成甲推动',
    '比较上涨是由合成甲推动还是由合成乙带动',
    '需要区分上涨是由权重股推动，还是由多数股票推动',
    '即使利润增长，由收入增长带动，还是主要由成本下降带动，对持续性的含义不同',
])
def test_causal_checks_distinguish_open_questions_and_explicit_rebuttals(question):
    def flagged(text):
        return any(i['code']=='causal' for i in check.review(text, samples(), PAGE)['issues'])
    assert not flagged(question)
    assert flagged(question + '，合成甲已带动合成乙。')
    assert flagged('合成甲带动了后排，' + question)
    assert flagged(question + '但合成乙直接导致回调。')


@pytest.mark.parametrize('line', [
    '高标是否封板还不清楚但它带动了整个题材', '高标已带动后排，能否持续？',
    '这支持“合成甲带动了同题材”', '高标并没有带动板块', '消息确认主力资金净流入',
    '不反对“合成甲已推动板块上涨”', '哪只股票？合成甲推动了整个方向。',
    '这就是带动证明', '不是高标带动了整个方向', '合成甲已带动合成乙但这不是带动证明',
    '不是带动证明而是合成甲已经推动了全组上涨',
    '已确认回暖是由甲带动，还是由甲带动的力度最大',
    '可以观察到反弹确实是由甲带动，还是连续两天',
    '可观察回暖是由甲带动，还是已确认前者',
    '可观察走势是由甲带动，还是乙已经推动了全组上涨',
    '还可观察走势是由甲推动乙后带动，还是其他原因',
    '即使盈利增长，由甲带动，还是不能持续',
    '需要判断涨幅是由异常资金推动，还是主要由甲引发乙后带动',
    '判断反弹是甲带动的结果还是由乙引发',
    '判断回落是普遍下跌还是由合成甲推动并带动',
    '需比较回升是由甲带动还是乙直接导致',
    '判断确认回暖是由权重股带动，还是持续了两天',
])
def test_causal_assertions_still_require_a_review(line):
    assert 'causal' in {i['code'] for i in check.review(line, samples(), PAGE)['issues']}


@pytest.mark.parametrize('statement', [
    '昨日涨停50家，未晋级39家。',
    '昨日涨停50家，未晋级39家，晋级11家。',
    '昨日涨停50家，晋级11家，未晋级39家。',
    '昨日涨停50只，39只未晋级、11只晋级。',
    '未能晋级的股票共39家，其余11家续板。',
    '39只仍未续板，11只确认晋级。',
    '没有晋级39只，晋级11只。',
    '昨日涨停50家，未断板39家，晋级39家。',
    '昨日涨停50家，0家晋级，50家未晋级。',
    '昨日涨停50家，09:35 续板41家，09:45 断板39家。',
    '11月3日 09:45 续板41家，11月4日 09:45 断板39家。',
    '11月3日 09:45 续板41家，断板39家。',
    '昨日涨停50家，竞价续板41家，午评断板39家。',
    '晋级11家或晋级41家，未晋级39家。',
])
def test_count_each_cohort_observation_once(statement):
    review = check.review(statement, samples(), PAGE)
    assert not review['issues']


@pytest.mark.parametrize('statement', [
    '昨日涨停50家，未晋级11家，晋级41家。',
    '昨日涨停50家，晋级41家，未晋级11家。',
    '未晋级39只，11只晋级，另有1只。09:45 昨日涨停50家，41家续板，39家断板。',
    '未晋级的股票共11家，晋级的股票为40家。',
    '11家未能晋级，40家晋级。',
    '09:35 晋级11家，09:45 晋级41家，断板39家。',
    '09:45 续板41家，09：45 断板39家。',
    '昨涨停50只，未续板39只，连板成功12只。',
])
def test_reversed_cohort_order_still_flags_excess(statement):
    review = check.review(statement, samples(), PAGE)
    assert review['state'] == 'conflict'
    assert [issue['code'] for issue in review['issues']] == ['cohort_total']


def test_cohort_uses_only_the_explicit_stage_and_its_fact_references():
    earlier = synthetic('0935')
    statement = '09:45 晋级41家，未晋级39家。'
    assert not check.review(statement, [earlier], PAGE)['issues']
    earlier['evidence'][0]['data']['previous_limit_up_feedback']['total'] = 120
    review = check.review(statement, [earlier, synthetic()], PAGE)
    expected = [r['id'] for r in review['facts'] if r['kind'] == 'cohort' and r['stage'] == '09:45']
    assert len(expected) == 1
    assert [i['fact_ids'] for i in review['issues'] if i['code'] == 'cohort_total'] == [expected]
    assert not check.review('晋级41家，断板39家。', [earlier, synthetic()], PAGE)['issues']


@pytest.mark.parametrize('statement', [
    '2026-11-03 09:45 续板41家，2026-11-04 09:45 断板39家。',
    '11月3日 09:45 晋级41家，11月4日 09:45 未晋级39家。',
    '2026-11-03 09:45 晋级41家，断板39家。',
])
def test_no_cross_day_overflow_even_without_page_anchor(statement):
    assert not check.review(statement, samples(), {})['issues']


@pytest.mark.parametrize(('statement', 'codes'), [
    ('晋级11家（11/50），未晋级39家。', []),
    ('晋级11只 (11/20)，未晋级9只。', []),
    ('晋级41家（41/50），未晋级39家。', ['cohort_total']),
    ('晋级41家（41/50），未晋级39家，11月5日记录。', ['later_day', 'cohort_total']),
    ('进度 11/50，2026-11-05 有记录。', ['later_day']),
    ('11/05 交易记录。', ['later_day']),
    ('2026-02-29 为无效日期。', []),
    ('2028-02-29 交易记录。', ['later_day']),
])
def test_count_fractions_do_not_hide_later_real_dates(statement, codes):
    assert [i['code'] for i in check.review(statement, samples(), PAGE)['issues']] == codes


@pytest.mark.parametrize(('statement', 'codes'), [
    ('11月3日 15:00 已收盘，11月4日 09:46 已封板。', ['later_time']),
    ('11月3日 15:00 已收盘，今天 09:45 有资料。', []),
    ('11月3日收盘，今日 09:46 已封板。', ['later_time']),
    ('11月4日 09:45 仍在交易，11月3日 15:00 已收盘。', []),
    ('11月3日 15:00 已收盘，11月5日有交易记录。', ['later_day']),
    ('11月4日 09:45 仍在交易，计划11月5日 10:00 复查。', []),
    ('11月4日 09:45 仍在交易，11月5日已披露数据。', ['later_day']),
])
def test_each_observation_date_has_its_own_time_boundary(statement, codes):
    assert [i['code'] for i in check.review(statement, samples(), PAGE)['issues']] == codes


def test_no_cohort_total_is_inferred_from_missing_evidence():
    review = check.review('41只续板，39只断板。', [], PAGE)
    assert review['state'] == 'unverified' and not review['issues']


def test_news_counts_have_three_separate_denominators():
    result=ai_read_tools._result('read_news_events',DAY)
    result.update(state='available',summary={'archived_count':606,'included_count':1,
        'stages':[{'stage':'after_close','status':'complete','archived_count':203,'included_count':1}]})
    assert check.review('盘后收录606条快讯。',[result],{})['state']=='conflict'
    review = check.review('全日606条，盘后归档203条，只提供1条。',[result],{})
    assert len(review['facts'])==3 and not review['issues']


def test_volatility_maximum_and_partial_sector_rank():
    result=ai_read_tools._result('read_market_data',DAY)
    for i, (name, value) in enumerate((('合成甲',3.31),('合成乙',3.98))):
        result['evidence'].append({'kind':'index:'+str(i),'title':name,'evidence_id':str(i),'data':{}})
        result['metrics'].append({'metric_id':str(i)+':index_20d_volatility_pct','evidence_ids':[str(i)],'value':value})
    result['evidence'].append({'kind':'market_detail','evidence_id':'sector','data':{
        'sectors':{'items':[{'name':'部分行业','limit_up_observed_count':13,'limit_up_count':None}]}}})
    review=check.review('合成甲20日波动最大。另两组12、11家排涨停前两名。',[result],{})
    assert {r['code'] for r in review['issues']}=={'volatility_rank','bounded_rank'}
    assert not check.review('合成乙的20日波动最高。涨停有下界，不能确定前两名。',[result],{})['issues']


def test_ladder_highest_is_not_the_fixed_three_tiers():
    result=ai_read_tools._result('read_node_replay',DAY)
    result['evidence'].append({'kind':'node_replay','evidence_id':'node','data':{
        'ladder_by_date':[{'date':DAY,'highest_observed':4,'leaders':[{'name':'合成甲'}],'coverage':'complete'},
            {'date':'2026-11-05','highest_observed':3,'leaders':[{'name':'合成乙'}],'coverage':'partial'}],
        'node_peak_followup':{'height':4,'count':1,'feedback':[{'date':'2026-11-05','advanced':0,'broken':1}]}}})
    review=check.review('11/04 最高三板。11/05 从首板升至四板。',[result],{})
    assert {r['code'] for r in review['issues']} == {'node_height','promotion'}
    assert not check.review('11/04 最高四板。11/05 已见最高三板。',[result],{})['issues']


def node_result(*columns):
    result = ai_read_tools._result('read_node_replay', DAY)
    result['state'] = 'available'
    result['evidence'].append({'kind':'node_replay', 'evidence_id':'ladder', 'data':{
        'ladder_by_date': [
            {'date':day, 'highest_observed':peak, 'coverage':coverage}
            for day, peak, coverage in columns
        ]}})
    return result


@pytest.mark.parametrize(('statement', 'conflict_day'), [
    ('11/04 最高四板，11/05 最高三板。', None),
    ('11月5日最高为三板，11月4日最高为四板。', None),
    ('2026-11-04 四板为当天最高，2026-11-05 三板为当日最高。', None),
    ('11月4日最高板是4板和11月5日最高板为3连板。', None),
    ('11/04 最高四板，11/05 最高四板。', '2026-11-05'),
    ('11月4日四板为当日最高，11月5日四板为当日最高。', '2026-11-05'),
    ('11/05 最高3板，11/04 最高三板。', DAY),
    ('11/04 最高三板，11/05 最高三板。', DAY),
    ('11/04 最高四板，11/06 最高五板。', None),
    ('11/04 最高四板，11月31日最高五板。', None),
    ('11/04 最高四板，昨日最高五板。', None),
    ('11/04 最高四板，次日最高五板。', None),
    ('最高三板，11/04 最高四板。', None),
    ('最高三板。', None),
])
def test_ladder_clause_keeps_its_own_date(statement, conflict_day):
    evidence = node_result((DAY, 4, 'complete'), ('2026-11-05', 3, 'complete'))
    before = deepcopy(evidence)
    answer = check.review(statement, [evidence], {})
    assert evidence == before
    assert [i['code'] for i in answer['issues']] == (['node_height'] if conflict_day else [])
    if conflict_day:
        ids = [r['id'] for r in answer['facts'] if r['date'] == conflict_day]
        assert len(ids) == 1 and answer['issues'][0]['fact_ids'] == ids


def test_ladder_partial_sample_is_a_lower_bound():
    rows = [node_result((DAY, 3, 'partial'))]
    uncertain = check.review('11/04 最高四板。', rows, {})
    assert uncertain['state'] == 'review'
    assert [i['code'] for i in uncertain['issues']] == ['node_coverage']
    for text in ('11/04 最高二板。', '11/04 已见最高四板。'):
        assert check.review(text, rows, {})['state'] == 'conflict'
    assert not check.review('11/04 已见最高三板。', rows, {})['issues']


def test_ladder_requires_an_unambiguous_date_and_height():
    years = node_result(('2025-11-04', 2, 'complete'), (DAY, 4, 'complete'))
    assert not check.review('11/04 最高三板。', [years], {})['issues']
    exact = check.review('2025-11-04 最高三板。', [years], {})
    assert exact['issues'][0]['fact_ids'] == ['F01']
    assert not check.review('今日最高三板。', [years], {})['issues']
    anchored = check.review('今日最高三板。', [years], PAGE)
    assert anchored['issues'][0]['fact_ids'] == ['F02']
    unknown = node_result((DAY, None, 'unknown'))
    assert not check.review('11/04 最高三板。', [unknown], {})['issues']
    ambiguous = node_result(('2025-11-04', None, 'unknown'), (DAY, 4, 'complete'))
    assert not check.review('11/04 最高三板。', [ambiguous], {})['issues']
    mixed = node_result((DAY, 2, 'complete'), (DAY, 4, 'complete'))
    assert not check.review('11/04 最高三板。', [mixed], {})['issues']


def test_worker_exposes_fact_references_and_archives_disagreement_separately_from_transport(client,monkeypatch):
    runtime = AIRuntime(fake)
    calls=[]
    text='合成测试，解读本地时段。'
    answer='09:45 较前日少2.9亿元。'
    async def handler(request):
        payload = json.loads(request.content)
        calls.append(payload)
        if len(calls)==1:
            return httpx.Response(200,content=complete([function('plan_stock_task',planned(text))]))
        results=next(json.loads(item['output']) for item in payload['input'] if item.get('type')=='function_call_output')
        assert any('-29.46亿元' in line for line in results['local_facts'])
        return httpx.Response(200,content=complete([final(answer)],answer))
    def read(name,args,**kwargs):
        if args.get('slot')=='0945':
            return synthetic()
        return ai_read_tools._result(name,DAY)
    monkeypatch.setattr(ai_read_tools,'execute_read_tool',read)
    mock_network(monkeypatch,handler)
    try:
        enable(client,runtime,'openai')
        created=create(client,text=text,as_of=DAY,market_stage='0945').json()
        task=drive(runtime,created['task_id'])
        assert task['state']=='completed' and len(calls)==2
        msg=client.get('/api/v1/ai/sessions/'+created['session_id']).json()['messages'][-1]
        assert msg['text']==answer
        review=msg['source_context']['answer_review']
        assert review['state']=='conflict' and review['issues'][0]['code']=='amount_unit'
    finally:
        runtime.shutdown()
