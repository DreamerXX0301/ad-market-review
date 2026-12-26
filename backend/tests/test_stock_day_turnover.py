"""Isolated daily turnover jobs, scheduler, cross-source evidence and chart admission."""
from hashlib import sha256
import json

import httpx
from fastapi import HTTPException
import pytest

from app import worker
from app.adapters import baostock_access, day_turnover as upstream, free_turnover as feed
from app.adapters.providers import ProviderError
from app.analytics import day_turnover as check
from app.core import connect, now_ms
from app.services import stock_day_ledger as ledger, stock_day_turnover as batch
from app.services import stock_prepare as prep, stock_turnover as primary, task_service as tasks
from app.services import stock_market_ledger as history, stock_tape_objects as objects
from app.services.queue_admission import foreground_pending, idle_delay
from test_platform import isolated as isolated
from test_stock_tape import DAY, PATH, SYMBOL, local as local, seed_head
from test_stock_evening import register, same_day as same_day
from test_stock_prepare import read
from test_stock_market_turnover import SH, OTHER, plan as plan, step, start as old_start
from test_free_turnover import _quote, _sina


def cell(s):
    return dict(SECUCODE=s, SECURITY_CODE=s[:6], TRADE_DATE=DAY + ' 00:00:00', CLOSE_PRICE=10,
                NOTLIMITED_MARKETCAP_A=9600000, FREE_SHARES_A=960000, TOTAL_SHARES=1000000)


def envelope(rows, i=1, count=None):
    count = count or len(rows)
    payload = dict(code=0, success=True, result=dict(data=rows, pages=(count + upstream.SIZE - 1) // upstream.SIZE,
                                                   count=count))
    text = json.dumps(payload)
    return dict(params=upstream.params(DAY, i), text=text, sha256=sha256(text.encode()).hexdigest())


def valuation(names):
    return dict(provider=feed.VALUATION, day=DAY, pages=[envelope(list(map(cell, sorted(names))))])


def _trusted(universe, calendar, guard):
    guard()
    shares = {s: 960000 for s in universe.symbols}
    return dict(day=calendar[-2], previous=shares, listing={'shares': shares})


@pytest.fixture
def fresh(plan, monkeypatch):
    m, client = plan
    m.calls = []
    m.pages = []
    m.responses = {}
    m.values = None

    def fetch(day, *, guard):
        guard()
        assert day == DAY
        m.pages.append(day)
        return m.values or valuation(m.names)

    def quotes(symbols, *, guard):
        guard()
        m.calls.append(symbols)
        assert len(symbols) <= 40
        return {s: m.responses.get(s, _quote(s)) for s in symbols if m.responses.get(s, True)}

    monkeypatch.setattr(upstream, 'fetch', fetch)
    monkeypatch.setattr(feed, 'tencent', quotes)
    monkeypatch.setattr(batch, 'GAP_MS', 0)
    monkeypatch.setattr(batch.screen, 'collect', _trusted)
    return m, client


def body(client, key='day'):
    preview = client.get(PATH + '/day-turnover')
    assert preview.status_code == 200, preview.text
    return dict(scope='day_turnover', request_key=key, plan_hash=preview.json()['plan_hash'])


def start(client, key='day'):
    resp = client.post(PATH + '/prepare', json=body(client, key))
    assert resp.status_code == 200, resp.text
    return resp.json()['job_id']


def run(identifier):
    for _ in range(40):
        result = step(identifier)
        if result['status'] != 'queued':
            return result['status']
    pytest.fail('Did not finish the frozen roster')


