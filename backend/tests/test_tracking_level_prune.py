"""Synthetic causal price-zone, review, migration and intraday integration tests."""
from contextlib import closing
from datetime import date, timedelta
import shutil
import sqlite3

import pytest

from app import core
from app.domain import tracking_level_prune as levels
from app.domain.strategy_prices import prepare_condition_prices
from app.infrastructure import database
from app.services import intraday_monitor
from test_workspace import add_one, advance, make_strategy, ws


def bar(day, *, close=105, low=None, high=None, volume=100):
    return {'date': day, 'open': close, 'close': close, 'high': high or close + 1,
            'low': low or close - 1, 'volume': volume, 'corporate_action': False,
            'corporate_action_coverage_known': True}


def series(count=40):
    days = [(date(2026, 1, 5) + timedelta(days=i)).isoformat() for i in range(count)]
    bars = [bar(day) for day in days]
    for index in (2, 5):
        bars[index] = bar(days[index], low=100)
    bars[3] = bar(days[3], high=120)
    return days, bars


def evaluate(days, bars, *indices, policy=None, entry=7, state=None):
    quotes = levels.Quotes(bars, days, action_dates=[])
    state = state or {}
    results = []
    for i in indices:
        state, event, proof = levels.evaluate(state, levels.normalize(policy or {}), days[entry], days[i], quotes)
        results.append((state, event, proof))
    return results


def test_percentage_break_and_repeated_recovery_without_reset():
    days, bars = series()
    bars[8] = bar(days[8], close=96)
    bars[9] = bar(days[9], close=100)
    bars[10] = bar(days[10], close=94)
    bars[11] = bar(days[11], close=100)
    results = evaluate(days,bars,8,9,10,11)
    assert [event for _, event, _ in results] == [
        'level_watch_started','level_recovered','level_watch_started','level_recovered']
    assert results[0][2]['watch']['trigger_methods'] == ['percentage']
    assert results[2][2]['watch']['trigger_date'] == days[10]
    assert 'watch' not in results[-1][0]


def test_same_support_consecutive_valid_closes_and_threshold_not_reached():
    days, bars = series()
    bars[8] = bar(days[8], close=99)
    bars[9] = bar(days[9], close=98)
    first, second = evaluate(days,bars,8,9)
    assert first[1] is None
    assert second[1] == 'level_watch_started'
    assert second[2]['watch']['trigger_methods'] == ['consecutive']
    assert [row['date'] for row in second[2]['watch']['breaches']] == days[8:10]


def test_consecutive_depth_requires_every_close_and_accepts_equal_depth():
    days, bars = series()
    for index, close in ((8, 99), (9, 99.5), (10, 105), (11, 99), (12, 98)):
        bars[index] = bar(days[index], close=close)
    reviews = evaluate(days, bars, 8, 9, 10, 11, 12, policy={'breakdown_min_depth_pct': 1})
    assert [event for _, event, _ in reviews] == [None, None, None, None, 'level_watch_started']
    assert 'pending' not in reviews[1][0]
    assert reviews[-1][2]['watch']['trigger_methods'] == ['consecutive']
    assert [row['date'] for row in reviews[-1][2]['watch']['breaches']] == days[11:13]


def test_exact_decimal_depth_counts_for_every_close():
    days, _ = series()
    bars = [bar(day, close=3.1, low=3.05, high=3.15) for day in days]
    for index in (2, 5):
        bars[index]['low'] = 3
    for index in (8, 9):
        bars[index] = bar(days[index], close=2.97, low=2.96, high=2.98)
    first, second = evaluate(days, bars, 8, 9)
    assert first[1] is None
    assert second[1] == 'level_watch_started'
    assert second[2]['watch']['trigger_methods'] == ['consecutive']
    assert [row['date'] for row in second[2]['watch']['breaches']] == days[8:10]


