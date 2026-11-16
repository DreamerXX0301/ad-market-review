"""Exercise frozen planning, persisted receipts and the dated read endpoint."""
from datetime import datetime

from app import core
from app.services import auction_topic_summary, intraday_core_plan as plans, market_service
from app.services.noon_collection import CHINA

from test_intraday_monitor import BASE, SYMBOL, enable, monitored, set_clock
from test_workspace import ws


SECOND = '000001.SZ'
TOPIC = 'fuyao-885001.TI'


def test_plan_freezes_once_then_replays_observed_and_missing_facts(monitored, monkeypatch):
    env = monitored
    enable(env)
    basis = env.head['business_date']
    receipt = {'date': env.day, 'state': 'ready', 'source_id': 'fuyao',
               'source_sha256': 'c' * 64, 'days': list(env.market.days)}
    original = [{'topic_id': TOPIC, 'topic_code': '885001.TI', 'kind': 'concept', 'source': 'fuyao',
                 'observed_date': basis, 'members_complete': True, 'instrument_ids': [SYMBOL, SECOND]}]
    stocks = [{'instrument_id': symbol, 'name': symbol, 'code': symbol[:6], 'close': 15,
               'board_count': height, 'reason': '收盘证据', 'source_fingerprint': 'd' * 64}
              for symbol, height in ((SYMBOL, 2), (SECOND, 1))]
    topic = {'id': TOPIC, 'name': '测试题材', 'kind': 'concept', 'observed_limit_up_count': 2,
             'membership_observed_date': basis, 'reason': '两只已核验', 'stocks': stocks}
    data = {'date': basis, 'snapshot_id': env.head['market_snapshot_id'], 'watchlist': {'topics': [topic]}}
    monkeypatch.setattr(auction_topic_summary, '_load_original_topics', lambda *_: (original, 'b' * 64))
    monkeypatch.setattr(market_service, 'market_page', lambda *_, **__: {'market_outlook': data})
    monkeypatch.setattr(plans, 'get_market', lambda: env.market)
    monkeypatch.setattr(plans, 'automatic_baseline', lambda *_, **__: {
        'previous_close': 15, 'levels': [{'source_id': 'level:support', 'upper': 14},
                                         {'source_id': 'level:stop', 'lower': 13.5}]})
    set_clock(env, '09:30:05')
    assert env.client.get(BASE + '/core-plan', params={'date': env.day}).json()['plan'] is None
    assert env.client.get(BASE + '/core-plan', params={'date': 'tomorrow'}).status_code == 422

    seed = plans.prepare_core_seed(env.head, guard=lambda: None)
    assert seed['basis_date'] == basis and 'date' not in seed
    with core.connect() as connection:
        assert plans.core_members(connection, env.day, env.head) == []
    stocks[0]['reason'] = '后来的证据不能覆盖计划'
    plans.prepare_core_plan(env.day, env.head, receipt, guard=lambda: None)
    plans.prepare_core_plan(env.day, env.head, receipt, guard=lambda: None)
    with core.connect() as connection:
        assert plans.core_members(connection, env.day, env.head) == [SYMBOL, SECOND]
        assert plans.core_members(connection, env.day, {**env.head, 'market_snapshot_id': 'other'}) == []

    def stamp(clock):
        return int(datetime.fromisoformat(env.day + 'T' + clock).replace(tzinfo=CHINA).timestamp() * 1000)

    frame = {'snapshot_id': 'known-observation', 'observed_at_ms': stamp('09:47:00'), 'state': 'strong',
             'reason': '前两档板块同强'}
    later = {**frame, 'snapshot_id': 'future-observation', 'observed_at_ms': stamp('10:02:00')}
    for slot, price in (('09:40', 14), ('09:50', 14.1), ('10:00', 14.2)):
        at = stamp(slot + ':15')
        quote = {'valid': True, 'trade_date': env.day, 'latest_price': price, 'received_at_ms': at,
                 'source_time_ms': at - 500, 'high': 15, 'low': 14, 'previous_close_comparison': {
                     'baseline_date': basis, 'snapshot_id': env.head['market_snapshot_id'], 'published_previous_close': 15}}
        with core.connect() as connection:
            plans.retain_core_quotes(connection, env.day, env.head, 'original-batch-' + slot, slot,
                                    {SYMBOL: (quote, {})}, topic_evidence=[frame, later])
    from functools import partial
    read = plans.read_core_plan
    monkeypatch.setattr(plans, 'read_core_plan', partial(read, now=datetime.fromtimestamp(stamp('10:01:00') / 1000, CHINA)))
    response = env.client.get(BASE + '/core-plan', params={'date': env.day}).json()
    plan = response['plan']
    assert response['available_dates'] == [env.day]
    first, second = plan['candidates']
    assert first['reason'] == '收盘证据' and first['maximum_price'] == 14.5
    assert first['status']['state'] == 'ready_for_review'
    assert first['status']['topic']['snapshot_id'] == 'known-observation'
    assert second['status']['state'] == 'unknown'
    assert first['review'] is None

    head = {**env.head, 'business_date': env.day}
    from app.services import intraday_monitor
    monkeypatch.setattr(intraday_monitor, '_head', lambda _: head)
    monkeypatch.setattr(plans, '_closing_review', lambda *_: {SYMBOL: {'state': 'held', 'close': 14.3}})
    plans.finalize_core_plans(head, guard=lambda: None)
    response = read(env.day, now=datetime.fromtimestamp(stamp('15:03:00') / 1000, CHINA))
    assert response['plan']['candidates'][0]['review']['close'] == 14.3
    assert response['plan']['candidates'][0]['review']['first_ready_at_ms'] == stamp('10:00:15')
    assert response['plan']['candidates'][0]['status']['state'] == 'unknown'


