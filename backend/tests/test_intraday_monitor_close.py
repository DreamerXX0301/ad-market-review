"""The monitor projects formal closes and keeps intraday facts separately."""
from datetime import datetime
from copy import deepcopy

import pytest

from app import core
from app.services import intraday_close, intraday_monitor
from app.services.intraday_monitor_close import close_for_stock, read_monitor_close
from test_intraday_close import A, B, C, DAY, GENERATION, source
from test_intraday_monitor import BASE, SYMBOL, monitored
from test_intraday_monitor_summary import insert_event
from test_intraday_monitor_today_quotes import quote, save_state
from test_workspace import ws


def test_monitor_close_projection_validates_price_height_conflicts_and_publish_time(source):
    _, directory, reference, publish = source
    before = datetime.fromisoformat(DAY + 'T16:59:59+08:00')
    ready = datetime.fromisoformat(DAY + 'T17:00:00+08:00')
    assert read_monitor_close(DAY, (GENERATION,), now=before) is None
    closing = read_monitor_close(DAY, ('market-missing', GENERATION), now=ready)
    assert closing['all_pools_complete']
    assert close_for_stock(closing, A) == {'date': DAY, 'price': 11., 'change_pct': pytest.approx(10),
        'board_type': 'sealed', 'board_count': 1, 'published_at': ready.isoformat()}
    assert close_for_stock(closing, B)['board_count'] == 2
    assert close_for_stock(closing, C)['board_type'] == 'broken'
    assert close_for_stock(closing, '000099.SZ') == {'date': DAY, 'price': None, 'change_pct': None,
        'board_type': None, 'board_count': None, 'published_at': ready.isoformat()}
    reference['limitup'][1]['continue_day_cnt'] = 0
    reference['breakpool'].append(deepcopy(reference['limitup'][0]))
    reference['pool_coverage']['breakpool']['declared_total'] = 2
    publish()
    (directory / 'corporate-actions.parquet').unlink()
    closing = read_monitor_close(DAY, (GENERATION,), now=ready)
    assert close_for_stock(closing, A)['board_type'] is None
    assert close_for_stock(closing, A)['price'] == 11
    assert close_for_stock(closing, A)['change_pct'] is None
    assert close_for_stock(closing, B)['board_type'] == 'sealed'
    assert close_for_stock(closing, B)['board_count'] is None


def test_monitor_routes_bind_exact_archived_close_and_keep_original_intraday_values(monitored, monkeypatch):
    env = monitored
    env.clock[0] = datetime.fromisoformat(env.day + 'T18:00:00+08:00')
    stamp = int(env.clock[0].timestamp() * 1000)
    closed_at = env.day + 'T17:00:00+08:00'
    newer = 'market-' + 'f' * 24
    env.head.update(market_snapshot_id=newer, business_date=env.market.days[72])
    calls = []

    def read_source(day, generation):
        calls.append((day, generation))
        # No archived file parsing happens inside a caller's long write transaction.
        with core.connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
        return {'date': day, 'generation': generation, 'published_at': closed_at,
                'quotes': {SYMBOL: {'latest_price': 20, 'change_pct': 0}}, 'conflicts': [],
                'pools': {'limit_up': {'state': 'observed', 'items': [{'instrument_id': SYMBOL, 'continue_day_cnt': 1}]},
                          'limit_break': {'state': 'observed', 'items': []},
                          'limit_down': {'state': 'observed', 'items': []}}}

    monkeypatch.setattr(intraday_monitor, '_decorate', lambda rows, _: rows)
    monkeypatch.setattr(intraday_close, 'closing_data', read_source)
    with core.connect() as connection:
        anchor = {'date': env.day, 'slot': 'close', 'id': GENERATION}
        connection.execute('INSERT INTO market_intraday_brief VALUES(?,?,?,?,?,0)',
                           (env.day, 'close', 'a' * 64, core.dumps({'anchor': anchor}), stamp))
        insert_event(connection, 'older', SYMBOL, env.day, stamp - 1000)
        save_state(connection, env.day, quote(env.day, stamp - 1000, latest_price=19, change_pct=-5))
    events = env.client.get(BASE + '/events').json()
    row = events['items'][0]
    assert events['close_date'] == env.day and row['close']['change_pct'] == 0
    assert row['close']['price'] == 20 and row['close']['board_count'] == 1
    assert row['today_change_pct'] == -5 and row['latest_price'] == 10.5
    summary = env.client.get(BASE + '?view=full').json()
    assert summary['close_date'] == env.day
    stock = next(row for row in summary['stocks'] if row['instrument_id'] == SYMBOL)
    assert stock['change_pct'] == -5 and stock['close']['change_pct'] == 0
    boards = env.client.get(BASE + '/board-observations', params={'date': env.day}).json()
    assert boards['phase'] == 'close' and boards['published_at'] == closed_at
    assert boards['observed_at'] is None
    assert boards['items'] == [{'instrument_id': SYMBOL, 'type': 'sealed', 'close': row['close']}]
    assert calls == [(env.day, GENERATION)] * 3
    intraday = env.client.get(BASE + '/board-observations', params={'mode': 'intraday', 'date': env.day}).json()
    assert intraday['phase'] == intraday['mode'] == 'intraday'
    assert len(calls) == 3
    assert env.client.get(BASE + '/board-observations?mode=invalid').status_code == 422
    assert env.source.calls == []
