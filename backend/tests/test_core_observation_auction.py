"""Frozen expectations and terminal comparisons use isolated synthetic data."""
from copy import deepcopy
from datetime import datetime, time, timedelta
import json
import sqlite3

import pytest

from app import core, worker
from app.routers.core_observation import router
from app.services import core_observation as domain
from app.services import core_observation_auction as auction
from app.services import core_observation_sampling as sampling
from app.services import auction_automation as shared
from app.services import auction_service as collector
from app.services import task_service as tasks
from test_auction_snapshots import isolated, DAY, PREVIOUS, NOW, quote
from test_core_observation import research
from test_core_observation_engine import inputs, run


def pure_plan(samples=()):
    values = inputs(); basis, candidates, market, days = values
    candidate = run(values)['candidates'][0]
    candidate.update(candidate_id='core-fixture', name='合成预案股')
    candidate['board_status'] = {'date': basis, 'state': 'sealed', 'consecutive': 1}
    candidate['board_process'] = {'date': basis, 'state': 'observed', 'open_count': 4,
                               'first_limit_time': '09:35:00', 'last_limit_time': '14:50:00'}
    receipt = {'date': basis, 'state': 'ready', 'source_id': 'fuyao', 'source_sha256': 'e'*64, 'days': days}
    plan = auction.build_plan(candidate, target_date=days[31], generated_at=datetime.fromisoformat(basis+'T16:00:00+08:00'),
        source={'content_sha256': 'a'*64, 'market_snapshot_id': 'fixture-market'}, calendar=receipt, market=market, samples=samples)
    plan['plan_id'] = 'fixture-plan'
    return plan, candidate, days


def pure_payload(plan, pct=2):
    close = plan['basis_close']; day = plan['target_date']
    return {'date': day, 'previous_date': plan['basis_date'], 'collected_start_at': day+'T09:25:30+08:00',
            'market_context': {'source_snapshot_id': 'fixture-market'}, 'quotes': {'items': [{
                'instrument_id': plan['instrument_id'], 'state': 'observed', 'auction_price': close*(1+pct/100),
                'pre_close_price': close, 'auction_pct': pct, 'auction_volume': 100, 'auction_amount': 100*100*close*(1+pct/100),
                'unit_check': {'state': 'verified'}}]}}


def compare(plan, payload):
    return auction.compare_result(plan, payload, snapshot_id='synthetic-auction', source_sha256='b'*64)


def test_close_summary_lists_real_volume_and_open_counts_without_inventing_quality():
    plan, item, days = pure_plan()
    summary = auction.build_close_summary(item, calendar=days)
    assert summary['volume_ratio_previous'] > 1
    assert summary['volume_ratio_median5'] > 1
    assert any('开板4次' in s and '反复开板' in s for s in summary['facts'])
    assert any('最后封板14:50:00' in s for s in summary['facts'])
    assert '大烂板' not in json.dumps(summary, ensure_ascii=False)
    item.pop('board_process')
    missing = auction.build_close_summary(item, calendar=days)
    assert missing['board_process']['open_count'] is None
    assert any('开板次数未知' in s for s in missing['gaps'])


def test_first_board_and_multi_board_next_session_wording_are_distinct():
    _, item, days = pure_plan()
    first = auction.build_close_summary(item, calendar=days)
    assert '已核首板' in first['next_session_bias'] and '已有连板高度' not in first['next_session_bias']
    item['board_status']['consecutive'] = 2
    assert '已有连板高度' in auction.build_close_summary(item, calendar=days)['next_session_bias']


def test_insufficient_history_provides_numeric_structure_not_a_fake_opening_prediction():
    plan, _, _ = pure_plan()
    assert plan['opening_reference']['lower_pct'] is None
    assert plan['opening_reference']['sample_count'] == 0
    assert len(plan['thresholds']) >= 3
    for level in plan['thresholds']:
        assert level['relative_pct'] == pytest.approx((level['price']/plan['basis_close']-1)*100)
    assert any(c['type'] == 'minute_hold' for s in plan['scenarios'] for c in s['confirmation_conditions'])
    assert all(s['trigger_conditions'] and s['invalidation_conditions'] for s in plan['scenarios'])


