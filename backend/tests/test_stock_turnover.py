"""Per-day, source-proven turnover acceptance and worker recovery."""

import pytest
import pandas as pd

from app import worker
from app.adapters import baostock_public as provider
from app.adapters import baostock_access as access
from app.analytics import stock_turnover as store
from app.core import connect
from app.services import stock_turnover as rates, task_service as tasks
from test_stock_tape import DAY, SYMBOL, local as local, seed_head
from test_platform import isolated as isolated


def session(day):
    return [
        [day, 'sz.000818', '10.00', '11', '9', '10', '24000', '240000', '3', '2.5013', '1'],
        [day, 'sh.600519', '8', '8', '8', '8', '', '', '3', '', '0'],
    ]


@pytest.fixture
def ready(local, monkeypatch):
    market, client, calls = local
    monkeypatch.setattr(rates, 'get_market', lambda: market)
    monkeypatch.setattr(rates, 'HISTORY', 3)
    monkeypatch.setattr(
        market, 'stock_daily_for_turnover', lambda day: pd.DataFrame([market.stock[day]]), raising=False
    )

    def collect(day):
        calls.append(day)
        return session(day)

    monkeypatch.setattr(provider, 'collect', collect)
    return local


def advance():
    job = tasks.claim_next('preparing', source_check_operation=rates.OPERATION)
    assert job
    worker.dispatch(job)
    return tasks.task_view(job['job_id'])


def test_chart_uses_one_read_handle_without_holding_a_transaction_over_parquet(ready, monkeypatch):
    from app.infrastructure import database
    from app.services import stock_tape

    market, _, calls = ready
    rates.create(market)
    advance()
    opened, files = [], []
    open_db, read_day = database._raw_connection, store.read

    def account(path):
        connection = open_db(path)
        opened.append(connection)
        return connection

    def verify_read(symbol, proof, **kwargs):
        assert len(opened) == 1 and not opened[0].in_transaction
        files.append(proof['day'])
        return read_day(symbol, proof, **kwargs)

    monkeypatch.setattr(database, '_raw_connection', account)
    monkeypatch.setattr(store, 'read', verify_read)
    result = stock_tape.read(market, SYMBOL, DAY)
    assert result['chips']['days'][-1]['turnover_pct'] == 2.5013
    assert result['opening'] == {'enabled': False, 'missing': []}
    assert len(opened) == 1 and calls == files == [DAY]


def test_latest_first_pause_resume_repair_and_keep_original(ready):
    from app.services.stock_prepare import view
    market, _, calls = ready
    item = rates.create(market)
    assert not calls
    result = advance()
    assert result['status'] == 'queued'
    assert calls == [DAY]
    original = rates.receipts([DAY])[DAY]
    path = store._path(original['sha256'])
    assert store.read(SYMBOL, original)['turnover_pct'] == 2.5013
    assert store.read('600519.SH', original) is None
    tasks.change_task(item['job_id'], 'pause')
    assert rates.create(market)['job_id'] == item['job_id']
    assert tasks.claim_next('worker') is None and calls == [DAY]
    tasks.change_task(item['job_id'], 'resume')
    advance()
    assert advance()['status'] == 'succeeded'
    assert calls == market.dates[-3:][::-1]
    assert rates.create(market)['cache_hit']
    assert view(market, verify=True)['covered'] == 3
    path.write_bytes(b'broken')
    assert view(market, verify=True)['covered'] == 2
    assert not rates.checked([DAY])
    assert not rates.stock_rows(SYMBOL, [DAY])[0]
    rates.create(market)
    assert advance()['status'] == 'succeeded'
    assert calls[-1] == DAY and len(calls) == 4
    assert path.read_bytes() == b'broken'
    assert len(rates.checked(market.dates)) == 3


