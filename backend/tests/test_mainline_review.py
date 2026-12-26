"""Exercise one read across the real V2 ranking, frozen ledger and four projection services."""
import json
import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers.intraday import router
from app.services import ai_read_tools as tools, mainline_review as review
from test_review_focus import DAYS, SHA, binding, point, store
from test_review_ledger import db

PATH = '/api/v1/market/intraday/mainline/review'
DAY = DAYS[1]
SNAPSHOT = point(DAY, 'close')['snapshot_id']
PARAMS = {'date': DAY, 'slot': 'close', 'snapshot_id': SNAPSHOT}
NOW = review.sources.local_time(DAYS[2] + 'T20:00:00+08:00')


@pytest.fixture
def client(db, monkeypatch):
    monkeypatch.setattr(review.archive, 'connect', db)
    monkeypatch.setattr(review.intraday, 'now_china', lambda: NOW)
    with db() as conn:
        # Reuse the full lifecycle fixtures, adding the worker's timestamps and counts.
        prior = store(conn, 0, {'old': 'ABC'})
        store(conn, 1, {'old': 'XYZ', 'one': 'XYZD', 'two': 'XEF', 'three': 'GH'}, prior)
        for row in conn.execute("SELECT * FROM intraday_mainline_frame WHERE slot='close'").fetchall():
            body, at = review.archive._frame_point(row)
            body['coverage']['tracked'] = conn.execute('''SELECT count(*) FROM intraday_mainline_direction
                WHERE trade_date=? AND ordinal=?''', (row['trade_date'], row['ordinal'])).fetchone()[0]
            stamp = int(review.sources.local_time(at['available_at']).timestamp() * 1000)
            conn.execute('''UPDATE intraday_mainline_frame SET recorded_at_ms=?, payload_json=?, content_sha256=?
                WHERE trade_date=? AND slot='close' ''',
                         (stamp, *review.archive._pack(body, review.archive.MAX_FRAME), row['trade_date']))
    assert review.review_ledger.step() and review.review_ledger.step() and not review.review_ledger.step()
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        yield client


def test_home_projection_uses_same_point_and_skips_detail_panels(client, monkeypatch):
    full = client.get(PATH, params=PARAMS).json()
    def forbidden(*args, **kwargs):
        pytest.fail('detail-only panel computed on home')
    for module in (review.review_learning, review.review_rotation, review.review_forecast):
        monkeypatch.setattr(module, 'build', forbidden)
    desk = client.get(PATH, params={**PARAMS, 'view': 'desk'}).json()
    assert desk['view'] == 'desk'
    assert all(desk[key] == full[key] for key in ('date', 'snapshot_id', 'focus', 'ledger', 'point',
                                                  'frame_sha256', 'themes'))
    assert not set(desk).intersection({'forecast', 'rotation', 'learning', 'close_stocks'})
    assert client.get(PATH, params={**PARAMS, 'view': 'other'}).status_code == 422


def test_public_review_follows_the_same_round_even_after_leaving_the_ranking(client):
    response = client.get(PATH, params=PARAMS)
    assert response.status_code == 200
    data = response.json()
    assert data['date'] == DAY and data['snapshot_id'] == SNAPSHOT and not data['replay']
    assert all(not data[key].get('unverified') for key in review.PANELS)
    primary = data['focus']['primary']
    assert primary['selection'] == 'retained' and primary['rank'] is None
    old, = data['ledger']['items']
    assert old['key'] == primary['topic']['key'] and old['round_id'] == primary['round_id']
    assert not old['shown_next'] and old['outcome'] == 'met' and old['retained'] == 0
    assert data['ledger']['origin']['replay']
    assert data['learning']['windows'][0]['replay']['checks']['dropped_met']['count'] == 1
    assert data['learning']['windows'][0]['live']['scored'] == 0
    assert data['rotation']['previous_date'] == DAYS[0]
    assert 'close_signals' not in response.text and 'payload_json' not in response.text
    assert client.get(PATH, params=PARAMS).json() == data
    # The synthetic archive has no published market. Never copy the last
    # intraday quote into the official close, even for a confirmed role.
    for stock in primary['roles']:
        close = data['close_stocks'][stock['instrument_id']]
        assert close['state'] == 'unknown' and close['change_pct'] is None and close['reason']


