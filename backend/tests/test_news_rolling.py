"""Clock-driven worker and API tests. No live providers or shared database."""
from datetime import date, datetime, timedelta
import sqlite3
import subprocess

from fastapi.testclient import TestClient
import httpx
import pytest

from app import core
from app.main import app
from app.adapters import news_flash
from app.services import news_events as archive, news_plan as plan, news_recovery as recovery
from app.services import news_rolling as rolling, news_scheduler as scheduler, news_timeline as timeline
from app.services.sync_clock import CHINA

DAY = '2026-12-14'
PATH = '/api/v1/market/news-events'
SETTINGS = '/api/v1/settings/automatic-tasks/news'


def at(d, clock):
    return datetime.fromisoformat(f'2026-12-{d:02d}T{clock}+08:00').astimezone(CHINA)


def article(day, clock, title='原始消息', identifier=None):
    t = at(day, clock)
    return dict(id=identifier or str(int(t.timestamp())), source='测试来源', title=title,
                url='https://example.test/notice', published_at=t.isoformat())


def count(table):
    with core.connect() as db:
        return db.execute('SELECT count(*) FROM ' + table).fetchone()[0]


class Local:
    def __init__(self):
        self.now = at(14, '10:20:24')
        self.source = []
        self.calls = []
        self.worker = self.fresh()

    def fresh(self):
        return scheduler.NewsScheduler(clock=lambda: self.now, collector=self.fetch)

    def fetch(self, kind, *args):
        self.calls.append((kind, *args))
        if kind == 'trade_calendar':
            return {'state': 'failed'}
        if kind == 'calendar':
            return {'events': [], 'source': '测试日程', 'source_url': 'https://example.test/calendar'}
        assert kind == 'rolling_flash'
        start, cutoff, pages = args
        assert 0 < int(pages) <= recovery.MAX_PAGES
        assert self.now - timedelta(days=7) <= archive._time(start) < archive._time(cutoff) <= self.now
        return {'status': 'complete', 'pages': 1, 'items': [
            {**item, 'first_seen_at': self.now.isoformat()} for item in self.source
            if start < item['published_at'] <= cutoff]}

    def tick(self, day=None, clock=None, *, restart=False):
        if day:
            self.now = at(day, clock)
        if restart:
            self.worker = self.fresh()
        self.worker.next_check = 0
        self.worker.tick()

    def finish(self):
        # Trading minutes reserve the first 20 and last 15 seconds for quotes.
        for index in range(120):
            if not timeline.status()['pending']:
                return
            self.now += timedelta(seconds=15)
            self.tick(restart=index % 2 == 0)
        pytest.fail(f"未完成有界追收 {len(self.calls)} {timeline.status()['pending']}")


@pytest.fixture
def local(tmp_path, monkeypatch):
    for name in ('SHIXU_SQLITE_PATH','SHIXU_WORK_DIR','SHIXU_PUBLISHED_DIR','SHIXU_RAW_DIR'):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    monkeypatch.setenv('SHIXU_NEWS_CLS_LOCAL_AUTHORIZED', '1')
    monkeypatch.setenv('SHIXU_EVENT_CALENDAR_ENABLED', '0')
    test = Local()
    monkeypatch.setattr(archive, 'now_china', lambda: test.now)
    core.ensure_ready()
    days = [date(2026, 12, d).isoformat() for d in range(1, 31) if date(2026, 12, d).weekday() < 5]
    core.set_setting(plan.CALENDAR_KEYS[0], {'source_id': 'fuyao', 'state': 'ready', 'days': days,
                                             'source_sha256': 'a' * 64})
    assert not plan.read_settings()['enabled']
    plan.configure({'expected_revision': 0, 'enabled': True})
    return test


def test_settings_local_only_grant_independent_and_hosted_denied(local, monkeypatch):
    client = TestClient(app)
    assert client.get(SETTINGS).json()['source_authorized'] is None
    assert client.put(SETTINGS, json={'enabled': False, 'expected_revision': 0}).status_code == 409
    for invalid in (1, 'true', None):
        assert client.put(SETTINGS, json={'enabled': invalid, 'expected_revision': 1}).status_code == 422
    assert client.put(SETTINGS, json={'enabled': False, 'expected_revision': 1}).json()['revision'] == 2
    local.tick()
    assert local.calls == []
    assert client.put(SETTINGS, json={'enabled': True, 'expected_revision': 2}).json()['revision'] == 3
    monkeypatch.delenv('SHIXU_NEWS_CLS_LOCAL_AUTHORIZED')
    local.tick(restart=True)
    assert not local.calls and count('job') == 0
    monkeypatch.setattr(app.state, 'hosted', True)
    assert client.put(SETTINGS, json={'enabled': False, 'expected_revision': 3}).status_code == 403
    assert client.get(PATH + '/status').status_code == 200
    assert client.get(PATH + '/timeline').status_code == 200
    assert count('market_news_check') == 0


