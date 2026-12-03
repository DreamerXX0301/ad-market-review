"""The bell reads retained SQLite facts and writes only explicit acknowledgements."""
from datetime import datetime

import pytest

from app import core
from app.routers.watchlist import router
from app.services import core_observation_alerts, intraday_monitor
from app.services.noon_collection import CHINA
from test_workspace import add_one, make_strategy, ws

SUMMARY = '/api/v1/watchlist/bell-summary'
READ = '/api/v1/watchlist/bell-read'
DAILY = '/api/v1/watchlist/line-alerts/summary'
TODAY = '2026-09-02'
OLDER = '2026-09-01'
STOCK = '600001.SH'
OTHER = '000001.SZ'
STAMP = int(datetime(2026, 9, 2, 10, tzinfo=CHINA).timestamp() * 1000)


@pytest.fixture
def bell(ws, monkeypatch):
    market, client = ws
    client.app.include_router(router)
    monkeypatch.setattr(intraday_monitor, 'now_china', lambda: datetime.fromtimestamp(STAMP / 1000, CHINA))
    return market, client


def monitor_event(c, identifier, *, symbol=STOCK, kind='pressure_breakout', day=TODAY,
                  stamp=STAMP, read=0, price=12.5, change=2.5):
    c.execute('''INSERT INTO intraday_monitor_event(event_id,instrument_id,name,trade_date,type,phase,
        lower_price,upper_price,first_seen_at_ms,last_seen_at_ms,latest_price,change_pct,read_at_ms)
        VALUES(?,?,?,?,?,'holding',10,11,?,?,?,?,?)''',
        (identifier, symbol, symbol, day, kind, stamp, stamp, price, change, read))


def core_event(c, identifier, *, symbol=STOCK, kind='core_5m_trigger', severity='watch',
               evidence=None, day=TODAY, stamp=STAMP):
    core_observation_alerts._record(c, day, {
        'type': kind, 'severity': severity, 'title': identifier, 'detail': '合成依据',
        'dedupe_key': identifier, 'evidence': evidence,
    }, source_key='fixture', stamp=stamp, candidate={'instrument_id': symbol, 'name': '合成证券'})
    return c.execute('SELECT event_id FROM core_observation_alert_event WHERE dedupe_key=?', (identifier,)).fetchone()[0]


def read(client, **payload):
    response = client.post(READ, json=payload)
    assert response.status_code == 200, response.text
    return response.json()


def test_faded_before_bell_read_is_hidden_and_existing_receipt_is_unchanged(bell):
    _, client = bell
    with core.connect() as c:
        monitor_event(c, 'faded', kind='breakout_pullback', stamp=STAMP - 1_000)
        monitor_event(c, 'still-active', kind='support_reclaim', stamp=STAMP - 1_000)
        monitor_event(c, 'active-pullback', symbol=OTHER, kind='breakout_pullback')
        quote = {'trade_date': TODAY, 'instrument_id': STOCK, 'valid': True,
                 'latest_price': 10.5, 'change_pct': 1.1, 'received_at_ms': STAMP}
        c.execute("INSERT INTO intraday_monitor_state VALUES(?,?,'10:00',1,'{}',?,'[]',?)",
                  (STOCK, TODAY, core.dumps(quote), STAMP))
    summary = client.get(SUMMARY).json()
    assert summary['unread_stock_count'] == 2
    stocks = {row['instrument_id']: row for row in summary['stock_items']}
    assert [item['event_id'] for item in stocks[STOCK]['signals']] == ['still-active']
    assert stocks[OTHER]['signals'][0]['label'] == '突破回踩企稳'
    assert read(client, scope='all_today', date=TODAY)['updated'] == 2
    with core.connect() as c:
        assert c.execute("SELECT read_at_ms FROM intraday_monitor_event WHERE event_id='faded'").fetchone()[0] == 0