def test_window_rolls_forward_without_redownloading_or_deleting_the_first_day(ready, monkeypatch):
    from app.services.stock_prepare import view

    market, _, calls = ready
    # The fixture uses three sessions in place of the production 420.
    previous = market.dates[-4:-1]
    status = market.status
    monkeypatch.setattr(market, 'status', lambda: {**status(), 'data_end': previous[-1]})
    rates.create(market)
    for _ in previous:
        advance()
    assert calls == previous[::-1]
    saved = rates.checked(previous)
    assert len(saved) == view(market)['covered'] == 3

    monkeypatch.setattr(market, 'status', status)
    market.snapshot = 'next-close'
    seed_head(market.snapshot)
    assert view(market)['covered'] == 2
    rates.create(market)
    assert advance()['status'] == 'succeeded'
    current = view(market)
    assert current['covered'] == current['total'] == 3
    assert rates.create(market)['cache_hit']
    assert calls == [*previous[::-1], DAY]
    assert rates.checked(previous) == saved
    assert store.read(SYMBOL, saved[previous[0]])['turnover_pct'] == 2.5013


@pytest.mark.parametrize('reason', ['identity', 'date', 'adjusted', 'duplicate', 'lot', 'turn'])
def test_wrong_market_units_or_unknown_never_admitted(ready, reason):
    market, _, _ = ready
    response = session(DAY)
    if reason == 'duplicate':
        response.append(response[0])
    else:
        col, value = {
            'identity': (1, 'sh.000818'),
            'date': (0, '2026-10-21'),
            'adjusted': (8, '1'),
            'lot': (6, '240'),
            'turn': (9, ''),
        }[reason]
        response[0][col] = value
    with pytest.raises(ValueError):
        store.reconcile(DAY, response, market.stock_daily_for_turnover(DAY))


@pytest.mark.parametrize('reason', ['pause', 'cancel', 'market', 'lease'])
def test_abort_before_admission(ready, monkeypatch, reason):
    market, _, _ = ready
    record = rates.create(market)

    def interrupted(day):
        if reason == 'market':
            seed_head('next')
        elif reason == 'lease':
            with connect() as db:
                db.execute("UPDATE job SET lease_owner='someone' WHERE job_id=?", (record['job_id'],))
        else:
            tasks.change_task(record['job_id'], reason)
        return session(day)

    monkeypatch.setattr(provider, 'collect', interrupted)
    with pytest.raises((tasks.TaskPaused, tasks.TaskCancelled, ValueError)):
        advance()
    assert not rates.receipts([DAY])


def test_interactive_charts_and_due_tasks_precede_background(ready):
    market, client, calls = ready
    job = rates.create(market)
    assert tasks.claim_next('timed-first', defer_preparation=True) is None
    from app.services import stock_tape

    foreground = stock_tape.create(market, SYMBOL, DAY, 'notices')
    assert tasks.claim_next('worker')['job_id'] == foreground['job_id']
    tasks.finish(foreground['job_id'], 'cancelled')
    assert tasks.claim_next('worker')['job_id'] == job['job_id']
    assert not calls


def test_recent_gap_retries_after_four_good_days_before_older_history(ready, monkeypatch):
    market, _, calls = ready
    monkeypatch.setattr(rates, 'HISTORY', 7)

    def request(day):
        calls.append(day)
        if len(calls) == 1:
            raise ValueError('暂时无数据')
        return session(day)

    monkeypatch.setattr(provider, 'collect', request)
    rates.create(market)
    for _ in range(7):
        assert advance()['status'] == 'queued'
    assert calls[:6] == market.dates[-5:][::-1] + [DAY]
    assert advance()['status'] == 'succeeded'
    assert len(rates.checked(market.dates)) == 7


def test_transport_failure_is_bounded_and_does_not_publish(ready, monkeypatch):
    market, _, calls = ready
    monkeypatch.setattr(rates, 'HISTORY', 10)

    def request(day):
        calls.append(day)
        raise ValueError('来源不可用')

    monkeypatch.setattr(provider, 'collect', request)
    rates.create(market)
    for _ in range(3):
        assert advance()['status'] == 'queued'
    assert advance()['status'] == 'partial'
    assert calls == market.dates[-4:][::-1]
    assert not rates.checked(market.dates)
    assert not tasks.claim_next('worker')


