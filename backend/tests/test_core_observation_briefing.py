"""Automatic summaries explain dated evidence instead of asking users to write it."""
from copy import deepcopy
import json

from app import core
from app.services.core_observation_engine import build_observation_briefing, build_observation_snapshot
from test_workspace import ws
from test_core_observation_engine import inputs
from test_core_observation import env, add, frozen, payload


def snapshot(values=None, **kwargs):
    day, candidates, market, days = values or inputs()
    return build_observation_snapshot(day, candidates, market, days, **kwargs)


def test_three_period_summary_names_objects_and_fixed_levels_without_using_manual_reason():
    values = inputs(); values[1][0]['reason'] = 'MANUAL_ONLY_NOT_A_SYSTEM_EXPLANATION'
    result = snapshot(values); briefing = result['briefing']
    assert set(briefing['sections']) == {'intraday', 'after_close', 'next_session'}
    assert briefing['requires_manual_writing'] is False
    item = briefing['sections']['next_session']['items'][0]
    assert item['name'] in briefing['headline']
    assert item['repair']['confirm'] and item['downside']['confirm']
    assert item['levels'] and all(level['reference_date'] <= values[0] for level in item['levels'])
    assert item['assessment_source'] == 'system' and 'MANUAL_ONLY' not in json.dumps(briefing)
    assert briefing['sections']['next_session']['target_date'] == values[3][31]


def test_complete_adjacent_low_and_close_comparison_only_creates_a_stabilization_clue():
    values = inputs(); values[1][0]['history'][-2]['close'] = 12.8
    result = snapshot(values); stabilization = result['briefing']['sections']['after_close']['items'][0]['stabilization']
    assert stabilization['state'] == 'candidate'
    assert '一日改善尚不能确认跌势结束' in stabilization['reason']
    values = inputs(); values[1][0]['history'].pop(-2)
    result = snapshot(values); stabilization = result['briefing']['sections']['after_close']['items'][0]['stabilization']
    assert stabilization['state'] == 'unknown' and '缺' in stabilization['reason']


def test_rebound_with_a_lower_low_is_not_a_stabilization_success():
    values = inputs(); item = values[1][0]
    item['history'][-1]['low'] = item['quote']['low'] = 9.0
    stabilization = snapshot(values)['briefing']['sections']['after_close']['items'][0]['stabilization']
    assert stabilization['state'] == 'not_observed' and '低点仍下移' in stabilization['label']
    assert '只记录反弹' in stabilization['reason']


def test_official_limit_down_overrules_a_rally_and_keeps_failed_repair_risk():
    values = inputs(); item = values[1][0]
    item['quote'].update(open=13.4, high=14.1, low=11.6, close=11.6, change_pct=-10.)
    item['history'][-1] = deepcopy(item['quote']); item['board_status']['state'] = 'limit_down'
    result = snapshot(values); brief = result['briefing']['sections']['after_close']['items'][0]
    assert brief['repair']['state'] == 'unconfirmed' and brief['downside']['state'] == 'elevated'
    assert brief['stabilization']['state'] == 'not_observed'
    assert '旧失败记录继续保留' in ' '.join(brief['watch_next'])
    assert result['candidates'][0]['analysis']['stage']['failure']['date'] == values[0]
    assert '尾盘跌停' not in brief['assessment']


def no_snapshot_view():
    old = snapshot(); basis = old['date']; today = '2026-11-20'; identity = deepcopy(old['candidates'][0])
    identity.update(management='automatic', observation_priority='focus', observed_date=today,
                    knowledge_date=today, effective_date=today, quote=None, facts={}, analysis={},
                    automation={'basis_date': basis, 'stage': 'focus'})
    return {'date': today, 'kind': 'no_snapshot', 'observation_summary': [identity], 'candidates': [],
            'basis_snapshot': old, 'market': {'state': 'unknown'},
            'discovery': {'basis_date': basis, 'suggestions': [{'instrument_id': identity['instrument_id'],
                'source_date': basis, 'board_count': 3, 'return_30d_pct': 50.}]}}


def test_missing_today_has_named_watch_but_never_adopts_old_quote_or_stage():
    view = no_snapshot_view(); briefing = build_observation_briefing(view)
    item = briefing['sections']['after_close']['items'][0]
    assert briefing['state'] == 'data_gap' and item['name'] in briefing['headline']
    assert item['current_evidence'] is False and item['evidence_date'] == view['basis_snapshot']['date']
    assert item['repair']['state'] == item['downside']['state'] == item['stabilization']['state'] == 'unknown'
    assert '3板辨识度' in item['why_watch'] and '+50.00%' in item['why_watch']
    assert '旧来源' in item['why_watch'] and '不代表当日走势' in item['why_watch']
    assert item['watch_next'] and item['levels']
    assert briefing['basis_date'] == view['basis_snapshot']['date']
    assert '严格前一市场日' in briefing['sections']['next_session']['gaps'][0]
    assert '旧依据仅作研究背景' in briefing['sections']['next_session']['gaps'][0]
    assert briefing['sections']['next_session']['target_date'] is None
    assert 'quote' not in item and 'latest_price' not in json.dumps(briefing)


