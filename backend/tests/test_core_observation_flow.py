"""Cross-phase integration uses isolated synthetic sources, never live data."""
from copy import deepcopy

from app import core
from app.services import core_observation as domain
from app.services import core_observation_worker as preparation
from app.services import core_observation_sampling as sampling
from app.services import intraday_monitor as monitor
from test_core_observation import env, research, _local_sources
from test_workspace import ws


def plan_calendar(env, day, days, sha='e' * 64):
    with core.connect() as c:
        monitor._save(c, sampling.CALENDAR_KEY, {'date': day, 'state': 'ready',
            'source_id': 'fuyao', 'source_sha256': sha, 'days': list(days)})


def test_close_uses_same_day_calendar_for_next_plan_without_extending_price_history(env, monkeypatch):
    market, client, day, head = env
    all_days = list(market.days)
    next_day = all_days[all_days.index(day) + 1]
    monkeypatch.setattr(market, 'calendar', lambda: [d for d in all_days if d <= day])
    _local_sources(env, monkeypatch, with_actions=True)
    domain.create_candidate(research(day))
    before = preparation.prepare_core_observation(market, head, guard=lambda: None)
    assert client.get('/api/v1/core-observation').json()['next_session_plan']['next_trade_date'] is None
    plan_calendar(env, day, all_days)
    after = preparation.prepare_core_observation(market, head, guard=lambda: None)
    view = client.get('/api/v1/core-observation').json()
    assert after['snapshot_id'] != before['snapshot_id']
    assert view['next_session_plan']['next_trade_date'] == next_day
    assert view['briefing']['sections']['next_session']['target_date'] == next_day
    assert all(r['date'] <= day for item in view['candidates'] for r in item['history'])
    assert preparation.prepare_core_observation(market, head, guard=lambda: None)['snapshot_id'] == after['snapshot_id']


def test_historical_rebuild_preserves_only_its_own_frozen_calendar(env, monkeypatch):
    market, client, day, head = env
    all_days = list(market.days)
    next_day = all_days[all_days.index(day) + 1]
    monkeypatch.setattr(market, 'calendar', lambda: [d for d in all_days if d <= day])
    _local_sources(env, monkeypatch, with_actions=True)
    domain.create_candidate(research(day))
    plan_calendar(env, day, all_days)
    original = preparation.prepare_core_observation(market, head, guard=lambda: None)
    assert client.get('/api/v1/core-observation').json()['next_session_plan']['next_trade_date'] == next_day
    monkeypatch.setattr(domain, 'today', lambda: next_day)
    # A later receipt has a different source and must not reinterpret yesterday.
    plan_calendar(env, next_day, [d for d in all_days if d != next_day], 'f' * 64)
    rebuilt = preparation.prepare_core_observation(market, head, guard=lambda: None)
    assert rebuilt['snapshot_id'] == original['snapshot_id']
    historical = client.get('/api/v1/core-observation', params={'date': day}).json()
    assert historical['next_session_plan']['next_trade_date'] == next_day


def test_newer_live_calendar_cannot_fill_a_historical_unknown(env, monkeypatch):
    market, client, day, head = env
    all_days = list(market.days)
    next_day = all_days[all_days.index(day) + 1]
    monkeypatch.setattr(market, 'calendar', lambda: [d for d in all_days if d <= day])
    _local_sources(env, monkeypatch, with_actions=True)
    domain.create_candidate(research(day))
    original = preparation.prepare_core_observation(market, head, guard=lambda: None)
    monkeypatch.setattr(domain, 'today', lambda: next_day)
    plan_calendar(env, next_day, all_days)
    assert preparation.prepare_core_observation(market, head, guard=lambda: None)['snapshot_id'] == original['snapshot_id']
    assert client.get('/api/v1/core-observation', params={'date': day}).json()['next_session_plan']['next_trade_date'] is None


def test_calendar_change_after_freeze_is_rejected_before_publication(env, monkeypatch):
    import pytest
    market, _, day, head = env
    all_days = list(market.days)
    monkeypatch.setattr(market, 'calendar', lambda: [d for d in all_days if d <= day])
    _local_sources(env, monkeypatch, with_actions=True)
    domain.create_candidate(research(day))
    plan_calendar(env, day, all_days)
    frozen = preparation._freeze(head)
    plan_calendar(env, day, all_days, 'd' * 64)
    with pytest.raises(ValueError, match='日历依据已变化'):
        preparation.prepare_core_observation(market, head, guard=lambda: None, _frozen=frozen)
    with core.connect() as c:
        assert c.execute('SELECT count(*) FROM core_observation_snapshot').fetchone()[0] == 0


