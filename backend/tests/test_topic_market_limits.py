"""Strict per-market-day event proofs and unique interval counts."""
from datetime import date, datetime, time
from hashlib import sha256
import json
from zoneinfo import ZoneInfo

import duckdb
import pytest

from app.services import topic_market_limits as limits


FIRST = '2026-12-10'
LAST = '2026-12-11'
A = '600001.SH'
B = '600002.SH'
C = '600003.SH'
ONE = '884277.TI'
TWO = '886113.TI'


def _row(code, members, *, complete=True, observed='2026-11-08'):
    return {'topic_id': 'fuyao-' + code, 'topic_code': code, 'name': '同名板块',
            'source': 'fuyao', 'kind': 'industry', 'observed_date': observed,
            'instrument_ids': members, 'members_complete': complete}


def _pool(day, symbols, *, complete=True):
    events = [{'thscode': symbol, 'date': day, 'last_price': 10} for symbol in symbols]
    return {'source': 'fuyao', 'limitup': events,
            'coverage': {'limitup': {'complete': complete, 'declared_total': len(symbols)}}}


def _quotes(day, *symbols):
    date_ms = int(datetime.combine(date.fromisoformat(day), time(),
                                   ZoneInfo('Asia/Shanghai')).timestamp() * 1000)
    return [(symbol, date_ms, 10, 100, 'none', '1d', 'CNY') for symbol in symbols]


@pytest.fixture
def local_sources(tmp_path, monkeypatch):
    root = tmp_path / 'published'
    folder = root / 'market-fixture'
    folder.mkdir(parents=True)
    monkeypatch.setattr(limits, 'published_dir', lambda: root)
    monkeypatch.setattr(limits, 'load_supplement', lambda *args, **options: {})
    reference = folder / 'reference.json'
    price = folder / 'raw-daily.parquet'

    def make(history, quotations, archives):
        reference.write_text(json.dumps({'pool_history': history}))
        with duckdb.connect(':memory:', config={'threads': 1}) as connection:
            connection.execute("""
                CREATE TABLE quotes (
                    thscode VARCHAR, date_ms BIGINT, close_price DOUBLE, volume DOUBLE,
                    adjusted VARCHAR, interval VARCHAR, currency VARCHAR
                )
            """)
            if quotations:
                connection.executemany('INSERT INTO quotes VALUES (?, ?, ?, ?, ?, ?, ?)', quotations)
            connection.execute('COPY quotes TO ? (FORMAT PARQUET)', [str(price)])
        status = {'snapshot_id': folder.name, 'files': [
            {'role': path.name, 'path': str(path.relative_to(tmp_path)),
             'sha256': sha256(path.read_bytes()).hexdigest(), 'bytes': path.stat().st_size}
            for path in (reference, price)]}
        monkeypatch.setattr(limits, 'retained_topics_for_market_days',
                            lambda days: {day: archives[day] for day in days if day in archives})
        return status, price

    return make


def test_interval_deduplicates_and_checks_membership_on_each_event_day(local_sources):
    status, _ = local_sources({FIRST: _pool(FIRST, [A, B, C]), LAST: _pool(LAST, [A, B])},
                              _quotes(FIRST, A, B, C) + _quotes(LAST, A, B), {
        FIRST: [_row(ONE, [A, A]), _row(TWO, [])],
        LAST: [_row(ONE, [A, B, C]), _row(TWO, [C])],
    })
    results = limits.limit_metrics(None, status, [FIRST, LAST], {code: _row(code, []) for code in (ONE, TWO)})
    assert results[ONE]['daily_limit_up_count'] == 2
    assert results[ONE]['range_limit_up_count'] == 2  # A occurs twice; C was not a member when it closed up.
    assert results[ONE]['range_complete_days'] == 2
    assert results[ONE]['membership_observed_date'] == '2026-11-08'
    assert results[ONE]['membership_snapshot_day'] == LAST
    assert results[TWO]['daily_limit_up_count'] == results[TWO]['range_limit_up_count'] == 0
    assert results[TWO]['daily_limit_up_observed_count'] == 0
    one_day = limits.limit_metrics(None, status, [LAST], {ONE: _row(ONE, [])})[ONE]
    assert one_day['range_limit_up_count'] == one_day['daily_limit_up_count']


