"""Incremental benchmarks share one receipt only when the frozen windows match."""
import json
from datetime import datetime

import pytest

from app.adapters import providers
from app.core import digest, get_market
from app.services import index_tail_groups as groups, sync_service as sync, task_service as tasks
from test_sync import start_job, transport
from test_sync_index_tail import _bars, _index_calls


def _payload(codes):
    stamp = sync.midnight_ms('2026-10-20')
    rows = [{'thscode': code, 'timestamp': stamp, 'item': [{
        'date_ms': stamp, 'open_price': 3000.0, 'high_price': 3020.0, 'low_price': 2980.0,
        'close_price': 3011.0 + i, 'volume': 100000, 'turnover': 10000000,
    }]} for i, code in enumerate(codes)]
    return {'code': 0, 'data': {'interval': '1d', 'adjust': None, 'item': rows}}


def _prepare(transport, monkeypatch, change=None):
    sync.execute_sync(start_job())
    monkeypatch.setattr(sync, 'now_china', lambda: datetime(2026, 10, 20, 18, tzinfo=sync.CHINA))
    transport.calls.clear()
    request = transport.request

    def dispatch(path, params=None):
        if path != providers.SECTOR_TAIL_BATCH_PATH:
            return request(path, params)
        transport.calls.append((path, params))
        value = _payload(params['thscodes'].split(','))
        if change:
            change(value['data']['item'])
        return value

    monkeypatch.setattr(transport, 'request', dispatch)
    task = tasks.create_task('increment', {
        'source_id': 'fuyao', 'index_tail_policy': sync.INDEX_TAIL_PLAN,
        'sync_completion_date': '2026-10-20', 'index_tail_batch': providers.INDEX_TAIL_BATCH_VERSION,
    })
    assert tasks.claim_next('worker')['job_id'] == task['job_id']
    return task['job_id']


def test_only_equal_verified_windows_are_grouped():
    days = ['2026-10-15', '2026-10-16', '2026-10-19', '2026-10-20']
    codes = list(sync.INDEX_NAMES)
    prefixes = {symbol: _bars(*days[:n]) for symbol, n in zip(codes, [1, 2, 1, 4])}
    frozen = sync.index_tail_windows(prefixes, days[0], days[-1], days, days[-1])
    assert groups.groups(frozen) == [{'codes': sorted([codes[0], codes[2]]), 'start': days[1],
                                       'end': days[-1], 'count': 3, 'dates_sha256': digest(days[1:])}]
    frozen[codes[0]]['dates_sha256'] = '0' * 64
    assert groups.groups(frozen) == []


def test_increment_reuses_single_verified_source_after_pause(transport, monkeypatch):
    job = _prepare(transport, monkeypatch)
    previous = get_market().reference()['indices']

    def pause(label, _):
        if label == '同步fuyao_concept_catalog.json':
            tasks.change_task(job, 'pause')

    with pytest.raises(tasks.TaskPaused):
        sync.execute_sync(job, pause)
    checkpoint = sync.raw_dir() / 'sync' / job / 'checkpoint.json'
    state = json.loads(checkpoint.read_bytes())
    assert len(state['plan']['index_groups']) == 1
    assert tasks.change_task(job, 'resume')['status'] == 'queued'
    tasks.claim_next('replacement')
    result = sync.execute_sync(job)
    calls = [args for endpoint, args in transport.calls if endpoint == providers.SECTOR_TAIL_BATCH_PATH]
    codes = sorted(sync.INDEX_NAMES)
    assert _index_calls(transport) == []
    assert calls == [{'thscodes': ','.join(codes), 'interval': '1d',
                      'start': sync.midnight_ms('2026-10-20'), 'end': sync.midnight_ms('2026-10-21') - 1}]
    receipt, = result['coverage']['index_tail_batches']
    assert receipt['raw_sha256'] == state['files'][receipt['batch']]['sha256']
    assert receipt['request_signature'] == state['files'][receipt['batch']]['signature']
    values = get_market().reference()['indices']
    for index, code in enumerate(codes):
        assert values[code][:-1] == previous[code]
        assert values[code][-1]['close'] == 3011.0 + index


def test_incomplete_batch_never_publishes_or_retries_as_single(transport, monkeypatch):
    job = _prepare(transport, monkeypatch, lambda items: items.pop())
    old = get_market().status()['snapshot_id']
    with pytest.raises(ValueError, match='未返回'):
        sync.execute_sync(job)
    assert old == get_market().status()['snapshot_id']
    state = json.loads((sync.raw_dir() / 'sync' / job / 'checkpoint.json').read_bytes())
    assert not any(key.startswith('index-group-') for key in state['files'])
    assert not _index_calls(transport)


@pytest.mark.parametrize('change', [
    lambda rows: rows[0].update(thscode='600000.SH'),
    lambda rows: rows[1].update(thscode=rows[0]['thscode']),
    lambda rows: rows[0]['item'][0].update(date_ms=sync.midnight_ms('2026-10-19')),
    lambda rows: rows[0]['item'][0].update(high_price=10),
    lambda rows: rows[0].update(adjust='qfq'),
    lambda rows: rows.reverse(),
])
def test_batch_is_strict_about_codes_dates_and_fields(change):
    codes = sorted(sync.INDEX_NAMES)
    response = _payload(codes)
    change(response['data']['item'])
    with pytest.raises(ValueError):
        groups.unpack(response, {'codes': codes, 'start': '2026-10-20', 'end': '2026-10-20',
                                 'count': 1, 'dates_sha256': digest(['2026-10-20'])})


def test_independent_local_grant(monkeypatch):
    monkeypatch.setenv('SHIXU_SECTOR_TAIL_BATCH', '1')
    monkeypatch.delenv('SHIXU_INDEX_TAIL_BATCH', raising=False)
    assert not providers.index_tail_batch_enabled()
    monkeypatch.setenv('SHIXU_INDEX_TAIL_BATCH', '1')
    assert providers.index_tail_batch_enabled()
    monkeypatch.setenv('SHIXU_HOSTED', '1')
    assert not providers.index_tail_batch_enabled()
    with pytest.raises(ValueError):
        with providers.sector_tail_request_scope(providers.SECTOR_TAIL_BATCH_VERSION,
                                                 index_batch=providers.INDEX_TAIL_BATCH_VERSION):
            pass
