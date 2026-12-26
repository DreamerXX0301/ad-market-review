"""Only verified, complete historical input prefixes can avoid a repeated computation."""
from datetime import datetime
import json
from unittest.mock import patch

from fastapi import HTTPException
import pytest

from app import core
from app.services import strategies, sync_service as sync, task_service, tracking, tracking_replay_cache as replay
from test_forward_tracking_backtest import enable_forward_fixture
from test_sync import start_job, transport
from test_workspace import ws, add_one, advance


def _track(basis='forward'):
    strategy = strategies.create_strategy({'name': '合成前复权跟踪', 'price_basis': basis,
        'definition': {'field': 'close', 'op': '>', 'value': 0},
        'policy': {'duration_sessions': 30, 'alerts': [{'field': 'close', 'op': '>', 'value': 0}]}})
    result = strategies.run_strategy(strategy['strategy_id'])
    return tracking.add_tracking({'run_id': result['run_id'], 'instrument_ids': ['600000.SH']})


@pytest.mark.parametrize('basis', ['none', 'forward'])
def test_published_daily_prefix_on_actual_parquet_and_a_new_generation(transport, monkeypatch, basis):
    sync.execute_sync(start_job())
    _track(basis)
    assert tracking.review_tracking_after_sync('initial')['reviewed'] == 1
    path = replay._path(False)
    assert path and len(json.loads(path.read_bytes())[0]['rounds']) == 1
    assert '600000' not in path.read_text() and 'forward' not in path.read_text()
    monkeypatch.setattr(sync, 'now_china', lambda: datetime(2026,10,20,18,tzinfo=sync.CHINA))
    sync.execute_sync(start_job('increment'))
    calls = len(transport.calls)
    with patch.object(tracking, '_level_replay', wraps=tracking._level_replay) as compute:
        result = tracking.review_tracking_after_sync('next')
        assert (result['reviewed'], result['skipped']) == (1, 1)
        assert [c.args[2] for c in compute.call_args_list] == ['2026-10-20']
        assert len(transport.calls) == calls
        compute.reset_mock()
        assert tracking.review_tracking({'request_key': 'fake:tracking-review',
                                         'reuse_round_connection': True})['skipped'] == 2
        assert [c.args[2] for c in compute.call_args_list] == ['2026-10-19', '2026-10-20']


def publish(market, index):
    from app.infrastructure.publication import publish_snapshot
    advance(market, index)
    sample = core.published_dir() / ('sample-' + str(index))
    sample.parent.mkdir(parents=True, exist_ok=True)
    sample.write_bytes(b'synthetic-quotations')
    publish_snapshot(module='analysis_bars', job_id='fixture-job', scope='all', quality='ready',
        start=market.days[0], end=market.days[index], price_basis='none',
        lineage={'market_snapshot_id': market.status()['snapshot_id']},
        artifacts=[dict(object_key=sample.name, byte_count=sample.stat().st_size,
                        row_count=index+1, sha256=core.hash_file(sample))])


@pytest.fixture
def prior(ws, monkeypatch):
    market, client = ws
    enable_forward_fixture(market, monkeypatch)
    for symbol, bars in market.data.items():
        for bar in bars:
            bar.update(instrument_id=symbol)
    strategy = strategies.create_strategy({'name': '合成跟踪', 'price_basis': 'forward',
        'definition': {'field': 'volume_ratio', 'op': '>=', 'value': 3},
        'policy': {'alerts': [{'field': 'close', 'op': '>', 'value': 0}]}})
    _, row = add_one(client, strategy)
    publish(market, 72)
    assert tracking.review_tracking_after_sync('old')['reviewed'] == 3
    assert replay._path(False).is_file()
    return market, row


@pytest.fixture
def ready(prior):
    market, row = prior
    publish(market, 73)
    return market, row


def run_again():
    with patch.object(tracking, '_level_replay', wraps=tracking._level_replay) as compute:
        result = tracking.review_tracking_after_sync('latest')
    return result, [c.args[2] for c in compute.call_args_list]


def test_only_prior_confirmed_sessions_avoid_expensive_work(ready):
    market, _ = ready
    result, dates = run_again()
    assert result['reviewed'] == 1 and result['skipped'] == 3
    assert dates == [market.days[73]]
    with patch.object(tracking, '_level_replay', wraps=tracking._level_replay) as compute:
        assert tracking.review_tracking_after_sync('same-day')['skipped'] == 4
        assert [c.args[2] for c in compute.call_args_list] == [market.days[73]]