@pytest.mark.parametrize('gap', ['missing', 'suspended'])
def test_review_gap_breaks_pending_consecutive_breaches(ws, gap):
    market, client = ws
    rows = service_bars(market)
    _, track = add_one(client, make_strategy(client))
    day = market.days
    rows[71].update(bar(day[71], close=99))
    rows[72].update(bar(day[72], volume=0))
    for index, close in ((73, 98), (74, 105), (75, 99), (76, 98)):
        rows[index].update(bar(day[index], close=close))
    if gap == 'missing':
        del rows[72]

    advance(market, 73)
    review(client)
    detail = round_detail(client, track)
    assert detail['tracking_substate'] == 'normal'
    assert detail['trading_age'] == 3 and detail['remaining_sessions'] == 27
    assert '严格前一市场交易日缺少唯一有效日K' in detail['level_unknown_reason']

    advance(market, 76)
    review(client)
    detail = round_detail(client, track)
    started, = [event for event in detail['events'] if event['event_code'] == 'level_watch_started']
    assert started['business_date'] == day[76]
    assert [row['date'] for row in started['evidence']['watch']['breaches']] == day[75:77]
    assert review(client)['reviewed'] == 0
    assert round_detail(client, track)['events'] == detail['events']


@pytest.mark.parametrize('consecutive', [0, 2])
def test_minimum_depth_and_disable_leave_single_day_rule_independent(consecutive):
    days, bars = series()
    bars[8] = bar(days[8], close=96)
    state, event, proof = evaluate(days, bars, 8, policy={
        'breakdown_min_depth_pct': 5, 'breakdown_consecutive_closes': consecutive})[0]
    assert event == 'level_watch_started' and state['watch']['breaches'] == []
    assert proof['watch']['trigger_methods'] == ['percentage']


def test_percentage_only_does_not_accumulate_shallow_breaches():
    days, bars = series()
    bars[8] = bar(days[8], close=99)
    bars[9] = bar(days[9], close=98)
    reviews = evaluate(days, bars, 8, 9, policy={'breakdown_consecutive_closes': 0})
    assert all(event is None and 'pending' not in state for state, event, _ in reviews)


def test_minimum_support_touches_searches_beyond_three_nearer_clusters():
    days, _ = series()
    bars = [bar(day, close=106) for day in days]
    for index, low in ((5, 100), (11, 100.5), (17, 102), (23, 103), (29, 104), (35, 104.9)):
        bars[index]['low'] = low
    bars[39] = bar(days[39], close=95)
    near, = evaluate(days, bars, 39, entry=38, policy={'support_min_touches': 1})
    lower, = evaluate(days, bars, 39, entry=38, policy={'support_min_touches': 2})
    unknown, = evaluate(days, bars, 39, entry=38, policy={'support_min_touches': 3})
    assert near[2]['watch']['zone']['lower'] == 104.9
    assert lower[2]['watch']['zone']['lower'] == 100
    assert len(lower[2]['watch']['zone']['pivots']) == 2
    assert unknown[1] is None and '至少含3个' in unknown[2]['unknown_reasons']['support']


def test_policy_depth_or_pivot_change_does_not_carry_old_pending_breaches():
    days, bars = series()
    bars[8] = bar(days[8], close=99.5)
    bars[9] = bar(days[9], close=98)
    legacy = {'breakdown_min_depth_pct': 0, 'support_min_touches': 1}
    pending, _, _ = evaluate(days, bars, 8, policy=legacy)[0]
    assert 'pending' in pending
    assert evaluate(days, bars, 9, policy=legacy, state=pending)[0][1] == 'level_watch_started'
    for override in ({'breakdown_min_depth_pct': 1}, {'support_min_touches': 2}):
        state, event, proof = evaluate(days, bars, 9, policy=legacy | override, state=pending)[0]
        assert event is None and 'pending' not in state and proof['unknown_reasons']['support']


