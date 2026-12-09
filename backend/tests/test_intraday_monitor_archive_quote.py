"""Only the verified terminal sample can supplement a historical event price."""
from datetime import timedelta
from hashlib import sha256

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from app import core
from app.services import intraday_monitor as monitor, intraday_monitor_archive_quote as archive
from test_intraday_monitor import BASE, SYMBOL, enable, monitored, run_slot
from test_intraday_monitor_summary import insert_event
from test_workspace import ws


@pytest.fixture
def terminal(monitored):
    env = monitored
    enable(env)
    _, batch = run_slot(env, '15:00:05', 16)
    env.clock[0] += timedelta(days=1)
    with core.connect() as c:
        proof = archive.final_receipt(c, env.day, int(env.clock[0].timestamp() * 1000), [SYMBOL])
    assert proof and SYMBOL in proof['anchors']
    return env, batch, proof


def test_archived_terminal_is_read_once_without_touching_later_state_or_read_versions(terminal, monkeypatch):
    env, batch, proof = terminal
    monkeypatch.setattr(archive, '_verified_anchors', lambda receipt: receipt['anchors'])
    stamp = batch['started_at_ms']
    with core.connect() as c:
        for index in range(3):
            insert_event(c, f'archive-{index}', SYMBOL, env.day, stamp - 10000 - index, kind='pressure_breakout', read=index == 0)
        c.execute("UPDATE intraday_monitor_state SET trade_date=?,quote_json='{}'", (env.clock[0].date().isoformat(),))
        before = [tuple(r) for r in c.execute('SELECT event_id,read_at_ms,last_seen_at_ms FROM intraday_monitor_event ORDER BY 1')]
    calls = []
    original = archive.quotes
    def read_once(receipt):
        calls.append(receipt['file']['sha256'])
        return original(receipt)
    monkeypatch.setattr(archive, 'quotes', read_once)
    monkeypatch.setattr(monitor, '_decorate', lambda rows, _head: rows)
    def read():
        response = env.client.get(BASE + '/events', params={'date': env.day, 'scope': 'day'})
        assert response.status_code == 200
        return response.json()
    value = read()
    quote = value['stock_facts'][SYMBOL]
    assert quote['today_quote_source'] == 'archived_final_sample' and quote['today_price'] == 16
    assert quote['today_observed_at_ms'] == stamp
    assert all(row['latest_price'] == 10.5 for row in value['items'])
    assert len(calls) == 1
    path = archive.storage.checked_path(proof['file'])
    data = path.read_bytes()
    path.write_bytes(bytes([data[0] ^ 1]) + data[1:])
    assert read()['stock_facts'][SYMBOL]['today_price'] is None
    path.write_bytes(data)
    with core.connect() as c:
        c.execute("UPDATE intraday_monitor_batch SET status='failed' WHERE batch_id=?", (batch['batch_id'],))
    value = read()
    assert '15:00' in value['stock_facts'][SYMBOL]['today_quote_reason']
    assert len(value['items']) == 3 and value['unread_count'] == 2
    with core.connect() as c:
        assert before == [tuple(r) for r in c.execute('SELECT event_id,read_at_ms,last_seen_at_ms FROM intraday_monitor_event ORDER BY 1')]


@pytest.mark.parametrize('change', [
    {'trade_date': '2025-01-01'}, {'instrument_id': '000000.SH'}, {'quality': 'unknown'},
    {'valid': False}, {'price_basis': 'forward'}, {'source_sha256': 'bad'},
    {'received_at_ms': 1}, {'source_time_ms': 1}, {'previous_close': 1}, {'change_pct': 80},
])
def test_sha_bound_file_still_requires_valid_individual_identity_time_and_basis(terminal, change, monkeypatch):
    _env, _batch, proof = terminal
    monkeypatch.setattr(archive, '_verified_anchors', lambda receipt: receipt['anchors'])
    file = proof['file']
    path = archive.storage.checked_path(file)
    table = pq.read_table(path)
    rows = [row | change if row['instrument_id'] == SYMBOL else row for row in table.to_pylist()]
    pq.write_table(pa.Table.from_pylist(rows, schema=table.schema), path)
    revised = dict(file, bytes=path.stat().st_size, sha256=sha256(path.read_bytes()).hexdigest())
    assert SYMBOL not in archive.quotes(dict(proof, file=revised))


@pytest.mark.parametrize('summary', [None, []])
def test_malformed_market_summary_keeps_original_event(terminal, monkeypatch, summary):
    env, batch, proof = terminal
    proof['head'] = {**proof['head'], 'market_snapshot_id': 'market-test'}
    monkeypatch.setattr(archive, 'final_receipt', lambda *_: proof)
    monkeypatch.setattr(archive, 'safe_object', lambda *_: None)
    monkeypatch.setattr(archive, '_json', lambda *_: {'summary': summary, 'published_at': env.day + 'T09:00:00+08:00'})
    with core.connect() as c:
        insert_event(c, 'original-event', SYMBOL, env.day, batch['started_at_ms'] - 10000, kind='pressure_breakout')
        c.execute('UPDATE intraday_monitor_state SET trade_date=?', (env.clock[0].date().isoformat(),))
    response = env.client.get(BASE + '/events', params={'date': env.day, 'scope': 'day'})
    assert response.status_code == 200
    result = response.json()
    assert [(r['event_id'], r['latest_price'], r['unread']) for r in result['items']] == [('original-event', 10.5, True)]
    assert result['stock_facts'][SYMBOL]['today_price'] is None


def test_replay_requires_matching_frozen_previous_close_and_action_coverage(monkeypatch):
    head = {'market_snapshot_id': 'market-test', 'business_date': '2026-12-07'}
    receipt = {'head': head, 'day': '2026-12-08', 'first': 1796713200000, 'anchors': {SYMBOL: 15}}
    summary = {'snapshot_id': 'market-test', 'data_end': '2026-12-07', 'source': 'fuyao', 'price_basis': 'none'}
    monkeypatch.setattr(archive, 'safe_object', lambda _root, _leaf: None)
    monkeypatch.setattr(archive, '_json', lambda *_: {'summary': summary, 'published_at': '2026-12-07T18:00:00+08:00'})
    monkeypatch.setattr(archive, '_prices', lambda *_args, **_kwargs: ({('2026-12-07', SYMBOL): {'close': 15}}, '', {}))
    monkeypatch.setattr(archive, '_action_days', lambda *_: ({}, ''))
    assert archive._verified_anchors(receipt) == {SYMBOL: 15}
    assert archive._verified_anchors(dict(receipt, anchors={SYMBOL: 16})) == {}
    monkeypatch.setattr(archive, '_action_days', lambda *_: ({SYMBOL: {'2026-12-08'}}, ''))
    assert archive._verified_anchors(receipt) == {}
    monkeypatch.setattr(archive, '_action_days', lambda *_: (None, None))
    assert archive._verified_anchors(receipt) == {}
