"""Isolated worker checks. The adapter never needs a live account or network in CI."""
from datetime import datetime
import json
from urllib.parse import parse_qs
from zoneinfo import ZoneInfo

from fastapi import HTTPException
import httpx
import pytest

from app import worker
from app.adapters import company_verification as source
from app.adapters import stock_notices
from app.core import connect
from app.services import company_verification as service, stock_prepare, task_service as tasks
from app.services.stock_tape_objects import object_path
from test_platform import isolated as isolated
from test_stock_session import run
from test_stock_tape import DAY, SYMBOL, PARAMS, local as local

URL = '/api/v1/market/company-evidence/jobs'
STAMP = int(datetime.fromisoformat(DAY).replace(tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()*1000)


def annual(year=2025, **changes):
    return {'REPORTDATE': f'{year}-12-31 00:00:00', 'QDATE': f'{year}Q4', 'SECUCODE': SYMBOL,
            'SECURITY_CODE': SYMBOL[:6], 'DATEMMDD': '年报', 'PARENT_NETPROFIT': -9,
            'NOTICE_DATE': f'{year+1}-04-29 00:00:00', 'UPDATE_DATE': f'{year+1}-04-30 00:00:00', **changes}


def reports(*rows):
    return {'success': True, 'code': 0, 'result': {'count': len(rows), 'pages': 1, 'data': list(rows)}}


def announcement(**changes):
    return {'orgId': 'issuer_1', 'announcementId': '100', 'secCode': SYMBOL[:6],
            'announcementTitle': '关于公司收到<em>立案</em>告知书的公告', 'announcementTime': STAMP, **changes}


@pytest.fixture
def desk(local, monkeypatch):
    market, client, _ = local
    monkeypatch.setattr(stock_notices, '_directory', None)
    monkeypatch.setattr(market, 'reference', lambda: {'master': {SYMBOL: market.instrument(SYMBOL)}}, raising=False)
    monkeypatch.setattr(service, 'get_market', lambda: market)
    seen = []
    bodies = {
        'annual': reports(annual(), annual(2024)),
        'index': {'stockList': [{'code': SYMBOL[:6], 'orgId': 'issuer_1'}]},
        '立案': {'totalAnnouncement': 1, 'announcements': [announcement()]},
        '结案': {'totalAnnouncement': 0, 'totalRecordNum': 0, 'announcements': None, 'hasMore': False},
    }
    fetch = source.collect

    def reply(request):
        if request.url.host == 'datacenter-web.eastmoney.com':
            key = 'annual'
            assert request.url.params['reportName'] == 'RPT_LICO_FN_CPD'
            assert 'SECUCODE="000818.SZ"' in request.url.params['filter']
            assert "2025-12-31" in request.url.params['filter']
        else:
            assert request.url.host == 'www.cninfo.com.cn'
            if request.url.path == stock_notices.IDENTITIES:
                key = 'index'
            else:
                query = parse_qs(request.content.decode())
                key = query['searchkey'][0]
                assert query['stock'] == ['000818,issuer_1']
                assert query['seDate'] == ['2023-10-21~2026-10-20']
                assert query['pageNum'] == ['1'] and query['pageSize'] == ['30']
        seen.append(key)
        value = bodies[key]
        return httpx.Response(value) if isinstance(value, int) else httpx.Response(200, json=value)

    monkeypatch.setattr(source, 'collect', lambda s, r, m, guard:
                        fetch(s, r, m, guard=guard, transport=httpx.MockTransport(reply)))

    def submit(**update):
        return client.post(URL, json={**PARAMS, 'snapshot_id': market.snapshot, 'request_key': 'click', **update})

    def read(day=DAY):
        with connect() as db:
            return service.read_many(db, [SYMBOL], day, market.snapshot).get(SYMBOL)
    return submit, read, market, seen, bodies


def view(client):
    data = client.get(URL.removesuffix('/jobs'), params={'instrument_ids': SYMBOL, 'date': DAY})
    assert data.status_code == 200 and data.headers['cache-control'] == 'no-store'
    assert data.json()['verification_available']
    return data.json()['items'][SYMBOL]


def opening(desk, local, **changes):
    return local[1].post(URL, json={**PARAMS, 'snapshot_id': desk[2].snapshot, 'trigger': 'open', **changes})


def enable(**changes):
    return stock_prepare.save({'on_open': True, 'after_close': False, 'company_evidence': True, **changes})


def test_opening_needs_both_permissions_and_single_current_stock(desk, local):
    _, read, market, seen, _ = desk
    def authorized(**extra):
        response = local[1].get(URL.removesuffix('/jobs'),
                                params={'instrument_ids': SYMBOL, 'date': DAY, **extra})
        assert response.status_code == 200
        return response.json()['auto_on_open']
    assert not authorized()
    assert opening(desk, local).status_code == 403
    stock_prepare.save({'on_open': True, 'after_close': False})
    assert not authorized() and opening(desk, local).status_code == 403
    enable(on_open=False)
    assert not authorized() and opening(desk, local).status_code == 403
    enable(recent_notices=False)
    assert authorized()
    assert not authorized(instrument_ids=SYMBOL + ',600107.SH')
    assert not authorized(date=market.dates[-2])
    assert opening(desk, local, date=market.dates[-2]).status_code == 409
    assert opening(desk, local, snapshot_id='stale').status_code == 409
    assert opening(desk, local, request_key='manual').status_code in (400, 422)
    assert not read() and not seen and not tasks.claim_next('empty')


@pytest.mark.parametrize('origin', ['manual', 'open'])
def test_notice_admission_during_company_check_is_specific_to_auto_open(desk, local, origin):
    from app.services import stock_notices as notices
    submit, _, market, seen, _ = desk
    enable(recent_notices=True)
    action = opening(desk, local) if origin == 'open' else submit()
    assert action.status_code == 200
    started = notices.create(market, {**PARAMS, 'snapshot_id': market.snapshot, 'trigger': 'open'})
    if origin == 'manual':
        assert started['reason'] == notices.BUSY and not started['task']
    else:
        assert started['task']['status'] == 'queued'
    assert not seen


def test_automatic_and_manual_consume_one_plan_and_return_same_verified_data(desk, local):
    submit, read, _, seen, _ = desk
    enable()
    job = opening(desk, local).json()
    assert opening(desk, local).json()['job_id'] == job['job_id'] == submit().json()['job_id']
    assert not seen
    assert run(service.OPERATION)['status'] == 'succeeded'
    assert seen == ['annual', 'index', '立案', '结案']
    assert opening(desk, local).json()['cache_hit']
    enable(company_evidence=False)
    assert read()['annual'] and read()['notice_complete']
    assert not tasks.claim_next('empty')


@pytest.mark.parametrize('change', ['cancel', 'disable', 'reopen', 'change_master'])
def test_automatic_never_revives_stopped_or_revoked_requests(desk, local, change):
    _, read, _, seen, _ = desk
    enable()
    job = opening(desk, local).json()
    if change == 'cancel':
        tasks.change_task(job['job_id'], 'cancel')
    else:
        if change == 'change_master':
            enable(on_open=False)
        else:
            enable(company_evidence=False)
        if change != 'disable':
            enable()
        claimed = tasks.claim_next('company', source_check_operation=service.OPERATION)
        assert claimed['job_id'] == job['job_id']
        expected, message = ((HTTPException, '尚未开启') if change == 'disable' else (ValueError, '设置已变更'))
        with pytest.raises(expected, match=message):
            worker.dispatch(claimed)
        tasks.finish(claimed['job_id'], 'failed', message, message, lease_owner=claimed['lease_owner'])
    enable()
    assert opening(desk, local).json()['job_id'] == job['job_id']
    assert not read()['annual'] and not tasks.claim_next('empty') and not seen


@pytest.mark.parametrize('stop', [None, 'expired', 'revoked', 'cancelled', 'bad_file'])
def test_annual_visible_before_title_search_only_on_verified_live_task(desk, local, monkeypatch, stop):
    _, read, market, seen, _ = desk
    enable()
    job = opening(desk, local).json()
    collect = source.collect
    inspected = []

    def inspect(*args, **kwargs):
        for key, raw in collect(*args, **kwargs):
            yield key, raw
            if key != source.ANNUAL:
                continue
            assert seen == ['annual']
            early = read()
            assert early['task']['status'] == 'running' and early['annual']
            assert not early['notice_complete'] and not early['notices'] and not early['can_verify']
            routed = view(local[1])
            assert (routed['latest'] or routed['dated'])['annual']['state'] == 'loss_streak'
            with connect() as db:
                assert not service._load(db, SYMBOL, DAY, market.snapshot, current_only=True)[2]
                assert not service._load(db, SYMBOL, DAY, 'different')[2]
                receipt = db.execute("SELECT details_json FROM job_event WHERE job_id=? AND stage=?",
                                     (job['job_id'], service.ANNUAL_READY)).fetchone()
            assert receipt
            inspected.append(key)
            if stop == 'expired':
                with connect() as db:
                    db.execute('UPDATE job SET lease_expires_at_ms=0 WHERE job_id=?', (job['job_id'],))
            elif stop == 'revoked':
                enable(company_evidence=False)
            elif stop == 'cancelled':
                tasks.change_task(job['job_id'], 'cancel')
            elif stop == 'bad_file':
                proof = json.loads(receipt[0])['parts'][source.ANNUAL]
                object_path(proof['sha256']).write_bytes(b'tampered')
            if stop:
                assert not read()['annual']
                raise RuntimeError('checked stale reader')

    monkeypatch.setattr(source, 'collect', inspect)
    claimed = tasks.claim_next('company', source_check_operation=service.OPERATION)
    if stop:
        with pytest.raises(RuntimeError, match='checked stale reader'):
            worker.dispatch(claimed)
    else:
        worker.dispatch(claimed)
        assert read()['task']['status'] == 'succeeded' and read()['notice_complete']
        assert opening(desk, local).json()['cache_hit'] and seen.count('annual') == 1
    assert inspected == [source.ANNUAL]


def test_revoking_automatic_access_before_publication_discards_the_result(desk, local, monkeypatch):
    _, read, _, seen, _ = desk
    enable()
    job = opening(desk, local).json()
    collect = source.collect

    def revoke(*args, **kwargs):
        yield from collect(*args, **kwargs)
        enable(company_evidence=False)

    monkeypatch.setattr(source, 'collect', revoke)
    claimed = tasks.claim_next('company', source_check_operation=service.OPERATION)
    assert claimed['job_id'] == job['job_id']
    with pytest.raises(HTTPException, match='尚未开启'):
        worker.dispatch(claimed)
    assert seen and not read()['annual'] and not read()['notice_complete']


def test_automatic_partial_waits_for_explicit_retry_and_preserves_verified_years(desk, local):
    submit, read, _, seen, bodies = desk
    enable()
    saved = bodies['立案']
    bodies['立案'] = 429
    job = opening(desk, local).json()
    assert run(service.OPERATION)['status'] == 'partial'
    assert read()['annual'] and not read()['notice_complete']
    assert opening(desk, local).json()['job_id'] == job['job_id']
    assert not tasks.claim_next('empty')
    bodies['立案'] = saved
    submit(request_key='only-missing')
    assert run(service.OPERATION)['status'] == 'succeeded'
    assert read()['notice_complete'] and seen.count('annual') == 1


@pytest.mark.parametrize('missing', ['annual', 'titles'])
def test_missing_category_keeps_its_previous_evidence_without_becoming_current(desk, local, monkeypatch, missing):
    submit, read, market, _, bodies = desk
    prior = market.dates[-2]
    status = market.status
    with monkeypatch.context() as previous:
        previous.setattr(market, 'status', lambda: {**status(), 'data_end': prior})

        def collect(*args, **kwargs):
            yield source.ANNUAL, bodies['annual']
            yield '立案', {'org': 'issuer_1', 'page': {'totalAnnouncement': 1,
                       'announcements': [announcement(announcementTime=STAMP - 86400000)]}}
            yield '结案', {'org': 'issuer_1', 'page': bodies['结案']}

        previous.setattr(source, 'collect', collect)
        assert submit(date=prior).is_success
        assert run(service.OPERATION)['status'] == 'succeeded'
    bodies['annual' if missing == 'annual' else 'index'] = 429
    assert submit().is_success
    assert run(service.OPERATION)['status'] == 'partial'
    latest = read()
    assert latest['can_verify'] and latest['previous']['as_of'] == prior
    assert (not latest['annual']) == (missing == 'annual')
    assert (not latest['notice_complete']) == (missing == 'titles')
    result = view(local[1])
    evidence = result['latest'] or result['dated']
    assert evidence['annual']['state'] == 'loss_streak'
    assert evidence['investigation']['state'] == 'filed'
    if missing == 'titles':
        assert evidence['investigation']['windows'][0]['end'] == prior
    with connect() as db:
        parts = service._load(db, SYMBOL, DAY, market.snapshot, current_only=True)[2]
        assert service._missing(parts) == ([source.ANNUAL] if missing == 'annual' else list(source.KEYWORDS))


def test_routed_read_separates_dated_from_later_worker_materials(desk, local):
    submit, _, _, seen, _ = desk
    _, client, _ = local
    assert view(client)['can_verify'] and not seen
    job_id = submit().json()['job_id']
    row = view(client)
    assert row['task'] == {'status': 'queued', 'job_id': job_id}
    assert not row['can_verify'] and not seen
    assert run(service.OPERATION)['status'] == 'succeeded'
    row = view(client)
    assert row['task']['status'] == 'succeeded' and not row['can_verify']
    source_view = row['latest'] or row['dated']
    assert source_view['annual']['state'] == 'loss_streak'
    assert source_view['investigation']['state'] == 'filed'
    assert source_view['risk_reasons'] == ['loss_streak']
    if row['latest']:
        assert row['dated']['annual']['state'] == 'unknown'
    assert seen == ['annual', 'index', '立案', '结案']


def test_read_never_schedules_worker_and_manual_job_is_idempotent(desk):
    submit, read, market, seen, _ = desk
    assert not read()
    first = submit().json()
    assert first['parameters']['operation'] == service.OPERATION
    assert first['parameters']['instrument_id'] == SYMBOL
    assert submit(request_key='second').json()['job_id'] == first['job_id']
    assert read()['task']['status'] == 'queued' and not read()['can_verify'] and not seen
    assert run(service.OPERATION)['status'] == 'succeeded'
    receipt = read()
    assert not receipt['can_verify'] and receipt['notice_complete']
    assert receipt['notices'][0]['title'] == '关于公司收到立案告知书的公告'
    assert [r['year'] for r in receipt['annual']] == [2025, 2024]
    assert receipt['annual'][0]['profit'] == -9
    assert not read(market.dates[-2])
    assert submit(request_key='third').json()['cache_hit']
    assert seen == ['annual', 'index', '立案', '结案']
    assert not tasks.claim_next('empty')


def test_partial_recovers_only_the_missing_source_and_refuses_replay(desk):
    submit, read, _, seen, bodies = desk
    bodies['立案'] = 429
    first = submit().json()
    assert run(service.OPERATION)['status'] == 'partial'
    assert read()['annual'] and read()['can_verify'] and not read()['notice_complete']
    assert not read()['notices'] and seen == ['annual', 'index', '立案']
    with pytest.raises(HTTPException):
        tasks.change_task(first['job_id'], 'retry')
    bodies['立案'] = {'totalAnnouncement': 1, 'announcements': [announcement()]}
    submit(request_key='retry')
    assert run(service.OPERATION)['status'] == 'succeeded'
    assert read()['notice_complete'] and not read()['can_verify'] and read()['annual']
    assert seen == ['annual', 'index', '立案', '立案', '结案']


def test_corrupt_annual_cannot_still_mark_loss_or_block_reverification(desk, local):
    submit, read, _, seen, _ = desk
    identifier = submit().json()['job_id']
    run(service.OPERATION)
    with connect() as db:
        receipt = db.execute('SELECT details_json FROM job_event WHERE job_id=? AND stage=?',
                             (identifier, service.VERSION)).fetchone()[0]
    path = object_path(json.loads(receipt)['parts'][source.ANNUAL]['sha256'])
    path.write_bytes(b'{}')
    assert not read()['annual'] and read()['can_verify'] and read()['notice_complete']
    projection = view(local[1])
    assert projection['can_verify'] and not projection['task']
    assert (projection['latest'] or projection['dated'])['annual']['state'] == 'unknown'
    submit(request_key='repair')
    assert run(service.OPERATION)['status'] == 'succeeded'
    assert read()['annual'] and seen[-1] == 'annual' and seen.count('index') == 1


def test_manual_scope_rejects_wrong_day_identity_head_extra_fields_and_hosted(desk, monkeypatch):
    submit, read, market, seen, _ = desk
    assert submit(date=market.dates[-2]).status_code == 409
    assert submit(snapshot_id='other').status_code == 409
    assert submit(instrument_id='000001.SH').status_code in (400, 422)
    assert submit(trigger='open').status_code in (400, 422)
    assert submit(request_key='').status_code in (400, 422)
    monkeypatch.setenv('SHIXU_HOSTED', '1')
    assert submit().status_code == 403
    assert not seen and not read()


def test_cancel_and_expired_claim_do_not_repeat_collection(desk):
    submit, _, _, seen, _ = desk
    first = submit().json()
    job = tasks.claim_next('company', source_check_operation=service.OPERATION)
    tasks.change_task(first['job_id'], 'cancel')
    worker.dispatch(job)  # Dispatcher skips jobs which already reached a terminal status.
    assert tasks.task_view(first['job_id'])['status'] == 'cancelled'
    with pytest.raises(tasks.TaskCancelled):
        service.execute(job)
    second = submit(request_key='second').json()
    tasks.claim_next('other', source_check_operation=service.OPERATION)
    with connect() as db:
        db.execute('UPDATE job SET lease_expires_at_ms=0 WHERE job_id=?', (second['job_id'],))
    assert not tasks.claim_next('fresh')
    assert tasks.task_view(second['job_id'])['status'] == 'failed' and not seen


@pytest.mark.parametrize('changed', [{'SECURITY_CODE': '000999'}, {'SECUCODE': '000818.SH'},
    {'QDATE': '2025Q3'}, {'REPORTDATE': '2025-09-30'}, {'DATEMMDD': '四季度'}, {'CURRENCY': 'USD'},
    {'PARENT_NETPROFIT': True}, {'PARENT_NETPROFIT': None}, {'PARENT_NETPROFIT': float('inf')},
    {'NOTICE_DATE': None}, {'UPDATE_DATE': '2026-10-21'}])
def test_bad_or_late_annual_data_cannot_be_profit_evidence(changed):
    with pytest.raises(ValueError):
        source.annual_rows(reports(annual(**changed)), SYMBOL, source.spec(DAY))


@pytest.mark.parametrize('changed', [{'secCode': '000999'}, {'orgId': 'issuer_2'},
                                     {'announcementId': 'abc'}, {'announcementTime': STAMP + 86400000}])
def test_notice_requires_same_identity_and_within_original_window(changed):
    with pytest.raises(ValueError):
        source.notices({'org':'issuer_1','page':{'announcements':[announcement(**changed)],'totalAnnouncement':1}},
                       SYMBOL, source.spec(DAY))