def test_pending_breaches_saved_before_fix_must_form_a_consecutive_run():
    days, bars = series()
    bars[8] = bar(days[8], close=99)
    bars[9] = bar(days[9], volume=0)
    bars[10] = bar(days[10], close=98)
    bars[11] = bar(days[11], close=98)
    policy = {'breakdown_consecutive_closes': 3}
    saved, _, _ = evaluate(days, bars, 8, policy=policy)[0]
    saved['pending']['breaches'].append({'date': days[10], 'high': 99, 'close': 98})
    saved['last_evaluated_date'] = days[10]

    state, event, _ = evaluate(days, bars, 11, policy=policy, state=saved)[0]
    assert event is None
    assert 'pending' not in state


def test_default_breakdown_policy():
    assert levels.normalize({}) == {
        'breakdown_pct': 3, 'breakdown_consecutive_closes': 2, 'breakdown_min_depth_pct': 1,
        'support_min_touches': 2, 'oscillation_window': 15, 'oscillation_touches': 3,
        'touch_tolerance_pct': 0.5,
    }


@pytest.mark.parametrize('policy', [
    {'support_min_touches': 0}, {'support_min_touches': 1.5},
    {'breakdown_min_depth_pct': -1}, {'breakdown_min_depth_pct': True},
    {'breakdown_min_depth_pct': float('inf')},
])
def test_breakdown_calibration_parameter_validation(policy):
    with pytest.raises(ValueError, match='level_prune'):
        levels.normalize(policy)


def test_gaps_preserve_watch_and_missing_previous_market_day_is_unknown():
    days, bars = series()
    bars[8] = bar(days[8], close=96)
    bars[9] = bar(days[9], volume=0)
    del bars[10]
    _, suspended, missing, recovered = evaluate(days,bars,8,9,10,11)
    for state,event,proof in (suspended,missing):
        assert event is None and state['watch']['trigger_date'] == days[8]
        assert proof['unknown_reasons']['prices']
    assert recovered[1] == 'level_recovered'
    other, = evaluate(days,bars,11)
    assert other[1] is None and '前一市场交易日' in other[2]['unknown_reasons']['support']


def test_entry_day_and_pivot_first_confirmed_today_are_unavailable():
    days, bars = series()
    bars[2] = bar(days[2])
    bars[7] = bar(days[7], close=102, low=101)
    day_zero, result = evaluate(days,bars,6,7,entry=6,policy={'support_min_touches': 1})
    assert day_zero == ({}, None, None)
    assert result[1] is None and 'support' in result[2]['unknown_reasons']
    quotes = levels.Quotes(bars,days,action_dates=[])
    assert 'support' not in quotes.zones(days[6],basis='none')[0]
    assert quotes.zones(days[7],basis='none')[0]['support']['confirmed_on'] == days[7]


def pressure_bars(touch_days=(8, 11, 14), *, breakout_day=None):
    days, bars = series()
    for index in touch_days:
        bars[index] = bar(days[index],high=120)
    if breakout_day is not None:
        bars[breakout_day] = bar(days[breakout_day],close=121)
    return days,bars


@pytest.mark.parametrize('scale, equal_close, higher_close', [(1, 120.6, 121), (20, 6.03, 6.04)])
def test_three_pressure_touches_freeze_then_strict_breakout_recovers(scale, equal_close, higher_close):
    days,bars = pressure_bars()
    for row in bars:
        for field in ('open', 'high', 'low', 'close'):
            row[field] /= scale
    bars[22] = bar(days[22],close=equal_close)
    bars[23] = bar(days[23],close=higher_close)
    short, start, equal, recovery = evaluate(days,bars,20,21,22,23,entry=6)
    assert short[1] is None and 'resistance' in short[2]['unknown_reasons']
    assert start[1] == 'resistance_watch_started'
    assert start[0]['watch']['touches'] == [[days[i]] for i in (8,11,14)]
    assert equal[1] is None and equal[0]['watch']['zone']['upper'] == 120 / scale
    assert recovery[1] == 'resistance_recovered'


