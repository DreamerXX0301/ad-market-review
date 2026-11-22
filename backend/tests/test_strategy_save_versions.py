"""Saving unchanged execution settings keeps the current immutable rule version."""
from copy import deepcopy

import pytest

from app import core
from app.services import strategies
from test_workspace import make_strategy, ws


def version_rows(strategy_id):
    with core.connect() as connection:
        return [dict(row) for row in connection.execute(
            'SELECT * FROM strategy_version WHERE strategy_id=? ORDER BY version',
            (strategy_id,))]


def full_save(strategy, **updates):
    payload = {key: deepcopy(strategy[key]) for key in (
        'name', 'period', 'price_basis', 'definition', 'hot_universe', 'trade_rules', 'policy')}
    return {**payload, **updates}


def test_unchanged_full_editor_saves_keep_rule_version_and_saved_result(ws):
    _, client = ws
    strategy = make_strategy(client)
    path = '/api/v1/strategies/' + strategy['strategy_id']
    saved_response = client.post(path + '/runs', json={})
    assert saved_response.status_code == 200, saved_response.text
    saved = saved_response.json()
    before = version_rows(strategy['strategy_id'])
    payloads = [
        full_save(strategy),
        full_save(strategy, name='仅调整名称'),
        full_save(strategy, policy={**strategy['policy'], 'duration_sessions': 60}),
        full_save(strategy, definition={'value': 3.0, 'op': '>=', 'field': 'volume_ratio'}),
    ]
    for payload in payloads:
        response = client.patch(path, json=payload)
        assert response.status_code == 200, response.text
        changed = response.json()
        assert changed['version'] == changed['current_version'] == strategy['version']
        assert changed['name'] == payload['name']
        assert changed['policy']['duration_sessions'] == payload['policy']['duration_sessions']
        assert changed['run_availability']['completed_run_id'] == saved['run_id']
        assert version_rows(strategy['strategy_id']) == before
    original = client.get('/api/v1/strategy-runs/' + saved['run_id']).json()
    assert original['strategy_version'] == strategy['version']
    assert original['items'] == saved['items']


@pytest.mark.parametrize('field,value', [
    ('definition', {'field': 'volume_ratio', 'op': '>=', 'value': 2}),
    ('period', 'W'),
    ('price_basis', 'forward'),
    ('hot_universe', {'window_sessions': 7, 'top_n': 10, 'kind': 'all'}),
    ('trade_rules', {'entry': {'field': 'close', 'op': '>', 'value': 0}, 'exit': None}),
])
def test_actual_execution_setting_change_creates_one_immutable_version(ws, field, value):
    _, client = ws
    strategy = make_strategy(client)
    path = '/api/v1/strategies/' + strategy['strategy_id']
    before = version_rows(strategy['strategy_id'])
    response = client.patch(path, json=full_save(strategy, **{field: value}))
    assert response.status_code == 200, response.text
    changed = response.json()
    assert changed['version'] == changed['current_version'] == strategy['version'] + 1
    after = version_rows(strategy['strategy_id'])
    assert len(after) == len(before) + 1 and after[:-1] == before
    duplicate = client.patch(path, json=full_save(changed))
    assert duplicate.status_code == 200, duplicate.text
    assert duplicate.json()['version'] == changed['version']
    assert version_rows(strategy['strategy_id']) == after


def test_save_after_evaluator_change_creates_one_immutable_version(ws, monkeypatch):
    _, client = ws
    strategy = make_strategy(client)
    path = '/api/v1/strategies/' + strategy['strategy_id']
    before = version_rows(strategy['strategy_id'])
    monkeypatch.setattr(strategies, 'ENGINE_VERSION', 'fixture-save-next-engine')
    response = client.patch(path, json={'name': '新引擎下调整名称'})
    assert response.status_code == 200, response.text
    changed = response.json()
    assert changed['version'] == changed['current_version'] == strategy['version'] + 1
    after = version_rows(strategy['strategy_id'])
    assert len(after) == len(before) + 1 and after[:-1] == before
    assert after[-1]['evaluator_version'] == 'fixture-save-next-engine'
    for key in ('definition_json', 'period', 'signal_period', 'price_basis',
                'hot_universe_json', 'trade_rules_json'):
        assert after[-1][key] == before[-1][key]
    duplicate = client.patch(path, json=full_save(changed))
    assert duplicate.status_code == 200, duplicate.text
    assert duplicate.json()['version'] == changed['version']
    assert version_rows(strategy['strategy_id']) == after