def test_cross_source_summary_counts_all_stocks_and_filters_non_opportunities(bell):
    _, client = bell
    with core.connect() as c:
        core_observation_alerts._save(c, 'meta', {'stream_id': 'fixture'}, STAMP)
        monitor_event(c, 'breakout')
        core_id = core_event(c, '5m', stamp=STAMP + 1,
                             evidence={'windows': [{'sample': {'latest_price': 11, 'previous_close': 10}}]})
        core_event(c, 'strong-open', symbol=OTHER, kind='auction_comparison', stamp=STAMP + 2,
                   evidence={'state': 'above_reference', 'actual': {'auction_price': 8}})
        for index in range(21):
            monitor_event(c, f'other-{index}', symbol=f'{600100 + index}.SH',
                          kind='support_reclaim', stamp=STAMP - 1)
        monitor_event(c, 'already-read', symbol='300001.SZ', read=STAMP)
        monitor_event(c, 'ignored-risk', symbol='300002.SZ', kind='risk_breakdown')
        monitor_event(c, 'older-monitor', symbol='300004.SZ', day=OLDER)
        core_event(c, 'ignored-weak', symbol='300002.SZ', kind='auction_comparison',
                   evidence={'state': 'negative_open'})
        core_event(c, 'ignored-info', symbol='300003.SZ', severity='info')
        core_event(c, 'ignored-unassigned', symbol=None)
        core_event(c, 'ignored-older', day=OLDER)

    response = client.get(SUMMARY)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result['version'] == 'bell-opportunity-summary-v1'
    assert result['date'] == TODAY and result['stock_total'] == 24 and result['unread_stock_count'] == 23
    assert len(result['unread_stock_ids']) == 23 and len(result['stock_items']) == 20
    assert result['monitor_enabled'] is result['core_sampling_enabled'] is False
    assert result['core_health']['state'] == 'disabled'
    auction, merged = result['stock_items'][:2]
    assert auction['instrument_id'] == OTHER and auction['latest_price'] == 8 and auction['change_pct'] is None
    assert merged['instrument_id'] == STOCK and merged['unread'] and merged['unread_count'] == 2
    assert merged['latest_at_ms'] == STAMP + 1 and merged['latest_price'] == 11
    assert merged['change_pct'] == pytest.approx(10)
    assert merged['sources'] == ['core_observation', 'intraday_monitor']
    assert [signal['label'] for signal in merged['signals']] == ['5分钟观察已触发', '突破压力']
    assert merged['ack_tokens'] == {'monitor_events': {'breakout': STAMP}, 'core_event_ids': [core_id]}


def test_restore_has_no_core_delivery_until_worker_baseline(bell):
    _, client = bell
    with core.connect() as c:
        identifier = core_event(c, 'retained')
        monitor_event(c, 'today-monitor', symbol=OTHER)
    result = client.get(SUMMARY).json()
    assert result['stock_total'] == 1 and result['unread_stock_ids'] == [OTHER]
    assert result['core_stream_id'] is None
    assert read(client, core_event_ids=[identifier])['missing'] == 1
    assert read(client, scope='all_today', date=TODAY)['updated'] == 1
    with core.connect() as c:
        assert core_observation_alerts._load(c, 'meta') is None
        assert c.execute('SELECT count(*) FROM core_observation_alert_read').fetchone()[0] == 0


def test_selected_ack_is_exact_and_all_today_reaches_beyond_preview(bell):
    _, client = bell
    with core.connect() as c:
        core_observation_alerts._save(c, 'meta', {'stream_id': 'fixture'}, STAMP)
        identifier = core_event(c, 'core')
        ignored = core_event(c, 'non-opportunity', severity='risk')
        monitor_event(c, 'changing')
        monitor_event(c, 'unchanged', kind='support_reclaim')
        monitor_event(c, 'risk', kind='pressure_fallback')
        monitor_event(c, 'yesterday', day=OLDER)
        for index in range(21):
            monitor_event(c, f'extra-{index}', symbol=f'{600100 + index}.SH', stamp=STAMP - 1)
    tokens = next(row['ack_tokens'] for row in client.get(SUMMARY).json()['stock_items']
                  if row['instrument_id'] == STOCK)
    with core.connect() as c:
        c.execute("UPDATE intraday_monitor_event SET last_seen_at_ms=? WHERE event_id='changing'", (STAMP + 1,))
        new_core = core_event(c, 'positive-open', symbol=OTHER, kind='auction_comparison',
                              evidence={'state': 'positive_open'})
    assert read(client, **tokens) == {'updated': 2, 'stale': 1, 'missing': 0, 'already_read': 0}
    assert read(client, **tokens) == {'updated': 0, 'stale': 1, 'missing': 0, 'already_read': 2}
    assert read(client, monitor_events={'risk': STAMP, 'yesterday': STAMP},
                core_event_ids=[ignored])['missing'] == 3
    assert client.post(READ, json={'scope': 'all_today', 'date': OLDER}).status_code == 409
    assert client.post(READ, json={'scope': 'all_today', 'date': TODAY, **tokens}).status_code == 422
    assert client.get(SUMMARY).json()['unread_stock_count'] == 23
    assert read(client, scope='all_today', date=TODAY)['updated'] == 23
    assert read(client, scope='all_today', date=TODAY)['updated'] == 0
    assert client.get(SUMMARY).json()['unread_stock_count'] == 0
    with core.connect() as c:
        assert {row[0] for row in c.execute('SELECT event_id FROM core_observation_alert_read')} == {identifier, new_core}
        assert c.execute("SELECT count(*) FROM intraday_monitor_event WHERE read_at_ms=0").fetchone()[0] == 2


