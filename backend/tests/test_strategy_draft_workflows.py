"""Exercise the actual workspace APIs and engines on the same isolated, published test inputs."""
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import core
from app.routers.ai import router as ai_router
from app.routers.workspace import router as workspace_router
from app.services import sector_charts, sector_tracking, strategy_draft
from test_entry_high import snapshots
from test_platform import isolated
from test_sector_charts import DAY
from test_sector_strategies import cached, workspace
from test_strategy_draft import SECTOR
from test_workspace import advance, ws


def post(client, path, **payload):
    response = client.post('/api/v1/' + path, json=payload)
    assert response.status_code == 200, response.text
    return response.json()


def compare_runs(client, path, generated, manual, key):
    def run(strategy):
        return post(client, f"{path}/{strategy['strategy_id']}/runs")

    def evidence(result):
        return {item[key]: (item['decision'], item['checks']) for item in result['items']}

    actual = run(generated)
    assert evidence(actual) == evidence(run(manual))
    with core.connect() as connection:
        assert not connection.execute('SELECT 1 FROM tracking_round').fetchone()
        assert not connection.execute('SELECT 1 FROM sector_tracking_round').fetchone()
    return actual


def confirm_day_zero(client, path, round_id, checks_key, selected, prefix):
    summary = post(client, path + '/review')
    assert summary['alerts'] == summary['ended'] == 0
    row = client.get(f'/api/v1/{path}/{round_id}').json()
    assert row['status'] == 'tracking' and row['trading_age'] == 0
    assert row['entry_basis'][checks_key] == selected['checks']
    review, = (event for event in row['events'] if event['event_type'] == 'review')
    assert review['business_date'] == row['entry_business_date']
    assert review['evidence']['alerts']['reason'] == prefix + 'D0提醒未启用'
    assert review['evidence']['exits']['reason'] == prefix + 'D0结束未启用'
    return row


def test_stock_preview_save_run_and_review_frozen_entry_policy(snapshots):
    market, client, publish = snapshots
    client.app.include_router(ai_router)
    base = strategy_draft.prepare(strategy_draft.DraftInput(target='stock', text='初始条件'))['editor']
    base['price_basis'] = 'none'
    result = post(client, 'ai/strategy-drafts/preview', target='stock', base=base,
                  text='成交量至少是前一周期的3倍，跟踪30个交易日，收盘高于入池日最高价提醒，收盘低于入池日最低价提前结束。')
    assert result['status'] == 'ready', result
    draft = result['candidate'].copy()
    assert draft.pop('universe') == base['universe']
    assert draft['price_basis'] == 'none'
    with core.connect() as connection:
        assert not connection.execute('SELECT 1 FROM strategy').fetchone()
    saved = post(client, 'strategies', name='本地草稿', **draft)
    manual = post(client, 'strategies', name='手动填写', period='D', price_basis='none',
                  definition={'all': [dict(field='volume_ratio', op='>=', value=3, period='D')]})
    with core.connect() as connection:
        assert not connection.execute('SELECT 1 FROM selection_run').fetchone()
    run = compare_runs(client, 'strategies', saved, manual, 'instrument_id')
    assert {x['decision'] for x in run['items']} == {'matched', 'unmatched'}
    selected, = (x for x in run['items'] if x['decision'] == 'matched')
    assert selected['instrument_id'] == '600001.SH'
    path = 'tracking-rounds'
    added = post(client, path, run_id=run['run_id'], instrument_ids=[selected['instrument_id']])
    rid = added['items'][0]['round_id']
    row = confirm_day_zero(client, path, rid, 'entry_checks', selected, '')
    assert (row['entry_high'], row['entry_low']) == (123, 120)
    assert row['entry_basis']['signal_price_basis'] == 'none'

    # Saving new strategy defaults cannot silently change an existing round.
    change = post(client, 'ai/strategy-drafts/preview', target='stock', base=result['candidate'],
                  text='跟踪改为45个交易日，其他不变')
    assert change['status'] == 'ready', change
    edited = client.patch('/api/v1/strategies/' + saved['strategy_id'], json={
        'expected_edit_token': saved['edit_token'], 'policy': change['candidate']['policy']})
    assert edited.status_code == 200, edited.text
    assert edited.json()['policy']['duration_sessions'] == 45
    assert client.get(f'/api/v1/{path}/{rid}').json()['policy']['duration_sessions'] == 30
    publish('market-alert', 74)
    advance(market, 74)
    alert = post(client, path + '/review')
    assert alert['alerts'] == 1 and alert['ended'] == 0
    market.data['600001.SH'][75].update(open=119, close=118, high=119, low=117)
    publish('market-end', 75)
    advance(market, 75)
    assert post(client, path + '/review')['ended'] == 1
    ended = client.get(f'/api/v1/{path}/{rid}').json()
    assert ended['status'] == 'condition_ended'
    assert ended['end_business_date'] == market.days[75]


def test_sector_question_save_same_results_and_evidence_without_members(workspace, monkeypatch):
    def breakout(payload):
        rows = payload['data']['item']
        if rows and rows[-1]['date_ms'] == sector_charts._midnight(DAY):
            volume = rows[-2]['volume'] * 2
            rows[-1].update(open_price=124, close_price=125, high_price=126, low_price=123,
                            volume=volume, turnover=volume * 125)
        return payload

    monkeypatch.setattr(sector_tracking, 'get_market', lambda: workspace.market)
    workspace.market.ref['topics'] = []
    workspace.market.ref['industry_catalog'].extend([
        {'thscode': '881102.TI', 'name': '测试未命中'}, {'thscode': '881103.TI', 'name': '测试缺少行情'}])
    cached(workspace, '881101.TI', transform=breakout)
    cached(workspace, '881102.TI')
    app = FastAPI()
    app.include_router(workspace_router)
    app.include_router(ai_router)
    with TestClient(app) as client:
        first = post(client, 'ai/strategy-drafts/preview', text=SECTOR, target='sector')
        assert first['status'] == 'needs_clarification'
        clarified = SECTOR.replace(first['replace'], first['options'][1])
        result = post(client, 'ai/strategy-drafts/preview', text=clarified, target='sector')
        assert result['status'] == 'ready'
        with core.connect() as connection:
            assert not connection.execute('SELECT 1 FROM sector_strategy').fetchone()
        path = 'sector-strategies'
        generated = post(client, path, name='放量突破', **result['candidate'])
        manual = post(client, path, name='手填放量突破', period='D', sector_kind='industry',
                      definition={'all': [
                          dict(field='close_breakout_high', op='new_high', value=60, period='D'),
                          dict(field='volume_ratio', op='>=', value=1.2, period='D')]})
        run = compare_runs(client, path, generated, manual, 'topic_code')
        assert {x['topic_code']: x['decision'] for x in run['items']} == {
            '881101.TI': 'matched', '881102.TI': 'unmatched', '881103.TI': 'unknown'}
        selected, = (x for x in run['items'] if x['decision'] == 'matched')
        path = 'sector-tracking-rounds'
        added = post(client, path, run_id=run['run_id'], target_ids=['881101.TI'])
        row = confirm_day_zero(client, path, added['items'][0]['round_id'], 'source_checks', selected, '事件日')
        assert (row['entry_price'], row['entry_high'], row['entry_low']) == (125, 126, 123)
        assert row['entry_basis']['cache_refs']['sha256']
        with core.connect() as connection:
            assert not connection.execute('SELECT 1 FROM tracking_round').fetchone()
            assert not connection.execute('SELECT 1 FROM selection_candidate').fetchone()