@pytest.mark.parametrize('touch_days,breakout_day,expected',[
    ((8,9,10,14),None,[[8,9,10],[14]]),
    ((8,11,14),17,[[8],[11],[14]]),
    ((2,8,14),None,[[8],[14]]),
])
def test_pressure_consecutive_merge_breakout_veto_and_entry_boundary(touch_days,breakout_day,expected):
    days,bars = pressure_bars(touch_days,breakout_day=breakout_day)
    result, = evaluate(days,bars,21,entry=6)
    assert result[1] is None
    assert result[2]['resistance']['touches'] == [[days[i] for i in group] for group in expected]
    if breakout_day is not None:
        assert result[2]['resistance']['breakouts'] == [days[breakout_day]]


def test_pressure_to_support_transition_and_same_day_breakdown_priority():
    days,bars = pressure_bars()
    bars[21] = bar(days[21],close=96)
    on_same_day, = evaluate(days,bars,21,entry=6)
    assert on_same_day[1] == 'level_watch_started'
    assert 'resistance' not in on_same_day[2]
    bars[21] = bar(days[21])
    bars[22] = bar(days[22],close=96)
    started,converted = evaluate(days,bars,21,22,entry=6)
    assert started[1] == 'resistance_watch_started'
    assert converted[1] == 'resistance_watch_to_level_watch'
    assert converted[2]['previous_watch']['kind'] == 'resistance_watch'
    assert converted[0]['watch']['kind'] == 'level_watch'


def test_validation_and_raw_ex_rights_does_not_reclaim_frozen_support():
    with pytest.raises(ValueError,match='整数'):
        levels.normalize({'breakdown_consecutive_closes': True})
    with pytest.raises(ValueError,match='独立'):
        levels.normalize({'oscillation_window': 2})
    days,bars = series()
    bars[8] = bar(days[8],close=96)
    state,_,_ = evaluate(days,bars,8)[0]
    quotes = levels.Quotes(bars,days,action_dates=[days[9]])
    state,event,proof = levels.evaluate(state,levels.DEFAULTS,days[7],days[10],quotes)
    assert event is None and state['watch']['kind'] == 'level_watch'
    assert '除权' in proof['unknown_reasons']['support']


def test_pressure_zone_can_contain_previous_close():
    days,bars = series()
    bars[10] = bar(days[10],high=119.5)
    bars[14] = bar(days[14],close=119.95,high=120)
    # Confirm the latest lower pivot before the reference close rises into the zone.
    bars[10]['high'] = 119.9
    zones,_ = levels.Quotes(bars,days,action_dates=[]).zones(days[14],basis='none')
    assert zones['resistance']['lower'] == 119.9
    assert zones['resistance']['upper'] == 120


def test_forward_action_reprojects_frozen_support_for_same_basis_recovery():
    days,bars = series()
    bars[8] = bar(days[8],close=96)
    bars[9] = bar(days[9],close=51)
    bars[9]['corporate_action'] = True
    action = {'date':days[9],'dividend_per_share':0,'per_share_bonus':1,'allotment_ratio':0,
              'allotment_price':0}
    context = prepare_condition_prices(bars,[action],days,days[9],'forward',actions_coverage=True)
    _,event,proof = evaluate(days,bars,8)[0]
    watch = {**proof['watch'],'zone':{**proof['watch']['zone'],'basis':'forward_event_affine'}}
    assert event == 'level_watch_started'
    state,event,proof = levels.evaluate({'watch':watch},levels.DEFAULTS,days[7],days[9],
        levels.Quotes(context['price_rows'],days),context=context)
    assert event == 'level_recovered' and 'watch' not in state
    assert proof['bounds_at_review']['lower'] == 50


def service_bars(market):
    rows = market.data['600001.SH']
    for i in range(50,len(rows)):
        rows[i].update(bar(market.days[i],volume=400 if i==70 else 100))
    rows[60]['low'] = 100
    rows[65]['low'] = 100
    rows[65]['high'] = 120
    return rows