def test_fixed_cadence_and_auction_or_next_sample_has_priority(local):
    for t, expected, label in [
            ('06:59', 60, 'before'), ('07:00', 15, 'before'), ('09:29', 15, 'before'),
            ('09:30', 5, 'during'), ('11:29', 5, 'during'), ('11:30', 15, 'noon'),
            ('12:59', 15, 'noon'), ('13:00', 5, 'during'), ('15:00', 15, 'after'),
            ('21:59', 15, 'after'), ('22:00', 60, 'after')]:
        now = at(14, t)
        assert (plan.interval(now, True), plan.phase(now, True)) == (expected, label)
        assert plan.interval(now, None) == plan.interval(now, False) == 60
    for t in ('09:22:55', '09:25', '09:29:59', '09:30:03', '10:30:47', '12:59:53'):
        local.tick(14, t)
    assert not local.calls
    local.tick(14, '13:00:22')
    assert len(local.calls) == 1
    assert timeline.status()['next_at'] == at(14, '13:05').isoformat()
    local.tick(14, '13:00:23', restart=True)
    assert local.calls[-1][2] == at(14, '12:00:22').isoformat()
    local.tick(14, '13:05:20')
    assert local.calls[-1][1:3] == (at(14, '12:55:22').isoformat(), at(14, '13:05:20').isoformat())


def test_monday_resume_weekend_and_missing_brief_never_retroactive(local):
    local.source = [article(11, '15:00'), article(11, '18:01'), article(12, '09:00'), article(13, '20:00'),
                    article(14, '09:29:59'), article(14, '09:30'), article(14, '10:03')]
    local.tick(11, '18:00')
    local.finish()
    local.tick(14, '10:20:24', restart=True)
    initial = timeline.status()
    assert initial['pending'] == [{'start': at(11, '18:00').isoformat(), 'end': at(14, '09:20:24').isoformat()}]
    assert initial['verified_until'] == at(14, '10:20:24').isoformat()
    assert initial['continuous_until'] == at(11, '18:00').isoformat()
    assert initial['recovery']['count'] == 3
    assert timeline.timeline()['total'] == 3
    assert not archive.get_snapshot_meta(DAY, 'auction')
    local.finish()
    done = timeline.status()
    assert not done['pending'] and done['continuous_until'] == done['verified_until']
    assert done['recovery']['id'] == initial['recovery']['id']
    assert done['recovery']['count'] == 6
    assert timeline.timeline(scope='recovery')['total'] == 6
    batch = done['recovery']['batch_id']
    assert timeline.timeline(scope='recovery', batch_id=batch)['total'] == 1
    sunday = timeline.timeline('2026-12-13')
    assert sunday['total'] == 0 and sunday['late_count'] == 1
    later = timeline.timeline('2026-12-13', include_late=True)['items'][0]
    assert later['late'] and later['recovered'] and later['archived_at'].startswith(DAY)
    summary = timeline.timeline(scope='overnight')
    assert summary['overnight']['kind'] == 'weekend' and summary['total'] == 5
    assert summary['items'][0]['item']['published_at'] == at(14, '09:29:59').isoformat()
    assert timeline.timeline(scope='overnight', as_of=at(14, '09:30').isoformat())['total'] == 1
    assert archive.read_view(DAY)['stages'][0]['status'] == 'missing'
    assert count('job') == count('market_news_snapshot') == 0


def test_resume_after_ten_days_never_claims_first_three(local):
    local.tick(8, '10:00:25')
    local.finish()
    local.tick(18, '10:00:25', restart=True)
    local.finish()
    summary = timeline.status()
    assert not summary['pending'] and summary['expired']
    assert summary['expired'][0]['start'] == at(8, '10:00:25').isoformat()
    assert archive._time(summary['expired'][0]['end']) >= at(11, '10:00:25')
    assert summary['continuous_until'] == at(8, '10:00:25').isoformat()
    assert summary['verified_until'].startswith('2026-12-18')


def test_partial_coverage_stays_missing_when_new_data_arrives(local):
    base = local.fetch

    def partial(*args):
        result = base(*args)
        return {**result, 'status': 'partial', 'verified_from': int(at(14, '10:00').timestamp())}

    local.source = [article(14, '10:05')]
    local.worker.collector = partial
    local.tick()
    assert timeline.timeline()['total'] == 1
    assert timeline.status()['pending'][0]['end'] == at(14, '10:00').isoformat()
    local.source.append(article(14, '10:24'))
    local.tick(14, '10:25:22', restart=True)
    assert timeline.timeline()['total'] == 2 and timeline.status()['pending']
    local.finish()
    assert count('market_news_version') == 2


