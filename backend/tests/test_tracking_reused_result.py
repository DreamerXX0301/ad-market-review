"""Explicit joins reuse verified computation, preserving immutable old results.

All prices, supplements and SQLite state are pytest-local synthetic fixtures.
"""
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import HTTPException

from app import core
from app.services import stock_daily_once, strategies, strategy_batches as batches, tracking
from test_workspace import ws, make_strategy, advance
from test_stock_strategy_daily_once import run, saved_evidence
from test_selection_generation_guard import publish_revision
from test_stock_daily_supplement_inputs import pools, limit_strategy
from test_strategy_batches import start, step


SYMBOL = '600001.SH'


def revert(client, strategy):
    path = '/api/v1/strategies/' + strategy['strategy_id']
    changed = client.patch(path, json={'definition': {'field': 'close', 'op': '>', 'value': 99999}})
    assert changed.status_code == 200, changed.text
    restored = client.patch(path, json={'definition': strategy['definition']})
    assert restored.status_code == 200, restored.text
    assert restored.json()['version'] > strategy['version']
    return restored.json()


def join(client, saved, ids=None):
    return client.post('/api/v1/tracking-rounds', json={
        'run_id': saved['run_id'], 'instrument_ids': ids or [SYMBOL]})


def counts():
    with core.connect() as connection:
        return {table: connection.execute('SELECT count(*) FROM ' + table).fetchone()[0]
                for table in ('job', 'selection_run', 'selection_candidate',
                              'tracking_round', 'tracking_event', 'retention_pin')}


def candidate_bytes(run_id):
    with core.connect() as connection:
        return [tuple(row) for row in connection.execute('''SELECT instrument_id,decision,
            close_price_e8,checks_json,metrics_json,topic_snapshot_json,packed_evidence
            FROM selection_candidate WHERE run_id=? ORDER BY instrument_id''', (run_id,))]


def test_manual_join_creates_current_version_receipt_with_exact_all_candidate_bytes(ws, monkeypatch):
    market, client = ws
    # A short third history exercises unknown rows as well as matched/unmatched.
    market.data['300001.SZ'] = market.data[SYMBOL][70:71]
    strategy = make_strategy(client)
    saved = run(client, strategy, 'original-computation').json()
    assert saved['matched_count'] == saved['unmatched_count'] == saved['unknown_count'] == 1
    original = candidate_bytes(saved['run_id'])
    assert any(row[-1] for row in original), 'exercise schema 47 packed evidence'
    current = revert(client, strategy)
    admission = client.get('/api/v1/strategy-runs/' + saved['run_id']).json()['tracking_admission']
    assert admission == {'can_add': True, 'reason': None,
        'current_strategy_version': current['version'], 'current_business_date': market.entry,
        'result_reused': True, 'source_run_id': saved['run_id'],
        'source_strategy_version': saved['strategy_version']}
    client.patch('/api/v1/strategies/' + strategy['strategy_id'], json={'policy': {'duration_sessions': 60}})
    before = counts()
    def no_compute(*_args, **_kwargs):
        raise AssertionError('manual join must not evaluate selection again')
    monkeypatch.setattr(strategies, 'evaluate', no_compute)
    response = join(client, saved)
    assert response.status_code == 200, response.text
    result = response.json()
    rid = result['tracking_run_id']
    assert result['added_count'] == 1 and result['result_reused'] is True
    assert result['source_run_id'] == saved['run_id'] and rid != saved['run_id']
    derived = client.get('/api/v1/strategy-runs/' + rid).json()
    assert derived['strategy_version'] == current['version']
    assert derived['job_id'] == saved['job_id'] and derived['items'] == saved['items']
    assert derived['input_snapshots'] == saved['input_snapshots']
    assert derived['input_sha256'] == saved['input_sha256']
    assert derived['result_reuse'] == {
        'contract': tracking.RESULT_REUSE_CONTRACT, 'source_run_id': saved['run_id'],
        'source_strategy_version': saved['strategy_version'],
        'target_strategy_version': current['version'], 'input_fingerprint': saved['input_sha256']}
    assert derived['universe_definition']['result_reuse'] == derived['result_reuse']
    assert candidate_bytes(rid) == original
    assert saved_evidence(client.get('/api/v1/strategy-runs/' + saved['run_id']).json()) == saved_evidence(saved)
    after = counts()
    assert after['job'] == before['job'] and after['selection_run'] == before['selection_run'] + 1
    assert after['selection_candidate'] == before['selection_candidate'] + len(original)
    with core.connect() as connection:
        round_ = dict(connection.execute('SELECT * FROM tracking_round').fetchone())
        assert round_['origin_run_id'] == rid and round_['entry_strategy_version'] == current['version']
        assert round_['entry_policy_version'] == 2
        assert {row[0] for row in connection.execute(
            "SELECT snapshot_id FROM retention_pin WHERE owner_kind='selection' AND owner_id=?", (rid,))} == set(saved['input_snapshots'].values())
    retry = join(client, saved).json()
    assert retry['added_count'] == 0 and retry['tracking_run_id'] == rid and retry['result_reused'] is True
    assert counts() == after
    # Exact request replay remains the immutable original computation, even
    # though both receipts intentionally share this same job.
    assert run(client, strategy, 'original-computation').json()['run_id'] == saved['run_id']
    assert counts() == after


