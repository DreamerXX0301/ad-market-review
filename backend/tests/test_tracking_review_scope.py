"""Stock review receipts belong to one effective strategy filter."""
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app import core
from app.main import app
from app.services import (strategies, sync_workspace_followup as phase, tracking,
                          workspace_automation as automation, workspace_common as common)
from test_sync_workspace_followup import chain, finish_data
from test_workspace import ws, add_one, advance

REVIEW = '/api/v1/tracking-rounds/review'


def saved_job(key, parameters, kind='tracking_review', status='succeeded'):
    with core.connect() as c:
        common.insert(c, 'job', dict(job_id=key, request_key=key, logical_key=key, kind=kind,
            parameters_json=common.js(parameters), parameters_hash='a'*64, status=status, created_at_ms=core.now_ms()))
        if status == 'succeeded':
            common.log(c, key, 'info', 'completed', '合成旧回执', {'reviewed': 17})


def assert_conflict(response):
    assert response.status_code == 409
    assert response.json() == {'detail': '该请求标识已用于其他任务或不同的核对范围。请重新点击「核对至当前行情日」或使用新的请求标识。'}


def assert_invalid_target(response):
    assert response.status_code == 422
    assert response.json() == {'detail': '个股跟踪核对的 target_type 只能省略、传 null 或填写 stock。板块请使用板块跟踪核对入口。'}


def test_invalid_target_does_not_claim_a_key_or_start_a_review(ws):
    _, client = ws
    add_one(client, strategies.create_strategy({'name': '合成策略',
        'definition': {'field': 'close', 'op': '>', 'value': 0}}, strategy_id='a'))
    http = TestClient(app)
    with core.connect() as observer, patch.object(tracking, 'connect', wraps=tracking.connect) as opened:
        version = observer.execute('PRAGMA data_version').fetchone()[0]
        assert_invalid_target(http.post(REVIEW, json={'request_key': 'fresh', 'target_type': 'sector'}))
        for target in ('sector', 'unknown', 'STOCK', 'stock ', '', False, 0, [], ['stock'], {}):
            assert_invalid_target(http.post(REVIEW, json={'target_type': target}))
        opened.assert_not_called()
        assert observer.execute('PRAGMA data_version').fetchone()[0] == version
    body = {'request_key': 'fresh', 'target_type': 'stock', 'extra': True}
    first = http.post(REVIEW, json=body).json()
    assert first['reviewed'] == 1
    activity = http.get('/api/v1/tasks/activity').json()['items']
    assert [item['target_type'] for item in activity if item['request_key'] == 'fresh'] == ['stock']
    assert http.post(REVIEW, json={'request_key': 'fresh'}).json() == first
    assert http.post(REVIEW, json=dict(body, target_type=None)).json() == first
    assert http.post(REVIEW, json={'target_type': None}).json()['skipped'] == 1
    with core.connect() as c:
        saved = c.execute("SELECT parameters_json FROM job WHERE request_key='fresh'").fetchone()
        assert common.obj(saved[0]) == body


def test_invalid_target_precedes_replay_and_key_conflict(ws):
    http = TestClient(app)
    saved_job('one', {'strategy_id': 'a'})
    saved_job('sector', {'target_type': 'sector'})
    saved_job('parent:tracking-review', {})
    with patch.object(tracking, 'connect', wraps=tracking.connect) as opened:
        for body in ({'request_key': 'one', 'strategy_id': 'a'}, {'request_key': 'one', 'strategy_id': 'b'},
                     {'request_key': 'sector'}, {'request_key': 'parent:tracking-review', 'after_sync': True}):
            assert_invalid_target(http.post(REVIEW, json=dict(body, target_type='sector')))
        opened.assert_not_called()
    assert_conflict(http.post(REVIEW, json={'request_key': 'sector', 'target_type': 'stock'}))
    assert_conflict(http.post(REVIEW, json={'request_key': 'one', 'strategy_id': 'b', 'target_type': None}))
    assert tracking.review_tracking_after_sync('parent') == {'reviewed': 17}