@pytest.mark.parametrize('change', [
    'warmup', 'coverage', 'missing', 'action', 'duplicate-action', 'calendar', 'signal-source',
    'no-closure', 'bad-closure', 'damaged', 'bad-digest', 'newer', 'missing-file', 'too-big',
    'link', 'malformed-quote', 'unavailable', 'identity', 'missing-actions',
])
def test_unverifiable_prefix_reverts_to_original_duplicate_path(ready, monkeypatch, tmp_path, change):
    market, row = ready
    symbol = row['instrument_id']
    bars = market.data[symbol]
    path = replay._path(False)
    if change == 'warmup':
        bars[10]['high'] += 1
    elif change == 'coverage':
        bars[10]['corporate_action_coverage_known'] = False
    elif change == 'missing':
        bars.pop(71)
    elif change in ('action','duplicate-action'):
        market.action_dates[symbol] = [market.days[45]] * (2 if change == 'duplicate-action' else 1)
        bars[45]['corporate_action'] = True
    elif change == 'calendar':
        market.days = ['2026-01-02', *market.days]
    elif change == 'signal-source':
        monkeypatch.setattr(market, 'status', lambda: {'snapshot_id':'different'})
    elif change == 'no-closure':
        monkeypatch.setattr(market, 'verify_condition_sources', lambda: None)
    elif change == 'bad-closure':
        monkeypatch.setattr(market, 'verify_condition_sources',
                            lambda: ('verified-condition-sources-v1','isolated','wrong',1,()))
    elif change == 'damaged':
        path.write_bytes(b'[]')
    elif change in ('bad-digest','newer'):
        data, checksum = json.loads(path.read_bytes())
        if change == 'bad-digest':
            checksum = 'b' * 64
        else:
            data['day'] = market.days[74]
            checksum = replay._signature(data)
        path.write_bytes(replay._encode([data, checksum]))
    elif change == 'missing-file':
        path.unlink()
    elif change == 'too-big':
        monkeypatch.setattr(replay, 'MAX_BYTES', 16)
    elif change == 'link':
        protected = tmp_path / 'outside'
        path.rename(protected)
        before = protected.read_bytes()
        path.symlink_to(protected)
    elif change == 'malformed-quote':
        bars[4]['high'] = bars[4]['low']
    elif change == 'unavailable':
        monkeypatch.setattr(replay,'private_directory',lambda *a,**kw: (_ for _ in ()).throw(PermissionError()))
    elif change == 'identity':
        bars[6]['instrument_id'] = '000001.SZ'
    elif change == 'missing-actions':
        monkeypatch.setattr(market, 'actions_for_instruments', lambda symbols: {})
    result, dates = run_again()
    assert (result['skipped'], result['reviewed']) == (3, 1)
    assert dates == market.days[market.days.index(market.entry):market.days.index(market.entry)+4]
    if change == 'link':
        assert path.is_symlink() and protected.read_bytes() == before


def test_source_failure_precedes_any_hit_and_cache_io_failure_is_disposable(ready, monkeypatch):
    market, _ = ready
    path = replay._path(False)
    before = path.read_bytes()
    with patch.object(market, 'verify_condition_sources', side_effect=ValueError('synthetic-invalid-sha')):
        with pytest.raises(ValueError, match='synthetic-invalid-sha'):
            tracking.review_tracking_after_sync('bad')
    assert path.read_bytes() == before
    with patch.object(replay.os, 'replace', side_effect=OSError('no disk')):
        result, dates = run_again()
    assert result['reviewed'] == 1 and dates == [market.days[73]]
    assert path.read_bytes() == before and list(path.parent.iterdir()) == [path]