def test_old_levels_cannot_be_relabelled_as_a_different_discovery_basis():
    view = no_snapshot_view(); view['discovery']['basis_date'] = '2026-11-19'
    view['discovery']['suggestions'][0]['source_date'] = '2026-11-19'
    item = build_observation_briefing(view)['sections']['after_close']['items'][0]
    assert item['evidence_date'] == '2026-11-19' and item['levels'] == []
    assert build_observation_briefing(view)['basis_date'] == '2026-11-19'


def test_future_known_objects_and_discovery_do_not_pollute_a_past_summary():
    view = no_snapshot_view(); expected = build_observation_briefing(view); later = deepcopy(view)
    future = deepcopy(later['observation_summary'][0]); future.update(instrument_id='600001.SH', name='未来对象', knowledge_date='2026-11-21')
    later['observation_summary'].append(future)
    later['discovery']['suggestions'].append({'instrument_id':'600001.SH','source_date':'2026-11-21','board_count':99})
    assert build_observation_briefing(later) == expected


def test_valid_current_sample_is_only_a_price_and_clock_clue():
    result = snapshot(); day = result['date']; symbol = result['candidates'][0]['instrument_id']
    sample = {'quote': {'instrument_id':symbol, 'trade_date':day, 'valid':True, 'latest_price':999.,
                       'source_time_ms':1000,'received_at_ms':1001,'quote_time_ms':None},
              'state': {'valid':True}, 'current_valid':True}
    live = build_observation_briefing(result, sampling={'date':day,'samples':[sample]})
    intraday = live['sections']['intraday']['items'][0]
    assert intraday['sample']['latest_price'] == 999. and '单股报价时刻未知' in intraday['assessment']
    assert '不能据一个采样认定修复保持' in intraday['assessment']
    assert intraday['repair'] == result['briefing']['sections']['intraday']['items'][0]['repair']
    sample['current_valid'] = False
    stale = build_observation_briefing(result, sampling={'date':day,'samples':[sample]})
    assert 'sample' not in stale['sections']['intraday']['items'][0]
    assert '999.00' not in stale['sections']['intraday']['items'][0]['assessment']


def test_session_close_pending_and_tomorrow_uses_future_calendar_only():
    values = inputs(); basis = values[0]; today = values[3][31]
    result = snapshot((today, values[1], values[2], values[3]), source={'kind':'session_plan','basis_date':basis})
    briefing = result['briefing']
    assert briefing['sections']['after_close']['status'] == 'awaiting_close'
    assert '当日收盘总结尚未形成' in briefing['sections']['after_close']['summary']
    assert briefing['sections']['next_session']['target_date'] == values[3][32]
    item = briefing['sections']['after_close']['items'][0]
    assert item['current_evidence'] is False and item['basis_evidence_verified'] is True and item['evidence_date'] == basis
    assert '严格前一市场日' in briefing['sections']['next_session']['gaps'][0]


def test_manual_stage_correction_is_not_presented_as_system_evidence():
    values = inputs(); item = values[1][0]
    item.update(management='automatic',manual_override_date=values[0],lifecycle='divergence',reason='MANUAL_CLASSIFICATION')
    result = snapshot(values); brief = result['briefing']['sections']['after_close']['items'][0]
    assert 'MANUAL_CLASSIFICATION' not in json.dumps(result['briefing'])
    assert brief['manual_note'] and brief['assessment_source'] == 'system' and brief['repair']['state'] == 'holding_watch'


def test_http_summary_remains_sqlite_only_and_non_mutating(env, monkeypatch):
    add(env); monkeypatch.setattr(core,'get_market',lambda: (_ for _ in ()).throw(AssertionError('HTTP must not read market')))
    with core.connect() as c:before=c.execute('SELECT count(*) FROM job').fetchone()[0]
    view=env[1].get('/api/v1/core-observation').json()
    assert view['kind']=='no_snapshot' and view['observation_summary'][0]['name']=='测试研究对象'
    assert view['briefing']['focus'] == []  # A retained manual note is not silently promoted into automatic focus.
    assert view['briefing']['requires_manual_writing'] is False
    with core.connect() as c:assert c.execute('SELECT count(*) FROM job').fetchone()[0]==before


def test_legacy_projection_adds_summary_without_overwriting_source(env):
    from app.services import core_observation_worker as worker
    add(env);freeze=frozen(env);legacy=payload(env,freeze);worker.publish_observation_snapshot(legacy,freeze,guard=lambda:None)
    with core.connect() as c:before=c.execute('SELECT projection_json FROM core_observation_snapshot').fetchone()[0]
    assert 'briefing' not in json.loads(before)
    briefing = env[1].get('/api/v1/core-observation').json()['briefing']
    assert briefing['requires_manual_writing'] is False
    assert all(item['primary_judgment']['interpretation'] == 'retained_evidence'
        for section in briefing['sections'].values() for item in section['items'])
    with core.connect() as c:assert c.execute('SELECT projection_json FROM core_observation_snapshot').fetchone()[0]==before


