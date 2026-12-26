"""Post-sync short receipts never become an API response or a quote source."""
import json
from copy import deepcopy
import math

import duckdb
import pandas as pd
import pyarrow as pa
import pytest

from app import core
from app.analytics.market import MarketData, _condition_records
from app.services import strategies, tracking, workspace_automation as automation
from app.services import selection_compute_pool as pool
from test_workspace import make_strategy, ws
from test_forward_tracking_backtest import enable_forward_fixture


def profile():
    with core.connect() as c:
        payload = c.execute("""SELECT details_json FROM job_event WHERE job_id='fixture-job'
                              AND stage='workspace_followup' ORDER BY seq DESC LIMIT 1""").fetchone()
    return json.loads(payload[0])['performance']['selection']


def test_new_receipt_keeps_full_evidence_and_replay_reads_saved_rows(ws, monkeypatch):
    market, client = ws
    sid = make_strategy(client)['strategy_id']
    automation.configure(sid, {'refresh_after_sync': True, 'auto_track': True})
    read = strategies.get_run
    reads = []
    def observe(*args, **kwargs):
        reads.append(args[0])
        return read(*args, **kwargs)
    monkeypatch.setattr(strategies, 'get_run', observe)
    result = automation.run_after_sync('fixture-job')
    assert result[0]['added_count'] == result[0]['matched'] == 1
    assert not reads
    counters = profile()
    assert counters['committed'] == counters['attempts'] == 1 and counters['reused'] == 0
    assert counters['saved_candidates'] == 2
    assert counters['elapsed_ms'] >= counters['run_ms'] >= counters['saving_ms'] >= 0
    assert all(isinstance(value, int) and value >= 0 for value in counters.values())
    assert pool.current_session() is None
    rid = result[0]['run_id']
    saved = read(rid)
    assert len(saved['items']) == 2 and saved['matched_count'] == 1
    assert saved['items'][0]['instrument_id'] == '600001.SH'
    assert saved['items'][0]['checks'] and 'tracking_admission' in saved
    second = automation.run_after_sync('fixture-job')
    assert reads == [rid] and second[0]['run_id'] == rid and second[0]['added_count'] == 0
    assert profile()['committed'] == 0 and profile()['reused'] == 1
    assert read(rid) == saved
    # No body key selects the worker-only projection.
    response = client.post(f'/api/v1/strategies/{sid}/runs', json={'followup': True})
    assert response.status_code == 200
    assert response.json()['items'] == saved['items']
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM tracking_round').fetchone()[0] == 1


def test_stock_pass_binds_each_job_and_closes_one_pool(ws, monkeypatch):
    market, client = ws
    enable_forward_fixture(market, monkeypatch)
    # Two distinct periods cause separate cold misses under one parent.
    for i in range(7):
        market.data[f'60001{i}.SH'] = deepcopy(market.data['600001.SH'])
    for period in ('D', 'W'):
        sid = strategies.create_strategy({'name': '合成' + period, 'period': period, 'price_basis': 'forward',
            'definition': {'field': 'ma5', 'op': '>', 'value': 0}})['strategy_id']
        automation.configure(sid, {'refresh_after_sync': True})
    runs = []
    original = strategies.run_strategy
    def checked(*args, **kwargs):
        session = pool.current_session()
        assert session is not None and session.check_cancel is None
        answer = original(*args, **kwargs)
        assert session.check_cancel is None
        runs.append(session)
        return answer
    monkeypatch.setattr(strategies, 'run_strategy', checked)
    result = automation.run_after_sync('fixture-job')
    assert all('error' not in item for item in result) and len(result) == 2
    assert runs[0] is runs[1] and runs[0].closed
    assert pool.current_session() is None and runs[0].stats['remaining_pids'] == []
    stats = profile()
    assert stats['committed'] == 2 and stats['saved_candidates'] == 18
    assert stats['cold_histories'] >= 9
    assert stats['peak_workers'] <= 4 and stats['metric_batches_ms'] <= stats['evaluation_ms']
    assert all(item['added_count'] == 0 for item in result)


def test_after_sync_failure_has_no_receipt_and_does_not_share_results(ws, monkeypatch):
    market, client = ws
    for op in ('>', '<'):
        sid = make_strategy(client, {'field': 'close', 'op': op, 'value': 0})['strategy_id']
        automation.configure(sid, {'refresh_after_sync': True})
    original = strategies.pack_evidence
    failed = []
    def injected(*args):
        if not failed:
            failed.append(True)
            raise ValueError('private-data-not-in-stats')
        return original(*args)
    monkeypatch.setattr(strategies, 'pack_evidence', injected)
    result = automation.run_after_sync('fixture-job')
    assert len(result) == 2 and sum('error' in item for item in result) == 1
    assert profile()['committed'] == 1 and profile()['saved_candidates'] == 2
    assert 'private-data' not in json.dumps(profile())
    assert pool.current_session() is None
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM selection_candidate').fetchone()[0] == 2


