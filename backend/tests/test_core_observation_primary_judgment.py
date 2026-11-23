"""One falsifiable daily question, with no new data, future facts or live signals."""
from copy import deepcopy
import json

import pytest

from app import core
from app.services.core_observation_engine import (
    append_primary_judgment_compat, build_observation_briefing, build_observation_snapshot,
)
from test_core_observation import env, add, frozen, payload
from test_core_observation_briefing import no_snapshot_view, snapshot
from test_core_observation_engine import inputs
from test_workspace import ws


def judgment(view):
    briefing = build_observation_briefing(view)
    items = briefing['sections']['next_session']['items'] or briefing['retained_risks']
    return items[0]['primary_judgment']


def failed_values(reference=13.4):
    values = inputs()
    values[1][0]['history'][26]['high'] = reference
    values[1][0]['automation'] = {'basis_date': values[3][28], 'stage': 'ebb',
        'failure': {'date': values[3][27], 'reference': reference,
            'reference_anchor': values[0], 'reference_date': values[3][26],
            'failure_low': 12., 'reason': '合成旧失败，仅测试保留原参照'}}
    return values


def test_strong_daily_structure_has_one_held_branch_and_one_cancellation_price():
    result = snapshot()
    primary = judgment(result)
    assert primary['scenario'] == 'strength_continuation'
    assert primary['label'] == '强势延续' and primary['evidence_state'] == 'verified_daily'
    key, cancel = primary['key_condition'], primary['invalidation']
    assert key['price'] == cancel['price'] == pytest.approx(13.2)
    assert key['reference_date'] == cancel['reference_date'] == inputs()[3][29]
    assert key['confirmation'] == cancel['confirmation'] == 'daily_close'
    assert '突破延续' in key['text'] and '取消本轮突破' in cancel['text']
    assert '止跌' not in primary['summary'] and '修复' not in primary['summary']
    item = result['briefing']['sections']['next_session']['items'][0]
    assert item['assessment'] == f'{item["name"]}：{primary["summary"]}'
    assert item['watch_next'][:2] == [key['text'], cancel['text']]
    assert '严格前一市场日' not in ' '.join(item['watch_next'])
    assert len(result['briefing']['sections']['next_session']['gaps']) == 1


def test_repair_uses_system_recovery_evidence_instead_of_ordinary_strong_close():
    values = inputs()
    values[1][0]['automation'] = {'basis_date': values[3][29], 'stage': 'divergence'}
    result = snapshot(values)
    assert result['candidates'][0]['analysis']['stage']['code'] == 'repair'
    primary = judgment(result)
    assert primary['scenario'] == 'repair_holding' and primary['key_condition']['price'] == pytest.approx(13.2)
    assert '修复保持' in primary['invalidation']['text']


def test_old_failure_single_reclaim_does_not_clear_risk_or_replace_the_original_reference():
    result = snapshot(failed_values())
    assert result['candidates'][0]['analysis']['stage']['code'] == 'ebb'
    primary = judgment(result)
    assert primary['scenario'] == 'risk_defense'
    assert primary['key_condition']['price'] == primary['invalidation']['price'] == 13.4
    assert '单日收盘虽已高于' in primary['key_condition']['text']
    assert '两个连续完整市场日' in primary['invalidation']['text']
    assert '均高于13.40元及本次同锚MA10' in primary['invalidation']['text']
    assert '不恢复原失败轮次' in primary['invalidation']['text']
    assert '解除风险' not in json.dumps(primary, ensure_ascii=False)


def test_independently_repaired_old_failure_is_repair_holding_without_erasing_failure():
    values = failed_values(reference=13.)
    before = deepcopy(values)
    result = snapshot(values)
    stage = result['candidates'][0]['analysis']['stage']
    assert stage['code'] == 'repair' and stage['failure']['repaired_date'] == values[0]
    primary = judgment(result)
    assert primary['scenario'] == 'repair_holding' and primary['key_condition']['price'] == 13.
    assert stage['failure']['date'] == values[3][27] and values == before


