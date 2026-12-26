"""Cross-session charts, date-scoped automatic requests and opt-in preparation."""

from datetime import datetime
import json

import httpx
import pytest

from app import worker
from app.adapters import baostock_public, stock_tape as provider
from app.adapters.providers import ProviderError
from app.analytics.stock_tape import slots
from app.core import connect, dumps
from app.services import stock_prepare as prep, stock_tape as tape, task_service as tasks
from app.services.sync_clock import CHINA
from test_stock_tape import DAY, SYMBOL, PARAMS, PATH, local as local, create, consume, quotes, rates, trends
from test_platform import isolated as isolated

OPTIONS = {'on_open': True, 'after_close': True}


def open_chart(client, market, day=DAY):
    return create(client, 'chart', date=day, trigger='open', snapshot_id=market.snapshot)


def read(client, day=DAY):
    response = client.get(PATH, params={**PARAMS, 'date': day})
    assert response.status_code == 200
    return response.json()


def enable(client):
    response = client.post(PATH + '/settings', json=OPTIONS)
    assert response.status_code == 200 and response.json() == OPTIONS


def test_read_never_enqueues_open_requires_opt_in_and_no_notices(local):
    market, client, hits = local
    assert not read(client)['opening']['enabled']
    assert open_chart(client, market).status_code == 403
    assert not prep.freeze()
    enable(client)
    assert prep.freeze()['version'] == prep.FOCUS
    assert create(client, 'chart', trigger='open', snapshot_id='older').status_code == 422
    value = read(client)
    assert value['opening'] == {'enabled': True, 'missing': ['m1', 'm5', 'intraday', 'chips']}
    assert value['task'] is None and not hits
    first = open_chart(client, market).json()
    assert first['parameters']['scope'] == 'chart'
    assert open_chart(client, market).json().get('cache_hit')
    assert consume()['status'] == 'succeeded'
    assert hits == ['m1', 'm5', 'intraday', 'chips']
    value = read(client)
    assert not value['notices']['available']
    assert value['chips']['days'][-1]['turnover_pct'] == 2.5
    assert not value['opening']['missing']
    assert open_chart(client, market).json().get('cache_hit')
    assert not tasks.claim_next('worker')


@pytest.mark.parametrize('bad_close', ['absent', 'wrong_basis', 'no_volume'])
def test_open_never_requests_an_unverifiable_close(local, bad_close):
    market, client, hits = local
    enable(client)
    if bad_close == 'absent':
        del market.stock[DAY]
    elif bad_close == 'wrong_basis':
        market.stock[DAY]['price_basis'] = 'qfq'
    else:
        market.stock[DAY]['volume'] = 0
    assert read(client)['opening'] == {'enabled': True, 'missing': []}
    assert open_chart(client, market).json()['cache_hit']
    assert not hits and not tasks.claim_next('worker')
    assert read(client, market.dates[-2])['opening']['missing']


def test_earlier_view_reuses_clipped_inputs_no_later_price_or_announcement(local):
    market, client, hits = local
    create(client)
    consume()
    enable(client)
    earlier = market.dates[-3]
    market.stock[DAY]['amount'] *= 4
    result = read(client, earlier)
    assert not result['task'] and not result['opening']['missing']
    assert len(result['m5']['sessions']) == 18
    assert len(result['intraday']['sessions']) == 3
    assert all(s['date'] <= earlier for key in ['m5', 'intraday'] for s in result[key]['sessions'])
    assert result['chips']['complete'] and result['chips']['verified'] == 210
    assert len(result['chips']['days']) == 420
    assert result['chips']['days'][-1]['date'] == earlier
    assert 'reason' in result['chips']['days'][0]
    assert not result['m1']['available'] and not result['notices']['available']
    assert client.post(PATH + '/jobs', json={**PARAMS, 'date': earlier, 'scope': 'chips'}).json()['cache_hit']
    assert open_chart(client, market, earlier).json()['cache_hit']
    assert len(hits) == 5 and not tasks.claim_next('worker')


