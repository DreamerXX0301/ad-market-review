"""A real SQLite queue, synthetic provider only. No account or network in tests."""
import json
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from app import core, worker
from app.adapters.providers import ProviderClient, ProviderError
from app.main import app
from app.services import source_service as sources, task_service as tasks
from app.services.sync_clock import CHINA
from test_platform import isolated as isolated

API = '/api/v1/market/fuyao-review'
DAY, SYMBOL, OTHER = '2026-10-20', '000818.SZ', '600000.SH'
AT = int(datetime.fromisoformat(DAY + 'T09:25').replace(tzinfo=CHINA).timestamp()) * 1000
DAY_MS = 86400000
KEY = 'private-review-test-credential'
SEQ = '993456789012345678'
FLASH = {'id': SEQ, 'seq': '893456789012345678', 'title': '测试快讯', 'create_time_ms': AT,
         'encoded_url': 'https://news.10jqka.com.cn/20261020/abc-12.shtml'}
TOPIC = {'id': '7', 'title': '测试专题', 'pinned_flag': 1}
ANOMALY = {'analysis_id': 'a', 'domain': 'A_SHARES', 'analysis_content': '公告披露',
           'first_publish_time': AT, 'create_time': AT - DAY_MS, 'tag_code': 'LIMIT_UP', 'tag_name': '涨停',
           'link_url': 'https://flow.10jqka.com.cn/app/anomaly_analysis/?thsHqCode=000818&marketId=33'}


class Market:
    snapshot = 'review-first'

    def status(self):
        return {'data_end': DAY, 'ready': True, 'snapshot_id': self.snapshot}

    def calendar(self):
        return ['2026-10-19', DAY]

    def reference(self):
        return {'master': {SYMBOL: {'kind': 'stock', 'name': '甲'}, OTHER: {'kind': 'stock', 'name': '乙'},
                           '000001.SH': {'kind': 'index', 'name': '指数'}}}


def event(i):
    return {'thscode': SYMBOL, 'warn_timestamp': AT + i * 1000, 'warn_type': '68710',
            'bid_amount': 100000, 'bid_change_ratio': 0.024, 'bid_price': None}


def auction(page=1):
    return {'trade_date': DAY, 'mode': 'history', 'item': [event(i) for i in range(20)] if page == 1 else [event(20)],
            'pagination': {'page': page, 'size': 20, 'total': 21, 'has_next': page == 1}}


class Desk:
    def __init__(self):
        self.client = TestClient(app)
        self.hits = []
        self.market = Market()
        self.responses = {
            'flash/list': {'items': [FLASH]}, 'flash/refresh': {'items': []},
            'article/detail': {'encoded_seq': 'abc-12', 'title': FLASH['title'],
                               'content': '<p>正文</p><script>x()</script><p>第二段</p>'},
            'topic/hot-list': {'items': [TOPIC], 'has_more': True, 'next_cursor': 'opaque-topic'},
            'notice/list': {'items': [{'seq': SEQ, 'title': '测试公告', 'pc_url': 'javascript:alert(0)'}],
                            'next_ctime': '1.72345000352E9'},
            'notice/detail': {'seq': SEQ, 'title': '测试公告', 'summary': {'items': [{'title': '标题', 'content': '解读'}]}},
            'stock/timeline-list': {'items': [{'id': 'a', 'title': '测试个股消息'}], 'has_more': True, 'offset': 'opaque'},
            'constituents/ths-index-list-by-stock': {'item': [{'thscode': SYMBOL, 'index_list': [
                {'thscode': '885000.TI', 'name': '行业', 'type': 'industry'}]}]},
            'anomaly/analysis': {'items': [ANOMALY], 'was_truncated': False},
            'special-data/hot-stock-list-history': {'date': DAY, 'item': [{'thscode': SYMBOL, 'rank': 1}]},
            'special-data/auction-opportunity-dates': {'dates': [DAY]},
            'special-data/auction-stock-opportunities': auction(),
            'special-data/hot-stock-rank-trend': {'item': [{'thscode': SYMBOL, 'date': DAY, 'rank': None}]},
            'special-data/dragon-tiger-stock-institution': {'trade_date': DAY, 'thscode': SYMBOL, 'item': [
                {'range_days': 1, 'start_date': DAY, 'end_date': DAY, 'org_buy_value': 50.5, 'org_sell_value': 31,
                 'org_net_value': 19.5, 'buy_departments': [{'name': '机构专用'}], 'sell_departments': []}]},
        }

    def get(self, scope, **params):
        response = self.client.get(API, params={'scope': scope, **params})
        assert response.status_code == 200, response.text
        assert 'no-store' in response.headers['cache-control'] and KEY not in response.text
        return response.json()

    def post(self, action, **args):
        return self.client.post(API + '/jobs', json={'action': action, 'request_key': core.new_id(), **args})

    def run(self, action, **args):
        response = self.post(action, **args)
        assert response.status_code == 200 and KEY not in response.text, response.text
        job = tasks.claim_next('test')
        assert job['job_id'] == response.json()['task_id']
        worker.dispatch(job)
        return tasks.task_view(job['job_id'])


