"""The direction read is bound to the selected capture and formal daily inputs."""
from contextlib import nullcontext
import json

from fastapi import HTTPException
import pytest

from app.services import intraday_direction_limit_history as history


DAYS = ['2026-12-' + day for day in ('02', '03', '04', '07', '08', '09', '10')]
DAY = '2026-12-11'
SLOT = '0935'
ID = 'retained_0935'
FIRST, SECOND = '000001.SZ', '000002.SZ'
BOARD, ZERO, ROTATION = '881000.TI', '881001.TI', '881002.TI'


@pytest.fixture
def archive(monkeypatch):
    calls = {'ledger': [], 'pool': [], 'calendar': [], 'members': []}
    coverage = {'broken_pool': set(), 'partial_pool': set(), 'missing_close': set(), 'partial_members': set(),
                'late_close': set(), 'prior_calendar_missing': False, 'capture_receipt': None}
    point = {'observed_at': DAY + 'T09:35:35+08:00'}
    proof = {'collection_started_at': DAY + 'T09:35:01+08:00', 'calendar_sha256': 'a' * 64}
    snapshot = {
        'relay_feedback': {'prior_session': {'date': DAYS[-1]}},
        'strong_sectors': [{'instrument_id': code, 'kind': 'industry'} for code in (BOARD, ZERO)],
        'comparison_input': {'sectors': [{'instrument_id': ROTATION, 'kind': 'concept'}]},
    }

    class Reader:
        def execute(self, _query, _params):
            return self

        def fetchone(self):
            return coverage['capture_receipt']

    monkeypatch.setattr(history, 'connect', lambda: nullcontext(Reader()))
    monkeypatch.setattr(history, 'capture_record', lambda *args: {'snapshot_id': ID})
    monkeypatch.setattr(history, 'capture_input', lambda capture: (snapshot, point, proof))

    def close_record(connection, day, *, before):
        calls['ledger'].append(day)
        assert before.isoformat() == proof['collection_started_at']
        if day in coverage['missing_close']:
            return None
        return {'trade_date': day, 'snapshot_id': 'market-' + day,
                'published_at_ms': int(history.local_time(day + 'T17:00:00+08:00').timestamp() * 1000)}

    def close(day, generation, *, allow_missing_pool, pool_only):
        assert allow_missing_pool and pool_only and generation == 'market-' + day
        calls['pool'].append(day)
        if day in coverage['broken_pool']:
            raise ValueError('SHA不符')
        return {'generation': generation, 'source_binding': {'reference_sha256': 'c' * 64},
                'published_at': (DAY + 'T09:36:00+08:00' if day in coverage['late_close'] else day + 'T17:00:00+08:00'),
                'reference': {'calendar': DAYS[:DAYS.index(day) + 1]},
                'pools': {'limit_up': {'state': 'partial' if day in coverage['partial_pool'] else 'observed',
                                       'items': [{'instrument_id': FIRST}]}}}

    def close_calendar(day, generation):
        calls['calendar'].append(day)
        assert generation == 'market-' + day
        if coverage['prior_calendar_missing']:
            raise ValueError('日历未留存')
        return DAYS, history.local_time(day + 'T17:00:00+08:00')

    def members(generation, day, cutoff):
        assert generation == 'market-' + day and cutoff.isoformat() == proof['collection_started_at']
        calls['members'].append(day)
        common = {'source': 'fuyao', 'kind': 'industry', 'name': '留存行业', 'observed_date': '2026-11-08'}
        return [
            {**common, 'topic_code': BOARD, 'members_complete': day not in coverage['partial_members'],
             'instrument_ids': [FIRST, SECOND] if day != DAYS[1] else [SECOND]},
            {**common, 'topic_code': ZERO, 'members_complete': True, 'instrument_ids': [SECOND]},
            {**common, 'topic_code': ROTATION, 'members_complete': True, 'instrument_ids': [FIRST]},
            # Neither an identically coded different kind nor future members can match.
            {**common, 'kind': 'concept', 'topic_code': ROTATION, 'members_complete': True,
             'observed_date': DAY, 'instrument_ids': [FIRST]},
        ], 'd' * 64

    monkeypatch.setattr(history, 'close_record', close_record)
    monkeypatch.setattr(history, 'verify_sql_close', lambda *_: None)
    monkeypatch.setattr(history, 'closing_data', close)
    monkeypatch.setattr(history, 'closing_calendar', close_calendar)
    monkeypatch.setattr(history, 'verified_topics', members)
    return calls, coverage