def test_blank_day_and_ambiguous_archives_cannot_be_replaced_with_latest(local_sources):
    status, _ = local_sources({FIRST: _pool(FIRST, [A]), LAST: _pool(LAST, [A])},
                              _quotes(FIRST, A) + _quotes(LAST, A), {
        FIRST: [_row(TWO, [A]), _row(TWO, [A])],
        LAST: [_row(ONE, [A]), _row(TWO, [A], observed='2026-12-12')],
    })
    results = limits.limit_metrics(None, status, [FIRST, LAST], {code: _row(code, []) for code in (ONE, TWO)})
    assert results[ONE]['daily_limit_up_count'] == 1
    assert results[ONE]['range_limit_up_count'] is None
    assert results[ONE]['range_limit_up_observed_count'] == 1
    assert results[ONE]['range_first_missing_date'] == FIRST
    assert results[ONE]['range_complete_days'] == 1
    assert results[TWO]['range_limit_up_observed_count'] is None
    assert results[TWO]['membership_observed_date'] is None


def test_conflicting_source_outcomes_or_duplicate_quotes_are_never_counted(local_sources):
    declared = _pool(LAST, [A, B, C])
    declared['breakpool'] = [{'thscode': B, 'date': LAST, 'last_price': 10}]
    status, _ = local_sources({LAST: declared}, _quotes(LAST, A, B, C, C),
                              {LAST: [_row(ONE, [A, B, C])]})
    result = limits.limit_metrics(None, status, [LAST], {ONE: _row(ONE, [])})[ONE]
    assert result['daily_limit_up_count'] is None
    assert result['daily_limit_up_observed_count'] == 1
    assert '冲突' in result['daily_limit_up_reason']


def test_warm_event_cache_rechecks_the_actual_price_source(local_sources):
    status, price = local_sources({LAST: _pool(LAST, [A])}, _quotes(LAST, A),
                                  {LAST: [_row(ONE, [A])]})
    assert limits.limit_metrics(None, status, [LAST], {ONE: _row(ONE, [])})[ONE]['daily_limit_up_count'] == 1
    original = price.read_bytes()
    price.write_bytes(b'\0' + original[1:])
    result = limits.limit_metrics(None, status, [LAST], {ONE: _row(ONE, [])})[ONE]
    assert result['daily_limit_up_count'] is None
    assert result['daily_limit_up_observed_count'] is None


def test_partial_pool_and_partial_members_keep_only_proven_positives(local_sources):
    status, _ = local_sources({FIRST: _pool(FIRST, [A]), LAST: _pool(LAST, [A], complete=False)},
                              _quotes(FIRST, A) + _quotes(LAST, A), {
        FIRST: [_row(ONE, [A], complete=False)],
        LAST: [_row(ONE, [A])],
    })
    result = limits.limit_metrics(None, status, [FIRST, LAST], {ONE: _row(ONE, [])})[ONE]
    assert result['daily_limit_up_count'] is None
    assert result['daily_limit_up_observed_count'] == 1
    assert result['range_limit_up_count'] is None
    assert result['range_limit_up_observed_count'] == 1
    assert result['range_complete_days'] == 0


def test_explicit_complete_zero_and_unknown_empty_are_distinct(local_sources):
    zero = _pool(FIRST, [])
    unknown = _pool(LAST, [])
    unknown['coverage']['limitup'].pop('declared_total')
    status, _ = local_sources({FIRST: zero, LAST: unknown}, [],
                              {FIRST: [_row(ONE, [A])], LAST: [_row(ONE, [A])]})
    result = limits.limit_metrics(None, status, [FIRST, LAST], {ONE: _row(ONE, [])})[ONE]
    assert result['range_complete_days'] == 1
    assert result['range_first_missing_date'] == LAST
    assert result['range_limit_up_observed_count'] is None
