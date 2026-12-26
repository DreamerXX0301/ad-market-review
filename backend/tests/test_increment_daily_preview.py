"""Exercise the actual publisher, grouped heads and HTTP gate with local synthetic source pages."""
from datetime import datetime

import duckdb
import pytest

from app import core
from app.services import increment_daily_preview as preview
from app.services import sync_clock, sync_progress, sync_service as sync, task_service as tasks
from test_increment_workbench_lock import client_with_gate, root
from test_sync import start_job, transport

PATH = '/api/v1/sync/session/daily-preview'
STOCK = '600000.SH'


def current(api):
    receipt = api.get('/api/v1/sync/session').json()['active']
    assert receipt['locked'] and receipt['daily_publication']
    return receipt['daily_publication'], dict(task_id=receipt['root_task_id'], request_key=receipt['request_key'],
        session_epoch=receipt['session_epoch'], token=receipt['daily_publication']['token'])


@pytest.fixture
def updating(transport, monkeypatch):
    sync.execute_sync(start_job())
    after_close = lambda: datetime(2026,10,20,18,tzinfo=sync.CHINA)
    monkeypatch.setattr(sync_clock,'now_china',after_close)
    monkeypatch.setattr(sync,'now_china',after_close)
    job = root('local-only')
    assert tasks.claim_next('daily-test')['job_id'] == job['job_id']
    api = client_with_gate()
    old, identity = current(api)
    assert old['date'] == '2026-10-19' and not old['this_run']
    return transport, api, identity


def test_real_publication_before_followups_without_unlock_or_new_requests(updating):
    source, api, old = updating
    calls = len(source.calls), len(source.downloads)
    prior = api.get(PATH,params={**old,'instrument_id':STOCK})
    assert prior.status_code == 200, prior.text
    assert prior.json()['bars'][-1]['date']=='2026-10-19'
    assert calls == (len(source.calls),len(source.downloads))
    sync.execute_sync(old['task_id'])
    proof, live = current(api)
    assert proof['this_run'] and proof['date'] == '2026-10-20' and live['token'] != old['token']
    assert api.get(PATH,params={**old,'instrument_id':STOCK}).status_code == 409
    calls = len(source.calls), len(source.downloads)
    found = api.get(PATH,params={**live,'query':'测试甲'}).json()
    assert found['matches'] == [{'instrument_id':STOCK,'name':'测试甲'}]
    reply = api.get(PATH,params={**live,'instrument_id':STOCK})
    assert reply.status_code == 200 and reply.headers['cache-control'] == 'no-store'
    data = reply.json()
    assert data['source']=='fuyao' and data['price_basis']=='none' and data['publication']==proof
    assert data['volume_unit']=='股' and data['amount_unit']=='CNY'
    assert len(data['bars'])==20 and data['bars'][-1]['date']==proof['date']
    official = core.get_market().bars(STOCK, proof['date'])[-20:]
    for row, expected in zip(data['bars'],official,strict=True):
        assert row == {k:expected[k] for k in ('date','open','high','low','close','volume','amount')}
    assert calls == (len(source.calls),len(source.downloads))
    assert not api.get('/api/v1/sync/session').json()['active']['can_acknowledge']
    for route in ('business-fixture','market/bars','ai','tasks','strategies','watchlist','sync/session/daily-preview/other'):
        assert api.get('/api/v1/'+route).status_code == 409
    for method in ('post','patch','put','delete','head'):
        assert getattr(api,method)(PATH,params=live).status_code==409
    for key in live:
        assert api.get(PATH,params={**live,key:'a'*64,'query':'600000'}).status_code==409
    assert api.get(PATH,params={**live,'instrument_id':'600000'}).status_code==422
    assert api.get(PATH,params={**live,'instrument_id':'000001.SH'}).status_code==404
    assert api.get(PATH,params={**live,'instrument_id':STOCK,'query':'测'}).status_code==422
    assert api.get(PATH,params={**live,'query':'x'*41}).status_code==422
    assert api.get(PATH,params={**live,'query':'   '}).status_code==422


def test_publication_switch_during_read_returns_no_rows_or_cross_generation_mix(updating, monkeypatch):
    source, api, old = updating
    original = preview._bars
    def switch(*args, **kwargs):
        bars = original(*args, **kwargs)
        assert bars[-1]['date']=='2026-10-19'
        sync.execute_sync(old['task_id'])
        return bars
    monkeypatch.setattr(preview, '_bars', switch)
    with pytest.raises(preview.HTTPException) as error:
        preview.read(**old, instrument_id=STOCK)
    assert error.value.status_code==409
    assert current(api)[0]['date']=='2026-10-20'