def test_latest_only_priority_preview_scope_idempotence_and_readback(fresh, monkeypatch):
    m, client = fresh
    preview = client.get(PATH + '/day-turnover').json()
    assert preview == dict(plan_hash=preview['plan_hash'], total=3, priority=1, mode='fill', batch=40,
                           exceptions=20, as_of=DAY)
    params = body(client)
    for key in ('day', 'symbols', 'source_id', 'force', 'grant', 'mode'):
        assert client.post(PATH + '/prepare', json={**params, key: 'not allowed'}).status_code == 422
    assert client.post(PATH + '/prepare', json={**params, 'plan_hash': '1' * 64}).status_code == 409
    assert not m.calls and not m.pages
    job = start(client)
    assert client.post(PATH + '/prepare', json=params).json()['job_id'] == job
    assert client.post(PATH + '/prepare', json=body(client, 'competing')).status_code == 409
    assert step(job)['status'] == 'queued'
    assert m.pages == [DAY] and not m.calls
    assert not read(client)['chips']['available']
    assert prep.view(m)['day_turnover']['candidates'] == 3
    assert step(job)['status'] == 'queued'
    assert m.calls == [[SYMBOL, OTHER, SH]] and not m.hits
    assert prep.view(m)['covered'] == 416
    chip = read(client)['chips']['days'][-1]
    assert chip['date'] == DAY and chip['turnover_pct'] == 2.5
    assert chip['source'] == feed.TENCENT and chip['confirmed_by'] == feed.VALUATION
    assert step(job)['status'] == 'succeeded'
    view = prep.view(m, verify=True)
    assert view['covered'] == 417 and view['recent'] == 207 and view['matched'] == 3
    assert view['day_turnover']['compared'] == 3 and not view['day_turnover']['available']
    assert view['market_turnover']['supplemented'][0]['batch'] is True
    assert client.get(PATH + '/day-turnover').json() == {'cache_hit': True}
    assert client.post(PATH + '/prepare', json=params).json()['job_id'] == job
    assert DAY not in client.get(PATH + '/market-turnover').json()['days']
    assert read(client)['chips']['days'][-1] == chip
    assert not m.hits and len(m.calls) == 1
    with pytest.raises(HTTPException, match='最新缺口'):
        tasks.change_task(job, 'retry')
    monkeypatch.setattr(batch, 'hosted_site', lambda: True)
    assert client.get(PATH + '/day-turnover').status_code == 403
    assert client.post(PATH + '/prepare', json=params).status_code == 403


@pytest.mark.parametrize('corrupt', ['group', 'valuation', 'index'])
def test_changed_archive_never_accepted_on_cache_hit(fresh, corrupt):
    m, client = fresh
    job = start(client)
    assert run(job) == 'succeeded'
    assert read(client)['chips']['verified'] == 1
    with connect() as db:
        [proof] = ledger.stock_receipts(db, SYMBOL, [DAY])
        final = json.loads(db.execute('SELECT details_json FROM job_event WHERE job_id=? AND stage=?',
                                      (job, ledger.DONE)).fetchone()[0])
    ref = {'valuation': proof['valuation'], 'group': proof, 'index': final}[corrupt]
    objects.object_path(ref['sha256']).write_bytes(b'damaged')
    assert prep.view(m, verify=True)['covered'] == 416
    assert bool(read(client)['chips']['available']) == (corrupt == 'index')
    assert len(m.calls) == 1


@pytest.mark.parametrize('fault', ['zero', 'float', 'amount', 'venue', 'day', 'time', 'absent'])
def test_unusable_quote_one_targeted_exception_never_entire_sina(fresh, fault):
    m, client = fresh
    q = _quote()
    fields = q['quote'].split('~')
    if fault == 'zero':
        fields[38] = '0'
    if fault == 'float':
        fields[38] = 'nan'
    if fault == 'amount':
        fields[35] = '10/240/250000'
    if fault == 'day':
        fields[30] = '20261019161300'
    if fault == 'venue':
        q['code'] = 'sh' + SYMBOL[:6]
    if fault == 'time':
        fields[30] = '20261020145959'
    q['quote'] = '~'.join(fields)
    m.responses[SYMBOL] = q if fault != 'absent' else None
    job = start(client)
    assert run(job) == 'succeeded'
    assert m.hits == [(SYMBOL, [DAY])]
    assert read(client)['chips']['days'][-1]['source'] == feed.SINA
    assert not batch.gap_rows(job, 0)['rows']