@pytest.fixture
def desk(isolated, monkeypatch):
    sources.configure('fuyao', {'api_key': KEY})
    desk = Desk()
    monkeypatch.setattr(core, 'get_market', lambda: desk.market)

    def request(client, path, params, *, before_attempt, **kwargs):
        assert client.source_id == 'fuyao' and client.key == KEY
        before_attempt()
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')  # A writer is allowed during fetch.
        key = '/'.join(path.split('/')[-2:])
        desk.hits.append((key, params))
        payload = desk.responses[key]
        if isinstance(payload, Exception):
            raise payload
        if callable(payload):
            payload = payload()
        return {'code': 0, 'data': payload, 'request_id': 'sample'}

    monkeypatch.setattr(ProviderClient, 'request', request)
    return desk


def test_feed_is_manual_idempotent_and_refreshes_from_one_exact_record(desk):
    assert not desk.get('feed')['sections']
    job = desk.post('feed', request_key='feed').json()
    assert desk.post('feed', request_key='feed').json()['task_id'] == job['task_id']
    assert desk.post('feed').json()['task_id'] == job['task_id']
    assert desk.get('feed')['pending']['status'] == 'queued' and not desk.hits
    worker.dispatch(tasks.claim_next('test'))
    page = desk.get('feed')
    assert page['sections']['flash']['items'][0]['id'] == SEQ
    assert page['sections']['topics']['items'][0]['pinned']
    assert 'opaque-topic' not in json.dumps(page)
    assert desk.post('feed', request_key='feed').json()['status'] == 'succeeded'
    assert desk.post('day', request_key='feed', date=DAY).status_code == 409
    assert desk.post('feed').status_code == 409
    desk.responses['flash/refresh']['items'] = [FLASH, {**FLASH, 'id': '88', 'seq': '9', 'create_time_ms': AT + 1000}]
    result = desk.run('feed', revision=page['revision'])
    assert result['status'] == 'succeeded'
    assert desk.hits[-2] == ('flash/refresh', {'tag_id': 21103, 'seq': FLASH['seq'], 'create_time_ms': AT})
    page = desk.get('feed')
    assert page['sections']['flash']['new_count'] == 1
    desk.responses['flash/refresh']['items'] = []
    desk.run('feed', revision=page['revision'])
    assert len(desk.get('feed')['sections']['flash']['items']) == 2
    assert desk.hits[-2][1]['seq'] == '9' and desk.hits[-2][1]['create_time_ms'] == AT + 1000


def test_news_details_and_continuations_are_bound_to_the_saved_page(desk):
    desk.run('feed')
    rev = desk.get('feed')['revision']
    assert desk.post('article', revision=rev, item_id='99').status_code == 422
    desk.run('article', revision=rev, item_id=SEQ)
    assert desk.hits[-1] == ('article/detail', {'client_type': 'WEB', 'encoded_seq': 'abc-12'})
    page = desk.get('feed')
    assert page['sections']['flash']['items'][0]['detail']['content'] == '正文\n第二段'
    assert desk.post('flash_more', revision=rev).status_code == 409
    desk.responses['flash/list'] = {'items': [{**FLASH, 'id': '7', 'seq': '2', 'create_time_ms': AT - 1000}]}
    desk.run('flash_more', revision=page['revision'])
    assert desk.hits[-1][1]['seq'] == FLASH['seq']
    desk.responses['topic/hot-list'] = {'items': [TOPIC, {**TOPIC, 'id': '8'}], 'has_more': False}
    desk.run('topic_more', revision=desk.get('feed')['revision'])
    assert desk.hits[-1][1]['cursor'] == 'opaque-topic'
    assert not desk.get('feed')['sections']['topics']['more']
    assert len(desk.get('feed')['sections']['topics']['items']) == 2