def round_detail(client, track):
    return client.get('/api/v1/tracking-rounds/'+track['round_id']).json()


def review(client):
    response = client.post('/api/v1/tracking-rounds/review',json={})
    assert response.status_code == 200,response.text
    return response.json()


def universe():
    config = {'enabled':True,'legacy_core_plan':False,
              'scopes':{'tracking':True,'watchlist':True,'manual_lines':True,'gainers_30d':False}}
    with core.connect() as connection:
        items,_ = intraday_monitor._universe(connection,config)
    return {item['instrument_id']:item for item in items}


def test_review_multi_day_idempotence_original_age_and_monitor_universe(ws):
    market,client = ws
    rows = service_bars(market)
    strategy = make_strategy(client,policy={'duration_sessions':8,'alerts':[{'field':'close','op':'>','value':1}]})
    _,track = add_one(client,strategy)
    rows[71].update(bar(market.days[71],close=96))
    rows[72].update(bar(market.days[72],close=100))
    rows[73].update(bar(market.days[73],close=94))
    rows[74].update(bar(market.days[74],close=100))
    assert universe()['600001.SH']['strategy_count'] == 1
    advance(market,71)
    assert review(client)['alerts'] == 0
    watch = round_detail(client,track)
    assert watch['tracking_substate'] == 'level_watch'
    assert watch['silent_watch']['remaining_sessions'] == 7
    for view in ('browse','summary'):
        summary = client.get('/api/v1/tracking-rounds',params={'view':view}).json()['items'][0]
        assert summary['silent_watch'] == watch['silent_watch']
        assert 'evidence' not in summary['latest_event']
    events = client.get('/api/v1/tracking-events',params={'event_type':'level_watch_started'}).json()['items']
    assert len(events) == 1 and events[0]['evidence']['watch']['zone']['pivots']
    assert not universe()
    assert review(client)['reviewed'] == 0
    with core.connect() as connection:
        connection.execute("""INSERT INTO watchlist_item(instrument_id,source_kind,source_name,added_business_date,
            event_basis_json,created_at_ms) VALUES('600001.SH','stock','合成自选',?,'{}',?)""",(market.days[71],core.now_ms()))
    assert universe()['600001.SH']['origins'] == ['watchlist']
    assert universe()['600001.SH']['strategy_count'] == 0
    advance(market,74)
    assert review(client)['alerts'] == 0
    current = round_detail(client,track)
    assert current['tracking_substate'] == 'normal' and current['trading_age'] == 4
    assert current['remaining_sessions'] == 4 and current['entry_price'] == watch['entry_price']
    assert [event['event_code'] for event in current['events'] if event['event_code']] == [
        'level_watch_started','level_recovered','level_watch_started','level_recovered']
    assert universe()['600001.SH']['origins'] == ['tracking','watchlist']
    assert universe()['600001.SH']['strategy_count'] == 1


@pytest.mark.parametrize('kind', ['level_watch', 'resistance_watch'])
@pytest.mark.parametrize('terminal', ['expired', 'condition_ended'])
def test_silent_round_terminal_status_wins_and_retains_substate(ws, kind, terminal):
    market,client = ws
    rows = service_bars(market)
    policy = {'duration_sessions':5}
    if kind == 'resistance_watch':
        policy['level_prune'] = {'oscillation_window':3,'oscillation_touches':2}
        rows[71]['high'] = rows[73]['high'] = 120
        rows[75].update(bar(market.days[75],close=122))
    else:
        rows[71].update(bar(market.days[71],close=96))
        rows[72].update(bar(market.days[72],close=96))
        rows[73].update(bar(market.days[73],close=96))
        rows[74].update(bar(market.days[74],close=96))
    if terminal == 'condition_ended':
        policy['duration_sessions'] = 7
        policy['exits'] = [{'field': 'close', 'op': '>=', 'value': rows[75]['close']}]
    _,track = add_one(client,make_strategy(client,policy=policy))
    advance(market,74)
    review(client)
    assert round_detail(client,track)['tracking_substate'] == kind
    assert not universe()
    advance(market,75)
    stats = review(client)
    assert (stats['ended'], stats['expired']) == ((1, 0) if terminal == 'condition_ended' else (0, 1))
    ended = round_detail(client,track)
    assert ended['status'] == terminal and ended['ended_in_tracking_substate'] == kind
    assert ended['latest_event']['evidence']['ended_in_tracking_substate'] == kind
    assert ended['end_business_date'] == market.days[75]
    assert all(event['event_code'] not in ('level_recovered', 'resistance_recovered') for event in ended['events'])
    advance(market,76)
    assert review(client)['reviewed'] == 0
    assert not universe()