def test_real_disagreement_is_not_voted_away_and_primary_can_return(fresh, monkeypatch):
    m, client = fresh
    m.responses[SYMBOL] = _quote(rate=2.51)
    job = start(client)
    assert run(job) == 'partial'
    assert not read(client)['chips']['available']
    assert m.hits == [(SYMBOL, [DAY])]
    assert prep.view(m)['covered'] == 416
    gaps = client.get(PATH + '/day-turnover/gaps', params={'job_id': job}).json()['rows']
    assert len(gaps) == 1 and gaps[0]['symbol'] == SYMBOL and '差异' in gaps[0]['reason']
    assert prep.view(m)['day_turnover']['conflicts'] == 1
    m.covered.add(DAY)
    assert batch.preview(m) == {'cache_hit': True}


def test_does_not_count_missing_venue_and_never_invents_stock(fresh):
    m, client = fresh
    m.names.extend(f'{n:06d}.SZ' for n in range(10, 60))
    m.responses[SH] = _quote(SH, rate=10.0)
    assert run(start(client)) == 'partial'
    assert prep.view(m)['covered'] == 416
    assert prep.view(m)['day_turnover']['matched'] == 52
    assert read(client)['chips']['verified'] == 1


def test_twenty_exception_cap_priority_overlap_and_gap_pagination(fresh):
    m, client = fresh
    m.names.extend(f'{n:06d}.SZ' for n in range(10, 60))
    for s in [SYMBOL] + m.names[3:25]:
        m.responses[s] = _quote(s, rate=1)
    job = start(client)
    assert run(job) == 'partial'
    assert m.calls[0][0] == SYMBOL and list(map(len, m.calls)) == [40, 13]
    assert len(m.hits) == 20 and m.hits[0] == (SYMBOL, [DAY])
    view = prep.view(m)['day_turnover']
    assert view['compared'] == 30 and view['reviewed'] == 20 and view['pending'] == 23
    assert view['checked'] == view['total'] == 53 and view['conflicts'] == 23
    page = batch.gap_rows(job, 0)
    assert len(page['rows']) == 20 and page['next'] == 20 and len(batch.gap_rows(job, 20)['rows']) == 3


def test_yield_pause_resume_day_integrity_and_cancelled_reuse(fresh, monkeypatch):
    m, client = fresh
    m.names.extend(f'{n:06d}.SZ' for n in range(10, 60))
    job = start(client)
    step(job)
    monkeypatch.setattr(batch, 'GAP_MS', 800)
    step(job)
    with connect() as db:
        assert not foreground_pending(db)
        assert 0 < idle_delay(db, now_ms()) <= .8
    assert not tasks.claim_next('ahead')
    monkeypatch.setattr(batch, 'GAP_MS', 0)
    tasks.change_task(job, 'pause')
    assert not tasks.claim_next('paused')
    assert read(client)['chips']['verified'] == 1
    tasks.change_task(job, 'resume')
    tasks.change_task(job, 'cancel')
    assert not tasks.claim_next('cancelled')
    result = start(client, 'new')
    assert run(result) == 'succeeded'
    assert [len(group) for group in m.calls] == [40, 13]
    assert prep.view(m)['day_turnover']['reused'] == 40
    assert prep.view(m, verify=True)['covered'] == 417


def test_audit_of_covered_day_is_read_only_and_not_repeatable(fresh):
    m, client = fresh
    assert run(old_start(client)) == 'succeeded'
    prior = read(client)['chips']
    assert batch.preview(m)['mode'] == 'audit'
    job = start(client)
    assert run(job) == 'succeeded'
    assert read(client)['chips'] == prior
    assert batch.preview(m) == {'cache_hit': True}
    assert prep.view(m)['covered'] == 420 and not prep.view(m)['day_turnover']['available']
    assert not m.calls and len(m.hits) == len(m.names)
    with connect() as db:
        assert not ledger.stock_receipts(db, SYMBOL, [DAY])