def test_closed_receipt_does_not_supply_a_close_plan_target(env, monkeypatch):
    market, client, day, head = env
    all_days = list(market.days)
    monkeypatch.setattr(market, 'calendar', lambda: [d for d in all_days if d <= day])
    _local_sources(env, monkeypatch, with_actions=True)
    plan_calendar(env, day, [d for d in all_days if d != day])
    preparation.prepare_core_observation(market, head, guard=lambda: None)
    view = client.get('/api/v1/core-observation').json()
    assert view['source']['next_session_calendar_receipt'] is None
    assert view['next_session_plan']['next_trade_date'] is None


def test_historical_calendar_reuse_requires_the_original_cas_file(env, monkeypatch):
    import pytest
    market, _, day, head = env
    all_days = list(market.days)
    monkeypatch.setattr(market, 'calendar', lambda: [d for d in all_days if d <= day])
    _local_sources(env, monkeypatch, with_actions=True)
    plan_calendar(env, day, all_days)
    original = preparation.prepare_core_observation(market, head, guard=lambda: None)
    monkeypatch.setattr(domain, 'today', lambda: all_days[all_days.index(day) + 1])
    (core.published_dir() / original['file']['path']).write_text('{}')
    with pytest.raises(ValueError, match='冻结日历来源未通过不可变文件核验'):
        preparation.prepare_core_observation(market, head, guard=lambda: None)


from test_core_observation_sampling import pilot, enqueue
from test_intraday_monitor import monitored, set_clock