def test_legacy_round_starts_on_current_review_day_and_keeps_policy_history(ws):
    market,client = ws
    rows = service_bars(market)
    _,track = add_one(client,make_strategy(client))
    rows[71].update(bar(market.days[71],close=97))
    rows[72].update(bar(market.days[72],close=105))
    rows[73].update(bar(market.days[73],close=98))
    with core.connect() as connection:
        connection.execute('UPDATE tracking_round SET level_prune_state_json=NULL WHERE round_id=?',(track['round_id'],))
    advance(market,72)
    review(client)
    detail = round_detail(client,track)
    assert detail['tracking_substate'] == 'normal'
    assert [event['event_code'] for event in detail['events'] if event['event_code']] == ['level_prune_started']
    assert detail['events'][-1]['evidence']['effective_business_date'] == market.days[72]
    advance(market,73)
    response = client.patch('/api/v1/tracking-rounds/'+track['round_id']+'/policy',
                            json={'policy':{'level_prune':{
                                'breakdown_pct':1, 'breakdown_min_depth_pct':4, 'support_min_touches':1}}})
    assert response.status_code == 200,response.text
    assert response.json()['policy']['level_prune'] == levels.DEFAULTS | {
        'breakdown_pct':1, 'breakdown_min_depth_pct':4, 'support_min_touches':1}
    review(client)
    saved = round_detail(client,track)
    assert saved['tracking_substate'] == 'level_watch'
    assert saved['latest_event']['evidence']['policy']['breakdown_min_depth_pct'] == 4


def test_first_current_day_adoption_reuses_existing_review_receipt(ws):
    market,client = ws
    rows = service_bars(market)
    _,track = add_one(client,make_strategy(client))
    rows[71].update(bar(market.days[71],close=96))
    advance(market,71)
    with core.connect() as connection:
        # Seed a pre-upgrade daily review via the baseline insert contract.
        connection.execute("""INSERT INTO tracking_event(event_id,event_key,round_id,event_type,business_date,
            data_snapshot_id,data_state,outcome,trading_age,evidence_json,recorded_at_ms)
            VALUES('legacy-review',?,?, 'review',?,'bars','ready','not_satisfied',1,'{"policy_version":1}',?)""",
            (track['round_id']+':'+market.days[71]+':review',track['round_id'],market.days[71],core.now_ms()))
        connection.execute('UPDATE tracking_round SET level_prune_state_json=NULL WHERE round_id=?',(track['round_id'],))
    review(client)
    detail = round_detail(client,track)
    assert detail['tracking_substate'] == 'level_watch'
    assert [e['event_code'] for e in detail['events'] if e['event_code']] == ['level_prune_started','level_watch_started']
    review(client)
    events = round_detail(client,track)['events']
    assert events == detail['events']


