"""The normal increment and stock pages share a single verified daily archive."""
import json

import pytest

from app import core, worker
from app.adapters.providers import ProviderError
from app.services import market_supplement, sector_chart_batch_jobs, task_service as tasks
from app.services.fuyao_review import after_close as close, store
from test_fuyao_review import ANOMALY, API, DAY, KEY, OTHER, SEQ, SYMBOL, desk, isolated
from test_worker_chain_recovery import completed


def _chain(monkeypatch, grant=True):
    monkeypatch.setattr(sector_chart_batch_jobs, 'plan_sector_chart_batch', lambda *a, **k: {})
    monkeypatch.setattr(worker, '_queue_local_sync_checks', lambda *a: None)
    monkeypatch.setenv('SHIXU_AFTER_CLOSE_ANOMALY', '1')
    params = {'source_id': 'fuyao', 'data_chain_version': 'sector-charts-increment-v1',
              'sync_completion_date': DAY, **(close.freeze() if grant else {})}
    assert (close.MARKER in params) == grant
    completed('increment', params, DAY)
    chart, = worker.recover_followups()
    assert chart['parameters'].get(close.MARKER) == params.get(close.MARKER)
    job = tasks.claim_next('test')
    assert job['job_id'] == chart['job_id']
    worker._authorize_chain(job)
    tasks.finish(job['job_id'], 'succeeded')
    supplement, = worker.recover_followups()
    assert supplement['parameters'].get(close.MARKER) == params.get(close.MARKER)
    assert supplement['parameters']['operation'] == 'market_supplement'
    return tasks.claim_next('test')


def _dispatch(job, monkeypatch):
    monkeypatch.setattr(market_supplement, 'execute_supplement', lambda *args: {'quality': 'complete'})
    for name in ('_noon_close_after_supplement', '_workspace_after_data', '_warm_pane_after_supplement'):
        monkeypatch.setattr(worker, name, lambda *args: None)
    worker.dispatch(job)
    assert tasks.task_view(job['job_id'])['status'] == 'succeeded'


def test_shared_day_uses_one_call_and_never_overwrites_auction(desk, monkeypatch):
    desk.run('auction', date=DAY)
    before = desk.get('day', date=DAY, section='auction')['sections']
    assert set(before) == {'auction'}
    desk.hits.clear()
    _dispatch(_chain(monkeypatch), monkeypatch)
    assert desk.hits == [('anomaly/analysis', {'begin_date': DAY, 'end_date': DAY})]
    day = desk.get('day', date=DAY)
    assert day['sections']['auction'] == before['auction']
    assert day['last']['action'] == 'day_anomaly'
    expected = day['sections']['anomaly']['items']
    assert len(expected) == 1
    for symbol in (SYMBOL, OTHER, SYMBOL):
        result = desk.get('stock', date=DAY, instrument_id=symbol)
        assert result['day_sections']['anomaly']['items'] == (expected if symbol == SYMBOL else [])
        assert len(result['day_sections']['auction']['items']) == (20 if symbol == SYMBOL else 0)
        assert result['sections'] == {} and result['revision'] is None
    assert not desk.get('stock', date='2026-10-19', instrument_id=SYMBOL)['day_sections']
    assert not desk.get('stock', date=DAY, instrument_id=SYMBOL, section='institution')['sections']
    _dispatch(_chain(monkeypatch), monkeypatch)
    assert len(desk.hits) == 1 and desk.get('day', date=DAY)['revision'] == day['revision']