@pytest.mark.parametrize(
    'fault', ['none', 'missing', 'altered', 'missing-original', 'altered-original', 'generation']
)
def test_optional_security_lookup_never_substitutes_for_originals(ready, monkeypatch, fault):
    market, _, calls = ready
    monkeypatch.setattr(store, 'GROUP_SIZE', 3)
    rates.create(market)
    for _ in range(3):
        advance()
    originals = rates.receipts(market.dates)
    assert len(originals) == 3
    proof, dates = next(rates._lookups(originals))
    assert set(originals) == dates
    index = store._path(proof['sha256'])
    day = store._path(originals[DAY]['sha256'])
    if fault in ('missing', 'missing-original'):
        (day if fault.endswith('original') else index).unlink()
    elif fault in ('altered', 'altered-original'):
        (day if fault.endswith('original') else index).write_bytes(b'damaged')
    elif fault == 'generation':
        market.stock[DAY]['close'] = 10.05
    else:
        monkeypatch.setattr(store, 'read', lambda *a, **k: pytest.fail('索引已命中，不应解析整日原件'))
    rows, sources, issue = rates.stock_rows(SYMBOL, market.dates[-2:])
    assert rows.keys() == sources.keys()
    assert {r['turnover_pct'] for r in rows.values()} == {2.5013}
    if fault.endswith('original'):
        assert DAY not in rows and len(rows) == 1 and issue
    else:
        assert len(rows) == 2 and not issue and rows[DAY]['volume'] == 24000
    if fault == 'generation':
        from app.services.stock_tape import read

        result = read(market, SYMBOL, DAY)
        assert 'reason' in result['chips']['days'][-1]
    assert not rates.stock_rows('600519.SH', market.dates)[0]
    assert len(calls) == 3


def test_lookup_failure_does_not_downgrade_accepted_day(ready, monkeypatch):
    market, _, calls = ready
    monkeypatch.setattr(store, 'GROUP_SIZE', 2)

    def broken(*_):
        raise ValueError('索引损坏')

    monkeypatch.setattr(store, 'build_lookup', broken)
    rates.create(market)
    for _ in range(2):
        advance()
    assert advance()['status'] == 'succeeded'
    assert len(rates.stock_rows(SYMBOL, market.dates)[0]) == 3
    assert not list(rates._lookups(rates.receipts(market.dates)))
    assert len(calls) == 3


def test_denial_stops_at_first_new_gap_and_preserves_prior_days(ready, monkeypatch):
    import app.core
    from fastapi import HTTPException
    from app.services import stock_prepare
    from test_stock_tape import PATH

    market, client, calls = ready
    monkeypatch.setattr(app.core, 'get_market', lambda: market)
    clock = [1_800_000_000_000]
    monkeypatch.setattr(access, 'now_ms', lambda: clock[0])
    original = provider.collect
    task = rates.create(market, 'one-window')
    assert advance()['status'] == 'queued'
    saved = rates.checked([DAY])
    assert len(saved) == 1

    def denied(d):
        calls.append(d)
        access.record_denial()
        raise access.AccessDenied()

    monkeypatch.setattr(provider, 'collect', denied)
    assert advance()['status'] == 'partial'
    assert calls == [DAY, market.dates[-2]]
    assert not tasks.claim_next('worker') and rates.checked(market.dates) == saved
    assert rates.create(market, 'one-window')['job_id'] == task['job_id']
    for uri in ('/prepare', '/prepare?verify=true'):
        data = client.get(PATH + uri).json()
        assert data['covered'] == 1 and data['missing_days'] == market.dates[-3:-1][::-1]
        assert data['turnover_restriction']['code'] == access.CODE
        assert access.CODE in data['jobs']['turnover']['message']
    reply = client.post(PATH + '/prepare', json={'scope': 'turnover'})
    assert reply.status_code == 409 and access.CODE in reply.text
    with pytest.raises(HTTPException) as exc:
        tasks.change_task(task['job_id'], 'retry')
    assert exc.value.status_code == 409 and not tasks.claim_next('worker')
    clock[0] += access.QUIET_MS
    monkeypatch.setattr(provider, 'collect', lambda day, **kw: original(day))
    assert stock_prepare.view(market)['turnover_restriction']['can_verify']
    assert not tasks.claim_next('worker')
    with pytest.raises(HTTPException):
        rates.create(market)
    assert client.post(PATH + '/prepare', json={'scope': 'turnover_probe'}).status_code == 200
    advance()
    assert calls[-1] == market.dates[-3]
    assert not access.restriction()
    assert advance()['status'] == 'succeeded'
    data = stock_prepare.view(market)
    assert data['missing_days'] == [] and data['covered'] == 3 and calls.count(DAY) == 1
    access.record_denial()
    assert rates.create(market)['cache_hit']
    assert not stock_prepare.view(market)['turnover_restriction']