@pytest.mark.parametrize('change', ['rules', 'period', 'price_basis', 'hot_universe', 'trade_rules', 'evaluator', 'head', 'day', 'topic'])
def test_changed_configuration_or_inputs_cannot_adopt_old_result(ws, monkeypatch, change):
    market, client = ws
    strategy = make_strategy(client)
    saved = run(client, strategy).json()
    revert(client, strategy)
    path = '/api/v1/strategies/' + strategy['strategy_id']
    if change == 'rules':
        client.patch(path, json={'definition': {'field': 'close', 'op': '>', 'value': 0}})
    elif change == 'period':
        client.patch(path, json={'period': 'W'})
    elif change == 'price_basis':
        client.patch(path, json={'price_basis': 'forward'})
    elif change == 'hot_universe':
        client.patch(path, json={'hot_universe': {'window_sessions': 7, 'top_n': 10, 'kind': 'all'}})
    elif change == 'trade_rules':
        client.patch(path, json={'trade_rules': {'entry': {'field': 'close', 'op': '>', 'value': 0}, 'exit': None}})
    elif change == 'evaluator':
        monkeypatch.setattr(strategies, 'ENGINE_VERSION', 'fixture-next-engine')
    elif change == 'head':
        publish_revision(market, 'analysis_bars', 'tracking-new-head')
        # Another valid result cannot authorize the specifically selected old run.
        assert run(client, strategy).status_code == 200
    elif change == 'day':
        advance(market, 71)
    else:
        assert client.post('/api/v1/topics', json={'name': '新人工题材', 'instrument_ids': [SYMBOL]}).status_code == 200
    before = counts()
    admission = client.get('/api/v1/strategy-runs/' + saved['run_id']).json()['tracking_admission']
    assert admission['can_add'] is False and admission['reason']
    assert counts() == before  # GET qualification is read-only, including no alias creation.
    response = join(client, saved)
    assert response.status_code == 409, response.text
    assert counts() == before


def test_changed_supplement_and_preflight_replacement_are_rejected(pools, monkeypatch):
    _, client, _, _, _, publish = pools
    publish()
    strategy = limit_strategy(client)
    saved = run(client, strategy).json()
    assert saved['matched_count'] == 1
    revert(client, strategy)
    before = counts()
    assert client.get('/api/v1/strategy-runs/' + saved['run_id']).json()['tracking_admission']['can_add'] is True
    assert counts() == before
    prepare = stock_daily_once.prepare_inputs
    def change_after_prepare(ids):
        proof = prepare(ids)
        publish(symbols=('000001.SZ',))
        return proof
    with monkeypatch.context() as guard:
        guard.setattr(stock_daily_once, 'prepare_inputs', change_after_prepare)
        response = join(client, saved)
    assert response.status_code == 409, response.text
    assert counts() == before
    assert join(client, saved).status_code == 409
    assert counts() == before


def test_supplement_change_during_join_rolls_back_receipt_and_tracking(pools, monkeypatch):
    _, client, _, _, _, publish = pools
    publish()
    strategy = limit_strategy(client)
    saved = run(client, strategy).json()
    revert(client, strategy)
    before = counts()
    insert = tracking.insert
    def change_after_entry(connection, table, record):
        insert(connection, table, record)
        if table == 'tracking_event':
            publish(symbols=('000001.SZ',))
    monkeypatch.setattr(tracking, 'insert', change_after_entry)
    response = join(client, saved)
    assert response.status_code == 409, response.text
    assert counts() == before


def test_strategy_change_between_entry_preflight_and_transaction_is_rechecked(ws, monkeypatch):
    _, client = ws
    strategy = make_strategy(client)
    saved = run(client, strategy).json()
    revert(client, strategy)
    load = tracking.load_entry_lows
    def change_then_load(items):
        client.patch('/api/v1/strategies/' + strategy['strategy_id'],
                     json={'definition': {'field': 'close', 'op': '>', 'value': 0}})
        return load(items)
    monkeypatch.setattr(tracking, 'load_entry_lows', change_then_load)
    before = counts()
    assert join(client, saved).status_code == 409
    assert counts() == before