@pytest.mark.parametrize('interruption', ['cancel', 'generation', 'silent'])
def test_change_between_read_and_confirm_is_detected_inside_guard(ready, monkeypatch, interruption):
    market, _ = ready
    path = replay._path(False)
    before = path.read_bytes()
    original = replay.inert
    def interrupt(row, day, sessions):
        assert original(row, day, sessions)
        with core.connect() as c:
            c.execute('PRAGMA busy_timeout=0')
            c.execute('BEGIN IMMEDIATE')
            if interruption == 'silent':
                c.execute("UPDATE tracking_round SET level_prune_state_json='{}'")
            elif interruption == 'generation':
                c.execute("UPDATE published_head SET snapshot_id='bars' WHERE module='analysis_bars'")
            else:
                job = c.execute("SELECT job_id FROM job WHERE kind='tracking_review' AND status='running'").fetchone()[0]
        if interruption == 'cancel':
            task_service.change_task(job, 'cancel')
        return True
    monkeypatch.setattr(replay, 'inert', interrupt)
    with pytest.raises(HTTPException) as error:
        tracking.review_tracking_after_sync('interrupted')
    assert error.value.status_code == 409
    assert {'cancel':'取消','generation':'代际','silent':'静默'}[interruption] in error.value.detail
    assert path.read_bytes() == before
    with core.connect() as c:
        assert c.execute("SELECT count(*) FROM tracking_event WHERE event_type='review'").fetchone()[0] == 3
        assert not c.execute("SELECT 1 FROM retention_pin WHERE owner_kind='request'").fetchone()


def test_a_policy_applied_after_yesterdays_review_requires_the_missing_event(prior):
    market, row = prior
    tracking.change_tracking_policy(row['round_id'], {'policy': {'duration_sessions': 28}})
    publish(market, 73)
    result, dates = run_again()
    assert dates == market.days[72:74]
    assert (result['reviewed'], result['skipped']) == (2, 2)
    with core.connect() as c:
        versions = [r[0] for r in c.execute("""SELECT json_extract(evidence_json,'$.policy_version')
            FROM tracking_event WHERE event_type='review' ORDER BY business_date,rowid""")]
        assert versions == [1, 1, 1, 2, 2]


def test_unknown_results_stay_unknown_even_on_another_review(ws, monkeypatch):
    market, client = ws
    enable_forward_fixture(market, monkeypatch)
    for symbol, bars in market.data.items():
        for bar in bars:
            bar.update(instrument_id=symbol)
    strategy = strategies.create_strategy({'name': '核验未知', 'price_basis': 'forward',
        'definition': {'field': 'volume_ratio','op': '>=', 'value': 3},
        'policy': {'alerts': [{'field': 'close', 'op': '>', 'right_field': 'ma250'}]}})
    add_one(client, strategy)
    publish(market, 72)
    first = tracking.review_tracking_after_sync('prior')
    assert first['unknown'] == 2
    publish(market, 73)
    result, dates = run_again()
    assert dates == market.days[71:74]
    assert (result['reviewed'], result['skipped'], result['unknown']) == (1, 3, 1)
    with core.connect() as c:
        assert c.execute("SELECT count(*) FROM tracking_event WHERE outcome='unknown'").fetchone()[0] == 3


def test_old_pending_silent_state_does_not_enable_shortcut(ready):
    market, _ = ready
    with core.connect() as c:
        c.execute("UPDATE tracking_round SET level_prune_state_json=?",
                  (json.dumps({'last_evaluated_date': market.days[71]}),))
    _, dates = run_again()
    assert dates == market.days[72:74]


def test_no_historical_result_adopted_on_legacy_round_today(ready):
    market, _ = ready
    with core.connect() as c:
        c.execute("UPDATE tracking_round SET level_prune_state_json=NULL")
    _, dates = run_again()
    assert dates == market.days[73:74]
    with core.connect() as c:
        state = c.execute("SELECT level_prune_state_json FROM tracking_round").fetchone()[0]
    assert json.loads(state)['last_evaluated_date'] == market.days[73]


def test_remove_between_phases_wins_over_confirm(ready, monkeypatch):
    market, row = ready
    def remove(*_):
        tracking.remove_tracking(row['round_id'])
        return True
    monkeypatch.setattr(replay, 'inert', remove)
    result, dates = run_again()
    assert not dates and result['reviewed'] == result['skipped'] == 0
    with core.connect() as c:
        assert c.execute("SELECT status FROM tracking_round").fetchone()[0] == 'manual_removed'


def test_parent_event_measures_only_actual_work_excludes_task_keys(ready):
    from app.services import workspace_automation
    market, row = ready
    result = workspace_automation.run_after_sync('fixture-job')
    with core.connect() as c:
        saved = c.execute("""SELECT details_json FROM job_event WHERE job_id='fixture-job'
                             AND stage='workspace_followup' ORDER BY seq DESC LIMIT 1""").fetchone()
    payload = json.loads(saved[0])
    assert payload['results'] == result
    counters = payload['performance']['tracking']
    assert counters.pop('elapsed_ms') >= 0
    assert counters == {'active_rounds': 1, 'verified_prefixes': 1,
                        'avoided_review_days': 3, 'input_summary_saved': True}
    assert replay._measurement.get() is None
    with replay.measure() as second:
        assert tracking.review_tracking_after_sync('fixture-job') == result[-1]['tracking_review']
    assert second == {}


