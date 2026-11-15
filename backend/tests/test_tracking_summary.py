"""List projection retains browsing semantics while details retain all evidence."""
import copy
import pytest

from test_workspace import ws, make_strategy, add_one, advance
from test_tracking_event_quotes import seed_alert
from app import core
from app.services import tracking, entry_high


def test_summary_preserves_all_rows_prices_checks_policy_and_current_scope(ws):
    market, client = ws
    first_strategy = make_strategy(client)
    _, first = add_one(client, first_strategy)
    _, second = add_one(client, make_strategy(client))
    advance(market, 71)
    seed_alert(first, market.days[71], 1)
    seed_alert(second, market.days[71], 2)
    client.post('/api/v1/tracking-rounds/'+second['round_id']+'/remove', json={})
    full = client.get('/api/v1/tracking-rounds?status=all').json()
    summary = client.get('/api/v1/tracking-rounds?status=all&view=summary').json()
    expected = copy.deepcopy(full)
    expected['view'] = 'summary'
    expected['counts']['alerts'] = 2
    for row in expected['items']:
        for key in ('topics', 'topics_snapshot', 'entry_high_basis', 'entry_low_basis'):
            row.pop(key, None)
        for key in ('source_lineage', 'entry_topics', 'entry_high', 'entry_low'):
            row['entry_basis'].pop(key, None)
        for event in [row['latest_event'], *row['alerts']]:
            if event is not None:event.pop('evidence', None)
    assert summary == expected
    assert summary['total'] == 2
    assert all('entry_checks' in row['entry_basis'] for row in summary['items'])
    filtered = client.get('/api/v1/tracking-rounds', params={
        'view': 'summary', 'triggered_only': True, 'strategy_id': first_strategy['strategy_id'],
    }).json()
    assert filtered['counts'] == {'active': 1, 'history': 0, 'alerts': 1}
    assert [row['round_id'] for row in filtered['items']] == [first['round_id']]
    assert 'evidence' in client.get('/api/v1/tracking-rounds/'+first['round_id']).json()['events'][0]
    assert 'evidence' in client.get('/api/v1/tracking-events?event_type=alert').json()['items'][0]
    assert client.get('/api/v1/tracking-rounds?view=invalid').status_code == 422


def test_summary_rereads_policy_events_and_topic_edits(ws):
    market, client = ws
    _, round_ = add_one(client, make_strategy(client))
    advance(market, 71)
    path = '/api/v1/tracking-rounds?view=summary'
    before = client.get(path).json()
    changed = client.patch('/api/v1/tracking-rounds/'+round_['round_id']+'/policy', json={
        'policy': {'duration_sessions': 5},
    })
    assert changed.status_code == 200
    topic = client.post('/api/v1/topics', json={
        'name': '新的当前归属', 'instrument_ids': [round_['instrument_id']],
    }).json()
    seed_alert(round_, market.days[71], 3)
    after = client.get(path).json()
    row = after['items'][0]
    assert row['policy'] == changed.json()['policy']
    assert row['remaining_sessions'] == 4
    assert row['policy_review_pending'] is True
    assert after['counts']['alerts'] == 1 and row['alerts']
    assert topic['topic_id'] in {value['topic_id'] for value in row['current_topics']}
    assert after['hot_filter_scope'] != before['hot_filter_scope']
    assert row['entry_basis']['entry_checks'] == before['items'][0]['entry_basis']['entry_checks']


def test_request_decodes_each_entry_basis_once_for_high_low_and_row(ws, monkeypatch):
    market, client = ws
    _, round_ = add_one(client, make_strategy(client))
    with core.connect() as connection:
        encoded = connection.execute('SELECT entry_basis_json FROM tracking_round WHERE round_id=?', (round_['round_id'],)).fetchone()[0]
    calls = []
    original = tracking.obj
    def counted(value, default=None):
        if value == encoded:calls.append(value)
        return original(value, default)
    monkeypatch.setattr(tracking, 'obj', counted)
    monkeypatch.setattr(entry_high, '_basis', lambda *_: pytest.fail('list must share the fresh parsed basis'))
    response = client.get('/api/v1/tracking-rounds?view=summary')
    assert response.status_code == 200 and len(calls) == 1


def test_json_ready_get_routes_do_not_deep_encode_again(ws, monkeypatch):
    _, client = ws
    run, round_ = add_one(client, make_strategy(client))
    import fastapi.routing
    monkeypatch.setattr(fastapi.routing, 'jsonable_encoder', lambda *_a, **_kw: pytest.fail('JSON-ready response must be encoded once'))
    for path in ('/tracking-rounds', '/tracking-rounds?view=summary', '/tracking-rounds/'+round_['round_id'],
                 '/strategy-runs', '/strategy-runs/'+run['run_id']+'?decision=matched'):
        response = client.get('/api/v1'+path)
        assert response.status_code == 200 and response.headers['content-type'] == 'application/json'