def test_receipt_candidates_pins_and_rounds_rollback_together_then_retry(ws):
    _, client = ws
    strategy = make_strategy(client)
    saved = run(client, strategy).json()
    revert(client, strategy)
    before = counts()
    def reject_commit(connection, result):
        assert result['added_count'] == 1 and result['result_reused'] is True
        assert connection.execute('SELECT count(*) FROM selection_run').fetchone()[0] == before['selection_run'] + 1
        raise RuntimeError('fixture abort entire join')
    with pytest.raises(RuntimeError, match='fixture abort entire join'):
        tracking.add_tracking({'run_id': saved['run_id'], 'instrument_ids': [SYMBOL]}, on_commit=reject_commit)
    assert counts() == before
    assert join(client, saved).json()['added_count'] == 1


def test_two_manual_joins_reuse_one_deterministic_receipt(ws):
    _, client = ws
    strategy = make_strategy(client)
    saved = run(client, strategy).json()
    revert(client, strategy)
    before = counts()
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: join(client, saved), range(2)))
    assert all(response.status_code == 200 for response in responses)
    results = [response.json() for response in responses]
    assert sum(result['added_count'] for result in results) == 1
    assert len({result['tracking_run_id'] for result in results}) == 1
    assert counts()['selection_run'] == before['selection_run'] + 1


def test_automatic_join_cannot_rebind_version_and_invalid_manual_selection_creates_nothing(ws):
    _, client = ws
    strategy = make_strategy(client)
    saved = run(client, strategy).json()
    revert(client, strategy)
    before = counts()
    with pytest.raises(HTTPException) as rejected:
        tracking.add_tracking({'run_id': saved['run_id'], 'instrument_ids': [SYMBOL]}, automatic=True)
    assert rejected.value.status_code == 409
    assert join(client, saved, ['000001.SZ']).json()['added_count'] == 0
    assert counts() == before


def test_later_adoption_preserves_original_source_and_manual_ignore(ws):
    _, client = ws
    strategy = make_strategy(client)
    saved = run(client, strategy).json()
    current = revert(client, strategy)
    first = join(client, saved).json()
    alias = client.get('/api/v1/strategy-runs/' + first['tracking_run_id']).json()
    assert client.post('/api/v1/tracking-rounds/' + first['items'][0]['round_id'] + '/remove', json={}).status_code == 200
    latest = revert(client, current)
    before = counts()
    ignored = join(client, alias).json()
    assert ignored['added_count'] == 0 and ignored['skipped'][0]['reason_code'] == 'ignored'
    assert counts() == before
    assert client.delete('/api/v1/strategies/' + strategy['strategy_id'] + '/ignores/' + SYMBOL).status_code == 200
    second = join(client, alias).json()
    assert second['added_count'] == 1 and second['tracking_run_id'] != first['tracking_run_id']
    receipt = client.get('/api/v1/strategy-runs/' + second['tracking_run_id']).json()
    assert receipt['strategy_version'] == latest['version']
    assert receipt['result_reuse']['source_run_id'] == saved['run_id']
    assert receipt['result_reuse']['source_strategy_version'] == saved['strategy_version']
    assert candidate_bytes(receipt['run_id']) == candidate_bytes(saved['run_id'])


def test_same_version_admission_preserves_existing_current_day_gate(ws):
    market, client = ws
    strategy = make_strategy(client)
    saved = run(client, strategy).json()
    publish_revision(market, 'analysis_bars', 'same-version-tracking-head')
    view = client.get('/api/v1/strategy-runs/' + saved['run_id']).json()
    assert view['tracking_admission']['can_add'] is True
    assert view['tracking_admission']['result_reused'] is False
    assert join(client, saved).json()['added_count'] == 1
    advance(market, 71)
    view = client.get('/api/v1/strategy-runs/' + saved['run_id']).json()
    assert view['tracking_admission']['can_add'] is False
    assert view['tracking_admission']['current_business_date'] == market.days[71]
    assert saved_evidence(view) == saved_evidence(saved)


def test_batch_job_projection_and_automatic_lookup_keep_original_scope(ws, monkeypatch):
    _, client = ws
    strategy = make_strategy(client)
    batch = start(client, [strategy])
    step()  # The worker computes the original frozen V1 selection.
    original_id = batches.get_batch(batch['batch_id'])['items'][0]['run_id']
    saved = client.get('/api/v1/strategy-runs/' + original_id).json()
    revert(client, strategy)
    derived_id = join(client, saved).json()['tracking_run_id']
    assert derived_id != original_id
    assert batches.get_batch(batch['batch_id'])['items'][0]['run_id'] == original_id
    # Isolate the job-to-result lookup from version admission to prove it never
    # picks the new alias by row order; production keeps the frozen guard intact.
    captured = []
    monkeypatch.setattr(batches, '_tracking_guard', lambda *_args: None)
    def inspect_original(payload, **kwargs):
        captured.append(payload['run_id'])
        with core.connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            kwargs['on_commit'](connection, {'added_count': 0, 'skipped': []})
        return {'added_count': 0, 'skipped': []}
    monkeypatch.setattr(tracking, 'add_tracking', inspect_original)
    step()
    assert captured == [original_id]
    assert batches.get_batch(batch['batch_id'])['items'][0]['run_id'] == original_id