def test_confirmed_limit_down_keeps_risk_when_comparable_windows_are_missing():
    values = inputs(); stock = values[1][0]
    stock['quote'].update(open=11.6, high=11.6, low=11.6, close=11.6)
    stock['history'] = []; stock['history_quality']['comparable'] = False
    stock['board_status']['state'] = 'limit_down'
    primary = judgment(snapshot(values))
    assert primary['scenario'] == 'risk_defense' and '跌停' in primary['reason']
    assert primary['key_condition']['price'] is primary['invalidation']['price'] is None
    assert primary['invalidation']['state'] == 'unavailable'


def test_stabilization_watch_requires_prior_weakness_and_never_labels_strength_as_stopping_a_fall():
    values = inputs(); stock = values[1][0]
    stock['quote']['close'] = stock['history'][-1]['close'] = 13.
    stock['automation'] = {'basis_date': values[3][29], 'stage': 'divergence'}
    primary = judgment(snapshot(values))
    assert primary['scenario'] == 'stabilization_watch'
    assert primary['key_condition']['price'] == stock['quote']['low']
    assert '完整日低点不低于' in primary['key_condition']['text']
    assert '完整日低点再低于' in primary['invalidation']['text']
    del stock['automation']
    assert judgment(snapshot(values))['scenario'] == 'unverified'
    strong = inputs(); strong[1][0]['history'][-2]['close'] = 12.8
    result = snapshot(strong)
    assert result['candidates'][0]['analysis']['stabilization']['state'] == 'candidate'
    assert judgment(result)['scenario'] == 'strength_continuation'


@pytest.mark.parametrize('change', ['adjustment', 'quote', 'analysis_date', 'stage_date', 'stage_unknown'])
def test_missing_or_mismatched_evidence_does_not_invent_numerical_conditions(change):
    result = snapshot(); stock = result['candidates'][0]
    if change == 'adjustment':stock['history_quality']['comparable'] = False
    elif change == 'quote':stock['quote'] = None
    elif change == 'analysis_date':stock['analysis']['basis_date'] = '2099-01-01'
    elif change == 'stage_date':stock['analysis']['stage']['basis_date'] = '2099-01-01'
    else:stock['analysis']['stage'].update(code='unknown', state='pending')
    primary = judgment(result)
    assert primary['scenario'] == 'unverified'
    assert primary['key_condition']['price'] is primary['invalidation']['price'] is None
    assert primary['key_condition']['reference_date'] is None


def test_unknown_today_keeps_old_levels_only_as_detail_not_a_current_primary_price():
    primary = judgment(no_snapshot_view())
    assert primary['scenario'] == 'unverified' and primary['evidence_state'] == 'unknown'
    assert primary['key_condition']['price'] is primary['invalidation']['price'] is None


def test_prior_day_background_and_current_sample_never_promote_the_daily_judgment():
    values = inputs(); day = values[3][31]; symbol = values[1][0]['instrument_id']
    result = build_observation_snapshot(day, values[1], values[2], values[3],
        source={'kind': 'session_plan', 'basis_date': values[0]})
    before = judgment(result)
    assert before['evidence_state'] == 'background_only' and values[0] in before['summary']
    sample = {'quote': {'instrument_id': symbol, 'trade_date': day, 'valid': True,
        'latest_price': 999., 'source_time_ms': 1000, 'received_at_ms': 1001, 'quote_time_ms': None},
        'state': {'valid': True}, 'current_valid': True}
    briefing = build_observation_briefing(result, sampling={'date': day, 'samples': [sample]})
    assert briefing['sections']['intraday']['items'][0]['sample']['latest_price'] == 999.
    assert briefing['sections']['intraday']['items'][0]['primary_judgment'] == before
    assert briefing['sections']['next_session']['items'][0]['primary_judgment'] == before
    assert '999' not in json.dumps(before)