@pytest.mark.parametrize('stop', ['pause', 'cancel', 'disable', 'failure'])
def test_stops_and_unavailable_do_not_spin(local, monkeypatch, stop):
    market, client, hits = local
    enable(client)
    job = open_chart(client, market).json()
    if stop == 'disable':
        prep.save({'on_open': False, 'after_close': False})
        with pytest.raises(ValueError, match='已关闭'):
            consume()
        assert not hits and not prep.freeze()
        return
    if stop == 'failure':
        collect = provider.collect

        def missing(symbol, day, field, **kw):
            if field == 'm1':
                raise ProviderError('无一分钟')
            return collect(symbol, day, field, **kw)

        monkeypatch.setattr(provider, 'collect', missing)
        assert consume()['status'] == 'partial'
    else:
        tasks.change_task(job['job_id'], stop)
    assert not read(client)['opening']['missing']
    assert open_chart(client, market).json()['cache_hit']
    assert not tasks.claim_next('worker')


def test_preceding_day_uses_only_missing_rows_and_merges_receipts(local, monkeypatch):
    market, client, hits = local
    prior = market.dates[-2]

    def quotes_for(symbol, day, field, *, guard, window=None):
        guard()
        hits.append((field, window))
        end = market.dates.index(day)
        days = market.dates[: end + 1]
        if window:
            days = [d for d in days if window[0] <= d <= window[1]]
        if field == 'intraday':
            return trends(days[-5:])
        if field == 'm1':
            return quotes(1, day)
        if field == 'm5':
            result = quotes(5, day)
            result['data']['klines'] = [l for d in days[-20:] for l in quotes(5, d)['data']['klines']]
            return result
        data = rates(market)
        data['data']['klines'] = [f'{d},10,10,11,9,240,240000,0,0,0,2.5' for d in days[-420:]]
        return data

    monkeypatch.setattr(provider, 'collect', quotes_for)
    for scope in ['minutes', 'chips']:
        create(client, scope, date=prior)
        assert consume()['status'] == 'succeeded'
    hits.clear()
    enable(client)
    assert read(client)['chips']['verified'] == 209
    open_chart(client, market)
    assert consume()['status'] == 'succeeded'
    assert hits == [('m1', None), ('m5', [DAY, DAY, 1]), ('intraday', [DAY, DAY, 1]), ('chips', [DAY, DAY, 1])]
    result = read(client)
    for field, count in [('m5', 20), ('intraday', 5), ('chips', 420)]:
        field = result[field]
        assert field['complete'] and field['objects'] == 2
        assert len(field.get('sessions', field.get('days'))) == count
    assert result['chips']['verified'] == 210 and not result['opening']['missing']


def test_explicit_increment_transport_is_tightly_bounded():
    calls = []

    def receive(request):
        calls.append(request.url.params)
        return httpx.Response(200, json=quotes(5))

    for field in ['m5', 'chips', 'intraday']:
        provider.collect(
            SYMBOL, DAY, field, guard=lambda: None, window=[DAY, DAY, 1], transport=httpx.MockTransport(receive)
        )
    assert calls[0]['beg'] == calls[0]['end'] == '20261020'
    assert calls[0]['lmt'] == '48' and calls[1]['lmt'] == '1' and calls[2]['ndays'] == '1'
    with pytest.raises(ValueError):
        provider.slice_spec(SYMBOL, DAY, 'm5', [DAY, DAY, 21])


