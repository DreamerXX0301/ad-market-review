"""Research conclusions use known facts, never future prices or fictive minutes."""
from copy import deepcopy
from datetime import date, timedelta

import pytest

from app.services.core_observation_engine import build_observation_snapshot


def inputs():
    start = date(2026, 8, 3)
    days = [(start + timedelta(days=i)).isoformat() for i in range(60) if (start + timedelta(days=i)).weekday() < 5]
    basis = days[30]
    bars = [{'date': d, 'open': 10+i*.1, 'high': 10.3+i*.1, 'low': 9.8+i*.1,
             'close': 10.2+i*.1, 'volume': 100000+i*1000,
             'price_basis': 'forward_event_affine', 'action_coverage_verified': True}
            for i, d in enumerate(days[:31])]
    bars[-1].update(open=13.3, high=14.1, low=13.0, close=14.0, volume=200000, change_pct=6.0)
    item = {'instrument_id': '600000.SH', 'name': '测试研究股', 'scope': 'mainboard_core', 'paths': ['trend'],
            'direction': '有据研究方向', 'batch': '批次一', 'lifecycle': 'focus', 'knowledge_date': days[0],
            'observed_date': days[0], 'effective_date': days[0], 'reason': '测试结构假设',
            'evidence': [{'date': days[0], 'title': '测试事实', 'detail': '仅用于测试'}],
            'falsification': ['原结构失效时撤销该假设'], 'facts': {'change_pct': 6.0, 'return_ytd_pct': None},
            'quote': deepcopy(bars[-1]), 'history': bars, 'history_quality': {
                'comparable': True, 'anchor': basis, 'price_basis': 'forward_event_affine'},
            'board_status': {'date': basis, 'state': 'none', 'consecutive': None}}
    market = {'state': 'unknown', 'scope': 'shsz', 'reason': '没有完整市场证据'}
    return basis, [item], market, days


def run(values, **kwargs):
    day, candidates, market, calendar = values
    return build_observation_snapshot(day, candidates, market, calendar, **kwargs)


def test_breakout_has_concrete_evidence_and_scoped_falsification():
    values = inputs()
    result = run(values)
    stock = result['candidates'][0]
    assert stock['analysis']['selection']['hypothesis_state'] == 'breakout_candidate'
    assert len(stock['analysis']['selection']['why_now']) >= 3
    assert {'修复', '突破', '趋势', '结构', '市场', '人工研究'} <= {c['scope'] for c in stock['analysis']['falsification']}
    assert all(c['reference_date'] <= values[0] for c in stock['analysis']['falsification'])
    assert len(stock['history']) == 8
    assert stock['plan']['target_date'] == values[3][31]
    assert stock['participation_eligible'] is False
    assert stock['plan']['signal_status'] == 'not_verified'
    assert stock['analysis']['participation']['state'] == 'conditional_research'


def test_future_prices_and_extra_future_calendar_do_not_change_current_analysis():
    values = inputs()
    expected = run(values)['candidates'][0]
    later = deepcopy(values)
    later[1][0]['history'].append({'date': values[3][31], 'open': 1, 'high': 999, 'low': 1, 'close': 999, 'volume': 999999})
    actual = run(later)['candidates'][0]
    assert actual == expected


def test_failed_high_to_close_is_not_an_invented_tail_session():
    values = inputs()
    candidate = values[1][0]
    candidate['quote'].update(open=13.4, high=14.1, low=11.6, close=11.6, change_pct=-10.0)
    candidate['history'][-1] = deepcopy(candidate['quote'])
    candidate['board_status'].update(state='limit_down')
    stock = run(values)['candidates'][0]
    assert stock['analysis']['process']['daily_result'] == 'failed_to_hold'
    assert stock['analysis']['participation']['state'] == 'none'
    assert any('不能' in v and '尾盘' in v for v in stock['analysis']['process']['evidence'])
    assert stock['plan']['state'] == 'none'