def test_true_same_event_samples_supply_q25_q75_with_explicit_sample_count():
    plan, _, days = pure_plan()
    samples = [{'date': d, 'previous_date': days[i], 'auction_pct': value,
        'event_key': 'limit_up_first', 'snapshot_id': f'fixture-{i}', 'content_sha256': 'b'*64}
        for i, (d, value) in enumerate(zip(days[1:6], [-2, 0, 2, 4, 8]))]
    plan, _, _ = pure_plan(samples)
    reference = plan['opening_reference']
    assert (reference['lower_pct'], reference['upper_pct'], reference['median_pct']) == (0, 4, 2)
    assert reference['sample_count'] == 5
    for actual, expected in [(5, 'above_reference'), (4, 'within_reference'), (-1, 'below_reference')]:
        assert compare(plan, pure_payload(plan, actual))['state'] == expected


def test_future_wrong_event_duplicate_samples_never_fill_the_required_five():
    plan, _, days = pure_plan()
    samples = [{'date': days[31] if i == 0 else days[1], 'auction_pct': 99,
        'event_key': 'limit_up_multi' if i == 1 else 'limit_up_first', 'content_sha256': 'b'*64} for i in range(8)]
    plan, _, _ = pure_plan(samples)
    assert plan['opening_reference']['state'] == 'insufficient_history'
    assert plan['opening_reference']['sample_count'] == 0


def test_scenarios_separate_trigger_from_unverified_opening_confirmation():
    plan, _, _ = pure_plan()
    result = compare(plan, pure_payload(plan, 2))
    assert result['state'] == 'positive_open' and result['comparison_allowed']
    continuation = result['scenarios'][0]
    assert continuation['status'] == 'awaiting_confirmation'
    assert all(c['status'] == 'met' for c in continuation['trigger_conditions'])
    assert {c['type']: c['status'] for c in continuation['confirmation_conditions']} == {
        'minute_hold': 'unknown', 'volume': 'met', 'direction': 'unknown'}
    assert compare(plan, pure_payload(plan, -1))['scenarios'][0]['status'] == 'invalidated'


@pytest.mark.parametrize('change', ['previous', 'generation', 'context', 'date', 'quote', 'action'])
def test_incompatible_basis_is_data_status_instead_of_above_expectation(change):
    plan, _, _ = pure_plan(); payload = pure_payload(plan, 8)
    if change == 'previous': payload['quotes']['items'][0]['pre_close_price'] += .01
    elif change == 'generation': plan['generated_at_ms'] = int(datetime.fromisoformat(payload['collected_start_at']).timestamp()*1000)
    elif change == 'context': payload['market_context']['source_snapshot_id'] = 'different-generation'
    elif change == 'date': payload['previous_date'] = '2000-01-01'
    elif change == 'quote': payload['quotes']['items'][0]['state'] = 'unknown'
    elif change == 'action': plan['action_coverage_verified'] = False
    result = compare(plan, payload)
    assert result['state'] == 'unknown' and result['comparison_allowed'] is False
    assert result['reasons']
    assert all(c['status'] == 'unknown' for s in result['scenarios'] for c in s['trigger_conditions'])


def test_no_plan_can_first_be_written_after_the_target_auction_cutoff():
    plan, item, days = pure_plan()
    with pytest.raises(ValueError, match='09:25前'):
        auction.build_plan(item, target_date=plan['target_date'], generated_at=datetime.fromisoformat(plan['target_date']+'T09:25:00+08:00'),
            source=plan['source'], calendar=plan['calendar'])