def test_revocation_and_late_returns_reject_all_payloads(local):
    local.source = [article(14, '10:05')]

    def revoke(*args):
        result = local.fetch(*args)
        plan.configure({'expected_revision': 1, 'enabled': False})
        return result

    local.worker.collector = revoke
    local.tick()
    assert not count('market_news_version') and not timeline.status()['verified']
    plan.configure({'expected_revision': 2, 'enabled': True})
    local.tick(14, '10:20:25', restart=True)
    assert len(local.calls) == 1

    def late(*args):
        result = local.fetch(*args)
        local.now += timedelta(seconds=20)
        return result

    local.worker.collector = late
    local.tick(14, '10:21:20')
    assert len(local.calls) == 2
    assert not count('market_news_version') and not timeline.status()['verified']
    local.tick(14, '10:25:20', restart=True)
    local.finish()
    assert timeline.timeline()['total'] == 1


def test_correction_retains_old_version_and_rejects_stale_pagination(local):
    local.source = [article(14, '10:18'), article(14, '10:19')]
    local.tick()
    client = TestClient(app)
    url = PATH + '/timeline'
    first = client.get(url, params={'limit': 1}).json()
    assert first['next_offset'] == 1
    again = client.get(url, params={'limit': 1, 'offset': 1, 'revision': first['revision']}).json()
    assert again['items'][0]['item']['id'] != first['items'][0]['item']['id']
    assert client.get(url, params={'offset': 1}).status_code == 422
    assert client.get(url, params={'date': DAY, 'as_of': DAY}).status_code == 422
    local.source[1]['title'] = '公告已修订'
    local.tick(14, '10:25:22')
    assert count('market_news_version') == 3
    assert client.get(url, params={'offset': 1, 'revision': first['revision']}).status_code == 409
    before = timeline.timeline(as_of=at(14, '10:22').isoformat())['items'][0]
    current = timeline.timeline()['items'][0]
    assert before['item']['title'] == '原始消息' and current['item']['title'] == '公告已修订'
    assert current['item']['first_seen_at'] == before['item']['first_seen_at']
    with pytest.raises(sqlite3.IntegrityError), core.connect() as db:
        db.execute("UPDATE market_news_version SET source_id='rewritten'")


def test_slot_uses_one_fetch_and_evening_capture_never_changes_frozen_content(local, monkeypatch):
    day = DAY
    local.source = [article(14, '08:51'), article(14, '09:04'), article(14, '12:20'),
                    article(14, '17:08'), article(14, '19:40')]
    local.tick(14, '08:45:02')
    local.finish()
    before = len(local.calls)
    local.tick(14, '09:00:01')
    assert len(local.calls) == before + 1
    first = archive.get_snapshot_meta(day, 'auction')
    assert archive.read_view(day)['stages'][0]['items'][0]['title'] == '原始消息'
    local.tick(14, '09:01:10', restart=True)
    assert len(local.calls) == before + 1
    local.tick(14, '12:30:05')
    assert archive.get_snapshot_meta(day, 'noon')['status'] == 'partial'
    local.tick(14, '17:00:02')
    assert not archive.get_snapshot_meta(day, 'after_close')
    monkeypatch.setattr(scheduler, '_published_increment', lambda db, day: True)
    local.tick(14, '17:30:02')
    close = archive.get_snapshot_meta(day, 'after_close')
    assert close['cutoff_at'] == at(14, '17:30:02').isoformat()
    local.tick(14, '19:45:00')
    local.finish()
    assert timeline.timeline()['total'] == 5
    assert archive.get_snapshot_meta(day, 'auction') == first
    assert archive.get_snapshot_meta(day, 'after_close') == close
    assert all(row['published_at'] < close['cutoff_at'] for row in archive.read_view(day)['stages'][2]['items'])


def test_source_outage_backoff_is_durable_and_empty_unverified_is_not_success(local):
    def timeout(*args):
        local.calls.append(args)
        raise subprocess.TimeoutExpired('no-source', 12)

    local.worker.collector = timeout
    local.tick()
    assert timeline.status()['pending'] and not timeline.status()['verified']
    local.tick(14, '10:20:38', restart=True)
    assert len(local.calls) == 1
    local.tick(14, '10:21:25')
    assert len(local.calls) == 2
    local.finish()
    assert not timeline.status()['pending']
    assert timeline.status()['verified'] and not timeline.timeline()['items']