def test_close_stocks_are_bound_to_the_exact_publication_and_excluded_from_ai(client, monkeypatch):
    at = point(DAY, 'close')
    market = {'date': DAY, 'generation': SNAPSHOT, 'source_binding': binding(DAY),
              'quotes': {code: {'change_pct': pct} for code, pct in
                         [('A', -10.), ('B', -12.), ('X', 10.), ('Y', 10.), ('other', 7.)]},
              'pools': {'limit_up': {'state': 'observed', 'items': [
                  {'instrument_id': 'X', 'continue_day_cnt': 1}, {'instrument_id': 'Y', 'continue_day_cnt': 3}]},
                        'limit_down': {'state': 'observed', 'items': [{'instrument_id': 'A'}]}},
              'conflicts': []}
    requests = []

    def record(conn, day, *, generation):
        requests.append((day, generation))
        return {'manifest_sha256': SHA}

    monkeypatch.setattr(review.sources, 'close_record', record)
    def reopen(row, *, with_names, review_feedback):
        assert not with_names and review_feedback
        return market, review.sources.local_time(at['available_at'])

    monkeypatch.setattr(review.sources, 'read_close', reopen)
    data = client.get(PATH, params=PARAMS).json()
    assert requests == [(DAY, SNAPSHOT)]
    assert data['themes']['point'] == at and data['themes']['state'] == 'unknown'
    assert data['height']['point'] == at
    assert data['height']['market']['highest'] == 3
    assert data['height']['primary']['state'] == 'unknown'  # synthetic data omits the membership catalog
    stocks = data['close_stocks']
    assert 'other' not in stocks
    assert stocks['A']['state'] == 'limit_down' and stocks['A']['board_count'] is None
    assert stocks['B']['state'] == 'normal' and stocks['B']['change_pct'] == -12.
    assert stocks['X']['state'] == stocks['Y']['state'] == 'limit_up'
    assert stocks['X']['board_count'] == 1 and stocks['Y']['board_count'] == 3
    assert all(row['core_risks'] == [] for row in (data['focus']['primary'], data['focus']['challenger']))
    ai = review.read(DAY, SNAPSHOT, denied=lambda body: False)
    assert 'themes' not in ai and 'close_stocks' not in ai and 'height' not in ai and 'core_risks' not in ai['focus']['primary']
    assert requests == [(DAY, SNAPSHOT)]

    # A reissue, even on the same day and bearing the same id, cannot
    # replace the source proof frozen with this review.
    market['source_binding']['content_sha256'] = 'a' * 64
    changed = client.get(PATH, params=PARAMS).json()
    assert changed['focus'] == data['focus']
    assert changed['height']['market']['state'] == 'unknown'
    assert all(stock['state'] == 'unknown' and stock['change_pct'] is None and stock['reason']
               for stock in changed['close_stocks'].values())


def test_incomplete_pools_and_incomparable_prices_are_independent(client, monkeypatch):
    market = {'quotes': {'A': {'change_pct': -10.}, 'B': {'change_pct': None}, 'X': {'change_pct': 10.}},
              'pools': {'limit_up': {'state': 'partial', 'items': [
                  {'instrument_id': 'B', 'continue_day_cnt': None}, {'instrument_id': 'Y', 'continue_day_cnt': 3}]},
                        'limit_down': {'state': 'unknown', 'items': []}},
              'conflicts': ['X']}
    monkeypatch.setattr(review.sources, 'read_frame_close', lambda *args, **kwargs: market)
    stocks = client.get(PATH, params=PARAMS).json()['close_stocks']
    assert stocks['A']['state'] == 'unknown' and stocks['A']['change_pct'] == -10.
    assert stocks['B']['state'] == 'limit_up' and stocks['B']['change_pct'] is None
    assert stocks['B']['board_count'] is None and '高度' in stocks['B']['reason']
    assert stocks['X']['state'] == 'unknown' and '冲突' in stocks['X']['reason']
    assert stocks['Y']['state'] == 'unknown' and stocks['Y']['board_count'] is None
    assert '报价' in stocks['Y']['reason']


def test_day_slot_snapshot_and_knowledge_boundaries(client):
    for changes, status in [({'slot': 'noon'}, 422), ({'snapshot_id': ''}, 422), ({'date': 'bad'}, 422),
                            ({'snapshot_id': 'another-generation'}, 409)]:
        assert client.get(PATH, params={**PARAMS, **changes}).status_code == status
    assert client.get(PATH, params={'date': DAY}).status_code == 422
    assert review.read(DAYS[2], SNAPSHOT)['state'] == 'empty'
    for clock in ('14:59:59', '15:00:01'):
        early = review.read(DAY, SNAPSHOT, now=review.sources.local_time(f'{DAY}T{clock}+08:00'))
        assert early['state'] == 'pending' and 'focus' not in early
    previous = review.read(DAYS[0], point(DAYS[0], 'close')['snapshot_id'])
    assert previous['ledger']['today']['items'][0]['outcome'] == 'pending'
    assert previous['ledger']['today']['items'][0]['next_date'] is None
    assert not previous['learning']['windows'][0]['replay']['scored']


@pytest.mark.parametrize('column', ['content_sha256', 'source_sha256'])
def test_unverified_frame_is_not_projected(client, db, column):
    with db() as conn:
        conn.execute(f"UPDATE intraday_mainline_frame SET {column}=? WHERE trade_date=? AND slot='close'",
                     ('0' * 64, DAY))
    value = client.get(PATH, params=PARAMS).json()
    assert value['state'] == 'unknown' and not set(value).intersection(review.PANELS)