def test_archived_local_improvement_does_not_restore_old_eligibility():
    values = inputs()
    values[1][0]['lifecycle'] = 'archived'
    stock = run(values)['candidates'][0]
    assert stock['analysis']['participation']['state'] == 'none'
    trend = next(c for c in stock['analysis']['falsification'] if c['scope'] == '趋势')
    assert '不恢复' in trend['status']
    assert stock['lifecycle'] == 'archived'


def test_confirmed_limit_down_blocks_old_plan_without_comparable_previous_day():
    values = inputs()
    candidate = values[1][0]
    candidate['quote'].update(open=11.6, high=11.6, low=11.6, close=11.6, change_pct=-10.0)
    candidate['history'] = []
    candidate['history_quality']['comparable'] = False
    candidate['board_status']['state'] = 'limit_down'
    stock = run(values)['candidates'][0]
    assert stock['analysis']['process']['daily_result'] == 'limit_down_at_close'
    assert stock['analysis']['participation']['state'] == 'none'
    assert stock['plan']['state'] == 'none'
    assert any('收盘跌停' in value for value in stock['analysis']['counter'])
    assert not any('曾走高' in value for value in stock['analysis']['process']['evidence'])


def test_already_unrecovered_level_is_not_called_a_new_crossing():
    values = inputs()
    candidate = values[1][0]
    candidate['quote']['close'] = 13.1
    candidate['history'][-1]['close'] = 13.1
    stock = run(values)['candidates'][0]
    first = stock['analysis']['falsification'][0]
    assert '尚未收复' in first['condition'] and '收复并保持' in first['condition']
    assert first['status'] == '当前未收复'


@pytest.mark.parametrize('invalid', [None, {}, {'date': '1999-01-01', 'close': 1}, {'date': '2026-09-14', 'close': 0}])
def test_missing_current_quote_never_falls_back_to_a_previous_price(invalid):
    values = inputs()
    values[1][0]['quote'] = invalid
    stock = run(values)['candidates'][0]
    assert stock['quote'] is None and stock['analysis']['participation']['state'] == 'none'
    assert stock['facts']['return_ytd_pct'] is None


def test_unverified_adjustments_do_not_create_structure_prices():
    values = inputs()
    values[1][0]['history_quality']['comparable'] = False
    stock = run(values)['candidates'][0]
    assert not any('price' in v for v in stock['analysis']['falsification'])
    assert any('公司行动' in v for v in stock['analysis']['selection']['not_established'])


def test_session_uses_yesterday_prices_and_today_knowledge_without_backdating_close():
    values = inputs()
    basis = values[0]
    today = values[3][31]
    values = (today, values[1], values[2], values[3])
    values[1][0]['knowledge_date'] = today
    values[1][0]['effective_date'] = today
    result = run(values, source={'kind': 'session_plan', 'basis_date': basis, 'session_date': today})
    stock = result['candidates'][0]
    assert result['close_result'] is None
    assert (stock['quote']['date'], stock['analysis']['basis_date']) == (basis, basis)
    assert (stock['plan']['generated_date'], stock['plan']['target_date']) == (today, today)
    assert all(v['reference_date'] <= today for v in stock['analysis']['falsification'])


def test_later_knowledge_cannot_become_a_past_known_plan():
    values = inputs()
    values[1][0]['knowledge_date'] = values[3][31]
    with pytest.raises(ValueError, match='回填'):
        run(values)


def test_scope_and_market_background_stay_independent():
    values = inputs()
    second = deepcopy(values[1][0])
    second.update(instrument_id='300001.SZ', scope='growth_arbitrage', name='测试套利股')
    values[1].append(second)
    result = run(values)
    assert result['mainboard_core'] == ['600000.SH']
    assert result['growth_arbitrage'] == ['300001.SZ']
    assert len(result['directions']) == 2
    assert result['market'] == values[2] and result['market']['state'] == 'unknown'
    assert all('1只' in d['basis'][0] for d in result['directions'])


def test_calendar_unknown_is_not_inferred_from_weekday_and_inputs_are_unchanged():
    values = inputs()
    values = (*values[:3], values[3][:31])
    before = deepcopy(values)
    result = run(values)
    assert result['next_session_plan']['target_date'] is None
    assert result['candidates'][0]['plan']['target_date'] is None
    assert values == before