@pytest.fixture
def core_auction(isolated, monkeypatch):
    env = isolated
    env.client.app.include_router(router)
    monkeypatch.setattr(auction, 'now_china', lambda: env.clock[0])
    monkeypatch.setattr(domain, 'today', lambda: env.clock[0].date().isoformat())
    env.clock[0] = NOW.replace(hour=9, minute=0)
    saved = domain.create_candidate(research(PREVIOUS, '600001.SH'))
    with core.connect() as c:
        candidate = domain.pool_at(c, DAY)[0]
        config = {'enabled': False, 'mode': 'validation_only', 'revision': 1, 'interval_seconds': 60,
                  'instrument_ids': ['600001.SH'], 'selection_mode': 'fixed'}
        c.execute('INSERT INTO platform_setting VALUES(?,?,?)', (sampling.CONFIG_KEY, core.dumps(config), int(env.clock[0].timestamp()*1000)))
    dates = ['2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-26', '2026-10-27', PREVIOUS, DAY]
    bars = [{'date': d, 'open': 9, 'high': 10, 'low': 8, 'close': 9, 'volume': 1000,
             'price_basis': 'forward_event_affine', 'action_coverage_verified': True} for d in dates[:-1]]
    bars[-1].update(close=10, high=10, volume=2000, change_pct=11.111111)
    candidate.update(basis_date=PREVIOUS, quote=deepcopy(bars[-1]), history=bars,
        history_quality={'comparable': True, 'anchor': PREVIOUS, 'price_basis': 'forward_event_affine'},
        board_status={'date': PREVIOUS, 'state': 'sealed', 'consecutive': 1},
        analysis={'stage': {'code': 'repair', 'state': 'observed', 'basis_date': PREVIOUS},
                  'falsification': [{'scope': '修复', 'price': 9.8, 'reference_date': dates[-3], 'condition': '保持9.80以上'},
                                    {'scope': '结构', 'price': 8, 'reference_date': dates[0], 'condition': '失守8.00则撤销旧结构'}]})
    receipt = {'date': DAY, 'state': 'ready', 'source_id': 'fuyao', 'source_sha256': 'e'*64, 'days': dates}
    projection = {'version': domain.VERSION, 'date': PREVIOUS, 'basis_date': PREVIOUS,
        'market_snapshot_id': 'fixture-market', 'source_fingerprint': 'c'*64, 'candidates': [candidate],
        'market': {}, 'source': {'next_session_calendar_receipt': receipt}}
    file = {'root': 'published', 'path': 'synthetic-fixture.json', 'sha256': core.digest(projection), 'bytes': len(core.dumps(projection).encode())}
    with core.connect() as c:
        c.execute('INSERT INTO core_observation_snapshot VALUES(?,?,?,?,?,?,?,?,?,?,?)', ('fixture-core-snapshot', PREVIOUS,
            domain.VERSION, 'fixture-market', 'fixture-primary', 'b'*64, 'c'*64, 'd'*64,
            core.dumps(file), core.dumps(projection), int(env.clock[0].timestamp()*1000)))
    env.projection, env.projection_source = projection, {'snapshot_id': 'fixture-core-snapshot', 'content_sha256': file['sha256']}
    env.market.status = lambda: {'snapshot_id': 'fixture-market', 'data_end': PREVIOUS}
    assert auction.publish_plans(projection, source=env.projection_source)['created'] == 1
    env.clock[0] = NOW
    return env


def enable(env):
    current = auction.read_settings()
    return auction.save_settings({'enabled': True, 'expected_revision': current['revision'],
                                 'expected_auction_revision': current['auction_revision']})


def test_settings_and_http_reads_never_enable_global_or_request_anything(core_auction):
    env = core_auction
    assert auction.read_settings()['enabled'] is False
    response = env.client.get('/api/v1/core-observation/auction', params={'date': DAY})
    assert response.status_code == 200 and len(response.json()['plans']) == 1
    assert env.source.calls == []
    config = enable(env)
    assert config['enabled'] and not config['auction_enabled']
    with core.connect() as c:
        assert c.execute('SELECT mode FROM market_auction_automation').fetchone()[0] == 'off'
    assert env.source.calls == []


def test_independent_five_capture_end_to_end_reuses_real_terminal_and_emits_one_bell(core_auction):
    env = core_auction; enable(env)
    env.clock[0] = NOW.replace(minute=25, second=59, microsecond=999999)
    assert auction.tick_automatic() is None and env.source.calls == []
    env.clock[0] = NOW
    assert auction.tick_automatic()
    assert auction.tick_automatic() is None
    job = tasks.claim_next('synthetic-core-auction-worker'); assert job
    params = json.loads(job['parameters_json'])
    assert 'automation' not in params and params['max_symbols'] == 5
    assert params['window_start_at'] == DAY + 'T09:26:00+08:00'
    worker.dispatch(job)
    assert [path for path, _ in env.source.calls] == ['/api/a-share/calendar/trading-days', '/api/a-share/auction/snapshot']
    assert env.source.calls[-1][1]['thscodes'] == '600001.SH'
    assert auction.worker_results()['created'] == 1
    assert auction.worker_results()['created'] == 0
    view = auction.read_view(DAY)
    assert view['results'][0]['comparison_allowed']
    assert view['results'][0]['state'] == 'positive_open'
    with core.connect() as c:
        assert c.execute('SELECT mode FROM market_auction_automation').fetchone()[0] == 'off'
        assert c.execute('SELECT count(*) FROM market_auction_capture').fetchone()[0] == 1
        event = c.execute('SELECT * FROM core_observation_alert_event').fetchone()
        assert event['type'] == 'auction_comparison'
        with pytest.raises(sqlite3.IntegrityError): c.execute("UPDATE core_observation_auction_plan SET name='改变'")
        with pytest.raises(sqlite3.IntegrityError): c.execute('DELETE FROM core_observation_auction_result')