def test_broken_panel_is_isolated_and_readers_cannot_write(client, monkeypatch):
    def damaged(conn, *args):
        assert conn.in_transaction
        with pytest.raises(sqlite3.OperationalError, match='readonly'):
            conn.execute('DELETE FROM review_ledger_day')
        return {'state': 'available', 'metric': float('nan')}

    monkeypatch.setattr(review.review_rotation, 'build', damaged)
    value = client.get(PATH, params=PARAMS).json()
    assert value['state'] == 'partial' and value['rotation']['unverified']
    assert value['ledger']['items'] and value['focus']['primary']


def test_ai_uses_the_pinned_read_source_and_bounded_facts(client, db, monkeypatch):
    monkeypatch.setattr(tools, '_business_read_connection', db)
    monkeypatch.setattr(review.archive, 'connect', lambda: pytest.fail('AI must not migrate or open writable data'))
    cycle = tools._cycle_review(DAY, SNAPSHOT, NOW)
    assert cycle['rule_replay'] is True and cycle['archive_replay'] is False
    assert cycle['previous_rules'][0]['outcome'] == 'met'
    assert cycle['primary']['selection'] == 'retained'
    assert cycle['primary']['roles']
    for role in cycle['primary']['roles']:
        assert set(role) == {'name', 'instrument_id', 'response', 'tracked'}
        assert role['response'] in {'曾居前二', '初期响应', '后发响应', '大额响应'}
    assert 'themes' not in cycle
    assert 'board_structure' not in tools.dumps(cycle)
    assert cycle['evaluation']['replay']['met'] == 1 and 'live' not in cycle['evaluation']
    assert len(tools.dumps(cycle).encode()) <= 2400 and 'membership_sha256' not in json.dumps(cycle)
    assert tools._cycle_review(DAY, 'another-generation', NOW)['state'] == 'unknown'
    with db() as conn:
        row = review.archive._read_frame(conn, DAY, 'close', SNAPSHOT)
        body, _ = review.archive._frame_point(row)
        body['source']['egress_allowed'] = False
        conn.execute("""UPDATE intraday_mainline_frame SET payload_json=?,content_sha256=?
                         WHERE trade_date=? AND slot='close'""",
                     (*review.archive._pack(body, review.archive.MAX_FRAME), DAY))
    denied = tools._cycle_review(DAY, SNAPSHOT, NOW)
    assert denied['state'] == 'unknown' and 'primary' not in denied


def test_agent_and_overview_distinguish_height_from_leadership():
    from app.services import ai_agent_protocol, ai_full_market_review
    from pathlib import Path

    prompt = ai_agent_protocol.protocol()['system_prompt']
    assert prompt in (Path(__file__).resolve().parents[2] / 'contracts/prompts/ai-agent-round-v5.md').read_text()
    assert all(text in prompt for text in ('三连板', '三只涨停', '后排响应', '不预设龙头', '同一题材'))
    for text in (prompt, ai_full_market_review.PROMPT):
        assert '去重后新增分支' in text and '不能为凑梯队扩大名单' in text
        assert '分档首次可见不等于首封' in text and '固定昨日后排' in text and '再起' in text
        assert all(term in text for term in ('固定昨收封板名单', '含落榜股', '并列最高同层', '首板不等于后排',
                                              '题材外同层对照', '未封仍涨', '未封且跌', '已核跌停', '交易收益',
                                              '连续两日下跌', '不能据此预测退潮', '不能假设已读页面',
                                              '次日全体首板', '隔日再封', '跨支不能拼梯队',
                                              '三板不能直接定龙头', '单股晋级率', '分歧日下跌组',
                                              '上涨未收复', '守住与再失', '最高层之外有无晋级'))
        assert all(term in text for term in ('并列分化', '同支换高', '跨支换高', '追平不算突破', '卡位', '穿越',
                                              '固定分歧日名单', '断板后同支再封从首板重计', '双向扣重', '两个相邻收盘', '回流', '不判新周期'))
    assert '不含本方向完整连板高度和封板家数' in ai_full_market_review.PROMPT


def test_focus_and_rotation_read_each_prior_direction_once_per_request(client, monkeypatch):
    calls = []
    load_rows = review.tracking._rows

    def counted(conn, frame, **kwargs):
        calls.append((frame['trade_date'], frame['slot'], bool(kwargs.get('events_only'))))
        return load_rows(conn, frame, **kwargs)

    monkeypatch.setattr(review.tracking, '_rows', counted)
    monkeypatch.setattr(review.tracking, '_adjacent_frame',
                        lambda *_: pytest.fail('close review does not display the adjacent slot comparison'))
    for _ in range(2):
        calls.clear()
        value = client.get(PATH, params=PARAMS).json()
        assert value['focus']['primary'] and not value['rotation'].get('unverified')
        assert calls.count((DAYS[0], 'close', False)) == 1
        assert len(calls) == len(set(calls))
        assert all(slot == 'close' or events_only for _, slot, events_only in calls)