def test_repeated_unverifiable_page_stops_that_interval_but_allows_new_items(local):
    local.tick(14, '08:00')
    local.finish()
    local.tick(14, '13:00:20')
    assert timeline.status()['pending']
    real = local.fetch

    def flaky(kind, start, end, pages):
        if archive._time(end) == at(14, '12:00:20'):
            return {'status': 'unavailable', 'items': [], 'pages': 1}
        return real(kind, start, end, pages)

    local.worker.collector = flaky
    for time in ('13:00:36', '13:01:37', '13:03:38'):
        local.tick(14, time)
    assert timeline.status()['exhausted']
    assert not timeline.status()['pending']
    local.source = [article(14, '13:06')]
    local.tick(14, '13:10:20')
    assert timeline.timeline()['total'] == 1 and timeline.status()['exhausted']


def test_rest_day_daily_event_calendar_only_once_and_unknown_day_stays_unknown(local, monkeypatch):
    monkeypatch.setenv('SHIXU_EVENT_CALENDAR_ENABLED', '1')
    local.tick(13, '20:00', restart=True)
    local.tick(13, '20:00:16')
    local.finish()
    local.tick(13, '21:00', restart=True)
    local.tick(13, '21:00:16')
    assert [a[0] for a in local.calls].count('calendar') == 1
    assert timeline.status()['trading_day'] is False
    assert timeline.status()['phase'] == 'closed'
    assert not archive.get_snapshot_meta('2026-12-13', 'after_close')
    core.set_setting(plan.CALENDAR_KEYS[0], {'state':'ready','source_id':'fuyao',
                    'days':['2026-12-11', DAY], 'source_sha256':'invalid'})
    assert timeline.status()['trading_day'] is None
    assert timeline.status()['interval_minutes'] == 60
    with pytest.raises(ValueError):
        timeline.timeline(scope='overnight')


def test_partial_page_receipt_excludes_same_second_and_rate_limit(monkeypatch):
    monkeypatch.setattr(news_flash, 'PAGE_SIZE', 3)
    now = at(14, '10:00')
    stamps = [int(now.timestamp()) - n for n in (1, 5, 5)]
    page = [{'id': i+1, 'ctime': t, 'title': str(i), 'shareurl': 'https://www.cls.cn/item'}
            for i, t in enumerate(stamps)]

    def source(request):
        if int(request.url.params['last_time']) <= stamps[-1] + 1:
            return httpx.Response(429)
        return httpx.Response(200, json={'errno': 0, 'data': {'roll_data': page}})

    with httpx.Client(transport=httpx.MockTransport(source)) as client:
        result = news_flash.collect(client, now-timedelta(minutes=5), now, now=lambda: now,
                                    receipt=True, page_limit=2)
    assert result['pages'] == 2 and result['limited']
    assert result['status'] == 'partial' and result['verified_from'] == stamps[-1]


def test_calendar_and_invalid_receipt_fail_closed(local):
    assert plan.interval(local.now, None) == 60
    for days in (['2026-12-10', '2026-12-33'], [DAY, DAY], ['2026-12-15', DAY], [], [123]):
        assert not plan.valid_days(days, DAY)
    core.set_setting(plan.CALENDAR_KEYS[0], {'state':'ready','source_id':'fuyao',
                    'days':['2026-12-10',DAY,'2026-12-15'], 'source_sha256':'a'*64})
    assert timeline.status()['overnight']['kind'] == 'holiday'
    local.worker.collector = lambda *args: {'status':'complete', 'items':[article(15,'09:00')]}
    local.tick()
    assert not timeline.status()['verified']
    assert not count('market_news_version')


def test_live_and_legacy_merge_no_duplicates_or_lookahead(local):
    local.source = [article(13, '20:00'), article(14, '10:12')]
    local.tick()
    local.finish()
    local.now = at(14, '12:30:04')
    archive.publish_snapshot(DAY,'noon',cutoff_at=local.now,window_start_at=at(13,'12:00'),
                             status='complete',items=local.source)
    assert timeline.timeline()['total'] == 1
    assert timeline.timeline('2026-12-13')['total'] == 0
    assert timeline.timeline('2026-12-13',include_late=True)['total'] == 1
    assert timeline.timeline(as_of=at(14,'09:30').isoformat())['total'] == 0
    assert timeline.timeline()['items'][0]['brief_stage'] == 'noon'
    local.now += timedelta(days=30)
    archive.prune_snapshots(local.now.date().isoformat())
    assert count('market_news_version') == count('market_news_check') == 0
    assert timeline.timeline(DAY)['total'] == 0