@pytest.mark.parametrize('case', ['legacy', 'disabled', 'hosted', 'changed', 'newer', 'failed', 'invalid'])
def test_optional_input_leaves_primary_task_and_archive_intact(desk, monkeypatch, case):
    job = _chain(monkeypatch, grant=case != 'legacy')
    if case == 'disabled':
        monkeypatch.setenv('SHIXU_AFTER_CLOSE_ANOMALY', '0')
    if case == 'hosted':
        monkeypatch.setattr(close, 'hosted_site', lambda: True)
    if case == 'changed':
        monkeypatch.setattr(close, 'source_state', lambda db: ('replaced', None))
    if case == 'newer':
        monkeypatch.setattr(desk.market, 'status', lambda: {
            'ready': True, 'data_end': '2026-10-21', 'snapshot_id': 'next'})
    if case == 'failed':
        desk.responses['anomaly/analysis'] = ProviderError(KEY, status=429)
    if case == 'invalid':
        desk.responses['anomaly/analysis'] = {'items': [], 'was_truncated': 'false'}
    _dispatch(job, monkeypatch)
    assert len(desk.hits) == int(case in ('failed', 'invalid'))
    assert not desk.get('day', date=DAY)['sections']
    logs = tasks.task_view(job['job_id'])['logs']
    assert KEY not in json.dumps(logs)
    assert any(event['stage'] == close.VERSION for event in logs) == (case != 'legacy')


def test_interruption_cannot_publish_or_duplicate_call(desk, monkeypatch):
    job = _chain(monkeypatch)

    def stop():
        tasks.change_task(job['job_id'], 'pause')
        return {'items': [ANOMALY], 'was_truncated': False}

    desk.responses['anomaly/analysis'] = stop
    with pytest.raises(tasks.TaskPaused):
        close.supplement(job)
    assert not desk.get('day', date=DAY)['sections']
    tasks.change_task(job['job_id'], 'resume')
    close.supplement(tasks.claim_next('replacement'))
    assert len(desk.hits) == 1 and not desk.get('day', date=DAY)['sections']


def test_scoped_actions_and_daily_cache_fail_closed(desk):
    desk.run('day', date=DAY)
    day = desk.get('day', date=DAY)
    for symbol in (SYMBOL, OTHER):
        view = desk.get('stock', date=DAY, instrument_id=symbol)
        assert len(view['day_sections']['hot']['items']) == int(symbol == SYMBOL)
    path = store._path(day['revision'])
    path.write_bytes(path.read_bytes().replace(b'"rank":1', b'"rank":2'))
    view = desk.get('stock', date=DAY, instrument_id=SYMBOL)
    assert not view['day_sections'] and view['warnings']
    desk.hits.clear()
    desk.run('institution', date=DAY, instrument_id=SYMBOL)
    assert desk.hits == [('special-data/dragon-tiger-stock-institution', {'thscode': SYMBOL, 'date': DAY})]
    assert desk.client.get(API, params={'scope': 'day', 'date': DAY, 'section': 'timeline'}).status_code == 422


def test_summary_read_omits_unused_detail_and_retains_the_verified_revision(desk):
    desk.run('boards', instrument_ids=[SYMBOL, OTHER])
    full = desk.get('boards')
    small = desk.get('boards', view='summary')
    assert small['revision'] == full['revision']
    assert small['sections']['boards']['items'] == [
        {'id': SYMBOL, 'received': True}, {'id': OTHER, 'received': False}]
    assert desk.get('current', instrument_id=SYMBOL)['sections']['boards']['items'][0]['indexes']
    assert store.project({'boards': {'items': [{'id': SYMBOL, 'indexes': []}]}},
                         summary=True)['boards']['items'][0]['received'] is True
    desk.run('feed')
    before = desk.get('feed', view='summary')
    assert before['sections']['flash']['items'][0]['has_detail'] is False
    desk.run('article', revision=before['revision'], item_id=SEQ)
    desk.hits.clear()
    page = desk.get('feed')
    updated = desk.get('feed', view='summary')
    assert updated['revision'] == page['revision'] != before['revision']
    assert updated['sections']['topics'] == page['sections']['topics']
    item = updated['sections']['flash']['items'][0]
    assert set(item) == {'id', 'title', 'url', 'can_open', 'has_detail'}
    assert item['id'] == SEQ and item['has_detail'] and item['can_open']
    assert desk.get('feed')['sections']['flash']['items'][0]['detail']['content']
    for params in ({'scope': 'current', 'instrument_id': SYMBOL, 'view': 'summary'},
                   {'scope': 'boards', 'view': 'unknown'}):
        assert desk.client.get(API, params=params).status_code == 422
    assert not desk.hits