def test_daily_report_groups_reminders_and_counts_distinct_rounds_and_stocks(bell):
    market, client = bell
    _, first = add_one(client, make_strategy(client))
    _, second = add_one(client, make_strategy(client))
    with core.connect() as c:
        for index in range(24):
            symbol = STOCK if index in {0, 23} else f'{600100 + index}.SH'
            item = dict(event_id=f'line-{index}', instrument_id=symbol, code=symbol[:6], name=symbol,
                        rule='support_reclaim', title='手工回踩收回', state='triggered',
                        trade_date=market.entry, created_at_ms=STAMP + index)
            c.execute("""INSERT INTO line_alert_event VALUES(?,?,1,?,'support',?,?,'triggered',
                'fixture-job',?,?)""", (item['event_id'], f'mark-{index}', symbol, item['rule'],
                                         market.entry, core.dumps(item), item['created_at_ms']))
        item.update(event_id='automatic', rule='close_breakout', title='放量突破', created_at_ms=STAMP + 24)
        c.execute("""INSERT INTO automatic_price_alert_event VALUES('automatic','automatic-rule',1,?,
            'close_breakout',?,'triggered','fixture-job',?,?)""",
            (STOCK, market.entry, core.dumps(item), item['created_at_ms']))
        codes = [(first, 'level_watch_started'), (first, 'resistance_watch_to_level_watch'),
                 (second, 'level_watch_started'), (second, 'resistance_watch_started'),
                 (first, 'level_recovered'), (second, 'resistance_recovered'), (second, 'level_prune_started')]
        for index, (round_, code) in enumerate(codes):
            event = f'transition-{index}'
            c.execute("""INSERT INTO tracking_event(event_id,event_key,round_id,event_type,business_date,
                data_state,outcome,trading_age,evidence_json,recorded_at_ms,event_code)
                VALUES(?,?,?,'note',?,'ready','satisfied',0,'{}',?,?)""",
                (event, event, round_['round_id'], market.entry, STAMP, code))
    response = client.get(DAILY)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result['business_date'] == market.entry and result['total'] == 25
    assert len(result['items']) == result['limit'] == 5
    assert result['items'][0]['source_kind'] == 'automatic_price_volume'
    assert result['stock_total'] == 23 and len(result['stock_items']) == 20
    stock = result['stock_items'][0]
    assert stock['instrument_id'] == STOCK and stock['event_count'] == 3
    assert [rule['title'] for rule in stock['rules']] == ['放量突破', '手工回踩收回']
    assert set(stock['sources']) == {'manual_line', 'automatic_price_volume'}
    assert result['tracking_digest'] == dict(entered_level_watch_stocks=1, entered_level_watch_rounds=2,
        entered_resistance_watch_stocks=1, entered_resistance_watch_rounds=1,
        recovered_normal_stocks=1, recovered_normal_rounds=2)
    with core.connect() as c:
        c.execute('DELETE FROM business_clock')
    result = client.get(DAILY).json()
    assert result['business_date'] is result['tracking_digest'] is None
    assert result['items'] == result['stock_items'] == [] and result['total'] == result['stock_total'] == 0