@pytest.mark.parametrize('failure', ['date', 'duplicate', 'count', 'missing', 'out-of-order', 'null', 'truncated',
                                     'envelope', 'wrong-request', 'sha'])
def test_day_page_guard(failure):
    rows = list(map(cell, sorted([SYMBOL, SH, OTHER])))
    if failure == 'date':
        rows[0]['TRADE_DATE'] = '2026-10-19 00:00:00'
    elif failure == 'duplicate':
        rows[-1] = rows[-2]
    elif failure == 'out-of-order':
        rows.reverse()
    elif failure == 'null':
        rows[0] = None
    page = envelope(rows, count=5 if failure == 'count' else None)
    if failure == 'missing':
        page = envelope(rows, 2)
    if failure == 'truncated':
        page['text'] = page['text'][:-1]
        page['sha256'] = sha256(page['text'].encode()).hexdigest()
    if failure == 'envelope':
        page['text'] = page['text'].replace('true', 'false')
        page['sha256'] = sha256(page['text'].encode()).hexdigest()
    if failure == 'wrong-request':
        page['params']['filter'] = 'other'
    if failure == 'sha':
        page['sha256'] = '0' * 64
    with pytest.raises(ProviderError):
        upstream.rows(dict(provider=feed.VALUATION, day=DAY, pages=[page]), DAY)


def test_real_http_envelope_and_no_retries(monkeypatch):
    monkeypatch.setattr(feed, '_pace', lambda *args: None)
    monkeypatch.setattr(upstream, 'SIZE', 2)
    seen = []

    def serve(req):
        assert str(req.url).startswith(upstream.ENDPOINT + '?')
        i = int(req.url.params['pageNumber'])
        assert req.url.params['filter'] == "(TRADE_DATE='" + DAY + "')"
        seen.append(i)
        rows = list(map(cell, sorted([SYMBOL, OTHER, SH])))
        return httpx.Response(200, text=envelope(rows[(i - 1) * 2:i * 2], i, 3)['text'])

    raw = upstream.fetch(DAY, guard=lambda: None, transport=httpx.MockTransport(serve))
    assert set(upstream.rows(raw, DAY)) == {SYMBOL, SH, OTHER} and seen == [1, 2]
    with pytest.raises(ProviderError):
        upstream.rows({**raw, 'pages': raw['pages'][:1]}, DAY)
    with pytest.raises(ProviderError):
        upstream.fetch(DAY, guard=lambda: None, transport=httpx.MockTransport(
            lambda req: httpx.Response(403, text='not retained')))
    feed._next.pop(feed.VALUATION, None)


@pytest.mark.parametrize('cause', ['denied', 'other_day', 'network', 'no-valid-capital'])
def test_source_refusal_no_unbounded_fallback(fresh, monkeypatch, cause):
    m, client = fresh
    def fail(*args, **kwargs):
        raise ProviderError('来源未返回有效资料', status=403 if cause == 'denied' else 503)
    if cause == 'other_day':
        m.responses = {s: _quote(s, clock='140000') for s in m.names}
    elif cause == 'no-valid-capital':
        m.values = valuation(m.names)
        m.values['pages'] = [envelope([dict(cell(s), FREE_SHARES_A=None) for s in sorted(m.names)])]
    else:
        monkeypatch.setattr(feed, 'tencent', fail)
    assert run(start(client)) == 'partial'
    assert not m.hits and len(m.pages) == 1
    assert not read(client)['chips']['available'] and prep.view(m)['covered'] == 416
    if cause == 'denied':
        assert prep.view(m)['day_turnover']['retry_at_ms'] > now_ms() + 800_000
        assert client.post(PATH + '/prepare', json=body(client, 'too-soon')).status_code == 409


