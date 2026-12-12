"""The browse-only date projection must preserve inclusive action evidence."""
from datetime import datetime, timezone
from types import SimpleNamespace

import duckdb
import pytest

from app.analytics.market import MarketData
from app.services import tracking
from app.services.tracking_quotes import action_dates_for, tracking_quotes

SYMBOL = '600001.SH'
DAY = '2026-01-08'
ENTRY = '2026-01-05'


def test_action_dates_match_full_evidence_and_check_each_market_generation(tmp_path, monkeypatch):
    market = MarketData(tmp_path)
    head = {'snapshot_id': 'first'}
    monkeypatch.setattr(market, '_load', lambda: head)
    assert market.action_dates_for_instruments([]) == {}
    assert market.action_dates_for_instruments([SYMBOL]) is None
    path = tmp_path / 'published/first/corporate-actions.parquet'
    path.parent.mkdir(parents=True)
    # The first timestamp is midnight the next day in Shanghai. Repeated
    # events, case, out-of-order input and unusable dates all occur in feeds.
    stamp = int(datetime(2026, 1, 4, 16, tzinfo=timezone.utc).timestamp() * 1000)
    with duckdb.connect(':memory:') as db:
        db.execute('CREATE TABLE actions(thscode VARCHAR, ex_date_ms BIGINT, extra VARCHAR)')
        db.executemany("INSERT INTO actions VALUES(?, ?, 'unused')", [
            (SYMBOL, stamp + 86400000), (SYMBOL.lower(), stamp), (SYMBOL, stamp),
            ('600002.SH', None), ('600002.SH', stamp), ('600004.SH', stamp)])
        db.execute('COPY actions TO ? (FORMAT PARQUET)', [str(path)])
    symbols = ['600001', SYMBOL, '600002.SH', '600003.SH']
    days = market.action_dates_for_instruments(iter(symbols))
    assert days == {SYMBOL: (ENTRY, ENTRY, '2026-01-06'), '600002.SH': None, '600003.SH': ()}
    full = market.actions_for_instruments(symbols)
    assert days == {s: action_dates_for(full, s) for s in full}
    assert market._actions is None
    head['snapshot_id'] = 'absent'
    assert market.action_dates_for_instruments(symbols) is None


@pytest.mark.parametrize('dates', [
    (), ('2026-01-02',), (ENTRY,), ('2026-01-06',), (DAY,), ('2026-01-09',),
    ('2026-01-02', '2026-01-09'), (ENTRY, DAY),
])
@pytest.mark.parametrize('basis', ['none', 'forward'])
def test_date_projection_matches_inclusive_scalar_comparison(dates, basis):
    row = {'instrument_id': SYMBOL, 'entry_business_date': ENTRY}
    inputs = {'price_basis': 'none', 'signal_price_basis': basis}
    legacy = SimpleNamespace(corporate_actions_between=lambda s, start, end: [
        {'date': d} for d in dates if start <= d <= end])
    fast = SimpleNamespace(corporate_actions_between=lambda *_: pytest.fail('per-symbol read'))
    for day in [ENTRY, DAY]:
        expected = tracking._entry_comparison(row, day, 10, legacy, entry_basis=inputs)
        assert tracking._entry_comparison(row, day, 10, fast, entry_basis=inputs,
                                          action_days=dates) == expected


@pytest.mark.parametrize('dates', [None, (), (DAY,), (ENTRY,), ('2026-01-09',)])
def test_projected_quote_dates_preserve_missing_current_and_future(dates):
    calendar = [ENTRY, DAY]
    def history(symbols, start, end):
        return {SYMBOL: [dict(date=d, open=10, high=12, low=9, close=10+i, volume=100, amount=1000)
                         for i, d in enumerate(calendar)]}
    rounds = [{'instrument_id': SYMBOL, 'status': 'tracking'}]
    market = SimpleNamespace(history_for_instruments=history, actions_for_instruments=lambda symbols: {
        SYMBOL: [{'date': d} for d in dates] if dates is not None else [{'date': None}]})
    full = tracking_quotes(market, rounds, calendar, DAY)
    market.actions_for_instruments = lambda *_: pytest.fail('duplicate action batch')
    projected = tracking_quotes(market, rounds, calendar, DAY, action_days={SYMBOL: dates})
    assert projected == full
    assert set(projected[(SYMBOL, DAY)]) == {'close', 'change_pct'}