def test_http_replay_keeps_the_original_day_and_strategy(ws):
    market, client = ws
    for sid in ('a', 'b'):
        add_one(client, strategies.create_strategy({'name': '合成策略'+sid,
            'definition': {'field': 'close', 'op': '>', 'value': 0}}, strategy_id=sid))
    http = TestClient(app)
    with patch.object(tracking, '_review_tracking_impl', wraps=tracking._review_tracking_impl) as run:
        first = http.post(REVIEW, json={'request_key': 'one', 'strategy_id': 'a'}).json()
        assert first['reviewed'] == 1
        advance(market, 71)
        assert http.post(REVIEW, json={'request_key': 'one', 'strategy_id': 'a', 'after_sync': True}).json() == first
        assert_conflict(http.post(REVIEW, json={'request_key': 'one', 'strategy_id': 'b'}))
        assert_conflict(http.post(REVIEW, json={'request_key': 'one'}))
        all_rounds = http.post(REVIEW, json={'request_key': 'all'}).json()
        assert (all_rounds['reviewed'], all_rounds['skipped']) == (3, 1)
        assert_conflict(http.post(REVIEW, json={'request_key': 'all', 'strategy_id': 'a'}))
        for empty in (None, ''):
            assert http.post(REVIEW, json={'request_key': 'all', 'strategy_id': empty}).json() == all_rounds
        assert run.call_count == 2
    with core.connect() as c:
        assert c.execute("SELECT count(*) FROM job WHERE kind='tracking_review'").fetchone()[0] == 2


def test_only_compatible_stock_history_can_be_replayed(ws):
    http = TestClient(app)
    saved_job('legacy:tracking-review', {'strategy_id': None, 'extra': True})
    assert tracking.review_tracking_after_sync('legacy') == {'reviewed': 17}
    saved_job('named', {'target_type': 'stock', 'strategy_id': 'a'})
    assert http.post(REVIEW, json={'request_key': 'named', 'strategy_id': 'a'}).json() == {'reviewed': 17}
    saved_job('numeric', {'strategy_id': 1})
    assert_conflict(http.post(REVIEW, json={'request_key': 'numeric', 'strategy_id': 1.0}))
    saved_job('other', {}, kind='selection')
    saved_job('sector', {'target_type': 'sector'})
    saved_job('invalid', [])
    for key in ('other', 'sector', 'invalid'):
        assert_conflict(http.post(REVIEW, json={'request_key': key}))
    for status in ('failed', 'cancelled', 'running'):
        saved_job(status, {}, status=status)
        response = http.post(REVIEW, json={'request_key': status})
        assert response.status_code == 409 and '已经提交' in response.json()['detail']


@pytest.mark.parametrize('narrow_history', [False, True])
def test_increment_requires_all_strategies_and_keeps_the_workbench_gate(chain, narrow_history):
    finish_data(chain)
    root = chain.root['job_id']
    key = root + ':tracking-review'
    strategies.create_strategy({'name': '合成策略', 'definition': {'field': 'close', 'op': '>', 'value': 0}},
                               strategy_id='a')
    automation.configure('a', {'refresh_after_sync': True, 'auto_track': True})
    if narrow_history:
        saved_job(key, {'strategy_id': 'a'})
    http = TestClient(app)
    body = {'request_key': key}
    for request in (body, dict(body, target_type='sector')):
        locked = http.post(REVIEW, json=request)
        assert locked.status_code == 409 and locked.json()['detail']['code'] == 'increment_workbench_locked'
    outcome = phase.run(root)
    session = http.get('/api/v1/sync/session', params={'task_id': root}).json()
    assert session['locked'] and session['can_acknowledge']
    locked = http.post(REVIEW, json=body)
    assert locked.status_code == 409 and locked.json()['detail']['code'] == 'increment_workbench_locked'
    assert http.post('/api/v1/sync/session/acknowledge', json={'task_id': root,
        'request_key': chain.root['request_key'], 'session_epoch': session['session_epoch']}).json()['acknowledged']
    assert_invalid_target(http.post(REVIEW, json=dict(body, target_type='sector')))
    if narrow_history:
        assert outcome['state'] == 'blocked' and session['workspace']['state'] == 'failed'
        assert session['workspace']['tracking'] is None
        assert '新的请求标识' in outcome['results'][-1]['tracking_review_error']
        assert_conflict(http.post(REVIEW, json=body))
    else:
        assert outcome['state'] == session['workspace']['state'] == 'completed'
        assert session['workspace']['tracking']['reviewed'] == 2
        assert http.post(REVIEW, json=body).json() == session['workspace']['tracking']
        assert_conflict(http.post(REVIEW, json=dict(body, strategy_id='a')))
    assert phase.recover() == []
    with core.connect() as c:
        assert c.execute("SELECT count(*) FROM job WHERE kind='tracking_review'").fetchone()[0] == 1
