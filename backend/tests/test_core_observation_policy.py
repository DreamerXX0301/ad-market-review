"""Attention eligibility uses each candidate's dated evidence, not seat quotas."""
from copy import deepcopy
import pytest
from app.services.core_observation_policy import VERSION, assess, attention_order

BASIS = '2026-11-20'


def evaluated(symbol='002148.SZ', code='focus', priority='retained'):
    item = {'instrument_id': symbol, 'revision': 2, 'lifecycle': 'trial',
            'observation_priority': priority}
    stage = {'code': code, 'basis_date': BASIS,
             'state': 'pending' if code == 'unknown' else 'observed',
             'reasons': ['已核固定窗口价格结构' if code != 'unknown' else '缺严格前日覆盖'],
             'evidence': [{'date': BASIS, 'title': '结构核验', 'detail': '来源有据'}]}
    projected = {**item, 'analysis': {'basis_date': BASIS, 'stage': stage}}
    return item, projected


def test_more_than_five_qualified_candidates_remain_focus_without_path_quota():
    results = []
    for n in range(12):
        item, projected = evaluated(f'002{n:03}.SZ')
        item.update(paths=['trend'], return_30d_pct=1.0, board_count=None)
        results.append(assess(item, projected, BASIS))
    assert len(results) == 12
    assert all(priority == 'focus' and value['state'] == 'focus' for priority, value, _ in results)
    assert all(value['core_status'] == 'unverified' for _, value, _ in results)


def test_eligibility_does_not_depend_on_symbol_or_return_rank():
    a, p = evaluated(); x = assess(a, p, BASIS)
    a['instrument_id'] = p['instrument_id'] = '600999.SH'
    a.update(return_30d_pct=-999, paths=['emotion'])
    assert assess(a, p, BASIS) == x


@pytest.mark.parametrize('code', ['trial', 'divergence'])
def test_positive_discovery_or_previous_focus_does_not_bypass_new_caution(code):
    item, projected = evaluated(code=code, priority='focus')
    item.update(return_30d_pct=999, board_count=9)
    priority, value, stage = assess(item, projected, BASIS)
    assert priority == 'retained' and value['state'] == 'candidate'
    assert stage['code'] == code


@pytest.mark.parametrize('code', ['negative_feedback', 'ebb', 'archived'])
def test_negative_evidence_remains_auditable_and_exits_focus(code):
    item, projected = evaluated(code=code, priority='focus')
    projected['analysis']['stage']['failure'] = {'date': BASIS, 'reference': 12.0}
    priority, value, stage = assess(item, projected, BASIS)
    assert priority == 'retained' and value['state'] == 'risk'
    assert stage['failure']['reference'] == 12.0


def test_archived_identity_cannot_be_revived_by_a_new_ranking_or_projection():
    item, projected = evaluated(); item['lifecycle'] = 'archived'
    priority, value, _ = assess(item, projected, BASIS)
    assert priority == 'retained' and value['state'] == 'risk'


@pytest.mark.parametrize('priority', ['focus', 'retained'])
def test_missing_structure_is_a_data_gap_and_holds_previous_priority(priority):
    item, projected = evaluated(code='unknown', priority=priority)
    result, value, stage = assess(item, projected, BASIS)
    assert result == priority and value['state'] == 'insufficient'
    assert value['priority_held'] == (priority == 'focus')
    assert stage is None and value['evidence'] == []


@pytest.mark.parametrize('change', ['wrong_day', 'wrong_analysis_day', 'wrong_symbol', 'wrong_revision'])
def test_other_day_identity_or_revision_cannot_promote_attention(change):
    item, projected = evaluated()
    if change == 'wrong_day':
        projected['analysis']['stage']['basis_date'] = '2026-11-23'
    elif change == 'wrong_analysis_day':
        projected['analysis']['basis_date'] = '2026-11-23'
    elif change == 'wrong_symbol':
        projected['instrument_id'] = '000001.SZ'
    else:
        projected['revision'] += 1
    priority, value, stage = assess(item, projected, BASIS)
    assert priority == 'retained' and value['state'] == 'insufficient' and stage is None


def test_older_real_background_analysis_is_used_with_its_own_basis_not_today():
    item, projected = evaluated()
    projected['basis_analysis'] = deepcopy(projected['analysis'])
    projected['background_only'] = True
    projected['current_date'] = '2026-11-22'
    projected['analysis']['stage'] = {'code': 'unknown', 'basis_date': None, 'state': 'pending'}
    priority, value, stage = assess(item, projected, BASIS)
    assert priority == 'focus' and value['basis_date'] == BASIS and stage['basis_date'] == BASIS
    assert assess(item, projected, '2026-11-22')[1]['state'] == 'insufficient'


def test_order_prioritizes_followup_class_without_turning_it_into_qualification():
    records = []
    for symbol, code in [('002999.SZ', 'repair'), ('000001.SZ', 'focus'), ('600111.SH', 'acceleration')]:
        item, projected = evaluated(symbol, code)
        priority, assessment, _ = assess(item, projected, BASIS)
        records.append({**item, 'observation_priority': priority,
                        'automation': {'stage': code, 'assessment': assessment}})
    ordered = sorted(records, key=attention_order)
    assert [r['automation']['stage'] for r in ordered] == ['repair', 'acceleration', 'focus']
    assert all(r['observation_priority'] == 'focus' for r in records)


def test_manual_label_and_reason_are_preserved_while_system_facts_are_separate():
    item, projected = evaluated()
    item.update(management='manual', lifecycle='divergence', reason='人工说明不被改写')
    automatic = deepcopy(projected['analysis']['stage'])
    projected['analysis']['stage'] = {'code': 'divergence', 'state': 'manual_override',
        'basis_date': BASIS, 'reasons': ['人工纠正'], 'automatic_assessment': automatic}
    original = deepcopy(item)
    priority, value, stage = assess(item, projected, BASIS)
    assert priority == 'focus' and value['state'] == 'focus' and stage['code'] == 'focus'
    assert item == original and item['lifecycle'] == 'divergence'


def test_new_manual_default_focus_does_not_grant_system_qualification_without_structure():
    item, projected=evaluated(code='unknown',priority='focus')
    item['management']='manual'
    priority,value,_=assess(item,projected,BASIS)
    assert priority=='retained' and value['state']=='insufficient' and not value['priority_held']
    item['attention_assessment']={'version':VERSION,'state':'focus','priority_held':False}
    priority,value,_=assess(item,projected,BASIS)
    assert priority=='focus' and value['priority_held'] is True
    item['attention_assessment']['version']='obsolete'
    assert assess(item,projected,BASIS)[0]=='retained'