def test_full_app_only_self_hosted_receives_preview_and_publication(updating, monkeypatch):
    from fastapi.testclient import TestClient
    from app import main

    source, _, old = updating
    sync.execute_sync(old['task_id'])
    calls = len(source.calls), len(source.downloads)
    api = TestClient(main.app)
    monkeypatch.setattr(main.app.state, 'hosted', False)
    proof, live = current(api)
    assert proof['this_run']
    assert api.get(PATH, params={**live, 'instrument_id': STOCK}).json()['publication'] == proof
    assert api.get('/api/v1/market/bars').status_code == 409

    def no_read(*args, **kwargs):
        pytest.fail('公开状态读取不能加载进度窗行情摘要或日线')

    with monkeypatch.context() as public:
        public.setattr(main.app.state, 'hosted', True)
        public.setattr(preview, 'header', no_read)
        public.setattr(preview, 'read', no_read)
        for params in ({}, {'task_id': live['task_id']}, {'request_key': live['request_key']}):
            response = api.get('/api/v1/sync/session', params=params)
            assert response.status_code == 200
            status = response.json() if params else response.json()['active']
            assert status['locked'] and 'daily_publication' not in status
        for fields in ({'query': '测'}, {'instrument_id': STOCK}):
            assert api.get(PATH, params={**live, **fields}).status_code == 403
        assert api.get('/api/v1/market/bars').status_code == 409
    assert current(api) == (proof, live)
    assert calls == (len(source.calls), len(source.downloads))


def test_epoch_switch_or_ack_during_read_invalidates_result(updating, monkeypatch):
    source, api, old = updating
    original = preview._reference
    def acknowledge(*args):
        value = original(*args)
        tasks.finish(old['task_id'],'failed')
        sync_progress.acknowledge(task_id=old['task_id'],request_key=old['request_key'],epoch=old['session_epoch'])
        return value
    monkeypatch.setattr(preview,'_reference',acknowledge)
    reply = api.get(PATH,params={**old,'query':'测'})
    assert reply.status_code==409 and 'matches' not in reply.json()
    assert api.get(PATH,params={**old,'instrument_id':STOCK}).status_code==409
    assert api.get('/api/v1/business-fixture').status_code==200


def test_tampered_descriptor_and_sibling_are_never_trusted(updating):
    source, api, old = updating
    proof, _ = current(api)
    folder = core.published_dir() / proof['generation']
    manifest = folder/'daily.manifest.json'
    assert manifest.exists()
    (folder/'daily.parquet').write_bytes(b'not-registered')
    assert api.get(PATH,params={**old,'instrument_id':STOCK}).status_code==200
    manifest.write_bytes(manifest.read_bytes()+b' ')
    assert api.get(PATH,params={**old,'instrument_id':STOCK}).status_code==409
    reference = folder/'reference.json'
    reference.write_text('{}')
    assert api.get(PATH,params={**old,'query':'测'}).status_code==409
    assert api.get('/api/v1/sync/session').json()['active']['locked']


def test_daily_quotes_reject_duplicate_or_changed_basis_and_leave_missing_price_unknown(tmp_path, monkeypatch):
    monkeypatch.setattr(preview,'published_dir',lambda:tmp_path)
    proof = {'generation':'market-'+'e'*24}
    folder = tmp_path/proof['generation']
    folder.mkdir()
    path = folder/'daily.parquet'
    days=['2026-10-19','2026-10-20','2026-10-21']
    def read(values):
        with duckdb.connect(':memory:') as db:
            db.execute("""CREATE TABLE daily(instrument_id TEXT,date TEXT,open DOUBLE,high DOUBLE,
                low DOUBLE,close DOUBLE,volume DOUBLE,amount DOUBLE,source TEXT,price_basis TEXT)""")
            db.executemany('INSERT INTO daily VALUES(?,?,?,?,?,?,?,?,?,?)',values)
            db.execute('COPY daily TO ? (FORMAT PARQUET)',[str(path)])
        file = {'role':'daily.parquet','object_key':str(path.relative_to(tmp_path)),
                'sha256':core.hash_file(path),'byte_count':path.stat().st_size}
        return preview._bars(file,proof,STOCK,days)
    row = (STOCK,days[0],10,11,9,10,100,1000,'fuyao','none')
    data = read([row,(STOCK,days[-1],10,11,9,12,100,1000,'fuyao','none')])
    assert data[0]['close']==10 and data[1]['reason']=='无原始日线' and data[2]['reason']=='价格核验未通过'
    with pytest.raises(ValueError):
        read([row,row])
    with pytest.raises(ValueError):
        read([(*row[:-1],'forward')])