def test_strong_continuous_rise_is_structure_holding_instead_of_stabilization_after_weakness():
    stabilization = snapshot()['briefing']['sections']['after_close']['items'][0]['stabilization']
    assert stabilization['state'] == 'structure_holding'
    assert '此前转弱背景' in stabilization['reason']
    assert '止跌线索' not in stabilization['label']


def test_repair_watch_prefers_the_original_failure_reference_instead_of_a_lower_new_high():
    result = snapshot(); stock = result['candidates'][0]; day = result['date']
    stock['analysis']['stage'].update(code='ebb', failure={'date': day, 'reference': 20.},
        failure_reference={'state':'verified','anchor':day,'source_date':stock['history'][0]['date'],'price':20.})
    brief = build_observation_briefing(result)['sections']['next_session']['items'][0]
    assert brief['levels'][0]['scope'] == '原失败修复' and brief['levels'][0]['price'] == 20.
    assert '20.00' in brief['repair']['confirm'][0]
    assert '旧失败记录继续保留' in ' '.join(brief['watch_next'])


def retained_negative_snapshot():
    values = inputs(); item = values[1][0]
    item.update(management='automatic',observation_priority='retained',lifecycle='negative_feedback')
    item['quote'].update(open=13.4,high=14.1,low=11.6,close=11.6,change_pct=-10.)
    item['history'][-1] = deepcopy(item['quote']);item['board_status']['state']='limit_down'
    healthy=deepcopy(inputs()[1][0]);healthy.update(instrument_id='600001.SH',name='测试新重点',management='automatic',observation_priority='focus')
    values[1].append(healthy)
    return snapshot(values)


def test_real_retained_negative_feedback_keeps_concrete_risk_and_repair_evidence_outside_focus():
    result=retained_negative_snapshot();brief=result['briefing'];risk=brief['retained_risks'][0]
    assert [item['name'] for item in brief['focus']]==['测试新重点']
    assert '测试研究股' not in brief['headline']
    assert len(brief['sections']['after_close']['items'])==1
    assert risk['name']=='测试研究股' and risk['observation_role']=='retained_risk' and risk['priority']=='retained'
    assert risk['evidence_date']==result['date'] and risk['current_evidence'] is True
    assert risk['downside']['state']=='elevated' and '跌停' in risk['downside']['reason']
    assert risk['repair']['state']=='unconfirmed' and risk['repair']['confirm']
    assert risk['levels'] and risk['summary']==risk['assessment']
    assert risk['primary_judgment']['scenario'] == 'risk_defense'
    assert '重评风险防守' in risk['primary_judgment']['invalidation']['text']
    assert any('不恢复重点身份' in line for line in risk['watch_next'])
    assert '测试研究股' in brief['sections']['after_close']['summary']
    assert result['candidates'][0]['observation_priority']=='retained'


def test_retained_risk_with_missing_current_facts_stays_unknown_and_is_not_revived():
    source=retained_negative_snapshot();view={'date':'2026-11-20','kind':'no_snapshot','basis_snapshot':source,'candidates':[],
        'observation_summary':[dict(source['candidates'][0],quote=None,analysis={},observed_date='2026-11-20',
            knowledge_date='2026-11-20',effective_date='2026-11-20',automation={'basis_date':source['date']})]}
    brief=build_observation_briefing(view);risk=brief['retained_risks'][0]
    assert brief['focus']==[] and all(not section['items'] for section in brief['sections'].values())
    assert risk['current_evidence'] is False and risk['evidence_date']==source['date']
    assert risk['downside']['state']==risk['repair']['state']=='unknown'
    assert 'latest_price' not in json.dumps(risk)
    assert '不恢复重点身份' in ' '.join(risk['watch_next'])


def test_retained_risk_count_and_knowledge_cutoff_are_bounded_independently_of_focus():
    result=retained_negative_snapshot();negative=result['candidates'][0]
    for i in range(2,7):
        copy=deepcopy(negative);copy.update(instrument_id=f'60000{i}.SH',name=f'测试旧对象{i}')
        result['candidates'].append(copy)
    future=deepcopy(negative);future.update(instrument_id='600009.SH',name='未来降级对象',knowledge_date='2026-12-31')
    result['candidates'].append(future)
    before=deepcopy(result)
    brief=build_observation_briefing(result)
    assert len(brief['retained_risks'])==3
    assert len(brief['focus'])==1 and len(brief['sections']['next_session']['items'])==1
    assert '未来降级对象' not in json.dumps(brief,ensure_ascii=False)
    assert result==before