@pytest.mark.parametrize(('budget', 'sizes'), [('free', [3]), ('two', [2,1]), ('slow', [1,1,1])])
def test_bounded_groups_keep_one_review_per_eligible_day_and_never_cover_today(ready, monkeypatch, budget, sizes):
    market, row = ready
    clock = [0]
    monkeypatch.setattr(replay, 'monotonic_ns', lambda: clock[0])
    if budget == 'two':
        monkeypatch.setattr(replay, 'MAX_GROUP_DAYS', 2)
    from app.infrastructure import database
    check = replay.confirmed
    groups, verified = {}, []
    guard, policy = tracking.check_api_task, tracking._policy_at
    policy_calls, guards = [], []
    def observe_policy(connection, row, date):
        policy_calls.append((date, connection.in_transaction))
        return policy(connection, row, date)
    def observe_task(job_id, connection):
        assert connection.in_transaction
        guards.append(policy_calls[-1])
        return guard(job_id, connection)
    def counted(connection, row, day, version, age):
        assert connection.in_transaction
        groups[ready_guard.call_count] = groups.get(ready_guard.call_count, 0) + 1
        before = connection.total_changes
        verified.append((day, version, age))
        if budget == 'slow':
            clock[0] += replay.GROUP_BUDGET_NS
        value = check(connection, row, day, version, age)
        assert connection.total_changes == before
        return value
    monkeypatch.setattr(replay,'confirmed',counted)
    monkeypatch.setattr(tracking,'_policy_at',observe_policy)
    monkeypatch.setattr(tracking,'check_api_task',observe_task)
    with patch.object(database, 'ensure_ready', wraps=database.ensure_ready) as ready_guard:
        result, dates = run_again()
    assert list(groups.values()) == sizes
    # One guard before each in-transaction policy read and a final guard before task completion.
    assert guards == [(d, False) for d in market.days[70:74]] + [(market.days[73], True)]
    assert policy_calls == [(d, locked) for d in market.days[70:74] for locked in (False, True)]
    assert verified == [(market.days[70+i],1,i) for i in range(3)]
    assert dates == market.days[73:74]
    assert (result['skipped'], result['reviewed']) == (3, 1)


def test_group_stops_at_first_unconfirmed_day_and_rechecks_after_it(ready, monkeypatch):
    market, row = ready
    clock = [0]
    monkeypatch.setattr(replay,'monotonic_ns',lambda: clock[0])
    original = replay.confirmed
    seen = []
    def miss(connection, row, day, version, age):
        seen.append(day)
        if day == market.days[71]:
            return False
        return original(connection, row, day, version, age)
    monkeypatch.setattr(replay, 'confirmed', miss)
    result, dates = run_again()
    assert seen == market.days[70:73]
    assert dates == [market.days[71],market.days[73]]
    assert (result['skipped'], result['reviewed']) == (3,1)


def test_batch_limit_handles_a_long_confirmed_history_without_skipping_policy_changes(prior, monkeypatch):
    market, row = prior
    tracking.change_tracking_policy(row['round_id'], {'policy': {'duration_sessions': 30}})
    publish(market, 86)
    tracking.review_tracking_after_sync('more')
    publish(market, 87)
    monkeypatch.setattr(replay, 'monotonic_ns', lambda: 0)
    confirmed = replay.confirmed
    from app.infrastructure import database
    checks, sizes = [], {}
    def log(connection, current, day, policy, age):
        sizes[ready_guard.call_count] = sizes.get(ready_guard.call_count, 0) + 1
        checks.append((age,policy))
        return confirmed(connection, current, day, policy, age)
    monkeypatch.setattr(replay,'confirmed',log)
    with patch.object(database, 'ensure_ready', wraps=database.ensure_ready) as ready_guard:
        result, dates = run_again()
    assert checks == [(i,1 if i<2 else 2) for i in range(17)]
    assert list(sizes.values()) == [8,8,1]
    assert dates == [market.days[87]] and (result['skipped'],result['reviewed']) == (17,1)
