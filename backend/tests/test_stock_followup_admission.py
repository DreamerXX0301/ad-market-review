"""Guard the actual insertion transaction, including a resumed post-close pass."""
from fastapi.testclient import TestClient
import pytest

from app import core
from app.main import app
from app.services import strategies, tracking, sync_progress, task_service as tasks
from app.services import workspace_automation as automation, sync_workspace_followup as phase
from test_workspace import ws, make_strategy, advance
from test_tracking_reused_result import revert, candidate_bytes, counts, run, join
from test_selection_generation_guard import publish_revision
from test_sync_workspace_followup import chain, finish_data, logs


def enabled(client):
    strategy = make_strategy(client)
    automation.configure(strategy['strategy_id'], {'refresh_after_sync': True, 'auto_track': True})
    return strategy


def after(monkeypatch, owner, name, callback):
    method = getattr(owner, name)
    def wrapped(*args, **kwargs):
        result = method(*args, **kwargs)
        callback(result)
        return result
    monkeypatch.setattr(owner, name, wrapped)


@pytest.mark.parametrize('locked', [True, False])
def test_saved_equivalent_version_never_creates_a_manual_receipt_automatically(ws, monkeypatch, locked):
    client = TestClient(app)
    strategy = enabled(client)
    saved = run(client, strategy, 'first').json()
    original = candidate_bytes(saved['run_id'])
    revert(client, strategy)
    if locked:
        data = chain.__wrapped__(ws, monkeypatch)
        finish_data(data)
        assert phase.run(data.root['job_id'])['state'] == 'completed'
        result = logs(data, 'workspace_followup')[0]['results'][0]
    else:
        result = automation.run_after_sync('fixture-job')[0]
    assert result['tracking_skipped_reason'] and result['added_count'] == 0
    assert counts()['selection_run'] == 1 and counts()['tracking_round'] == 0
    assert candidate_bytes(saved['run_id']) == original
    if not locked:
        manual = join(client, saved).json()
        assert manual['result_reused'] and manual['added_count'] == 1
        assert counts()['selection_run'] == 2 and counts()['tracking_round'] == 1


@pytest.mark.parametrize('stage', ['after_select', 'last_read', 'after_commit', 'locked'])
def test_revocation_uses_committed_settings_at_the_boundary(ws, monkeypatch, stage):
    client = TestClient(app)
    sid = enabled(client)['strategy_id']
    if stage == 'locked':
        data = chain.__wrapped__(ws, monkeypatch)
        finish_data(data)
    seen = []
    def revoke(_):
        if not seen:
            response = client.put('/api/v1/strategies/' + sid + '/automation',
                                  json={'refresh_after_sync': True, 'auto_track': False})
            seen.append(response.status_code)
    if stage == 'after_select':
        after(monkeypatch, strategies, 'run_strategy', revoke)
    else:
        after(monkeypatch, tracking, 'add_tracking' if stage == 'after_commit' else 'load_entry_lows', revoke)
    if stage == 'locked':
        assert phase.run(data.root['job_id'])['state'] == 'completed'
    else:
        result = automation.run_after_sync('fixture-job')[0]
        if stage != 'after_commit':
            assert result['tracking_skipped_reason'] and result['added_count'] == 0
    assert seen == ([409] if stage == 'locked' else [200])
    assert counts()['tracking_round'] == int(stage in ('after_commit', 'locked'))


@pytest.mark.parametrize('action', ['pause', 'cancel'])
def test_stop_after_outside_read_prevents_the_first_entry(chain, ws, monkeypatch, action):
    finish_data(chain)
    enabled(ws[1])
    root = chain.root['job_id']
    after(monkeypatch, tracking, 'load_entry_lows',
          lambda _: sync_progress.control(task_id=root, action=action))
    with pytest.raises(tasks.TaskPaused if action == 'pause' else tasks.TaskCancelled):
        phase.run(root)
    assert counts()['tracking_round'] == counts()['tracking_event'] == 0
    assert logs(chain, phase.RELEASED) and not logs(chain, phase.COMPLETE)
    assert not phase.recover()


@pytest.mark.parametrize('mode', ['skip', 'ignore', 'release'])
def test_crash_after_entry_commit_cannot_resurrect_a_removed_round(chain, ws, monkeypatch, mode):
    finish_data(chain)
    sid = enabled(ws[1])['strategy_id']
    def crash(_):
        raise SystemExit('after commit')
    with monkeypatch.context() as patch:
        after(patch, tracking, 'add_tracking', crash)
        with pytest.raises(SystemExit):
            phase.run(chain.root['job_id'])
    with core.connect() as c:
        tid, rid = c.execute('SELECT round_id,origin_run_id FROM tracking_round').fetchone()
    raw = candidate_bytes(rid)
    tracking.remove_tracking(tid, {'ignore_reentry': mode != 'skip'})
    if mode == 'release':
        tracking.release_ignore(sid, '600001.SH')
    before = counts()
    phase.recover()
    assert len(logs(chain, phase.COMPLETE)) == 1 and not phase.recover()
    assert counts()['tracking_round'] == 1
    assert counts()['tracking_event'] == before['tracking_event'] and candidate_bytes(rid) == raw
    with core.connect() as c:
        assert c.execute('SELECT status FROM tracking_round').fetchone()[0] == 'manual_removed'


@pytest.mark.parametrize('mutation', ['day', 'source', 'topic'])
def test_source_input_change_after_last_price_read_prevents_insertion(ws, monkeypatch, mutation):
    market, client = ws
    enabled(client)
    def change(_):
        if mutation == 'day':
            advance(market, 71)
        elif mutation == 'source':
            publish_revision(market, 'analysis_bars', 'new-post-sync')
        else:
            assert client.post('/api/v1/topics', json={
                'name': '合成跟踪核验', 'instrument_ids': ['600001.SH']}).status_code == 200
    after(monkeypatch, tracking, 'load_entry_lows', change)
    result = automation.run_after_sync('fixture-job')[0]
    assert result['error'] and counts()['tracking_round'] == 0 and counts()['selection_run'] == 1


def test_second_chunk_sees_revocation_even_after_first_commit(ws, monkeypatch):
    market, client = ws
    source = market.data['600001.SH']
    market.data = {f'{600000+i:06}.SH': source for i in range(501)}
    from app.analytics.indicators import enrich_bars
    latest = enrich_bars(market.bars('600000.SH', market.entry), market.days)[-1]
    monkeypatch.setattr(market, 'panel', lambda day: [
        {**latest, 'instrument_id': key} for key in market.data
    ])
    sid = make_strategy(client, {'field': 'close', 'op': '>', 'value': 0})['strategy_id']
    automation.configure(sid, {'refresh_after_sync': True, 'auto_track': True})
    def revoke_after_chunk(result):
        assert result['added_count'] == 500
        automation.configure(sid, {'auto_track': False})
    after(monkeypatch, tracking, 'add_tracking', revoke_after_chunk)
    reviews = []
    monkeypatch.setattr(tracking, 'review_tracking_after_sync', lambda job: reviews.append(job) or {})
    result = automation.run_after_sync('fixture-job')[0]
    assert reviews == ['fixture-job']
    assert result['matched'] == 501 and result['added_count'] == 500 and result['tracking_skipped_reason']
    assert counts()['tracking_round'] == counts()['tracking_event'] == 500