def test_unchanged_projection_does_not_rewrite_plan_and_late_rebuild_never_backdates(core_auction):
    env = core_auction
    env.clock[0] = NOW.replace(hour=9, minute=10)
    assert auction.publish_plans(env.projection, source=env.projection_source)['created'] == 0
    env.clock[0] = NOW
    assert auction.publish_plans(env.projection, source=env.projection_source)['state'] == 'past_freeze_window'
    plan = auction.read_view(DAY)['plans'][0]
    assert plan['generated_date'] == DAY
    assert datetime.fromtimestamp(plan['frozen_at_ms']/1000, domain.CHINA).time() == time(9)
    assert auction.read_view(PREVIOUS)['next_plans'] == []


def test_missed_terminal_is_data_notice_and_never_a_price_comparison(core_auction):
    env = core_auction; enable(env)
    env.clock[0] = NOW.replace(minute=30)
    assert auction.worker_results()['created'] == 1
    result = auction.read_view(DAY)['results'][0]
    assert result['state'] == 'missed' and result['actual'] is None
    with core.connect() as c:
        assert c.execute('SELECT type FROM core_observation_alert_event').fetchone()[0] == 'auction_data_status'
    assert env.source.calls == []


def test_existing_global_task_is_not_expanded_or_replaced(core_auction):
    env = core_auction; enable(env)
    from test_auction_snapshots import seed_legacy_job
    identifier = seed_legacy_job(code='000001.SZ')
    assert auction.tick_automatic() is None
    with core.connect() as c:
        params = json.loads(c.execute('SELECT parameters_json FROM job WHERE job_id=?', (identifier,)).fetchone()[0])
        assert params['instrument_ids'] == ['000001.SZ'] and 'core_auction_authorization' not in params
        assert c.execute('SELECT count(*) FROM market_auction_capture').fetchone()[0] == 1


def test_core_members_only_fill_spare_global_capacity_and_never_displace_original_hundred():
    members = [{'instrument_id': '002148.SZ', 'name': '合成核心', 'plan_id': 'plan', 'plan_sha256': 'a'*64}]
    symbols = [f'600{i:03d}.SH' for i in range(100)]
    previous = {'date': PREVIOUS, 'payload': {'watchlist': {'stocks': [{'instrument_id': s} for s in symbols]}}}
    from types import SimpleNamespace
    market = SimpleNamespace(instruments=lambda **_: [])
    result = collector._universe(market, [], previous, 1, core_members=members)
    assert [r['instrument_id'] for r in result['items']] == symbols
    assert result['core_observation']['omitted'] == ['002148.SZ']


def test_source_board_process_keeps_conflicts_unknown_and_never_uses_ohlc_as_open_count():
    from types import SimpleNamespace
    day, symbol = PREVIOUS, '600001.SH'
    raw = {'date': day, 'close': 10, 'volume': 100}
    close = {'date': day, 'price': 10, 'board_type': 'sealed'}
    event = {'instrument_id': symbol, 'date': day, 'close': 10,
             'open_times': 3, 'first_limit_time': '093500', 'last_limit_time': '14:50:00'}
    record = {'date': day, 'pool_kind': 'limitup', 'items': [event]}
    proof = SimpleNamespace(_records=lambda *_: [(record, {symbol[:6]: [event]}, 'fuyao', 'fixture-path')])
    process = auction.source_board_process(proof, symbol, day, raw, close)
    assert process['state'] == 'observed'
    assert process['label'] == '反复开板' and process['first_limit_time'] == '09:35:00'
    event['break_count'] = 4
    conflict = auction.source_board_process(proof, symbol, day, raw, close)
    assert conflict['open_count'] is None
    assert auction.source_board_process(None, symbol, day, raw, close)['open_count'] is None
    event['date'] = DAY
    assert auction.source_board_process(proof, symbol, day, raw, close)['state'] == 'unknown'


@pytest.mark.parametrize('minute,explicit,expected', [('10:00', '10:00:54', '10:00:54'),
    ('09:36', '09:36:24', '09:36:24'), ('10:01', '10:00:54', None)])
