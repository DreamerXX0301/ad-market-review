"""On-demand history for cross-day display only. The test transport never opens a network."""
from __future__ import annotations

import gzip
import json
from copy import deepcopy

import httpx
import pytest

from app.adapters import stock_extended as source
from app.services import stock_prepare, stock_study as study, stock_view_cache as cache, task_service as tasks
from test_platform import isolated as isolated
from test_stock_extended import fetch, raw
from test_stock_session import STORAGE, read as single, request as single_request, run, user as user
from test_stock_tape import PARAMS, PATH, DAY, SYMBOL, local as local, create, consume, seed_head

URL = PATH + '/studies'


def read(client, day=DAY):
    response = client.get(URL, params={**PARAMS, 'date': day})
    assert response.status_code == 200, response.text
    assert response.headers['cache-control'] == 'no-store'
    return response.json()


def request(client, market, day=DAY, **override):
    return client.post(URL, json={**PARAMS, 'date': day, 'snapshot_id': market.snapshot, 'trigger': 'manual', **override})


@pytest.fixture
def group(user, monkeypatch):
    market, client, hits = user
    monkeypatch.setattr(study, 'get_market', lambda: market)
    queries, omit = [], set()

    def fixture(symbol, dates, count, *, guard, single=False, study=False):
        assert symbol == SYMBOL
        queries.append((dates, count, single, study))

        def reply(request):
            assert request.url.params['datalen'] == str(count)
            return httpx.Response(200, json=[r for day in market.dates[-(count // 48):] if day not in omit
                                             for r in raw(day)])

        return fetch(symbol, dates, count, guard=guard, single=single, study=study,
                     transport=httpx.MockTransport(reply))

    monkeypatch.setattr(source, 'collect', fixture)
    return market, client, hits, queries, omit


def test_status_read_count_is_independent_of_calendar_length(group, monkeypatch):
    market, client, _, queries, _ = group
    original, calls = market.status, []
    monkeypatch.setattr(market, 'status', lambda: calls.append(1) or original())
    assert len(read(client)['eligible']) == 29
    assert len(calls) < 20 and not queries


def test_nine_extra_days_one_call_manual_or_opt_in_across_timeframes(group):
    market, client, hits, queries, _ = group
    create(client, 'minutes')
    assert consume()['status'] == 'succeeded'
    hits.clear()
    dates = market.dates[-29:]
    value = read(client)
    assert value['dates'] == dates and value['eligible'] == dates[:9] and value['sessions'] == []
    assert not value['can_auto'] and request(client, market, trigger='open').status_code == 409
    assert not queries and not hits and not tasks.claim_next('worker')
    stock_prepare.save({'on_open': True, 'after_close': False})
    upfront = client.get(PATH, params=PARAMS).json()
    assert read(client)['can_auto']
    a = request(client, market, trigger='open').json()
    assert request(client, market).json()['job_id'] == a['job_id']
    assert not queries
    assert run(study.OPERATION)['status'] == 'succeeded'
    value = read(client)
    assert [s['date'] for s in value['sessions']] == dates[:9]
    assert all(s['expires_ms'] and len(s['bars']) == 48 and s['previous_close'] == 10 for s in value['sessions'])
    assert not value['eligible'] and not value['can_auto']
    assert request(client, market).json()['cache_hit']
    assert queries == [(dates[:9], 1440, False, True)] and not hits
    assert client.get(PATH, params=PARAMS).json() == upfront
    proof, = cache._directory('history').glob('*.gz')
    saved = json.loads(gzip.decompress(proof.read_bytes()))
    assert saved['dates'] == dates[:9] and len(saved['rows']) == 9 * 48
    assert len(single(client, dates[0], '09:45')['points']) == 3
    assert single_request(client, market, dates[0]).json()['cache_hit']
    assert len(queries) == 1
    assert client.get(STORAGE).json()['receipts']['jobs'] == 1


def test_fill_disjoint_gaps_reuses_single_stock_day_and_never_relabels_as_official(group):
    market, client, hits, queries, omit = group
    dates = market.dates[-29:]
    selected = dates[2]
    single_request(client, market, selected)
    assert run()['status'] == 'succeeded'
    assert [s['date'] for s in read(client)['sessions']] == [selected]
    omitted = dates[16]
    omit.add(omitted)
    market.stock[dates[4]]['high'] = 12
    market.stock[dates[21]]['corporate_action'] = True
    request(client, market)
    assert run(study.OPERATION)['status'] == 'partial'
    assert len(queries) == 2 and selected not in queries[1][0]
    view = read(client)
    assert view['eligible'] == [dates[4], omitted] and not view['can_auto']
    sessions = {s['date']: s for s in view['sessions']}
    assert len(sessions) == 27 and sessions[dates[21]]['previous_close'] is None
    assert not client.get(PATH, params=PARAMS).json()['m5']['available']
    assert not hits and not tasks.claim_next('worker')
    omit.clear()
    market.stock[dates[4]]['high'] = 11
    assert request(client, market).status_code == 200
    assert run(study.OPERATION)['status'] == 'succeeded'
    assert queries[-1][0] == [dates[4], omitted] and len(read(client)['sessions']) == 29
    assert client.get(STORAGE).json()['history']['count'] == 3
    assert single(client, selected)['resolution'] == 5


def test_recovered_study_day_is_reused_after_single_day_file_was_cleared(group):
    market, client, hits, queries, _ = group
    selected = market.dates[-24]
    assert single_request(client, market, selected).status_code == 200
    assert run()['status'] == 'succeeded'
    assert single(client, selected)['resolution'] == 5
    assert cache.trim('history', through=cache.now_ms()) == 1
    assert single(client, selected)['can_lookup']
    assert request(client, market).status_code == 200
    assert run(study.OPERATION)['status'] == 'succeeded'
    view = single(client, selected, '09:45')
    assert view['origin'] == 'history' and view['resolution'] == 5
    assert [p['time'] for p in view['points']] == ['09:35', '09:40', '09:45']
    assert not view['can_lookup'] and single_request(client, market, selected).json()['cache_hit']
    assert len(queries) == 2 and not hits and not tasks.claim_next('worker')
    market.stock[selected]['high'] = 12
    assert not single(client, selected)['points']


def test_queued_single_day_uses_study_completed_while_waiting(group):
    market, client, hits, queries, _ = group
    selected = market.dates[-24]
    assert request(client, market).status_code == 200
    assert single_request(client, market, selected).status_code == 200
    assert run(study.OPERATION)['status'] == 'succeeded'
    assert run()['status'] == 'succeeded'
    assert len(queries) == 1 and not hits
    assert len(single(client, selected)['points']) == 48
    assert client.get(STORAGE).json()['history']['count'] == 1


def test_lookback_never_fetches_an_older_or_unapproved_range(group):
    market, client, _, queries, _ = group
    requested = market.dates[-25]
    assert read(client, requested)['eligible'] == market.dates[-40:-24]
    assert request(client, market, requested).status_code == 200
    assert run(study.OPERATION)['status'] == 'succeeded'
    assert queries == [(market.dates[-40:-24], 1968, False, True)]
    assert [s['date'] for s in read(client, requested)['sessions']] == market.dates[-40:-24]
    assert request(client, market, market.dates[-41]).json()['cache_hit']
    assert not read(client, market.dates[-41])['sessions']
    assert request(client, market, days=40).status_code == 422
    assert request(client, market, snapshot_id='elsewhere').status_code == 409
    assert not tasks.claim_next('worker')


@pytest.mark.parametrize('change', ['same', 'disable', 'reenable'])
def test_legacy_explicit_switch_without_separate_id_is_checked_at_execution(group, change):
    market, client, _, queries, _ = group
    stock_prepare.save({'on_open': True, 'after_close': False})
    with study.connect() as db:
        db.execute("UPDATE platform_setting SET value_json=json_remove(value_json,'$.open_id') WHERE key=?",
                   (stock_prepare.OPTIONS,))
    assert stock_prepare.options()['open_id'] is None and read(client)['can_auto']
    result = request(client, market, trigger='open')
    assert result.status_code == 200 and result.json()['parameters']['open_id'] is None
    if change == 'same':
        assert run(study.OPERATION)['status'] == 'succeeded'
        assert len(queries) == 1 and len(read(client)['sessions']) == 29
        return
    stock_prepare.save({'on_open': False, 'after_close': False})
    if change == 'reenable':
        stock_prepare.save({'on_open': True, 'after_close': False})
    with pytest.raises(ValueError, match='授权'):
        run(study.OPERATION)
    assert not queries


def test_replaced_grant_blocks_queued_automatic_work(group):
    market, client, _, queries, _ = group
    for enabled in [True, False, True]:
        stock_prepare.save({'on_open': enabled, 'after_close': False})
        if enabled and not read(client)['task']:
            request(client, market, trigger='open')
    with pytest.raises(ValueError, match='授权'):
        run(study.OPERATION)
    assert not queries


def test_study_cache_across_close_never_outlives_its_evidence(group, monkeypatch):
    market, client, _, queries, _ = group
    assert request(client, market).status_code == 200
    assert run(study.OPERATION)['status'] == 'succeeded'
    original = read(client)
    assert len(original['sessions']) == 29
    next_day = '2026-10-21'
    market.dates.append(next_day)
    market.stock[next_day] = {**market.stock[DAY], 'date': next_day}
    before = market.status
    market.snapshot = 'next-generation'
    monkeypatch.setattr(market, 'status', lambda: {**before(), 'data_end': next_day})
    seed_head(market.snapshot)
    after = read(client, next_day)
    assert len(after['sessions']) == 28 and after['eligible'] == [next_day]
    assert original['sessions'][1:] == after['sessions']
    market.stock[DAY]['close'] = 10.01
    assert read(client, next_day)['eligible'] == [DAY, next_day]
    path, = cache._directory('history').glob('*.gz')
    path.write_bytes(b'bad gzip')
    assert not read(client, next_day)['sessions'] and len(queries) == 1


@pytest.mark.parametrize('case', ['volume', 'future', 'oversized', 'symbol', 'cancel'])
def test_unverified_study_responses_never_reach_the_plot(group, case, monkeypatch):
    market, client, _, queries, _ = group
    original = source.collect
    job = request(client, market).json()['job_id']

    def bad(*args, **kwargs):
        value = deepcopy(original(*args, **kwargs))
        if case == 'cancel':
            tasks.change_task(job, 'cancel')
        elif case == 'volume':
            for r in value['rows']:
                r['volume'] = 1
        elif case == 'future':
            value['dates'].append('2099-12-30')
        elif case == 'oversized':
            value['query']['datalen'] += 48
        else:
            value['query']['symbol'] = 'sz000002'
        return value

    monkeypatch.setattr(source, 'collect', bad)
    if case == 'cancel':
        with pytest.raises(tasks.TaskCancelled):
            run(study.OPERATION)
    else:
        assert run(study.OPERATION)['status'] == 'partial'
    assert len(queries) == 1 and not read(client)['sessions']
    assert client.get(STORAGE).json()['history']['count'] == 0
