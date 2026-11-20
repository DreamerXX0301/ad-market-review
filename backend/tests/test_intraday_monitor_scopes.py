"""Scope contraction leaves saved choices and historical metrics intact."""
from copy import deepcopy
import json

import pytest

from app import core
from app.services import intraday_monitor as monitor
from app.services import intraday_monitor_metadata as metadata
from test_intraday_monitor import monitored, SYMBOL, BASE, enable, payload, tick
from test_workspace import ws


def test_new_default_excludes_rank_pool_but_saved_opt_in_is_not_migrated(monitored):
    with core.connect() as connection:
        defaults = monitor._config(connection)
        assert defaults['scopes'] == {'tracking': True, 'watchlist': True, 'manual_lines': True, 'gainers_30d': False}
        saved = deepcopy(defaults)
        saved.update(revision=8)
        saved['scopes']['gainers_30d'] = True
        monitor._save(connection, monitor.CONFIG_KEY, saved)
        assert monitor._config(connection) == saved


def test_unselected_rank_pool_is_not_read_by_universe_or_version_probe(monitored, monkeypatch):
    monkeypatch.setattr(metadata, 'read_gainers_pool', lambda *_: pytest.fail('unselected pool must not be decoded'))
    queries = []
    with core.connect() as connection:
        connection.set_trace_callback(queries.append)
        config = monitor._config(connection)
        stocks, counts = monitor._universe(connection, config, head=monitored.head)
        monitor._view_revision(connection, monitored.clock[0], config, monitored.head, None, True, {}, False)
    assert [s['instrument_id'] for s in stocks] == [SYMBOL]
    assert counts['gainers_30d'] is None and '未选择' in counts['gainers_reason']
    assert not any(metadata.POOL_KEY in query for query in queries)


def test_idle_maintenance_skips_rank_preparation_but_still_prepares_thirty_day_metrics(monitored, monkeypatch):
    from app.services import intraday_core_plan
    monkeypatch.setattr(monitor, '_next_maintenance', 0)
    monkeypatch.setattr(intraday_core_plan, 'finalize_core_plans', lambda *_a, **_k: None)
    monkeypatch.setattr(intraday_core_plan, 'prepare_core_candidate_facts', lambda *_a, **_k: pytest.fail('new default must not prepare legacy facts'))
    monkeypatch.setattr(intraday_core_plan, 'prepare_core_seed', lambda *_a, **_k: pytest.fail('new default must not prepare legacy seed'))
    monkeypatch.setattr(intraday_core_plan, 'prepare_core_plan', lambda *_a, **_k: pytest.fail('new default must not freeze legacy plan'))
    monkeypatch.setattr(metadata, 'ensure_gainers_pool', lambda *_a, **_k: pytest.fail('rank preparation is deselected'))
    monkeypatch.setattr(metadata, 'read_gainers_pool', lambda *_a, **_k: pytest.fail('rank read is deselected'))
    prepared = []
    monkeypatch.setattr(metadata, 'ensure_metadata', lambda market, head, ids, **kwargs: prepared.append(ids))
    monitor.local_maintenance(at=monitored.clock[0], monotonic=100)
    assert prepared == [[SYMBOL]]


def test_existing_config_missing_legacy_flag_is_normalized_without_writing_it(monitored):
    with core.connect() as connection:
        old = monitor._config(connection)
        old.pop('legacy_core_plan')
        old['revision'] = 7
        monitor._save(connection, monitor.CONFIG_KEY, old)
        assert monitor._config(connection)['legacy_core_plan'] is True
        assert 'legacy_core_plan' not in json.loads(connection.execute('SELECT value_json FROM platform_setting WHERE key=?', (monitor.CONFIG_KEY,)).fetchone()[0])
    # An old client preserves the effective old choice. An explicit new switch
    # is the only operation that disables it and advances the revision.
    response = monitored.client.put(BASE + '/settings', json=payload(monitored, enabled=False, expected=7))
    assert response.status_code == 200 and response.json()['legacy_core_plan'] is True
    assert response.json()['revision'] == 7
    response = monitored.client.put(BASE + '/settings', json=payload(monitored, enabled=False, expected=7, legacy_core_plan=False))
    assert response.status_code == 200 and response.json()['legacy_core_plan'] is False
    assert response.json()['revision'] == 8
    assert monitored.source.calls == []


def test_new_default_never_adds_or_prepares_old_core_members(monitored, monkeypatch):
    from app.services import intraday_core_plan
    monkeypatch.setattr(intraday_core_plan, 'core_members', lambda *_a, **_k: pytest.fail('new default cannot add old core pool'))
    monkeypatch.setattr(intraday_core_plan, 'prepare_core_plan', lambda *_a, **_k: pytest.fail('new default cannot freeze old core plan'))
    enable(monitored)
    identifier = tick(monitored)
    assert identifier
    with core.connect() as connection:
        job = connection.execute('SELECT parameters_json FROM job WHERE job_id=?', (identifier,)).fetchone()
    params = json.loads(job[0])
    assert [stock['instrument_id'] for stock in params['universe']] == [SYMBOL]
    assert params['universe'][0]['origins'] == ['watchlist']


def test_legacy_flag_requires_a_boolean_when_new_client_sends_it(monitored):
    response = monitored.client.put(BASE + '/settings', json=payload(monitored, enabled=False, legacy_core_plan=1))
    assert response.status_code == 422