def test_after_sync_join_keeps_order_scope_and_batch_limit(ws, monkeypatch):
    market, client = ws
    source = market.data['600001.SH']
    market.data = {f'{600000+i:06}.SH': source for i in reversed(range(503))}
    # Fixture panel normally re-enumerates the entire universe once per symbol.
    from app.analytics.indicators import enrich_bars
    latest = enrich_bars(market.bars('600000.SH', market.entry), market.days)[-1]
    monkeypatch.setattr(market, 'panel', lambda day: [
        {**latest, 'instrument_id': key} for key in market.data
    ])
    sid = make_strategy(client, {'field': 'close', 'op': '>', 'value': 0})['strategy_id']
    automation.configure(sid, {'refresh_after_sync': True, 'auto_track': True})
    calls = []
    def joined(payload, *, automatic, transaction_guard):
        assert automatic is True
        with core.connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            transaction_guard(connection)
        calls.append(payload)
        return {'added_count': 0}
    monkeypatch.setattr(tracking, 'add_tracking', joined)
    result = automation.run_after_sync('fixture-job')
    assert result[0]['matched'] == 503
    assert [len(c['instrument_ids']) for c in calls] == [500, 3]
    assert [symbol for c in calls for symbol in c['instrument_ids']] == sorted(market.data)
    assert all(c['run_id'] == result[0]['run_id'] for c in calls)


def scalar(item):
    return (type(item), 'NaN' if isinstance(item, float) and math.isnan(item) else repr(item))


def comparable(rows):
    return [[(key, scalar(value)) for key, value in row.items()] for row in rows]


@pytest.mark.parametrize('indices', [[0, 1, 2], [2, 0, 2, 9], [1], [], [9]])
@pytest.mark.parametrize('start,end', [(None, None), ('2026-01-02', '2026-01-03'),
                                        ('2026-01-03', '2026-01-01')])
def test_bounded_history_batch_keeps_duplicates_nulls_types_and_order(tmp_path, monkeypatch, indices, start, end):
    with duckdb.connect(':memory:') as db:
        raw = db.execute("""SELECT (600000+i)::VARCHAR||'.SH' AS instrument_id,
            (DATE '2026-01-01' + (j%3)::int)::VARCHAR AS date,
            CASE WHEN j>0 THEN -0.0::DOUBLE END AS close,
            CASE WHEN j=0 THEN NULL ELSE '来源' END AS source,
            j::BIGINT AS volume, j=1 AS corporate_action,
            TRUE AS corporate_action_coverage_known, CASE WHEN j<3 THEN j=0 END AS limit_up
            FROM range(3) n(i), range(4) t(j) ORDER BY i,date,j""").to_arrow_table()
    def mapper(dtype):
        return pd.ArrowDtype(dtype) if pa.types.is_string(dtype) or pa.types.is_boolean(dtype) else None
    frame = raw.to_pandas(types_mapper=mapper)
    market = MarketData(tmp_path)
    monkeypatch.setattr(market, '_daily_frame', lambda: frame)
    market._symbol_ranges = {f'{600000+i}.SH': (4*i, 4*i+4) for i in range(3)}
    symbols = [f'{600000+i}.SH' for i in indices]
    def legacy(symbol):
        rows = frame.loc[frame.instrument_id == symbol]
        if start:
            rows = rows.loc[rows.date >= start]
        if end:
            rows = rows.loc[rows.date <= end]
        return rows.to_dict('records')
    expected = {symbol: comparable(legacy(symbol)) for symbol in symbols}
    result = market.condition_histories(symbols, start=start, end=end)
    assert list(result) == list(expected)
    assert {key: comparable(rows) for key, rows in result.items()} == expected
    for rows in result.values():
        if rows:
            rows[0]['volume'] = -1
    assert {key: comparable(legacy(key)) for key in expected} == expected
    with pytest.raises(ValueError):
        market.condition_histories([str(600000+i) for i in range(33)])


def test_custom_adapter_uses_original_record_boxing():
    table = pd.DataFrame({'a': pd.array([1, None], dtype='Int64'),
                          'b': pd.array([True, None], dtype='boolean')})
    assert comparable(_condition_records(table)) == comparable(table.to_dict('records'))


@pytest.mark.parametrize('change', ['intact', 'calendar', 'zero', 'duplicate', 'gap',
                                    'action', 'missing_ohlc', 'missing_volume', 'missing_day'])
@pytest.mark.parametrize('order', ['DWM', 'MDW', 'WMD'])
def test_scoped_daily_high_proof_is_exact_for_closed_periods_and_different_dates(change, order, monkeypatch):
    from app.analytics import rolling_high
    from app.domain.conditions import metrics_for, prepare_metric_bars
    from test_history_materialization_tail import sample
    rows, calendar = sample(360)
    day = calendar[-1]
    if change == 'calendar':
        calendar = calendar[:-2] + calendar[-1:]
    if change == 'zero':
        rows[-2]['volume'] = 0
    if change == 'duplicate':
        rows.append(dict(rows[-1]))
    if change == 'gap':
        rows.pop(-8)
    if change == 'action':
        rows[-9]['corporate_action'] = True
    if change == 'missing_ohlc':
        rows[-5]['open'] = None
    if change == 'missing_volume':
        rows[-1]['volume'] = None
    if change == 'missing_day':
        rows.pop()
    prepared = prepare_metric_bars(rows)
    calls = []
    original = rolling_high.rolling_high_state
    def counted(*args):
        calls.append(args[-1])
        return original(*args)
    expected = {p: metrics_for(rows, day, calendar, p) for p in 'DWM'}
    monkeypatch.setattr(rolling_high, 'rolling_high_state', counted)
    for period in order:
        answer = metrics_for(prepared, day, calendar, period)
        assert answer == expected[period]
        answer['breakout_previous_sessions'] = -999
    assert len(calls) <= 1
    if order == 'DWM' and change == 'intact':
        assert calls == []
    for as_of, sessions in ((day, calendar[:-4] + calendar[-2:]), (calendar[-7], calendar)):
        for period in 'WM':
            assert metrics_for(prepared, as_of, sessions, period) == metrics_for(rows, as_of, sessions, period)