def test_manual_correction_does_not_override_the_retained_system_judgment():
    values = inputs(); stock = values[1][0]
    stock.update(management='automatic', manual_override_date=values[0], lifecycle='divergence', reason='MANUAL_NOTE')
    primary = judgment(snapshot(values))
    assert primary['scenario'] == 'strength_continuation' and 'MANUAL_NOTE' not in json.dumps(primary)


def test_mixed_section_summary_names_each_main_scenario_instead_of_three_parallel_signals():
    strong = snapshot(); repair_values = inputs()
    repair_values[1][0]['automation'] = {'basis_date': repair_values[3][29], 'stage': 'divergence'}
    repaired = snapshot(repair_values)['candidates'][0]
    repaired.update(instrument_id='600001.SH', name='修复测试股')
    strong['candidates'].append(repaired)
    section = build_observation_briefing(strong)['sections']['next_session']
    assert '强势延续：测试研究股' in section['summary'] and '修复保持：修复测试股' in section['summary']
    assert '下跌风险' not in section['summary'] and '止跌迹象' not in section['summary']


def test_pure_legacy_adapter_only_appends_a_dated_retained_explanation():
    derived = snapshot()['briefing']; stored = deepcopy(derived)
    for section in stored['sections'].values():
        for item in section['items']:item.pop('primary_judgment')
    stored['sections']['next_session']['items'][0]['assessment'] = 'ORIGINAL_HISTORICAL_VIEW'
    before = deepcopy(stored); compatible = append_primary_judgment_compat(stored, derived)
    assert stored == before
    for section in compatible['sections'].values():
        for item in section['items']:
            assert item.pop('primary_judgment')['interpretation'] == 'retained_evidence'
    assert compatible == before


def test_legacy_adapter_never_borrows_a_different_basis_price():
    derived = snapshot()['briefing']; stored = deepcopy(derived)
    item = stored['sections']['next_session']['items'][0]
    item.pop('primary_judgment');item['evidence_date'] = inputs()[3][29]
    before = deepcopy(stored)
    primary = append_primary_judgment_compat(stored, derived)['sections']['next_session']['items'][0]['primary_judgment']
    assert primary['scenario'] == 'unverified' and primary['interpretation'] == 'retained_evidence'
    assert primary['basis_date'] == item['evidence_date']
    assert primary['key_condition']['price'] is primary['invalidation']['price'] is None
    assert stored == before


def test_http_adds_legacy_primary_fields_without_rewriting_saved_text_or_scheduling(env, monkeypatch):
    from app.services import core_observation_worker as worker
    add(env); freeze = frozen(env); legacy = payload(env, freeze)
    legacy['briefing'] = build_observation_briefing(legacy)
    for section in legacy['briefing']['sections'].values():
        section['summary'] = 'ORIGINAL_SECTION_VIEW'
        for item in section['items']:
            item.pop('primary_judgment');item['assessment'] = 'ORIGINAL_STOCK_VIEW';item['watch_next'] = ['ORIGINAL_WATCH']
    worker.publish_observation_snapshot(legacy, freeze, guard=lambda: None)
    monkeypatch.setattr(core, 'get_market', lambda: pytest.fail('HTTP must not open market'))
    with core.connect() as connection:
        before = connection.execute('SELECT projection_json FROM core_observation_snapshot').fetchone()[0]
        jobs = connection.execute('SELECT count(*) FROM job').fetchone()[0]
    view = env[1].get('/api/v1/core-observation').json()
    for period in ('after_close', 'next_session'):
        section = view['briefing']['sections'][period]
        assert section['summary'] == 'ORIGINAL_SECTION_VIEW'
        item = section['items'][0]
        assert item['assessment'] == 'ORIGINAL_STOCK_VIEW' and item['watch_next'] == ['ORIGINAL_WATCH']
        assert item['primary_judgment']['interpretation'] == 'retained_evidence'
    with core.connect() as connection:
        assert connection.execute('SELECT projection_json FROM core_observation_snapshot').fetchone()[0] == before
        assert connection.execute('SELECT count(*) FROM job').fetchone()[0] == jobs