def test_browse_projects_shared_topic_references_and_preserves_full_round_scope(ws):
    market,client=ws
    strategy=make_strategy(client)
    _,first=add_one(client,strategy)
    _,second=add_one(client,make_strategy(client))
    assert first['instrument_id']==second['instrument_id']
    advance(market,71)
    seed_alert(first,market.days[71],1)
    seed_alert(second,market.days[71],2)
    client.post('/api/v1/tracking-rounds/'+second['round_id']+'/remove',json={})
    topic=client.post('/api/v1/topics',json={'name':'真实映射测试','instrument_ids':[first['instrument_id']]}).json()
    path='/api/v1/tracking-rounds'
    fallback=client.get(path+'?status=all&view=summary').json()
    optimized=client.get(path+'?status=all&view=browse').json()
    assert optimized['projection_version']=='tracking-browse-v1'
    assert optimized['total']==fallback['total']==2
    assert optimized['counts']==fallback['counts']=={'active':1,'history':1,'alerts':2}
    assert optimized['hot_filter_scope']==fallback['hot_filter_scope']
    assert optimized['current_topics_observed_date']==fallback['business_date']==market.days[71]
    assert len(optimized['current_topic_ids_by_instrument'])==1
    assert optimized['current_topic_catalog'][topic['topic_id']]=='真实映射测试'
    for original,projected in zip(fallback['items'],optimized['items']):
        assert [projected[k] for k in ('round_id','policy','entry_price','today_change_pct','tracking_change_pct',
                                       'latest_event','alerts','entry_high','entry_low','valuation_date',
                                       'policy_review_pending')]==[original[k] for k in ('round_id','policy','entry_price','today_change_pct',
                                       'tracking_change_pct','latest_event','alerts','entry_high','entry_low','valuation_date','policy_review_pending')]
        assert set(projected['entry_basis'])=={'price_basis','signal_price_basis'}
        assert 'current_topics' not in projected
        topic_ids=optimized['current_topic_ids_by_instrument'][projected['instrument_id']]
        assert original['current_topics']==[{'topic_id':key,'name':optimized['current_topic_catalog'][key]} for key in topic_ids]
    history=client.get(path+'?status=history&view=browse').json()
    assert [row['round_id'] for row in history['items']]==[second['round_id']]
    assert history['counts']==optimized['counts']
    assert client.get(path+'?status=history&view=summary').status_code==422
    active=client.get(path+'?triggered_only=true&view=browse').json()
    assert [row['round_id'] for row in active['items']]==[first['round_id']]


def test_browse_alerts_and_entry_evidence_are_bound_independently(ws):
    market,client=ws
    _,round_=add_one(client,make_strategy(client))
    advance(market,72)
    seed_alert(round_,market.days[71],1)
    topic=client.post('/api/v1/topics',json={'name':'当前关联','instrument_ids':[round_['instrument_id']]}).json()
    alerts=client.get('/api/v1/tracking-events?event_type=alert&view=browse').json()
    original=client.get('/api/v1/tracking-events?event_type=alert').json()
    assert alerts['total']==original['total']==1 and alerts['counts']['alerts']==1
    optimized=alerts['items'][0]; prior=original['items'][0]
    assert optimized['valuation_date']==prior['valuation_date']==market.days[71]
    assert alerts['current_topics_observed_date']==market.days[72]
    assert optimized['today_change_pct']==prior['today_change_pct']
    assert optimized['evidence']==prior['evidence']
    assert alerts['current_topic_catalog'][topic['topic_id']]=='当前关联'
    assert 'entry_checks' not in optimized['entry_basis']
    assert 'entry_checks' in prior['entry_basis']
    path='/api/v1/tracking-rounds/'+round_['round_id']+'/entry-evidence'
    proof=client.get(path,params={'as_of':market.days[70]}).json()
    assert proof['state']=='ready' and proof['source']=='frozen_tracking_entry'
    assert proof['entry_checks']==prior['entry_basis']['entry_checks']
    assert proof['instrument_id']==prior['instrument_id'] and proof['round_id']==prior['round_id']
    assert proof['as_of']==proof['entry_business_date']==market.days[70]
    for day in (market.days[69],market.days[73]):
        value=client.get(path,params={'as_of':day}).json()
        assert value['state']=='unknown' and value['as_of']==day and value['entry_checks'] is None
        assert value['reason']
    assert client.get(path,params={'as_of':'2026-02-30'}).status_code==422
    assert client.get('/api/v1/tracking-rounds/not-a-round/entry-evidence').status_code==404