@pytest.mark.parametrize('change', ['cancel', 'pause', 'generation', 'lost-lease'])
def test_inflight_fencing(fresh, monkeypatch, change):
    m, client = fresh
    job = start(client)
    step(job)

    def invalidate(symbols, *, guard):
        if change in ('cancel', 'pause'):
            tasks.change_task(job, change)
        elif change == 'generation':
            m.snapshot = 'updated-fixture'
            seed_head(m.snapshot)
        else:
            with connect() as db:
                db.execute("UPDATE job SET lease_owner='other' WHERE job_id=?", (job,))
        return {s: _quote(s) for s in symbols}

    monkeypatch.setattr(feed, 'tencent', invalidate)
    with pytest.raises((tasks.TaskCancelled, tasks.TaskPaused, ValueError)):
        step(job)
    with connect() as db:
        assert not ledger.stock_receipts(db, SYMBOL, [DAY])
        assert ledger.last(db, job)['stats']['checked'] == 0


@pytest.mark.parametrize('old', [True, False])
def test_only_new_increment_with_missing_primary_registers_one_fast_pass(same_day, monkeypatch, old):
    day, client, hits = same_day
    register(backup=feed.CLOSE if old else None)
    m = day.market
    m.stock_turnover_sessions = lambda days: [dict(m.stock[d], instrument_id=s)
                                             for s in [SYMBOL, SH] for d in days]
    baostock_access.record_denial()
    calls = []

    def quotes(symbols, *, guard):
        guard()
        calls.append(symbols)
        return {s: _quote(s) for s in symbols}

    monkeypatch.setattr(feed, 'tencent', quotes)
    monkeypatch.setattr(upstream, 'fetch', lambda *a, **kw: valuation([SYMBOL, SH]))
    monkeypatch.setattr(batch, 'GAP_MS', 0)
    monkeypatch.setattr(batch.screen, 'collect', _trusted)
    day.at('18:45')
    day.run('stock_close_turnover')
    day.at('18:49:59')
    assert not tasks.claim_next('early')
    assert day.view()['next']['slot'] == ('focus' if old else 'batch')
    day.at('18:50', restart=True)
    if old:
        assert not tasks.claim_next('old')
        return
    assert day.run(ledger.OPERATION)['status'] == 'queued'
    day.at('18:51', restart=True)
    assert day.run(ledger.OPERATION)['status'] == 'queued'
    assert day.run(ledger.OPERATION)['status'] == 'succeeded'
    day.at('19:30', restart=True)
    assert not tasks.claim_next('double')
    state = prep.view(m, verify=True)['day_turnover']
    assert state['added'] == state['reused'] == 1 and state['covered']
    assert not hits and calls == [[SYMBOL], [SH]]
    assert baostock_access.restriction()
    day.at('21:00')
    assert day.view()['review']['turnover']


@pytest.mark.parametrize('cause', ['denied', 'cancelled', 'paused', 'revoked', 'time'])
def test_automatic_stop_cannot_be_extended(same_day, monkeypatch, cause):
    day, client, hits = same_day
    m = day.market
    m.stock_turnover_sessions = lambda days: [m.stock[d] for d in days]
    register()
    baostock_access.record_denial()
    def quote(symbols, *, guard):
        if cause == 'denied':
            raise ProviderError('腾讯暂不可用')
        return {SYMBOL: _quote()}
    monkeypatch.setattr(feed, 'tencent', quote)
    monkeypatch.setattr(upstream, 'fetch', lambda *a, **kw: pytest.fail('no new network'))
    day.at('18:45')
    if cause in ('cancelled', 'paused'):
        task = prep.view(m)['jobs']['close_turnover']
        tasks.change_task(task['job_id'], 'pause' if cause == 'paused' else 'cancel')
    else:
        day.run('stock_close_turnover')
    day.at('18:50')
    if cause in ('revoked', 'time'):
        claim = tasks.claim_next('late')
        if cause == 'time':
            day.at('21:00')
        else:
            prep.save(dict(on_open=False, after_close=False))
        with pytest.raises(ValueError, match='授权|时间'):
            worker.dispatch(claim)
    else:
        assert not tasks.claim_next('stopped')
    assert not hits and not prep.view(m)['covered']