def test_notice_continuation_empty_end_dedupe_and_independent_current_scope(desk):
    params = {'instrument_id': SYMBOL}
    assert desk.run('current', **params)['status'] == 'succeeded'
    page = desk.get('current', **params)
    assert not desk.get('stock', date=DAY, **params)['sections']
    assert page['sections']['notices']['items'][0]['url'] is None
    desk.run('notice_detail', revision=page['revision'], item_id=SEQ, **params)
    page = desk.get('current', **params)
    assert page['sections']['notices']['items'][0]['detail']['paragraphs'][0]['content'] == '解读'
    batch = desk.responses['notice/list']
    batch['items'].append({'seq': '2', 'title': '下一条'})
    batch['next_ctime'] = '1.2E9'
    desk.run('notice_more', revision=page['revision'], **params)
    assert desk.hits[-1][1]['ctime'] == '1.72345000352E9'
    page = desk.get('current', **params)
    assert len(page['sections']['notices']['items']) == 2
    assert page['sections']['notices']['items'][0]['detail']
    batch['items'] = []
    desk.run('notice_more', revision=page['revision'], **params)
    page = desk.get('current', **params)
    assert not page['sections']['notices']['more']
    desk.responses['stock/timeline-list'] = {'items': [], 'has_more': False}
    desk.run('timeline_more', revision=page['revision'], **params)
    assert desk.hits[-1][1]['offset'] == 'opaque'
    assert desk.post('notice_more', **params, revision=desk.get('current', **params)['revision']).status_code == 422


def test_market_preserves_events_and_excludes_other_markets_or_future_tags(desk):
    desk.responses['anomaly/analysis']['items'].extend([
        {**ANOMALY, 'analysis_id': 'b', 'domain': 'FUND'},
        {**ANOMALY, 'analysis_id': 'c', 'tag_code_update_time': AT + DAY_MS},
    ])
    assert desk.run('day', date=DAY)['status'] == 'partial'
    view = desk.get('day', date=DAY)
    anomaly = view['sections']['anomaly']
    assert anomaly['items'][0]['symbol'] == SYMBOL and anomaly['items'][0]['time'] == AT - DAY_MS
    assert len(anomaly['items']) == 1 and anomaly['skipped'] == 1 and anomaly['other_domains'] == 1
    assert view['sections']['auction']['more'] and view['sections']['auction']['total'] == 21
    desk.responses['special-data/auction-stock-opportunities'] = auction(2)
    assert desk.run('auction_more', date=DAY, revision=view['revision'])['status'] == 'succeeded'
    updated = desk.get('day', date=DAY)['sections']['auction']
    assert len(updated['items']) == 21 and updated['items'][0]['change'] == 0.024 and not updated['more']
    assert updated['items'][0]['price'] is None
    assert not desk.get('day', date='2026-10-19')['sections']


def test_stock_rank_and_institution_net_strict_inputs(desk):
    params = {'instrument_id': SYMBOL, 'date': DAY}
    assert desk.run('stock', **params)['status'] == 'succeeded'
    page = desk.get('stock', **params)
    sections = page['sections']
    assert sections['institution']['items'][0]['net_value'] == 19.5
    assert sections['trend']['items'][0]['rank'] is None
    assert desk.hits[-1][1]['begin_date'] == '2026-10-18'
    desk.responses['special-data/hot-stock-rank-trend']['item'][0]['date'] = '2026-10-21'
    desk.responses['special-data/dragon-tiger-stock-institution']['item'][0]['org_net_value'] = 999
    result = desk.run('stock', revision=page['revision'], **params)
    assert result['status'] == 'partial'
    page = desk.get('stock', **params)
    assert set(page['failures']) == {'trend', 'institution'}
    assert page['sections']['institution'] == sections['institution']


def test_batch_reverse_only_promotes_verified_symbols_and_reuses_local_entries(desk):
    assert desk.run('boards', instrument_ids=[SYMBOL, OTHER])['status'] == 'partial'
    assert desk.hits == [('constituents/ths-index-list-by-stock', {'thscode': f'{SYMBOL},{OTHER}'})]
    page = desk.get('boards')['sections']['boards']
    assert page['items'][1]['indexes'] is None
    assert desk.get('current', instrument_id=SYMBOL)['sections']['boards']['via_batch']
    assert not desk.get('current', instrument_id=OTHER)['sections']
    assert len(desk.hits) == 1
    assert not desk.get('stock', instrument_id=SYMBOL, date=DAY)['sections']