def test_keyword_search_counts_unique_publications_not_tags_or_copies(local):
    local.source = [
        {**article(13, '20:00', '推进６Ｇ和 6 G 技术'), 'summary': '推进6G和6G技术，关注6g',
         'topics': [{'name': '6G', 'basis': '行业'}]},
        {**article(14, '10:12', '移动通信'), 'topics': [{'name': '6G', 'basis': '文字'}]},
        {**article(14, '10:13', '风力 6级，阵风 6 级'), 'symbols': [
            {'name': '通信模拟', 'symbol': '000001.SZ', 'basis': '来源'}]},
    ]
    local.tick()
    local.finish()
    local.now = at(14, '12:30:04')
    archive.publish_snapshot(DAY, 'noon', cutoff_at=local.now, window_start_at=at(13, '12:00'),
                             status='complete', items=local.source)
    client = TestClient(app)
    def read(**params):
        r = client.get(PATH + '/search', params={'query': '6 G', **params})
        assert r.status_code == 200 and r.headers['cache-control'] == 'no-store'
        return r.json()
    result = read(limit=1)
    assert result['start'] == '2026-12-10' and len(result['days']) == 5
    assert result['summary'] == dict(archived=3, matches=2, occurrences=3, linked_only=1)
    assert result['items'][0]['link_match'] == '6G'
    page2 = read(offset=result['next_offset'], revision=result['revision'], limit=1)
    assert page2['items'][0]['occurrences'] == 3 and page2['items'][0]['late']
    assert page2['summary'] == result['summary'] and page2['next_offset'] is None
    assert result['days'][1]['occurrences'] == 3 and result['days'][0]['linked_only'] == 1
    assert read(on_day=DAY)['total'] == 1
    assert read(include_links=False)['total'] == 1
    assert read(query='6 级')['summary']['occurrences'] == 2
    assert read(query='000001.sz')['summary']['linked_only'] == 1
    assert read(date='2026-12-13')['total'] == 0
    assert read(date='2026-12-13', include_late=True)['total'] == 1
    assert read(days=1)['total'] == 1
    assert read(date='2026-12-15')['days'][0]['coverage'] == 'future'
    assert read(date='2026-11-01')['days'][0]['coverage'] == 'expired'


def test_keyword_search_resolves_publication_corrections_and_rejects_mixed_pages(local):
    local.source = [article(13, '23:59:02', '首发标题', 'same')]
    local.tick(14, '00:00:05')
    client = TestClient(app)
    path = PATH + '/search'
    params = {'query': '标题'}
    initial = client.get(path, params=params).json()
    assert initial['days'][1]['matches'] == 1
    local.source = [article(14, '00:02:05', '修订标题', 'same')]
    local.tick(14, '01:00:05')
    assert client.get(path, params={**params, 'offset': 1, 'revision': initial['revision']}).status_code == 409
    current = client.get(path, params=params).json()
    assert current['days'][0]['matches'] == 1 and current['days'][1]['matches'] == 0
    assert client.get(path, params={'query': '首发'}).json()['total'] == 0
    assert client.get(path, params={'query': '修订', 'revision': current['revision']}).status_code == 409
    for invalid in ({'query': '　 '}, {'query': '长'*81}, {'offset': 1}, {'limit': 101}, {'days': 0},
                    {'days': 31}, {'offset': -5}, {'on_day': '2026-12-04'}, {'date': '2026-12-88'}):
        assert client.get(path, params={**params, **invalid}).status_code == 422


def test_keyword_search_missing_window_is_unknown_and_verified_empty_is_distinct(local):
    client = TestClient(app)
    def result():
        return client.get(PATH + '/search', params={'query': '主题'}).json()
    assert {x['coverage'] for x in result()['days']} == {'missing'}
    local.now = at(14, '12:30:04')
    archive.publish_snapshot(DAY, 'noon', cutoff_at=local.now, window_start_at=at(13, '00:00'),
                             status='complete', items=[])
    report = result()
    assert report['days'][0]['coverage'] == 'verified' and report['total'] == 0
    assert report['days'][1]['coverage'] == 'partial'
    assert report['days'][2]['coverage'] == 'missing'


def test_failed_transaction_does_not_advance_latest_boundary(local,monkeypatch):
    local.source = [article(14,'10:03')]
    original = rolling._append

    def fail(*args):
        original(*args)
        raise sqlite3.OperationalError('fixture')

    monkeypatch.setattr(rolling, '_append',fail)
    with pytest.raises(sqlite3.OperationalError):
        local.tick()
    assert not count('market_news_version') and not timeline.status()['verified']
    monkeypatch.setattr(rolling, '_append',original)
    local.tick(14,'10:21:30',restart=True)
    local.finish()
    assert timeline.timeline()['total'] == 1