def test_old_claim_after_lease_expiry_cannot_admit_day(fresh):
    m, client = fresh
    job = start(client)
    step(job)
    old = tasks.claim_next('old')
    with connect() as db:
        db.execute('UPDATE job SET lease_expires_at_ms=1 WHERE job_id=?', (job,))
    new = tasks.claim_next('new')
    assert old['lease_owner'] != new['lease_owner']
    with pytest.raises(tasks.TaskCancelled):
        worker.dispatch(old)
    worker.dispatch(new)
    assert len(m.calls) == 1
    assert run(job) == 'succeeded'


def test_returning_verified_primary_has_priority_on_stock_reads(fresh, monkeypatch):
    m, client = fresh
    assert run(start(client)) == 'succeeded'
    ref = dict(sha256='8' * 64, fetched_at='2026-10-20', snapshot_id=m.snapshot)
    def higher(s, days, **kw):
        return ({DAY: dict(m.stock[DAY], turnover_pct=2.6)}, {DAY: ref}, None)
    monkeypatch.setattr(primary, 'stock_rows', higher)
    day = read(client)['chips']['days'][-1]
    assert day['source'] == 'BaoStock' and day['turnover_pct'] == 2.6


@pytest.mark.parametrize('bad', ['captured-price', 'capital', 'fraction', 'missing', 'zero', 'invalid-total'])
def test_cross_check_rejects_invalid_denominators(bad):
    values = cell(SYMBOL)
    assert check.capital(values) == (960000, 1000)
    if bad == 'captured-price':
        values['CLOSE_PRICE'] = 11
    if bad == 'capital':
        values['NOTLIMITED_MARKETCAP_A'] += 1
    if bad == 'fraction':
        values['FREE_SHARES_A'] = 960000.1
    if bad == 'missing':
        del values['FREE_SHARES_A']
    if bad == 'zero':
        values['FREE_SHARES_A'] = 0
    if bad == 'invalid-total':
        values['TOTAL_SHARES'] = 959999
    assert check.capital(values) is None


@pytest.mark.parametrize('issue', ['missing', 'float', 'listed', 'absent-listing'])
def test_screen_veto_needs_entire_independent_record(fresh, monkeypatch, issue):
    m, client = fresh

    def flagged(u, cal, guard):
        review = _trusted(u, cal, guard)
        review['listing']['shares'] = dict(review['previous'])
        values = review['previous'] if issue in ('missing', 'float') else review['listing']['shares']
        if issue in ('missing', 'absent-listing'):
            values.pop(SYMBOL)
        else:
            values[SYMBOL] = 840000
        return review

    monkeypatch.setattr(batch.screen, 'collect', flagged)
    job = start(client)
    step(job)
    step(job)
    assert not read(client)['chips']['available']
    assert batch.gap_rows(job, 0)['rows'][0]['reason'] in check.REVIEW
    assert run(job) == 'succeeded'
    assert m.hits == [(SYMBOL, [DAY])]
    assert read(client)['chips']['days'][-1]['source'] == feed.SINA
    with connect() as db:
        [proof] = ledger.stock_receipts(db, SYMBOL, [DAY])
        group = objects.read_object(proof['sha256'])
    assert set(group['inputs'][SYMBOL]) == {'history', 'quote'}
    assert not batch.gap_rows(job, 0)['rows']


def test_screening_never_substitutes_current_capital_and_cannot_break_tie(fresh, monkeypatch):
    m, client = fresh
    monkeypatch.setattr(batch.screen, 'collect', lambda u, cal, guard: {
        'previous': {s: 960000 for s in u.symbols}, 'day': cal[-2],
        'listing': {'shares': {s: 800000 if s == SYMBOL else 960000 for s in u.symbols}}})

    def other(s, days, *, guard):
        data = _sina(days)
        data['rows'][DAY].update(outstanding_share='800000', turnover='0.03')
        return data

    monkeypatch.setattr(feed, 'sina', other)
    job = start(client)
    assert run(job) == 'partial'
    assert not read(client)['chips']['available']
    assert batch.gap_rows(job, 0)['rows'] == [dict(symbol=SYMBOL, reason=check.CONFLICT)]
    assert prep.view(m)['day_turnover']['conflicts'] == 1