def test_baostock_five_minute_fallback_saves_shares_rejects_wrong_day(local, monkeypatch):
    market, client, hits = local
    collect = provider.collect

    def unavailable(symbol, day, field, **kw):
        if field == 'm5':
            raise ProviderError('公开来源窗口无 5 分钟柱')
        return collect(symbol, day, field, **kw)

    monkeypatch.setattr(provider, 'collect', unavailable)

    def history(start, *, symbol, end):
        assert symbol == SYMBOL and start == market.dates[-20] and end == DAY
        return [
            [
                d,
                d.replace('-', '') + t.replace(':', '') + '00000',
                'sz.000818',
                '10',
                '11',
                '9',
                '10',
                '500',
                '5000',
                '3',
            ]
            for d in market.dates[-20:]
            for t in slots(5)
        ]

    monkeypatch.setattr(baostock_public, 'collect', history)
    create(client, 'minutes')
    assert consume()['status'] == 'succeeded'
    data = read(client)['m5']
    assert data['source'] == 'BaoStock' and len(data['sessions']) == 20
    assert data['sessions'][-1]['bars'][0]['volume'] == 500
    assert not data['sessions'][-1]['volume_delta']
    assert read(client, market.dates[-3])['m5']['sessions'][-1]['date'] == market.dates[-3]


def test_focus_owned_roster_and_independent_receipts(local, monkeypatch):
    market, client, hits = local
    monkeypatch.setattr(prep, 'get_market', lambda: market)
    payload = {'scope': 'focus', 'request_key': 'focus-test'}
    assert client.post(PATH + '/prepare', json=payload).json()['empty']
    assert client.post(PATH + '/prepare', json={**payload, 'symbols': [SYMBOL]}).status_code == 422
    with connect() as db:
        db.execute(
            'INSERT INTO core_manual_pool_revision VALUES(1,1,?)',
            (dumps({'items': [{'instrument_id': SYMBOL}], 'groups': []}),),
        )
        db.execute(
            """INSERT INTO watchlist_item(instrument_id,source_kind,source_name,
            added_business_date,event_basis_json,created_at_ms) VALUES(?,'stock','手动',?,'{}',12)""",
            (SYMBOL, DAY),
        )
    response = client.post(PATH + '/prepare', json=payload).json()
    assert response['parameters']['symbols'] == [SYMBOL] and not hits
    assert prep.view(market)['focus_total'] == 1
    job = tasks.claim_next('worker')
    worker.dispatch(job)
    assert tasks.task_view(job['job_id'])['status'] == 'succeeded'
    result = read(client)
    assert result['m1']['complete'] and result['chips']['complete']
    assert not result['task'] and not result['notices']['available']
    assert client.post(PATH + '/prepare', json=payload).json()['job_id'] == job['job_id']
    assert hits == ['m1', 'm5', 'intraday', 'chips']
    assert prep.view(market)['focus_progress'] == {'planned': 1, 'checked': 1, 'complete': 1}
    assert prep.focus(market, 'new-request')['cache_hit']
    assert not tasks.claim_next('worker')


def test_focus_cancelled_retains_real_counts_and_new_request_only_checks_remaining(local, monkeypatch):
    market, client, hits = local
    monkeypatch.setattr(prep, 'get_market', lambda: market)
    members = [SYMBOL, '000158.SZ', '600410.SH']
    monkeypatch.setattr(prep, '_roster', lambda db, day: members)
    task = prep.focus(market)
    assert prep.view(market)['focus_progress'] == {'planned': 3, 'checked': 0, 'complete': 0}
    worker.dispatch(tasks.claim_next('worker'))
    tasks.change_task(task['job_id'], 'cancel')
    assert prep.view(market)['focus_progress'] == {'planned': 3, 'checked': 1, 'complete': 1}
    assert tasks.claim_next('no-auto') is None
    next_job = prep.focus(market, 'explicit')
    assert next_job['parameters']['symbols'] == members[1:]
    members[0] = '300001.SZ'
    assert prep.view(market)['focus_progress']['checked'] == 0
    members[0] = SYMBOL
    market.snapshot = 'different'
    assert prep.view(market)['focus_progress']['checked'] == 0