def test_close_requires_a_query_after_increment_finishes(local, monkeypatch):
    local.source = [article(14, '16:59'), article(14, '17:02')]
    local.tick(14, '17:00:04')
    assert not archive.get_snapshot_meta(DAY, 'after_close')
    monkeypatch.setattr(scheduler, '_published_increment', lambda db, day: True)
    local.tick(14, '17:03:15')
    slot = archive.read_view(DAY)['stages'][2]
    assert slot['cutoff_at'] == at(14, '17:03:15').isoformat()
    assert [row['id'] for row in slot['items']] == [row['id'] for row in reversed(local.source)]
    assert len(local.calls) == 2


def test_first_upgrade_does_not_resurface_a_previously_known_item(local):
    local.now = at(14, '09:01:02')
    friday = article(11, '19:10')
    sunday = article(13, '20:14')
    archive.publish_snapshot('2026-12-11', 'after_close', cutoff_at=at(11, '21:00'),
        captured_at=at(11, '21:00:02'), window_start_at=at(11, '17:00'), status='complete', items=[friday])
    archive.publish_snapshot(DAY, 'auction', cutoff_at=at(14, '09:01'), window_start_at=at(11, '17:00'),
        status='complete', items=[friday, sunday])
    local.source = [friday, sunday, article(14, '10:03')]
    local.tick(14, '10:20:24')
    local.finish()
    assert timeline.status()['recovery']['count'] == 1
    assert timeline.timeline(scope='recovery')['total'] == 1
    assert count('market_news_version') == 1
    assert timeline.timeline('2026-12-11')['late_count'] == 0
    assert timeline.timeline('2026-12-11')['items'][0]['item']['first_seen_at'] is None
    assert timeline.timeline('2026-12-13')['late_count'] == 1
    assert timeline.timeline(scope='overnight')['total'] == 2


def test_time_correction_crossing_midnight_moves_only_the_new_version(local):
    local.source = [article(13, '23:59:02', identifier='same')]
    local.tick(14, '00:00:05')
    local.source = [article(14, '00:02:05', '修订时间', 'same')]
    local.tick(14, '01:00:05')
    assert timeline.timeline('2026-12-13', include_late=True)['total'] == 0
    row = timeline.timeline()['items'][0]
    assert row['item']['title'] == '修订时间'
    assert timeline.timeline(as_of=at(14, '00:01').isoformat())['total'] == 0
    past = timeline.timeline(scope='overnight', as_of=at(14, '00:01').isoformat())
    assert past['items'][0]['item']['published_at'] == at(13, '23:59:02').isoformat()
    assert past['late_count'] == 0


def test_restarts_keep_limits_and_refuse_incomplete_budget_receipts(local, monkeypatch):
    monkeypatch.setattr(recovery, 'HOUR_PAGES', 2)
    local.tick()
    local.tick(14, '10:20:41', restart=True)
    local.tick(14, '10:25:23', restart=True)
    core.set_setting('worker_heartbeat', {'news_authorized': True, 'at_ms': int(local.now.timestamp() * 1000)})
    state = timeline.status()
    assert len(local.calls) == 2 and state['reason'] == '已达到快讯来源分页预算'
    assert state['next_at'] == at(14, '11:20:24').isoformat()
    local.tick(14, '11:20:24', restart=True)
    assert len(local.calls) == 3 and local.calls[-1][-1] == '1'
    assert local.calls[-1][2] == at(14, '11:20:24').isoformat()
    request = {'page_count': 1, 'start_at': 1, 'end_at': 2}
    for invalid in [0, 2, True, None]:
        with pytest.raises(ValueError):
            rolling._normalize({'status':'complete','items':[], 'pages':invalid}, request, local.now)


def test_overdue_installation_restarts_at_seven_day_boundary(local):
    local.tick(1, '10:00:25')
    local.finish()
    local.now += timedelta(days=33)
    local.tick(restart=True)
    gap = timeline.status()['pending'][0]
    assert gap['start'] == (local.now - timedelta(days=7)).isoformat()
    assert gap['end'] == (local.now - timedelta(hours=1)).isoformat()
    assert timeline.status()['expired']
    assert not timeline.timeline('2026-12-01')['items']


def test_return_after_a_higher_priority_job_started_cannot_publish(local, monkeypatch):
    local.source = [article(14, '10:05')]
    def fetch(*args):
        result = local.fetch(*args)
        monkeypatch.setattr(scheduler, '_busy', lambda db: True)
        return result
    local.worker.collector = fetch
    local.tick()
    assert len(local.calls) == 1
    assert not count('market_news_version')
    assert timeline.status()['pending'] and not timeline.status()['verified']
    local.tick(14, '10:25:22', restart=True)
    assert len(local.calls) == 1