def test_explicit_first_seal_time_reconciles_compatible_precision(minute, explicit, expected):
    from types import SimpleNamespace
    symbol = '600001.SH'; raw = {'date': PREVIOUS, 'close': 10, 'volume': 100}
    close = {'date': PREVIOUS, 'price': 10, 'board_type': 'sealed'}
    events = [{'instrument_id': symbol, 'date': PREVIOUS, 'close': 10, 'first_limit_time': minute},
              {'instrument_id': symbol, 'date': PREVIOUS, 'close': 10, 'first_limit_time': explicit}]
    record = {'date': PREVIOUS, 'pool_kind': 'limitup', 'items': events}
    proof = SimpleNamespace(_records=lambda *_: [(record, {symbol[:6]: events}, 'fixture', 'fixture')])
    assert auction.source_board_process(proof, symbol, PREVIOUS, raw, close)['first_limit_time'] == expected


def test_unspecified_limit_up_time_does_not_override_an_explicit_first_time():
    from types import SimpleNamespace
    symbol = '600001.SH'; raw = {'date': PREVIOUS, 'close': 10, 'volume': 100}
    close = {'date': PREVIOUS, 'price': 10, 'board_type': 'sealed'}
    events = [{'instrument_id': symbol, 'date': PREVIOUS, 'close': 10, 'limit_up_time': '10:00'},
              {'instrument_id': symbol, 'date': PREVIOUS, 'close': 10, 'first_limit_time': '10:00:54'}]
    record = {'date': PREVIOUS, 'pool_kind': 'limitup', 'items': events}
    proof = SimpleNamespace(_records=lambda *_: [(record, {symbol[:6]: events}, 'fixture', 'fixture')])
    result = auction.source_board_process(proof, symbol, PREVIOUS, raw, close)
    assert result['first_limit_time'] == '10:00:54'
    assert any(x['field'] == 'limit_up_time' and x['role'] == 'reported_limit_time_unspecified' for x in result['sources'])
    events.pop()
    assert auction.source_board_process(proof, symbol, PREVIOUS, raw, close)['first_limit_time'] is None


def test_disabling_core_does_not_resume_the_original_slot_on_reenable(core_auction):
    env = core_auction; enable(env); assert auction.tick_automatic()
    current = auction.read_settings()
    auction.save_settings({'enabled': False, 'expected_revision': current['revision'],
                           'expected_auction_revision': current['auction_revision']})
    assert tasks.claim_next('synthetic-core-auction-worker') is None
    enable(env)
    assert auction.tick_automatic() is None
    with core.connect() as c:
        assert c.execute('SELECT status FROM job').fetchone()[0] == 'paused'
        assert c.execute('SELECT state FROM core_observation_auction_run').fetchone()[0] == 'paused'
        assert c.execute('SELECT count(*) FROM market_auction_capture').fetchone()[0] == 1
    assert env.source.calls == []


def test_non_ready_terminal_retries_same_job_and_original_five_only(core_auction):
    env = core_auction; enable(env); auction.tick_automatic()
    env.source.hook = lambda path, params: {'code': 0, 'data': {'timestamp': int(env.clock[0].timestamp()*1000),
        'auction_phase': 'live', 'data_status': 'not_ready', 'total': 1, 'item': [quote()]}} if path.endswith('/auction/snapshot') else None
    job = tasks.claim_next('synthetic-core-auction-worker')
    with pytest.raises(shared.AuctionNotReady): worker.dispatch(job)
    tasks.finish(job['job_id'], 'failed', error='synthetic not ready', lease_owner=job['lease_owner'])
    with core.connect() as c:
        frozen = json.loads(c.execute('SELECT parameters_json FROM job').fetchone()[0])['frozen_inputs']
        assert c.execute('SELECT state FROM core_observation_auction_run').fetchone()[0] == 'waiting_retry'
    env.clock[0] += timedelta(seconds=11)
    env.source.hook = None
    auction.tick_automatic()
    retried = tasks.claim_next('synthetic-core-auction-worker-2')
    assert retried['job_id'] == job['job_id']
    assert json.loads(retried['parameters_json'])['frozen_inputs'] == frozen
    worker.dispatch(retried)
    with core.connect() as c:
        assert c.execute('SELECT attempts FROM core_observation_auction_run').fetchone()[0] == 2
        assert c.execute('SELECT count(*) FROM market_auction_capture').fetchone()[0] == 1
    assert all(params.get('thscodes') == '600001.SH' for path, params in env.source.calls if path.endswith('/auction/snapshot'))