def test_after_close_requires_original_opt_in_completed_day_and_current_grant(local, monkeypatch):
    market, client, hits = local
    monkeypatch.setattr(prep, 'get_market', lambda: market)
    enable(client)
    token = prep.freeze()
    token.pop('backup')
    token.pop('schedule')  # An already frozen legacy increment.
    monkeypatch.setattr(prep, 'now_china', lambda: datetime(2026, 10, 20, 18, tzinfo=CHINA))
    params = {
        prep.MARKER: token,
        'workspace_followup_version': 'after-data-chain-v1',
        'sync_completion_date': DAY,
    }
    root = tasks.create_task('increment', params)
    row_id = root['job_id']
    with connect() as db:
        root = dict(db.execute('SELECT * FROM job WHERE job_id=?', (row_id,)).fetchone())
    with pytest.raises(ValueError):
        prep.after_sync(root)
    tasks.finish(row_id)
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        tasks.append_event(db, row_id, 'workspace_followup_completed', '已交付', details={'target_date': DAY})
    prep.after_sync(root)
    prep.after_sync(root)
    job = tasks.claim_next('worker')
    assert json.loads(job['parameters_json'])['days'] == [DAY]
    assert not hits
    prep.save({'on_open': True, 'after_close': False})
    with connect() as db, pytest.raises(ValueError):
        prep.require_grant(db, {**token, 'root': row_id}, DAY)
    enable(client)
    assert token != prep.freeze()
    with connect() as db, pytest.raises(ValueError):
        prep.require_grant(db, {**token, 'root': row_id}, DAY)
    assert not hits


def test_revoke_then_enable_does_not_resume_old_open_request(local):
    market, client, hits = local
    enable(client)
    open_chart(client, market)
    prep.save({'on_open': False, 'after_close': True})
    enable(client)
    with pytest.raises(ValueError, match='授权已更换'):
        consume()
    assert not hits


@pytest.mark.parametrize('available', [True, False])
def test_missing_last_minute_day_does_not_discard_valid_history(local, monkeypatch, available):
    market, client, hits = local
    collect = provider.collect

    def truncated(symbol, day, field, **kw):
        result = collect(symbol, day, field, **kw)
        if field == 'm5':
            result['data']['klines'] = result['data']['klines'][:-48]
        return result

    fallback = []

    def history(start, *, symbol, end):
        fallback.append((start, symbol, end))
        if not available:
            raise ProviderError('最后一日缺档')
        return [
            [
                end,
                end.replace('-', '') + t.replace(':', '') + '00000',
                'sz.000818',
                '10',
                '11',
                '9',
                '10',
                '500',
                '5000',
                '3',
            ]
            for t in slots(5)
        ]

    monkeypatch.setattr(provider, 'collect', truncated)
    monkeypatch.setattr(baostock_public, 'collect', history)
    create(client, 'minutes')
    assert consume()['status'] == ('succeeded' if available else 'partial')
    assert fallback == [(DAY, SYMBOL, DAY)]
    data = read(client)['m5']
    assert len(data['sessions']) == (20 if available else 19)
    assert data['sessions'][0]['source'] == '东方财富'
    assert data['sessions'][-1]['source'] == ('BaoStock' if available else '东方财富')
    enable(client)
    assert read(client)['opening']['missing'] == ['chips']
    open_chart(client, market)
    consume()
    assert hits == ['m1', 'm5', 'intraday', 'chips']


def test_one_day_automatic_preparation_precedes_focus_and_long_backfill(local):
    market, client, hits = local
    from app.services import stock_turnover

    long = stock_turnover.create(market)
    with connect() as db:
        db.execute(
            'INSERT INTO core_manual_pool_revision VALUES(1,1,?)',
            (dumps({'items': [{'instrument_id': SYMBOL}], 'groups': []}),),
        )
    focus = prep.focus(market)
    short = stock_turnover.create(market, grant={'root': 'test-order'})
    for expected in (short, focus, long):
        job = tasks.claim_next('worker')
        assert job['job_id'] == expected['job_id']
        tasks.finish(job['job_id'], 'cancelled')
    assert not hits