def test_access_cooldown_preserves_user_pause_and_other_sources(ready):
    from fastapi import HTTPException
    from app.services import stock_tape

    market, _, calls = ready
    task = rates.create(market)
    tasks.change_task(task['job_id'], 'pause')
    access.record_denial()
    with pytest.raises(HTTPException, match='10001011'):
        tasks.change_task(task['job_id'], 'resume')
    assert tasks.task_view(task['job_id'])['status'] == 'paused'
    assert tasks.change_task(task['job_id'], 'cancel')['status'] == 'cancelled'
    notices = stock_tape.create(market, SYMBOL, DAY, 'notices')
    assert tasks.claim_next('reader')['job_id'] == notices['job_id'] and not calls


def test_denial_recovery_requires_one_reconciled_day_before_any_other_date(ready, monkeypatch):
    market, _, calls = ready
    clock = [1_810_000_000_000]
    monkeypatch.setattr(access, 'now_ms', lambda: clock[0])
    access.record_denial()
    clock[0] += access.QUIET_MS

    def wrong_day(day, *, probe):
        calls.append((day, probe))
        return session(DAY)

    monkeypatch.setattr(provider, 'collect', wrong_day)
    rates.create(market, verify_access=True)
    assert advance()['status'] == 'partial'
    assert calls == [(market.dates[-3], clock[0] - access.QUIET_MS)]
    assert not tasks.claim_next('worker')
    assert not rates.checked(market.dates)
    assert access.restriction()['can_verify']


def test_manual_fourth_success_at_end_unblocks_one_retry(ready, monkeypatch):
    market, _, calls = ready
    monkeypatch.setattr(rates, 'HISTORY', 5)
    def fetch(stamp):
        calls.append(stamp)
        return [] if len(calls) == 1 else session(stamp)
    monkeypatch.setattr(provider, 'collect', fetch)
    rates.create(market)
    for _ in range(5):
        assert advance()['status'] == 'queued'
    assert advance()['status'] == 'succeeded'
    assert calls == market.dates[-5:][::-1] + [DAY]
    assert not tasks.claim_next('idle')


def test_broad_response_with_contradictory_quotes_is_not_a_recovery(ready):
    market, _, _ = ready
    local = market.stock_daily_for_turnover(DAY)
    other = local.assign(instrument_id='600519.SH')
    rows = session(DAY)
    rows[1] = [DAY, 'sh.600519', '8', '8', '8', '8', '24000', '240000', '3', '2.5', '1']
    with pytest.raises(ValueError, match='核验通过不足') as exc:
        store.reconcile(DAY, rows, pd.concat([local, other]))
    assert not isinstance(exc.value, store.IncompleteDay)
    with pytest.raises(ValueError, match='沪深证券') as bad:
        store.reconcile(DAY, [rows[1]], local)
    assert not isinstance(bad.value, store.IncompleteDay)