def test_topic_continuity_requires_adjacent_snapshot_and_prior_leaders():
    def frame(slot, at, *, advancing=2, state='strong'):
        return {'slot_key': slot, 'observed_at_ms': at, 'state': state, 'index_prior_close': 10.2,
                'snapshot_id': slot, 'snapshot_sha256': slot * 8, 'leaders_available': 3,
                'leaders_advancing': advancing}

    frames = [frame('0935', 1), frame('0945', 2), frame('1030', 3), frame('1100', 4, advancing=1)]
    states = list(plans._topic_sequence(frames))
    assert [item['state'] for item in states] == ['neutral', 'strong', 'neutral', 'neutral']
    assert states[1]['previous_snapshot_id'] == '0935'


def test_history_display_uses_original_basis_after_newer_publication(monitored, monkeypatch):
    from app.analytics import market as analytics_market
    from app.services import intraday_monitor_metadata as metadata

    env = monitored
    basis = env.head['business_date']
    snapshot = 'market-' + 'a' * 24
    payload = core.dumps({'basis_date': basis, 'source_snapshot_id': snapshot,
                          'candidates': [{'instrument_id': SYMBOL, 'prior_close': 15}]})
    now = core.now_ms()
    with core.connect() as connection:
        connection.execute('''INSERT INTO dataset_snapshot(snapshot_id,module,scope_key,job_id,data_begin,data_end,
            knowledge_cutoff_ms,price_basis,algorithm_version,lineage_json,manifest_path,manifest_sha256,state,quality,created_at_ms)
            VALUES('basis-raw','daily_raw','all','fixture-job',?,?,?,'none','fixture',?,
                   'basis/manifest.json',?,'staged','ready',?)''',
            (basis, basis, now, core.dumps({'market_snapshot_id': snapshot}), 'a' * 64, now))
        connection.execute("INSERT INTO snapshot_artifact VALUES('basis-raw','basis/daily.parquet','daily_raw',?,100,1)", ('a' * 64,))
        connection.execute('''INSERT INTO snapshot_coverage(snapshot_id,feature,scope_json,coverage_state,observed_rows,
            continuous_begin,continuous_end) VALUES('basis-raw','daily_raw','{}','ready',1,?,?)''', (basis, basis))
        connection.execute("UPDATE dataset_snapshot SET state='validated' WHERE snapshot_id='basis-raw'")
        connection.execute("UPDATE dataset_snapshot SET state='published',published_at_ms=? WHERE snapshot_id='basis-raw'", (now,))
        connection.execute('''INSERT INTO intraday_core_plan(trade_date,basis_date,market_snapshot_id,created_at_ms,payload_json)
            VALUES(?,?,?,?,?)''', (env.day, basis, snapshot, now, payload))
    calls = []

    class FixedMarket:
        def __init__(self, _root, snapshot_id):
            calls.append(snapshot_id)

        def close(self):
            calls.append('closed')

    def statistics(_market, head, symbols, *, guard):
        guard()
        assert head == {'primary_snapshot_id': 'basis-raw', 'market_snapshot_id': snapshot, 'business_date': basis}
        assert symbols == [SYMBOL]
        return {SYMBOL: {'change_30d_pct': 0.0, 'return_ytd_pct': -4.25, 'limit_up_ytd': None,
                         'last_limit_up_date': env.day, 'limit_up_ytd_reason': '缺本年覆盖'}}

    monkeypatch.setattr(analytics_market, 'MarketData', FixedMarket)
    monkeypatch.setattr(metadata, 'core_basis_statistics', statistics)
    initial = env.client.get(BASE + '/core-plan', params={'date': env.day}).json()
    assert initial['plan']['candidates'][0]['history']['reason'] == '计划依据日的历史指标待准备。'
    assert calls == []
    plans.prepare_core_candidate_facts(guard=lambda: None)
    plans.prepare_core_candidate_facts(guard=lambda: None)
    assert calls == [snapshot, 'closed']
    response = env.client.get(BASE + '/core-plan', params={'date': env.day}).json()
    history = response['plan']['candidates'][0]['history']
    assert (history['basis_date'], history['change_30d_pct'], history['return_ytd_pct']) == (basis, 0.0, -4.25)
    assert history['limit_up_ytd'] is None and history['limit_up_ytd_reason'] == '缺本年覆盖'
    assert history['last_limit_up_date'] is None  # A future event cannot fill an old plan.
    assert calls == [snapshot, 'closed']
    with core.connect() as connection:
        assert plans._plan_row(connection, env.day)['payload_json'] == payload


def test_live_view_will_not_keep_showing_an_earlier_confirmed_quote_after_a_missed_slot():
    samples = [{'slot_key': '09:40', 'comparable': True}]
    now = datetime(2026, 11, 16, 9, 52, tzinfo=CHINA)
    assert plans._quote_history(samples, '2026-11-16', now)[-1] == {'slot_key': '09:50', 'comparable': False}
    assert plans._quote_history(samples, '2026-11-13', now)[-1] == {'slot_key': '15:00', 'comparable': False}


def test_previous_close_reclaim_keeps_its_own_reference_and_requires_real_risk_line():
    source = {'previous_close': 15, 'levels': [{'source_id': 'level:support', 'upper': 10},
                                               {'source_id': 'level:stop', 'lower': 14.25}]}
    plan = plans._levels(source, {'close': 15})
    assert plan['setup'] == 'prior_close_reclaim'
    assert (plan['observation_price'], plan['maximum_price'], plan['invalidation_price']) == (15, 15.75, 14.25)
    assert plans._levels(source, {'close': 14})['setup'] is None