def test_local_flash_joins_search_and_timeline_only_at_its_capture_time(desk, monkeypatch):
    from datetime import datetime
    from app.services import news_events as archive, news_search, news_timeline
    from app.services.sync_clock import CHINA
    from app.services.fuyao_review import flash_archive
    from test_fuyao_review import AT, DAY_MS, SEQ

    observed = AT + 30_000
    moment = lambda ms: datetime.fromtimestamp(ms / 1000, CHINA)
    monkeypatch.setattr(core, 'now_ms', lambda: observed)
    monkeypatch.setattr(archive, 'now_china', lambda: moment(observed + 500))
    original = news_timeline.status(DAY)['content_revision']
    desk.run('feed')
    page = news_timeline.timeline(DAY)
    item = page['items'][0]['item']
    assert item['source'] == '同花顺快讯' and item['id'] == SEQ
    assert item['first_seen_at'] == moment(observed).isoformat()
    assert page['content_revision'] != original and not page['coverage_complete']
    assert not page['verified'] and 'article' not in item
    assert not news_timeline.timeline(DAY, as_of=moment(AT + 1).isoformat())['items']
    assert news_search.search('测试快讯', DAY)['total'] == 1
    observed += DAY_MS
    rev = desk.get('feed')['revision']
    desk.run('article', item_id=SEQ, revision=rev)
    desk.run('feed', revision=desk.get('feed')['revision'])
    desk.hits.clear()
    early = news_timeline.timeline(DAY)
    assert early['items'][0]['item'] == item and early['late_count'] == 1
    late = news_timeline.timeline(DAY, include_late=True)
    assert '正文' in late['items'][0]['item']['article']
    assert '_encoded' not in json.dumps(late) and '_seq' not in json.dumps(late)
    with core.connect() as db:
        rows, verified, errors = news_timeline._records(db, moment(AT - 1), moment(AT + 1), moment(observed))
        assert not rows and not verified and not errors
        assert not db.execute('SELECT 1 FROM market_news_version').fetchone()
    monkeypatch.setattr(flash_archive, 'hosted_site', lambda: True)
    assert news_search.search('测试快讯', DAY)['total'] == 0
    assert not news_timeline.timeline(DAY)['items'] and not desk.hits


def test_late_flash_and_damaged_archive_are_never_backfilled(desk, monkeypatch):
    from datetime import datetime
    from app.services import news_events as archive, news_search, news_timeline
    from app.services.sync_clock import CHINA
    from test_fuyao_review import AT, DAY_MS
    observed = AT + DAY_MS
    monkeypatch.setattr(core, 'now_ms', lambda: observed)
    monkeypatch.setattr(archive, 'now_china', lambda: datetime.fromtimestamp(observed / 1000, CHINA))
    desk.run('feed')
    assert news_timeline.timeline(DAY)['total'] == 0
    assert news_timeline.timeline(DAY)['late_count'] == 1
    assert news_search.search('测试快讯', DAY)['total'] == 0
    assert news_search.search('测试快讯', DAY, include_late=True)['total'] == 1
    store._path(desk.get('feed')['revision']).write_text('{}')
    result = news_search.search('测试快讯', DAY, include_late=True)
    assert not result['items'] and '校验' in result['reason']


def test_legacy_flash_body_survives_a_later_unchanged_list(desk, monkeypatch):
    from datetime import datetime
    from app.services import news_events as archive, news_timeline
    from app.services.sync_clock import CHINA
    from test_fuyao_review import AT, SEQ
    monkeypatch.setattr(core, 'now_ms', lambda: AT + 1000)
    desk.run('feed')
    desk.run('article', revision=desk.get('feed')['revision'], item_id=SEQ)
    key = store.slot('feed')
    saved = store.load(key, desk.get('feed')['revision'])
    saved['flash']['items'][0].pop('_captured')
    saved['flash']['fetched_at_ms'] = AT + 2000
    sha = store.save(key, saved)
    with core.connect() as db:
        store.bind(db, key, {'sha': sha})
    instant = lambda delta: datetime.fromtimestamp((AT + delta) / 1000, CHINA)
    monkeypatch.setattr(archive, 'now_china', lambda: instant(3000))
    assert not news_timeline.timeline(DAY, as_of=instant(1500).isoformat())['items']
    assert '正文' in news_timeline.timeline(DAY)['items'][0]['item']['article']