@pytest.mark.parametrize('invalid', [
    {'action': 'current', 'date': DAY, 'instrument_id': SYMBOL}, {'action': 'day', 'date': '2026-10-21'},
    {'action': 'stock', 'date': DAY, 'instrument_id': '000001.SH'}, {'action': 'boards', 'instrument_ids': []},
    {'action': 'boards', 'instrument_ids': [SYMBOL] * 101}, {'action': 'boards', 'instrument_ids': [SYMBOL] * 2},
    {'action': 'feed', 'seq': '99'}, {'action': 'feed', 'url': 'https://example.org'},
    {'action': 'feed', 'item_id': SEQ}, {'action': 'article'}, {'action': 'custom'},
])
def test_reject_ungranted_requests(desk, invalid):
    assert desk.post(**invalid).status_code == 422
    assert not desk.hits


@pytest.mark.parametrize('action,raised', [('pause', tasks.TaskPaused), ('cancel', tasks.TaskCancelled)])
def test_cancel_or_pause_during_fetch_cannot_publish_or_request_next(desk, action, raised):
    task_id = desk.post('feed').json()['task_id']
    def stop():
        tasks.change_task(task_id, action)
        return {'items': [FLASH]}
    desk.responses['flash/list'] = stop
    claimed = tasks.claim_next('test')
    with pytest.raises(raised):
        worker.dispatch(claimed)
    assert len(desk.hits) == 1 and not desk.get('feed')['sections']
    assert not tasks.claim_next('test')
    if action == 'pause':
        tasks.change_task(task_id, 'resume')
        desk.responses['flash/list'] = {'items': [FLASH]}
        replacement = tasks.claim_next('test')
        assert replacement['lease_owner'] != claimed['lease_owner']
        with pytest.raises(tasks.TaskCancelled):
            worker.dispatch(claimed)
        worker.dispatch(replacement)
        assert desk.get('feed')['sections']['flash']['items']


def test_credential_and_snapshot_pinned_before_any_external_request(desk):
    desk.post('current', instrument_id=SYMBOL)
    grant = tasks.claim_next('test')
    desk.market.snapshot = 'other-generation'
    with pytest.raises(ValueError, match='行情代际'):
        worker.dispatch(grant)
    desk.market.snapshot = 'review-first'
    sources.configure('fuyao', {'api_key': 'test-new-credential'})
    with pytest.raises(ValueError, match='授权'):
        worker.dispatch(grant)
    assert not desk.hits


def test_credential_switch_in_flight_aborts_all_sections(desk):
    def switch():
        sources.configure('fuyao', {'api_key': 'test-new-credential'})
        return {'items': [FLASH]}
    desk.responses['flash/list'] = switch
    with pytest.raises(ValueError, match='授权'):
        desk.run('feed')
    assert len(desk.hits) == 1 and not desk.get('feed')['sections']


@pytest.mark.parametrize('status,code', [(429, 4001), (403, None), (200, 2003)])
def test_access_denial_stops_pass_and_sanitizes_messages(desk, status, code):
    desk.responses['flash/list'] = ProviderError(KEY, status=status, code=code)
    task = desk.run('feed')
    assert task['status'] == 'failed' and KEY not in json.dumps(task)
    assert len(desk.hits) == 1
    assert not desk.get('feed')['sections'] and len(desk.get('feed')['failures']) == 2


def test_sensitive_echo_is_never_published(desk):
    desk.responses['flash/list']['items'] = [{**FLASH, 'title': KEY}]
    result = desk.run('feed')
    assert result['status'] == 'partial' and KEY not in json.dumps(result)
    assert 'flash' not in desk.get('feed')['sections']
    assert all(KEY not in p.read_text() for p in (core.published_dir() / 'fuyao-review-v1').glob('*.json'))


@pytest.mark.parametrize('mutation', ['real_time', 'day', 'outside', 'missing_day', 'gap'])
def test_reject_auction_mixed_day_or_incomplete_page(desk, mutation):
    data = desk.responses['special-data/auction-stock-opportunities']
    if mutation == 'real_time':
        data['mode'] = 'real_time'
    if mutation == 'day':
        data['trade_date'] = '2026-10-19'
    if mutation == 'outside':
        data['item'][0]['warn_timestamp'] -= DAY_MS
    if mutation == 'gap':
        data['item'].pop()
    if mutation == 'missing_day':
        desk.responses['special-data/auction-opportunity-dates']['dates'] = ['2026-10-19']
    result = desk.run('day', date=DAY)
    assert result['status'] == 'partial' and 'auction' not in desk.get('day', date=DAY)['sections']
    if mutation == 'missing_day':
        assert all('auction-stock' not in path for path, params in desk.hits)