def test_terminal_raw_status_and_normalized_quote_must_agree(core_auction):
    env = core_auction; enable(env); auction.tick_automatic()
    worker.dispatch(tasks.claim_next('synthetic-core-auction-worker'))
    with core.connect() as c:
        row = dict(c.execute('SELECT * FROM market_auction_snapshot').fetchone())
    valid = auction._validated_auction(row)
    assert valid['quotes']['items'][0]['state'] == 'observed'
    # Even internally consistent SHA metadata cannot turn live data into a
    # terminal quote merely because the same prices appeared elsewhere.
    payload = json.loads(row['payload_json'])
    evidence = next(e for e in payload['evidence'] if e['name'] == 'auction')
    evidence['body']['data'].update(auction_phase='live', data_status='ready')
    evidence['sha256'] = core.digest(evidence['body']); evidence['bytes'] = len(core.dumps(evidence['body']).encode())
    source = next(e for e in payload['sources'] if e['name'] == 'auction')
    source.update(sha256=evidence['sha256'], bytes=evidence['bytes'])
    row.update(payload_json=core.dumps(payload), content_sha256=core.digest(payload))
    with pytest.raises(ValueError, match='原终态来源不一致'): auction._validated_auction(row)


def test_historical_reference_index_uses_real_terminal_originals_and_same_prior_event(core_auction):
    from app.services.auction_analysis import normalize_snapshot
    from types import SimpleNamespace
    env = core_auction; enable(env); auction.tick_automatic()
    worker.dispatch(tasks.claim_next('synthetic-core-auction-worker'))
    with core.connect() as c:
        original = dict(c.execute('SELECT * FROM market_auction_snapshot').fetchone())
    rows = []
    pairs = [('2026-10-20', '2026-10-21'), ('2026-10-21', '2026-10-22'),
             ('2026-10-22', '2026-10-23'), ('2026-10-23', '2026-10-26'), ('2026-10-26', '2026-10-27')]
    for i, ((previous, day), change) in enumerate(zip(pairs, [-2, 0, 2, 4, 8])):
        row = deepcopy(original); payload = json.loads(row['payload_json']); stamp = day+'T09:26:00+08:00'
        ms = int(datetime.fromisoformat(stamp).timestamp()*1000)
        payload.update(date=day, previous_date=previous, collected_start_at=stamp, collected_end_at=stamp)
        for evidence in payload['evidence']:
            evidence.update(requested_at=stamp, received_at=stamp)
            data = evidence['body']['data']; data['timestamp'] = ms
            if evidence['name'] == 'calendar': data['item'] = [{'date': d.replace('-', '')} for d in (previous, day)]
            else:
                price = 10*(1+change/100)
                data['item'] = [quote(auction_price=price, auction_pct=change, auction_amount=price*100*100)]
            evidence.update(sha256=core.digest(evidence['body']), bytes=len(core.dumps(evidence['body']).encode()))
        payload['sources'] = [{k: deepcopy(v) for k, v in e.items() if k != 'body'} for e in payload['evidence']]
        raw = next(e for e in payload['evidence'] if e['name'] == 'auction')
        payload['quotes'] = normalize_snapshot(raw['body'], ['600001.SH'], day, stamp)
        payload['previous_review'] = {'date': previous, 'event_cohorts': {'limit_up': {
            'date': previous, 'state': 'observed', 'items': [{'instrument_id': '600001.SH', 'date': previous, 'previous_board_count': 1}]}}}
        row.update(snapshot_id=f'synthetic-history-{i}', trade_date=day, collected_start_at=stamp,
                   collected_end_at=stamp, recorded_at_ms=ms, payload_json=core.dumps(payload), content_sha256=core.digest(payload))
        rows.append(row)
    fake = SimpleNamespace(execute=lambda *_: iter(rows))
    index = auction._history_index(fake, PREVIOUS, int(NOW.timestamp()*1000))
    samples = auction.history_samples(fake, '600001.SH', PREVIOUS, 'sealed', 1, int(NOW.timestamp()*1000), _index=index)
    assert [s['auction_pct'] for s in samples] == [-2, 0, 2, 4, 8]
    assert auction.history_samples(fake, '600001.SH', PREVIOUS, 'sealed', 2, int(NOW.timestamp()*1000), _index=index) == []