def test_refusal_in_review_keeps_full_main_pass_and_persists_source_cooldown(fresh, monkeypatch):
    m, client = fresh
    m.names.extend(f'{n:06d}.SZ' for n in range(10, 60))
    m.responses[SYMBOL] = m.responses[OTHER] = None
    attempts = []

    def deny(s, days, *, guard):
        attempts.append(s)
        raise feed.SinaError(status=429, part='share', kind='denied', wait=3600)

    monkeypatch.setattr(feed, 'sina', deny)
    job = start(client)
    assert run(job) == 'partial'
    assert attempts == [SYMBOL] and not read(client)['chips']['available']
    assert prep.view(m, verify=True)['day_turnover']['covered']
    with connect() as db:
        assert history.hold_until(db) > now_ms() + 3500 * 1000
    assert '新浪复核暂停' in prep.view(m)['day_turnover']['review_note']
    assert len(batch.gap_rows(job, 0)['rows']) == 2


def test_elapsed_review_limit_survives_reclaim(fresh, monkeypatch):
    m, client = fresh
    m.names.extend(f'{n:06d}.SZ' for n in range(10, 60))
    m.responses[SYMBOL] = m.responses[OTHER] = None
    job = start(client)
    for _ in range(4):
        step(job)
    assert len(m.hits) == 1
    monkeypatch.setattr(batch, 'now_ms', lambda: now_ms() + 31_000)
    assert run(job) == 'partial'
    assert len(m.hits) == 1
    result = prep.view(m, verify=True)['day_turnover']
    assert result['reviewed'] == 1 and result['covered'] and '时间' in result['review_note']


def test_short_tail_with_one_missing_quote_allows_verified_market_coverage(fresh):
    m, client = fresh
    m.names.extend(f'{n:06d}.SZ' for n in range(10, 48))
    assert len(m.names) == 41
    # Ensure the final security in code order isn't the only representative of SH.
    m.names[4] = '600411.SH'
    m.responses = {'600411.SH': None}
    assert run(start(client)) == 'partial'
    assert prep.view(m, verify=True)['day_turnover']['covered']
    assert not m.hits


def test_real_sheet_guard_including_stale_excel_dimension(monkeypatch):
    import io
    import openpyxl
    from zipfile import ZipFile
    monkeypatch.setattr(feed, '_pace', lambda *args: None)

    def raw(codes):
        book = openpyxl.Workbook()
        sheet = book.active
        sheet.append([''] * 4 + ['A股代码', '', '', 'A股总股本', 'A股流通股本'])
        for code in codes:
            sheet.append([''] * 4 + [code, '', '', '1,000,000', '960,000'])
        saved, changed = io.BytesIO(), io.BytesIO()
        book.save(saved)
        with ZipFile(saved) as source, ZipFile(changed, 'w') as dest:
            for name in source.namelist():
                data = source.read(name)
                dest.writestr(name, data.replace(b'<dimension ref="A1:I2"', b'<dimension ref="A1"'))
        return changed.getvalue()

    def listing(data):
        return upstream.listing(guard=lambda: None, transport=httpx.MockTransport(
            lambda req: httpx.Response(200, content=data)))
    assert listing(raw(['000818']))['shares'] == {SYMBOL: 960000}
    for content in (b'<html>error', raw([]), raw(['000818', '000818']), raw(['00081A'])):
        with pytest.raises(ProviderError):
            listing(content)


def test_http_retry_after_is_persistent_beyond_default_backoff(monkeypatch):
    monkeypatch.setattr(feed, '_pace', lambda *a: None)
    monkeypatch.setattr(feed, '_next', {})
    with pytest.raises(ProviderError) as error:
        upstream.fetch(DAY, guard=lambda: None, transport=httpx.MockTransport(
            lambda req: httpx.Response(429, headers={'Retry-After': '3000'})))
    assert batch._backoff(error.value) == 3000000
