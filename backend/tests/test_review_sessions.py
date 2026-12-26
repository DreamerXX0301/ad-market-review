"""休市回看只影响默认选日。服务器日期、原始快照和采集窗口保持独立。"""
from datetime import datetime
import json

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app import core
from app.routers import auction, noon
from app.services import auction_service, noon_service
from app.services.automatic_tasks import CALENDAR_KEY
from app.services.noon_collection import CHINA
from app.services.review_sessions import review_calendar
from test_workspace import ws


def set_calendar(connection, days, *, key=CALENDAR_KEY, sha='a' * 64):
    receipt = {'state': 'ready', 'source_id': 'fuyao', 'source_sha256': sha, 'days': days}
    connection.execute('INSERT OR REPLACE INTO platform_setting VALUES(?,?,?)',
                       (key, json.dumps(receipt), core.now_ms()))


@pytest.mark.parametrize('day,session', [
    ('2026-12-25', 'unverified'), ('2026-12-26', 'weekend'), ('2026-12-27', 'weekend'),
    ('2026-12-28', 'unverified'),
])
def test_default_calendar_does_not_infer_a_holiday_from_a_missing_capture(ws, day, session):
    with core.connect() as connection:
        set_calendar(connection, ['2026-12-17', '2026-12-18'])
        connection.execute("""INSERT INTO market_intraday_capture(trade_date, slot, job_id)
                              VALUES('2026-12-25', '0935', 'fixture-job')""")
        assert review_calendar(connection, day) == {
            'today': day, 'today_session': session, 'latest_review_date': None,
        }


def test_only_a_verified_closure_can_replace_a_weekday(ws):
    with core.connect() as connection:
        days = ['2026-09-30', '2026-10-09']
        set_calendar(connection, days, sha='invalid')
        assert review_calendar(connection, '2026-10-02')['today_session'] == 'unverified'
        set_calendar(connection, days)
        assert review_calendar(connection, '2026-10-02')['today_session'] == 'non_trading'
        assert review_calendar(connection, '2026-10-09')['today_session'] == 'trading'
        set_calendar(connection, ['2026-10-02'], key='intraday-automation-calendar-v1')
        assert review_calendar(connection, '2026-10-02')['today_session'] == 'unverified'


def test_both_directories_use_the_same_clock_without_copying_another_stages_catalogue(ws, monkeypatch):
    app = FastAPI()
    app.include_router(auction.router)
    app.include_router(noon.router)
    client = TestClient(app)
    now = datetime(2026, 12, 26, 1, 5, tzinfo=CHINA)
    for service in (auction_service, noon_service):
        monkeypatch.setattr(service, 'now_china', lambda: now)
        monkeypatch.setattr(service, 'get_market', lambda: pytest.fail('No market or network read'))
    with core.connect() as connection:
        connection.execute("""INSERT INTO market_intraday_capture
            (trade_date, slot, job_id, snapshot_id, payload_json, content_sha256)
            VALUES('2026-12-25', '0935', 'fixture-job', 'only-intraday', '{}', ?)""", ('a' * 64,))
        assert review_calendar(connection, '2026-12-24')['latest_review_date'] is None
        assert review_calendar(connection, '2026-12-25')['today_session'] == 'trading'
        before = connection.execute('SELECT count(*) FROM job').fetchone()[0]
    for stage in ('auction', 'noon'):
        result = client.get(f'/api/v1/market/{stage}/dates')
        assert result.status_code == 200
        data = result.json()
        assert data['today'] == '2026-12-26' and data['today_session'] == 'weekend'
        assert data['latest_review_date'] == '2026-12-25'
        assert data['items'] == data['dates'] == []
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM job').fetchone()[0] == before
