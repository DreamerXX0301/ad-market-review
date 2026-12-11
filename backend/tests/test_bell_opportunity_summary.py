"""The bell reads retained SQLite facts and writes only explicit acknowledgements."""
from datetime import datetime
import json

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
    monkeypatch.setattr(intraday_monitor, '_head', lambda c: {'market_snapshot_id': 'head', 'primary_snapshot_id': 'raw'})
    with core.connect() as c:
        c.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,target_date,
            parameters_json,parameters_hash,status,created_at_ms)
            VALUES('fixture-bell','fixture-bell','fixture-bell','source_check',?,'{}',?,'succeeded',1)''', (TODAY, 'x' * 64))
        c.execute('''INSERT INTO intraday_monitor_batch(batch_id,job_id,trade_date,slot_key,config_revision,status)
            VALUES('fixture-bell','fixture-bell',?,'09:50',0,'succeeded')''', (TODAY,))
    return market, client


def monitor_event(c, identifier, *, symbol=STOCK, kind='pressure_breakout', day=TODAY,
                  stamp=STAMP, read=0, price=12.5, change=2.5, status='active', version=None):
    c.execute('''INSERT INTO intraday_monitor_event(event_id,instrument_id,name,trade_date,type,phase,
        lower_price,upper_price,first_seen_at_ms,last_seen_at_ms,latest_price,change_pct,read_at_ms)
        VALUES(?,?,?,?,?,'holding',10,11,?,?,?,?,?)''',
        (identifier, symbol, symbol, day, kind, stamp, stamp, price, change, read))
    if day != TODAY or kind not in intraday_monitor.BREAKOUT_TYPES:
        return
    version = version or intraday_monitor.RULES_VERSION
    evidence = {'rule_key': identifier, 'label': '合成冻结价位', 'observed_at_ms': stamp,
                'phase': 'observed', 'evidence': {'rules_version': version, 'context': 'context',
                                                  'level_signature': identifier, 'confirmation': 'confirmed'}}
    c.execute('''INSERT INTO intraday_monitor_evidence VALUES(?,?,'fixture-bell',?,? ,?,'observed',?,?)''',
              (identifier, identifier, identifier, identifier, kind, stamp, core.dumps(evidence)))
    old = c.execute('SELECT state_json FROM intraday_monitor_state WHERE instrument_id=?', (symbol,)).fetchone()
    state = {'version': version, 'context': 'context', 'market_snapshot_id': 'head', 'primary_snapshot_id': 'raw', 'levels': {}}
    if old:
        state.update(json.loads(old['state_json']))
    state['levels'][identifier] = {'signature': identifier, 'confirmations': {kind: status}}
    quote = {'trade_date': TODAY, 'instrument_id': symbol, 'valid': True,
             'latest_price': price, 'change_pct': change, 'received_at_ms': STAMP}
    c.execute('''INSERT INTO intraday_monitor_state VALUES(?,?,'10:00',0,?,?,'[]',?)
                 ON CONFLICT(instrument_id) DO UPDATE SET state_json=excluded.state_json,quote_json=excluded.quote_json''',
              (symbol, TODAY, core.dumps(state), core.dumps(quote), STAMP))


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


def test_faded_is_visible_with_original_evidence_and_does_not_count_or_revive_read(bell):
    _, client = bell
    with core.connect() as c:
        monitor_event(c, 'faded', kind='breakout_pullback', status='faded', read=STAMP, stamp=STAMP - 1000)
        monitor_event(c, 'still-quiet', kind='support_reclaim', stamp=STAMP - 1000)
        monitor_event(c, 'active-pullback', symbol=OTHER, kind='breakout_pullback')
    summary = client.get(SUMMARY).json()
    assert summary['unread_stock_ids'] == [OTHER]
    assert set(summary['observed_stock_ids']) == {STOCK, OTHER}
    stocks = {row['instrument_id']: row for row in summary['stock_items']}
    record, = stocks[STOCK]['signals']
    assert record['event_id'] == 'faded' and record['signal_status'] == 'faded' and not record['unread']
    assert record['at_ms'] == STAMP - 1000 and record['evidence_sources'][0]['rule_key'] == 'faded'
    assert read(client, scope='all_today', date=TODAY)['updated'] == 1
    with core.connect() as c:
        c.execute("""UPDATE intraday_monitor_state
            SET state_json=json_set(state_json,'$.levels.faded.confirmations.breakout_pullback','active')
            WHERE instrument_id=?""", (STOCK,))
    revived = client.get(SUMMARY).json()
    assert revived['stock_total'] == 2 and revived['unread_stock_count'] == 0


def test_shared_stock_dedup_keeps_confirmed_sources_and_excludes_price_only_and_auction(bell):
    _, client = bell
    with core.connect() as c:
        core_observation_alerts._save(c, 'meta', {'stream_id': 'fixture'}, STAMP)
        monitor_event(c, 'breakout')
        monitor_event(c, 'different-frozen-level', stamp=STAMP - 1)
        core_id = core_event(c, '5m', evidence={'windows': [{'sample': {'latest_price': 11, 'previous_close': 10}}]})
        core_event(c, 'strong-open', symbol=OTHER, kind='auction_comparison',
                   evidence={'state': 'above_reference', 'actual': {'auction_price': 8}})
        for index in range(21):
            monitor_event(c, f'other-{index}', symbol=f'{600100 + index}.SH', stamp=STAMP - 1)
        monitor_event(c, 'already-read', symbol='300001.SZ', read=STAMP)
        monitor_event(c, 'ignored-risk', symbol='300002.SZ', kind='risk_breakdown')
        monitor_event(c, 'ignored-board', symbol='board-01')
        monitor_event(c, 'older-monitor', symbol='300004.SZ', day=OLDER)
        monitor_event(c, 'v3-monitor', symbol=OTHER, version=intraday_monitor.LEGACY_RULES_VERSION)
        core_event(c, 'ignored-info', symbol='300003.SZ', severity='info')

    response = client.get(SUMMARY)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result['version'] == 'bell-opportunity-summary-v1'
    assert result['date'] == TODAY and result['stock_total'] == 23 and result['unread_stock_count'] == 22
    assert len(result['unread_stock_ids']) == 22 and len(result['stock_items']) == 20
    assert result['monitor_enabled'] is result['core_sampling_enabled'] is False
    assert result['core_health']['state'] == 'disabled'
    merged = result['stock_items'][0]
    assert merged['instrument_id'] == STOCK and merged['unread_count'] == 2
    assert merged['latest_at_ms'] == STAMP and merged['latest_price'] == 12.5
    assert merged['change_pct'] == pytest.approx(2.5)
    assert merged['sources'] == ['intraday_monitor']
    assert [signal['event_id'] for signal in merged['signals']] == ['breakout', 'different-frozen-level']
    assert merged['ack_tokens'] == {
        'monitor_events': {'breakout': STAMP, 'different-frozen-level': STAMP - 1}, 'core_event_ids': []}
    assert read(client, core_event_ids=[core_id])['updated'] == 1


def test_unread_day_records_include_faded_and_pending_stocks_beyond_the_preview(bell):
    _, client = bell
    with core.connect() as c:
        for index in range(21):
            monitor_event(c, f'faded-{index}', symbol=f'{600100 + index}.SH', status='faded')
        monitor_event(c, 'pending', status='pending')
        monitor_event(c, 'same-stock', kind='breakout_pullback', status='pending')
        monitor_event(c, 'previously-read', symbol=OTHER, read=STAMP)
        monitor_event(c, 'unrelated-risk', kind='pressure_fallback')
        monitor_event(c, 'old-receipt', day=OLDER)
        monitor_event(c, 'legacy', version=intraday_monitor.LEGACY_RULES_VERSION)
    summary = client.get(SUMMARY).json()
    assert summary['stock_total'] == 1 and summary['unread_stock_ids'] == []
    assert summary['record_stock_total'] == 23 and summary['record_unread_stock_count'] == 22
    assert len(summary['stock_items']) == 20
    assert all(row['ack_tokens']['monitor_events'] for row in summary['stock_items'])
    assert client.post(READ, json={'scope': 'all_day_records', 'date': OLDER}).status_code == 409
    assert read(client, scope='all_today', date=TODAY)['updated'] == 0
    assert read(client, scope='all_day_records', date=TODAY)['updated'] == 23
    assert read(client, scope='all_day_records', date=TODAY)['updated'] == 0
    result = client.get(SUMMARY).json()
    assert result['record_stock_total'] == 23 and result['record_unread_stock_count'] == 0
    with core.connect() as c:
        assert {row[0] for row in c.execute('SELECT event_id FROM intraday_monitor_event WHERE read_at_ms=0')} == {
            'unrelated-risk', 'old-receipt', 'legacy'}


def test_preopen_archive_preview_is_separate_from_live_unread_and_acknowledgements(bell, monkeypatch):
    _, client = bell
    at = [datetime.fromtimestamp(STAMP / 1000, CHINA).replace(hour=0)]
    monkeypatch.setattr(intraday_monitor, 'now_china', lambda: at[0])
    with core.connect() as c:
        monitor_event(c, 'overnight', day=OLDER, stamp=STAMP - 86_400_000)
        monitor_event(c, 'other-source', kind='breakout_pullback', day=OLDER, stamp=STAMP - 86_400_010)
        intraday_monitor._save(c, intraday_monitor.CALENDAR_KEY, {
            'date': OLDER, 'days': [OLDER, TODAY], 'state': 'ready', 'source_id': 'fuyao', 'source_sha256': 'a' * 64})
    result = client.get(SUMMARY).json()
    assert result['date'] == TODAY and result['unread_stock_ids'] == [] and result['stock_items'] == []
    assert result['monitor_archive'] == {'date': OLDER, 'event_count': 2, 'stock_count': 1,
        'stocks': [{'instrument_id': STOCK, 'name': STOCK, 'code': '600001', 'event_count': 2,
                    'types': ['突破回踩企稳', '突破压力']}]}
    assert read(client, scope='all_today', date=TODAY)['updated'] == 0
    at[0] = at[0].replace(hour=9, minute=30)
    assert client.get(SUMMARY).json()['monitor_archive'] is None
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM intraday_monitor_event WHERE read_at_ms=0').fetchone()[0] == 2


def test_restore_holds_core_receipt_until_worker_baseline(bell):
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
        monitor_event(c, 'changing')
        monitor_event(c, 'unchanged', kind='breakout_pullback')
        monitor_event(c, 'risk', kind='pressure_fallback')
        monitor_event(c, 'yesterday', day=OLDER)
        for index in range(21):
            monitor_event(c, f'extra-{index}', symbol=f'{600100 + index}.SH', stamp=STAMP - 1)
    tokens = next(row['ack_tokens'] for row in client.get(SUMMARY).json()['stock_items']
                  if row['instrument_id'] == STOCK)
    with core.connect() as c:
        c.execute("UPDATE intraday_monitor_event SET last_seen_at_ms=? WHERE event_id='changing'", (STAMP + 1,))
    assert read(client, **tokens) == {'updated': 1, 'stale': 1, 'missing': 0, 'already_read': 0}
    assert read(client, **tokens) == {'updated': 0, 'stale': 1, 'missing': 0, 'already_read': 1}
    assert read(client, monitor_events={'risk': STAMP, 'yesterday': STAMP})['missing'] == 2
    assert client.post(READ, json={'scope': 'all_today', 'date': OLDER}).status_code == 409
    assert client.post(READ, json={'scope': 'all_today', 'date': TODAY, **tokens}).status_code == 422
    assert client.get(SUMMARY).json()['unread_stock_count'] == 22
    assert read(client, scope='all_today', date=TODAY)['updated'] == 22
    assert read(client, scope='all_today', date=TODAY)['updated'] == 0
    assert client.get(SUMMARY).json()['unread_stock_count'] == 0
    with core.connect() as c:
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