def test_calendar_arrives_after_first_live_check_and_later_outage_keeps_history(local):
    core.set_setting(plan.CALENDAR_KEYS[0], {})
    local.source = [article(11,'15:00'),article(14,'10:15')]
    local.tick()
    assert timeline.status()['trading_day'] is None
    assert timeline.status()['pending'][0]['start']==at(13,'10:20:24').isoformat()
    ready = {'state':'ready','source_id':'fuyao','source_sha256':'a'*64,
             'days':['2026-12-11',DAY]}
    local.worker.collector=lambda *_:ready
    local.tick(14,'10:20:40')
    assert timeline.status()['pending'][0]['start']==at(11,'14:59:59').isoformat()
    local.worker.collector=local.fetch
    local.finish()
    assert timeline.timeline(scope='overnight')['total']==1
    local.tick(15,'08:00:00',restart=True)
    local.tick(15,'08:00:20')
    assert timeline.status()['trading_day'] is None
    assert timeline.status(DAY)['overnight']['kind']=='weekend'


def test_revoked_official_permission_does_not_archive_calendar(local,monkeypatch):
    monkeypatch.setenv('SHIXU_EVENT_CALENDAR_ENABLED','1')
    local.tick(13,'17:00',restart=True)
    def revoke(kind,*args):
        assert kind=='calendar'
        result=local.fetch(kind,*args)
        monkeypatch.setenv('SHIXU_EVENT_CALENDAR_ENABLED','0')
        return result
    local.worker.collector=revoke
    local.tick(13,'17:00:16')
    assert not count('market_news_calendar_archive')
    assert count('market_news_check')==1


def test_another_scheduler_confirms_previous_day_after_a_provisional_start(local):
    core.set_setting(plan.CALENDAR_KEYS[0], {})
    local.source = [article(11, '15:00'), article(13, '21:00'), article(14, '10:10')]
    local.tick()
    start_id = timeline.status()['recovery']['id']
    local.tick(14, '10:20:40')  # The news adapter cannot verify the calendar.
    local.finish()
    local.tick(14, '11:00:25')
    core.set_setting(plan.CALENDAR_KEYS[0], {
        'state': 'ready', 'source_id': 'fuyao', 'source_sha256': 'c' * 64,
        'days': ['2026-12-11', DAY],
    })
    local.tick(14, '11:00:40', restart=True)
    progress = timeline.status()
    assert progress['recovery']['id'] == start_id
    assert progress['pending'][0]['start'] == at(11, '14:59:59').isoformat()
    local.finish()
    assert timeline.timeline(scope='overnight')['total'] == 2
    assert timeline.timeline(scope='recovery')['total'] == 3


def test_a_corrected_legacy_time_does_not_leave_the_original_on_both_dates(local):
    original = article(13, '23:58', '早期原文', 'revised')
    local.now = at(14, '09:00:10')
    archive.publish_snapshot(DAY, 'auction', cutoff_at=at(14, '09:00'),
                             window_start_at=at(13, '21:00'), status='complete', items=[original])
    local.source = [article(14, '10:02', '更正原文', 'revised')]
    local.tick(14, '10:20:24')
    assert timeline.timeline('2026-12-13', include_late=True)['total'] == 0
    assert timeline.timeline('2026-12-13')['late_count'] == 0
    assert timeline.timeline()['items'][0]['item']['title'] == '更正原文'
    assert timeline.status()['recovery']['count'] == 0
    assert timeline.timeline(scope='overnight', as_of=at(14, '09:30').isoformat())['total'] == 1
    assert timeline.timeline(scope='overnight')['total'] == 0
    assert archive.read_view(DAY)['stages'][0]['items'][0]['title'] == '早期原文'


def test_correction_leaving_recovery_bounds_keeps_count_and_batch_consistent(local):
    local.source = [article(13, '23:59:02', identifier='same')]
    local.tick(14, '00:00:05')
    assert timeline.status()['recovery']['count'] == 1
    local.source = [article(14, '00:02:05', '修订时间', 'same')]
    local.tick(14, '01:00:05')
    group = timeline.status()['recovery']
    assert group['count'] == timeline.timeline(scope='recovery')['total'] == 0
    assert group['batch_id'] is None and group['batch_count'] == 0


def test_invalid_page_proof_cannot_mark_an_empty_window_complete(local):
    local.worker.collector = lambda *_: {'status': 'complete', 'items': []}
    local.tick()
    assert not timeline.status()['verified'] and timeline.status()['pending']
    local.worker.collector = lambda *_: {'status': 'complete', 'items': [], 'pages': 1, 'verified_from': 0}
    local.tick(14, '10:22:24')
    assert not timeline.status()['verified'] and timeline.status()['pending']


