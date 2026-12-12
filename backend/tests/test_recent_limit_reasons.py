"""A monitor may only display source reasons available before its archive."""
from datetime import date, datetime, timedelta
import json
import sqlite3

import pytest

from app.services import recent_limit_reasons as reasons

CODE = '600001.SH'
NEXT = '600002.SH'
DAY = '2026-04-08'
YESTERDAY = '2026-04-07'
GENERATION = 'market-test'
EVENT = dict(thscode=CODE, last_price=20, continue_day_cnt=2, limit_up_reason='机器人+电机')


def _prices(days, ids):
    return {(d, code): dict(date=d, close=20, volume=1, price_basis='none')
            for d in days for code in ids}


def _read(pool, prices=_prices):
    return reasons.prior_reasons({'calendar': [YESTERDAY, DAY], 'pool_history': {YESTERDAY: pool}},
                                 GENERATION, DAY, {CODE}, prices)


def test_recent_prior_only_never_reads_unrelated_stocks_or_out_of_window_quotes():
    dates = [(date.fromisoformat(DAY) + timedelta(days=i)).isoformat() for i in range(-31, 2)]
    history = {d: {'source': 'fuyao', 'limitup': [{**EVENT, 'date': d, 'limit_up_reason': d + '题材'}]}
               for d in dates}
    history[YESTERDAY]['limitup'].append({**EVENT, 'thscode': NEXT})
    reference = {'calendar': dates, 'pool_history': history}
    calls = []

    def prices(days, ids):
        calls.append((days, ids))
        return _prices(days, ids)

    result = reasons.prior_reasons(reference, GENERATION, DAY, {CODE}, prices)
    assert calls == [(dates[1:-2], [CODE])]
    assert result == {CODE: dict(date=YESTERDAY, instrument_id=CODE, reason=YESTERDAY + '题材',
                                 board_count=2, source='limit_up_pool', snapshot_id=GENERATION)}
    history[YESTERDAY]['limitup'][0]['last_price'] = 3
    assert reasons.prior_reasons(reference, GENERATION, DAY, {CODE}, prices)[CODE]['date'] == dates[-4]
    for invalid in [dates[::-1], dates + [dates[-1]], ['invalid']]:
        assert reasons.prior_reasons({**reference, 'calendar': invalid}, GENERATION, DAY, {CODE}, prices) == {}
    assert len(calls) == 2
    # A pool outside the window cannot stand in for a missing 30-day window.
    short = {**reference, 'pool_history': {d: history[d] for d in [dates[0], DAY, dates[-1]]}}
    assert reasons.prior_reasons(short, GENERATION, DAY, {CODE}, prices) == {}
    assert len(calls) == 2


@pytest.mark.parametrize('pool', [
    {'limitup': [EVENT, {**EVENT, 'limit_up_reason': '另一理由'}]},
    {'limitup': [EVENT, {**EVENT, 'last_price': 19}]},
    {'limitup': [EVENT], 'breakpool': [EVENT]},
    {'limitup': [EVENT], 'limitdown': [EVENT]},
    {'limitup': [{**EVENT, 'date': DAY}]},
    {'limitup': [{**EVENT, 'limit_up_reason': '   '}]},
    {'limitup': [EVENT], 'source': 'catalog'},
    {'limitup': [EVENT] * (reasons.MAX_POOL_ROWS + 1)},
    {'limitup': [EVENT], 'breakpool': {}},
])
def test_skip_ambiguous_or_unverified_claims(pool):
    assert _read(pool) == {}


def test_price_is_raw_and_on_identity_even_for_named_source():
    pool = {'limitup': [EVENT]}
    for patch in [{'volume': 0}, {'price_basis': 'forward'}, {'date': DAY},
                  {'instrument_id': NEXT}, {'close': 21}]:
        assert _read(pool, lambda days, ids: {(YESTERDAY, CODE): {**_prices(days, ids)[YESTERDAY, CODE],
                                                                   **patch}}) == {}
    conflicting_heights = {'limitup': [EVENT, {**EVENT, 'continue_day_cnt': 1}]}
    fact = _read(conflicting_heights)[CODE]
    assert fact['board_count'] is None and fact['reason'] == EVENT['limit_up_reason']


def test_one_retained_generation_only():
    conn = sqlite3.connect(':memory:')
    try:
        conn.row_factory = sqlite3.Row
        conn.executescript('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=1000;')
        conn.execute('CREATE TABLE intraday_monitor_batch (trade_date TEXT,status TEXT,manifest_json TEXT)')
        def add(state, generation, date=DAY, publication='published'):
            manifest = json.dumps(dict(market_snapshot_id=generation, publication_state=publication))
            conn.execute('INSERT INTO intraday_monitor_batch VALUES(?,?,?)', (date, state, manifest))
        add('succeeded', 'old', YESTERDAY)
        add('failed', 'old')
        add('succeeded', 'old', publication='pending')
        conn.execute('INSERT INTO intraday_monitor_batch VALUES(?,?,?)', (DAY, 'partial', '{'))
        assert reasons.retained_basis(conn, DAY) is None
        add('succeeded', GENERATION)
        add('partial', GENERATION)
        assert reasons.retained_basis(conn, DAY) == GENERATION
        add('succeeded', 'other')
        assert reasons.retained_basis(conn, DAY) is None
    finally:
        conn.close()


def test_expired_or_post_open_generation_cannot_decorate_retained_events(monkeypatch, tmp_path):
    summary = dict(data_end=YESTERDAY)
    ref = dict(pool_trade_date=YESTERDAY, limitup=[EVENT])
    monkeypatch.setattr(reasons, 'published_dir', lambda: tmp_path)
    monkeypatch.setattr(reasons, '_reference', lambda *a, **kw: (ref, {}, summary, None))
    monkeypatch.setattr(reasons, '_closing_reference', lambda *a, **kw: {'calendar': [YESTERDAY]})
    monkeypatch.setattr(reasons, '_prices', lambda root, g, s, days, symbols: (_prices(days, symbols), None))
    t = datetime.fromisoformat(DAY+'T09:30:00+08:00')
    monkeypatch.setattr(reasons, '_closing_manifest', lambda *_: ({}, summary, t, ''))
    rows = [dict(instrument_id=CODE), dict(instrument_id=NEXT)]
    reasons.attach_monitor_reasons(rows, GENERATION, DAY)
    assert rows == [dict(instrument_id=CODE), dict(instrument_id=NEXT)]
    t -= timedelta(seconds=1)
    reasons.attach_monitor_reasons(rows, GENERATION, DAY)
    assert rows[0]['previous_limit_reason']['date'] == YESTERDAY
    assert 'previous_limit_reason' not in rows[1]

    def missing(*args, **kwargs):
        raise FileNotFoundError

    monkeypatch.setattr(reasons, '_reference', missing)
    stale = [dict(instrument_id=CODE)]
    reasons.attach_monitor_reasons(stale, GENERATION, DAY)
    assert 'previous_limit_reason' not in stale[0]