def test_corrupt_archive_blocks_cursor_and_can_be_rebuilt(desk):
    desk.run('feed')
    page = desk.get('feed')
    path = core.published_dir() / 'fuyao-review-v1' / (page['revision'] + '.json')
    altered = json.loads(path.read_text())
    altered['sections']['flash']['_cursor'] = '987'
    path.write_text(json.dumps(altered))
    assert desk.get('feed')['warnings'] and not desk.get('feed')['sections']
    assert desk.post('flash_more', revision=page['revision']).status_code == 422
    result = desk.run('feed', revision=page['revision'])
    assert result['status'] == 'succeeded'
    assert desk.hits[-2][1]['seq'] == '0'


def test_hosted_is_closed_including_old_jobs(desk, monkeypatch):
    desk.post('day', date=DAY)
    monkeypatch.setattr(app.state, 'hosted', True)
    monkeypatch.setenv('SHIXU_HOSTED', '1')
    assert desk.client.get(API, params={'scope': 'feed'}).status_code == 403
    assert desk.post('feed').status_code == 403
    with pytest.raises(ValueError, match='未通过核验'):
        worker.dispatch(tasks.claim_next('test'))
    assert not desk.hits


def test_unconfigured_and_daily_limit_still_allow_local_reads(desk):
    desk.run('feed')
    from app.adapters.providers import quota_day
    with core.connect() as db:
        old = sources._credential_revision(db, 'fuyao')
    sources._record_fuyao_limit(old, quota_day())
    page = desk.get('feed')
    assert page['sections'] and '额度' in page['blocked']
    assert desk.post('feed', revision=page['revision']).status_code == 409
    sources.configure('fuyao', {'api_key': 'replacement-test-key'})
    assert not desk.get('feed')['blocked']
    with core.connect() as db:
        db.execute("UPDATE provider_connection SET enabled=0 WHERE connection_id='fuyao'")
    assert desk.get('feed')['blocked'] and desk.post('feed', revision=page['revision']).status_code == 409

def test_auction_equal_second_overlap_preserves_new_rows_and_advances_real_page(desk):
    path = 'special-data/auction-stock-opportunities'
    desk.responses[path]['pagination']['total'] = 41
    desk.run('day', date=DAY)
    rev = desk.get('day', date=DAY)['revision']
    page2 = auction(2)
    page2['item'] = [event(i) for i in range(11, 31)]
    page2['pagination'].update(total=41, has_next=True)
    desk.responses[path] = page2
    assert desk.run('auction_more', date=DAY, revision=rev)['status'] == 'partial'
    view = desk.get('day', date=DAY)
    auction_view = view['sections']['auction']
    assert auction_view['overlap'] == 9 and len(auction_view['items']) == 31 and auction_view['more']
    page2['item'] = [event(40)]
    page2['pagination'].update(page=3, has_next=False)
    assert desk.run('auction_more', date=DAY, revision=view['revision'])['status'] == 'partial'
    last = desk.get('day', date=DAY)['sections']['auction']
    assert not last['more'] and len(last['items']) == 32 and last['total'] == 41
    assert last['page'] == 3 and '去重 9 条' in last['warning']


def test_conflicting_duplicate_cannot_overwrite_auction(desk):
    desk.run('day', date=DAY)
    original = desk.get('day', date=DAY)
    page2 = auction(2)
    page2['item'] = [{**event(1), 'bid_price': 15}]
    desk.responses['special-data/auction-stock-opportunities'] = page2
    assert desk.run('auction_more', date=DAY, revision=original['revision'])['status'] == 'failed'
    assert desk.get('day', date=DAY)['sections']['auction'] == original['sections']['auction']


def test_stock_auction_is_explicit_scoped_and_does_not_replace_market_results(desk):
    params = {'date': DAY, 'instrument_id': SYMBOL}
    desk.run('stock', **params)
    view = desk.get('stock', **params)
    assert 'auction' not in view['sections']
    desk.run('stock_auction', **params, revision=view['revision'])
    assert desk.hits[-1][1]['thscodes'] == SYMBOL
    next_view = desk.get('stock', **params)
    assert next_view['sections']['trend'] == view['sections']['trend']
    assert next_view['sections']['auction']['more']
    assert not desk.get('day', date=DAY)['sections']
    page = auction(2)
    page['item'][0]['thscode'] = OTHER
    desk.responses['special-data/auction-stock-opportunities'] = page
    assert desk.run('stock_auction_more', revision=next_view['revision'], **params)['status'] == 'failed'
    assert '股票不符' in desk.get('stock', **params)['failures']['auction']['reason']