@pytest.mark.parametrize(
    'defect', ['none', 'suspension', 'future', 'incorrect-symbol', 'adjusted', 'in-hand', 'blank']
)
def test_baostock_daily_fallback_is_date_scoped_and_uses_raw_shares(local, monkeypatch, defect):
    market, client, hits = local

    def blocked(symbol, day, field, **kw):
        hits.append(field)
        raise ProviderError('日换手暂不可用')

    def daily_rows(start, *, symbol, end, daily):
        assert start == market.dates[-420] and end == DAY and symbol == SYMBOL and daily
        hits.append('fallback')
        rows = [
            [d, 'sz.000818', '10', '11', '9', '10', '24000', '240000', '3', '2.5341', '1']
            for d in market.dates[-420:]
        ]
        if defect != 'none':
            at, bad = {
                'suspension': (10, '0'),
                'future': (0, '2026-10-21'),
                'incorrect-symbol': (1, 'sh.000818'),
                'adjusted': (8, '1'),
                'in-hand': (6, '240'),
                'blank': (9, ''),
            }[defect]
            rows[-1][at] = bad
        return rows

    monkeypatch.setattr(provider, 'collect', blocked)
    monkeypatch.setattr(baostock_public, 'collect', daily_rows)
    create(client, 'chips')
    assert consume()['status'] == ('succeeded' if defect == 'none' else 'partial')
    assert hits == ['chips', 'fallback']
    value = read(client)['chips']
    if defect == 'none':
        assert value['source'] == 'BaoStock' and value['days'][-1]['turnover_pct'] == 2.5341
        assert read(client, market.dates[-7])['chips']['complete']
    elif defect in ('suspension', 'in-hand', 'blank'):
        assert value['verified'] == 209 and 'reason' in value['days'][-1]
    else:
        assert not value['available']


def test_old_policy_never_expands_into_new_provider(local, monkeypatch):
    market, client, hits = local

    def blocked(*args, **kwargs):
        raise ProviderError('暂停')

    def unexpected(*args, **kwargs):
        pytest.fail('旧任务不能新增日线请求')

    monkeypatch.setattr(provider, 'collect', blocked)
    monkeypatch.setattr(baostock_public, 'collect', unexpected)
    job = tasks.create_task(
        'source_check',
        tape._plan(market, SYMBOL, DAY, 'chips', policy='stock-tape-gaps-v1'),
        target_date=DAY,
        request_key='frozen',
    )
    assert consume()['status'] == 'partial'
    assert create(client, 'chips', request_key='frozen').json()['job_id'] == job['job_id']


@pytest.mark.parametrize('revoked', [True, False])
def test_recovery_closes_finished_increment_gap_without_rescheduling(local, monkeypatch, revoked):
    from app.services import sync_workspace_followup as followup

    market, client, hits = local
    enable(client)
    monkeypatch.setattr(prep, 'get_market', lambda: market)
    monkeypatch.setattr(prep, 'now_china', lambda: datetime(2026, 10, 20, 18, tzinfo=CHINA))
    params = {prep.MARKER: prep.freeze(), followup.MARKER: followup.VERSION, 'sync_completion_date': DAY}
    params[prep.MARKER].pop('backup')
    params[prep.MARKER].pop('schedule')  # Preserve pre-schedule recovery semantics.
    root = tasks.create_task('increment', params)
    identifier = root['job_id']
    tasks.finish(identifier)
    with connect() as db:
        tasks.append_event(db, identifier, 'chain_authorized', '允许继续采集')
        tasks.append_event(db, identifier, followup.COMPLETE, '已交付', details={'target_date': DAY})
    if revoked:
        prep.save({'on_open': True, 'after_close': False})
    assert followup.recover() == [{'state': 'completed'}]
    assert followup.recover() == []
    assert followup.run(identifier) == {'state': 'completed'}
    with connect() as db:
        results = db.execute(
            'SELECT details_json FROM job_event WHERE job_id=? AND stage=?', (identifier, prep.DELIVERED)
        ).fetchall()
        assert len(results) == 1
        detail = json.loads(results[0][0])
        found = db.execute("SELECT job_id FROM job WHERE request_key LIKE 'chart-after-sync:%'").fetchall()
    assert not hits
    if revoked:
        assert not detail and not found
    else:
        assert detail == {'turnover': found[0][0], 'focus': 'empty'} and len(found) == 1