def test_calendar_worker_session_minutes_close_and_next_day_are_connected(pilot, monkeypatch):
    """Exercise actual reducers/CAS/SQL/dispatch; only source I/O is synthetic."""
    from app import worker
    from app.routers.core_observation import router
    from app.services import core_observation_runtime as runtime
    from app.services import intraday_monitor_metadata as metadata, intraday_monitor_close
    from app.services import market_service, market_rank_cache, task_service as tasks
    from app.services.market_suspensions import suspension_revision
    from test_core_observation_discovery import inputs
    from test_core_observation_automatic_sampling import auto_settings

    env = pilot
    env.client.app.include_router(router)
    monkeypatch.setattr(preparation, '_head', lambda _c: dict(env.head))
    monkeypatch.setattr(market_service, 'get_market', lambda: env.market)
    all_days = list(env.market.days)
    monkeypatch.setattr(env.market, 'calendar', lambda: [d for d in all_days if d <= env.head['business_date']])
    # The pilot's pre-existing manual fixture is retained as an archive. Actual
    # automatic identities must come from the discovery/ledger path below.
    archived = research(env.day, '600001.SH', lifecycle='archived')
    archived.pop('instrument_id')
    domain.revise_candidate(env.candidate['candidate_id'], {**archived, 'expected_revision': 1})
    values = inputs(n=1, day=env.head['business_date'])
    master = values[2]
    template = deepcopy(env.market.data['600001.SH'])
    # Admission is no longer a focus grant. Give these source fixtures an
    # independently verifiable close above the strict prior-20-day highs.
    # The source's frozen previous close uses the same actual fixture price.
    basis_index = all_days.index(env.head['business_date'])
    template[basis_index].update(open=25,high=26.2,low=24.8,close=26)
    env.market.data['600001.SH'][basis_index].update(open=25,high=26.2,low=24.8,close=26)
    for symbol in master:
        env.market.data[symbol] = deepcopy(template)
    monkeypatch.setattr(env.market,'status',lambda:{'ready':True,'snapshot_id':'raw',
        'data_end':env.head['business_date']})
    monkeypatch.setattr(env.market, 'action_data', {s: [] for s in env.market.data}, raising=False)
    monkeypatch.setattr(metadata, '_master', lambda *_: deepcopy(master))

    def context(_market, head, guard, **_options):
        guard()
        with core.connect() as c:
            sql = metadata._sql_inputs(c, head)
        return (dict(head), [d for d in all_days if d <= head['business_date']],
            {'price_sources_sha256': core.digest(head), 'suspensions_sha256': core.digest(suspension_revision())}, sql, {}, None)
    monkeypatch.setattr(metadata, '_context', context)
    monkeypatch.setattr(metadata, '_member_statistics', lambda _m, _d, ids, *_a:
        ({s: {'change_30d_pct': None, 'return_ytd_pct': None} for s in ids}, deepcopy(master), env.market, {}))
    monkeypatch.setattr(metadata, '_thirty_limits', lambda *_a, **_k: {})
    monkeypatch.setattr(intraday_monitor_close, 'read_monitor_close', lambda *_: None)
    # This view is the source fixture, not an injected discovery/engine result.
    def market_page(kind, day, **_options):
        ladder, _, _, _ = inputs(n=1, day=day)
        for item in ladder['items']:
            close = env.market.bars(item['instrument_id'], day)[-1]['close']
            item['close'] = close
            item['limit_up_evidence']['evidence'][0]['observed_prices'] = [close]
        return ({'market_outlook': {'date': day, 'snapshot_id': 'raw',
            'stage': {'code': 'repair', 'status': 'observation'},
            'provenance': {'input_fingerprint': 'c' * 64}}} if kind == 'emotion' else ladder)
    monkeypatch.setattr(market_service, 'market_page', market_page)
    def ranked(_kind, day, *_a, **_k):
        rank = inputs(n=1, day=day)[1]
        for item in rank:
            item['return_30d_start'] = all_days[all_days.index(day) - 30]
        return rank, len(rank)
    monkeypatch.setattr(market_rank_cache, 'read_rank_block', ranked)
    runtime._next_checks.clear(); runtime._completed.clear()

    def maintain(clock, monotonic):
        set_clock(env, clock)
        return runtime.idle_maintenance(at=env.clock[0], monotonic=monotonic)
    set_clock(env, '08:30:05')
    sampling.save_settings(auto_settings())
    calendar_id = enqueue(env, '08:30:05')
    assert calendar_id
    worker.dispatch(tasks.claim_next('fixture-flow-worker'))
    assert sampling.read_status(env.day)['calendar_ready']
    assert maintain('08:31:20', 0)['state'] == 'ready'
    before = env.client.get('/api/v1/core-observation').json()
    assert before['kind'] == 'session_plan' and before['close_result'] is None
    assert before['basis_date'] == env.head['business_date'] < env.day
    first_members = sampling.read_settings()['effective_instrument_ids']
    assert first_members and all(s != '600001.SH' for s in first_members)
    session_id = before['session_plan']['snapshot_id']
    with core.connect() as c:
        original_session = c.execute('SELECT projection_json FROM core_observation_session_plan WHERE snapshot_id=?', (session_id,)).fetchone()[0]

    sample_id = enqueue(env)
    assert sample_id
    worker.dispatch(tasks.claim_next('fixture-flow-worker'))
    intraday = env.client.get('/api/v1/core-observation').json()
    sampled = [item for item in intraday['briefing']['sections']['intraday']['items'] if item.get('sample')]
    assert len(sampled) == len(first_members)
    assert all('当期有效采样报价' in item['assessment'] for item in sampled)
    assert all(item['minute_signals_verified'] is False for item in sampled)
    with core.connect() as c:
        original_sample = c.execute('SELECT quote_json FROM core_observation_sample WHERE batch_id=(SELECT batch_id FROM core_observation_sample_batch WHERE job_id=?) ORDER BY instrument_id', (sample_id,)).fetchall()
        original_sample = [r[0] for r in original_sample]

    # A same-day close is now published by the synthetic source. The engine
    # must replace the session view and demote the broken structure itself.
    broken = '003000.SZ'
    env.market.data[broken][all_days.index(env.day)].update(open=14, high=15, low=3, close=4)
    close_day = env.day
    env.head['business_date'] = close_day
    with core.connect() as c:
        c.execute('UPDATE business_clock SET business_date=?', (close_day,))
    closed = maintain('17:10:20', 61)
    assert closed['state'] == 'ready'
    after = env.client.get('/api/v1/core-observation').json()
    assert after['kind'] == 'daily_close' and after['close_result']['date'] == close_day
    assert after['briefing']['sections']['after_close']['status'] == 'observed'
    assert after['next_session_plan']['next_trade_date'] == all_days[all_days.index(close_day) + 1]
    assert broken not in sampling.read_settings()['effective_instrument_ids']
    assert broken in {item['instrument_id'] for item in after['briefing']['retained_risks']}
    with core.connect() as c:
        assert c.execute('SELECT projection_json FROM core_observation_session_plan WHERE snapshot_id=?', (session_id,)).fetchone()[0] == original_session
        assert [r[0] for r in c.execute('SELECT quote_json FROM core_observation_sample WHERE batch_id=(SELECT batch_id FROM core_observation_sample_batch WHERE job_id=?) ORDER BY instrument_id', (sample_id,))] == original_sample

    close_id = after['snapshot']['snapshot_id']
    env.day = all_days[all_days.index(close_day) + 1]
    set_clock(env, '08:30:05')
    assert enqueue(env, '08:30:05')
    worker.dispatch(tasks.claim_next('fixture-flow-worker'))
    assert maintain('08:31:20', 122)['state'] == 'ready'
    tomorrow = env.client.get('/api/v1/core-observation').json()
    assert tomorrow['kind'] == 'session_plan' and tomorrow['basis_date'] == close_day
    assert tomorrow['close_result'] is None
    historical = env.client.get('/api/v1/core-observation', params={'date': close_day}).json()
    assert historical['snapshot']['snapshot_id'] == close_id
    assert historical['next_session_plan']['next_trade_date'] == env.day
    assert sampling.read_settings()['enabled']
    assert broken not in sampling.read_settings()['effective_instrument_ids']
    assert len([call for call in env.source.calls if call['endpoint'].endswith('/calendar/trading-days')]) == 2
    assert len([call for call in env.source.calls if call['endpoint'].endswith('/prices/snapshot')]) == 1