def test_partial_receipt_cannot_certify_the_entire_query(local):
    def contradictory_receipt(kind, start, end, pages):
        return {**local.fetch(kind, start, end, pages), 'status': 'partial',
                'verified_from': int(archive._time(start).timestamp())}

    local.source = [article(14, '10:05')]
    local.worker.collector = contradictory_receipt
    local.tick()
    assert not timeline.status()['verified'] and timeline.status()['pending']
    assert not count('market_news_version')


def test_hourly_weekend_tick_jitter_is_not_a_new_shutdown(local):
    local.tick(12, '21:00:02')
    local.finish()
    previous = timeline.status()['recovery']
    local.source = [article(12, '21:00:07'), article(12, '21:50:00')]
    local.tick(12, '22:00:18', restart=True)
    assert local.calls[-1][1] == at(12, '20:55:02').isoformat()
    assert timeline.status()['recovery'] == previous
    assert not timeline.status()['pending']
    assert [r['recovered'] for r in timeline.timeline()['items']] == [False, False]
    local.tick(13, '00:00:04')
    assert timeline.status()['pending']
    local.finish()
    assert timeline.status()['continuous_until'] == timeline.status()['verified_until']


def test_backoff_retries_known_holes_before_the_next_hourly_check(local):
    local.worker.collector = lambda *_: {'status': 'unavailable', 'items': [], 'pages': 1}
    local.tick(12, '15:00:17')
    assert timeline.status()['next_at'] == at(12, '15:01:17').isoformat()
    local.tick(12, '15:01:16', restart=True)
    assert count('market_news_check') == 1
    local.tick(12, '15:01:17')
    assert count('market_news_check') == 2
    assert timeline.status()['last_result'] == 'complete'


def test_recovery_scope_excludes_bad_batch_and_historical_counts_are_as_of(local):
    local.source = [article(13, '23:58', '晚间', 'one')]
    local.tick(13, '23:59:01')
    assert timeline.timeline()['total'] == 1
    local.source[0]['title'] = '订正'
    local.tick(14, '00:00:04')
    before = timeline.timeline('2026-12-13')
    after = timeline.timeline('2026-12-13', include_late=True)
    assert before['items'][0]['item']['title'] == '晚间' and before['late_count'] == 1
    assert after['items'][0]['item']['title'] == '订正'
    assert not timeline.timeline('2026-12-13', as_of=at(13, '23:58:59').isoformat())['late_count']
    for batch in (-1, 0, 10**24):
        with pytest.raises(ValueError):
            timeline.timeline(scope='recovery', batch_id=batch)


def test_recovery_may_be_empty_without_implying_complete_day_coverage(local):
    local.tick()
    summary = timeline.timeline(scope='recovery')
    assert not summary['total'] and not summary['coverage_complete']
    local.finish()
    summary = timeline.timeline(scope='recovery')
    assert summary['coverage_complete'] and not summary['gaps']
    assert not timeline.timeline(as_of=at(13, '23:59:59').isoformat())['coverage_complete']
    assert not timeline.timeline('2026-12-15')['coverage_complete']


def test_close_window_ends_before_midnight_and_cannot_be_filled_later(local, monkeypatch):
    local.now = at(14, '23:58:59')
    assert archive.read_view(DAY)['stages'][2]['status'] == 'pending'
    monkeypatch.setattr(scheduler, '_published_increment', lambda *_: True)
    local.tick(14, '23:59:00')
    assert archive.read_view(DAY)['stages'][2]['status'] == 'missing'
    local.tick(15, '08:15:01')
    assert archive.read_view(DAY)['stages'][2]['status'] == 'missing'
    assert not archive.get_snapshot_meta(DAY, 'after_close')


def test_stale_batch_never_silently_selects_another_recovery(local):
    local.source = [article(14, '10:05'), article(14, '11:21')]
    local.tick()
    local.finish()
    previous = timeline.status()['recovery']
    url = PATH + '/timeline'
    client = TestClient(app)
    params = {'scope': 'recovery', 'recovery_id': previous['id'], 'batch_id': previous['batch_id']}
    active = client.get(url, params=params).json()
    assert active['recovery_id'] == previous['id'] and active['total'] == 1
    local.tick(14, '11:25:22', restart=True)
    current = timeline.status()['recovery']
    assert current['id'] != previous['id']
    assert client.get(url, params=params).status_code == 409
    assert client.get(url, params={**params, 'recovery_id': current['id']}).status_code == 409
    assert client.get(url, params={'scope': 'day', 'recovery_id': current['id']}).status_code == 422
    latest = client.get(url, params={'scope': 'recovery', 'recovery_id': current['id']}).json()
    assert latest['total'] == 1 and latest['items'][0]['item']['published_at'] == at(14, '11:21').isoformat()