def test_universe_counts_only_normal_strategies_and_keeps_manual_lines(ws):
    market,client = ws
    service_bars(market)
    _, first = add_one(client,make_strategy(client))
    second = client.post('/api/v1/strategies',json={
        'name':'第二个合成策略','definition':{'field':'volume_ratio','op':'>=','value':3}}).json()
    _, another = add_one(client,second)
    assert universe()['600001.SH']['strategy_count'] == 2
    with core.connect() as connection:
        connection.execute("""INSERT INTO chart_annotation(annotation_id,instrument_id,price,label,color,
            price_basis,created_at_ms,updated_at_ms,line_type,alert_modes_json,auto_watchlist,revision,
            effective_business_date,instrument_kind) VALUES('test-pressure','600001.SH',99,'合成线','red',
                'none',?,?,'resistance','["pressure_close_breakout"]',0,1,?,'stock')""",
                (core.now_ms(),core.now_ms(),market.entry))
        connection.execute("""UPDATE tracking_round SET level_prune_state_json='{"watch":{"kind":"level_watch"}}'
            WHERE round_id=?""",(first['round_id'],))
    assert universe()['600001.SH']['strategy_count'] == 1
    assert universe()['600001.SH']['origins'] == ['tracking','manual_lines']
    with core.connect() as connection:
        connection.execute("""UPDATE tracking_round SET level_prune_state_json='{"watch":{"kind":"resistance_watch"}}'
            WHERE round_id=?""",(another['round_id'],))
    assert universe()['600001.SH']['strategy_count'] == 0
    assert universe()['600001.SH']['origins'] == ['manual_lines']


def test_existing_schema_51_copy_upgrades_atomically(tmp_path, monkeypatch):
    monkeypatch.setenv('SHIXU_DATA_DIR',str(tmp_path/'data'))
    for key in ('SHIXU_SQLITE_PATH','SHIXU_PUBLISHED_DIR','SHIXU_RAW_DIR','SHIXU_WORK_DIR'):
        monkeypatch.delenv(key,raising=False)
    migrations = database.MIGRATIONS_DIR
    old_migrations = tmp_path/'migrations'
    old_migrations.mkdir()
    for path in migrations.glob('[0-9]*.sql'):
        if path.name < '052':
            shutil.copyfile(path,old_migrations/path.name)
    monkeypatch.setattr(database,'MIGRATIONS_DIR',old_migrations)
    database.ensure_ready()
    with database.connect() as connection:
        assert connection.execute('PRAGMA user_version').fetchone()[0] == 51
        assert connection.execute('SELECT count(*) FROM _schema_migration').fetchone()[0] == len(list(old_migrations.glob('[0-9]*.sql')))
        connection.execute("INSERT INTO strategy(strategy_id,name,created_at_ms) VALUES('old','旧合成策略',1)")
        connection.execute("INSERT INTO tracking_policy_version(strategy_id,policy_version,duration_sessions,recorded_at_ms) VALUES('old',1,7,1)")
    migration = migrations/'052_tracking_level_prune.sql'
    draft = old_migrations/migration.name
    draft.write_text(migration.read_text()+'\nSELECT invalid_column;')
    with pytest.raises(sqlite3.OperationalError,match='invalid_column'):
        database.ensure_ready()
    with closing(database._raw_connection(database.sqlite_path())) as connection:
        assert connection.execute('PRAGMA user_version').fetchone()[0] == 51
        assert 'level_prune_silent' not in {row['name'] for row in connection.execute('PRAGMA table_xinfo(tracking_round)')}
    shutil.copyfile(migration,draft)
    database.ensure_ready()
    with database.connect() as connection:
        assert connection.execute('PRAGMA user_version').fetchone()[0] == 52
        assert connection.execute('SELECT sha256 FROM _schema_migration WHERE name=?',(migration.name,)).fetchone()[0] == database.hash_file(migration)
        assert 'level_prune_silent' in {row['name'] for row in connection.execute('PRAGMA table_xinfo(tracking_round)')}
        assert tuple(connection.execute("SELECT duration_sessions,level_prune_json FROM tracking_policy_version WHERE strategy_id='old'").fetchone()) == (7,'{}')
        assert not connection.execute('PRAGMA foreign_key_check').fetchall()