def test_exact_sessions_and_security_days_from_original_members(archive):
    calls, _ = archive
    result = history.read(DAY, SLOT, ID)
    assert result['dates'] == DAYS and result['previous_date'] == DAYS[-1]
    assert result['reason'] is None and len(set(calls['pool'])) == len(calls['pool']) == 7
    assert calls['calendar'] == [] and calls['members'] == DAYS
    assert result['receipts'][0]['membership_sha256'] == 'd' * 64
    board = result['rows'][BOARD]
    assert board['previous'] == {'count': 1, 'state': 'exact', 'reason': None}
    assert [daily['count'] for daily in board['daily']] == [1, 0, 1, 1, 1, 1, 1]
    assert board['daily'][0]['membership_observed_date'] == '2026-11-08'
    assert board['seven'] == {'count': 6, 'state': 'exact', 'reason': None, 'exact_days': 7}
    assert result['rows'][ZERO]['seven']['count'] == 0
    assert result['rows'][ROTATION]['seven']['state'] == 'unknown'


def test_prior_pool_damage_does_not_change_dates_or_discard_confirmed_earlier_seals(archive):
    calls, coverage = archive
    coverage['broken_pool'].add(DAYS[-1])
    coverage['partial_pool'].add(DAYS[2])
    coverage['partial_members'].add(DAYS[3])
    result = history.read(DAY, SLOT, ID)
    assert result['dates'] == DAYS and calls['calendar'] == [DAYS[-1]]
    assert result['rows'][BOARD]['previous']['state'] == 'unknown'
    assert result['rows'][BOARD]['seven'] == {'count': 5, 'state': 'lower_bound',
        'reason': '部分交易日的成员或正式涨停池待核验', 'exact_days': 4}
    assert result['rows'][ZERO]['daily'][2]['count'] is None
    assert result['rows'][ZERO]['seven']['state'] == 'unknown'


def test_capture_calendar_recovers_dates_when_exact_close_ledger_is_missing(archive):
    _, coverage = archive
    coverage['missing_close'].add(DAYS[-1])
    coverage['capture_receipt'] = {'value_json': json.dumps({'date': DAY, 'days': [*DAYS, DAY],
        'state': 'ready', 'source_id': 'fuyao', 'source_sha256': 'a' * 64,
        'fetched_at': DAY + 'T09:30:00+08:00'})}
    result = history.read(DAY, SLOT, ID)
    assert result['dates'] == DAYS and result['previous_date'] == DAYS[-1]
    assert result['rows'][BOARD]['previous']['count'] is None
    assert result['rows'][BOARD]['seven']['count'] == 5
    assert result['rows'][BOARD]['seven']['exact_days'] == 6


def test_missing_calendar_and_late_formal_inputs_are_unknown(archive):
    _, coverage = archive
    coverage['late_close'].add(DAYS[-1])
    coverage['prior_calendar_missing'] = True
    result = history.read(DAY, SLOT, ID)
    assert result['dates'] == [DAYS[-1]] and result['reason'] == history.WINDOW_GAP
    assert result['rows'][BOARD]['previous']['count'] is None
    assert result['rows'][BOARD]['seven']['count'] is None
    assert result['receipts'][0]['snapshot_id'] is None
    with pytest.raises(HTTPException) as error:
        history.read(DAY, SLOT, 'another')
    assert error.value.status_code == 409


@pytest.mark.parametrize('skip', [-1, -2])
def test_conflicting_verified_calendar_proofs_keep_metrics_unknown(archive, skip):
    _, coverage = archive
    dates = DAYS.copy()
    dates.pop(skip)
    coverage['capture_receipt'] = {'value_json': json.dumps({'date': DAY, 'days': [*dates, DAY],
        'state': 'ready', 'source_id': 'fuyao', 'source_sha256': 'a' * 64,
        'fetched_at': DAY + 'T09:30:00+08:00'})}
    result = history.read(DAY, SLOT, ID)
    assert result['dates'] == [] and result['previous_date'] is None
    assert result['reason'] == history.CALENDAR_CONFLICT
    assert result['rows'][BOARD]['previous']['state'] == 'unknown'
    assert result['rows'][BOARD]['seven']['state'] == 'unknown'
