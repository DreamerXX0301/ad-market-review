"""Run the production closing scheduler, queue and worker against isolated fixtures."""
from datetime import date, timedelta
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app import core, worker
from app.adapters import abnormal_public as public
from app.adapters.providers import ProviderError
from app.services import automatic_tasks as auto, close_plan, close_sources, task_service as tasks
from app.services.abnormal_review import after_close, collect, jobs, read, rolling, store
from test_automatic_tasks import DAY, enable, scheduled as scheduled
from test_close_plan import configure, publish, run, tick


def _calendar():
    end = date.fromisoformat(DAY)
    return [d.isoformat() for i in range(65, -1, -1) if (d := end - timedelta(days=i)).weekday() < 5]


@pytest.fixture
def review(scheduled, monkeypatch):
    provider, clock = scheduled
    days = _calendar()
    provider.days = [*days, '2026-10-30', '2026-11-02']
    calls, gaps = [], set()
    market = SimpleNamespace(status=lambda: {'snapshot_id': 'fixture-market', 'data_end': DAY},
                             calendar=lambda: days, verify_condition_sources=lambda: True)
    monkeypatch.setattr(core, 'get_market', lambda: market)
    monkeypatch.setattr(close_sources, '_monitor', lambda *_: 7)
    monkeypatch.setattr(close_plan, '_symbols', lambda *_: [])

    def probe(source, dates, guard):
        guard()
        # Never hold a business write transaction across a public request.
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
        assert not set(dates) - set(days[-31:])
        calls.append((source, dates))
        if source in gaps:
            raise ProviderError('fixture response details must not leak')

    def disclosures(source, dates, *, guard):
        probe(source, dates, guard)
        if source == 'sse_main':
            return [{'tradeDate': d.replace('-', ''), 'refType': 'Z1'} for d in dates], ['a' * 64]
        return [{'TRADE_DATE': d.replace('-', ''), 'TYPE': '9' if d == DAY else '1',
                 'SEC_CODE': '688001', 'SEC_ABBR': '合成'} for d in dates], ['b' * 64]

    def seat_data(dates, *, guard):
        probe('eastmoney_lhb', dates, guard)
        return [{'TRADE_DATE': d, 'SECUCODE': '000001.SZ', 'SECURITY_NAME_ABBR': '合成乙',
                 'EXPLANATION': '严重异常期间日收盘价格涨幅偏离值累计达到200%的证券'
                 if d == DAY else '其他原因'} for d in dates], ['c' * 64]

    def benchmark(_, symbol, dates, guard):
        probe(symbol, dates, guard)
        return {'levels': [100] * len(dates)}

    def measure(_, dates, benchmarks):
        calls.append(('measure', dates))
        return {'date': dates[-1], 'coverage': {}, 'benchmarks': benchmarks, 'items': []}

    monkeypatch.setattr(public, 'disclosures', disclosures)
    monkeypatch.setattr(public, 'leaderboard', seat_data)
    monkeypatch.setattr(collect, '_benchmark', benchmark)
    monkeypatch.setattr(rolling, 'calculate', measure)
    return SimpleNamespace(clock=clock, provider=provider, market=market, calls=calls, gaps=gaps, days=days)


def reviews():
    with core.connect() as db:
        return [dict(row) for row in db.execute("""SELECT * FROM job WHERE kind='source_check'
            AND json_extract(parameters_json,'$.operation')=? ORDER BY rowid""", (store.OPERATION,))]


def evening(state, slot='20:00'):
    (parent,) = tick(state.clock, slot)
    assert tasks.task_view(parent)['parameters'][after_close.MARKER] == after_close.VERSION
    assert run(parent)['status'] in ('succeeded', 'partial')
    assert not tick(state.clock, slot)
    return parent


def start(state):
    publish()
    configure()
    return evening(state)


def test_split_approved_once_reuses_complete_same_day_and_notifies_reads(review):
    parent = start(review)
    (child,) = reviews()
    frozen = json.loads(child['parameters_json'])
    assert child['target_date'] == DAY and child['request_key'] == after_close.key(DAY, '20:00')
    assert frozen['days'] == review.days[-31:] and frozen[after_close.GRANT]['parent_id'] == parent
    assert not review.calls
    current = tasks.task_activity(DAY)
    check = current['post_close']['checks']['abnormal']
    assert check['status'] == 'queued' and check['id'] == child['job_id']
    assert current['post_close']['current'] == '异动提醒与收盘测算'
    # An overlapping manual click refers to the very same worker request.
    assert jobs.create(jobs.Request(date=DAY, request_key='foreground'))['task_id'] == child['job_id']
    done = run(child['job_id'])
    assert done['status'] == 'succeeded', done.get('error_summary')
    after = tasks.task_activity(DAY)
    assert after['post_close']['checks']['abnormal']['status'] == 'succeeded'
    assert not after['post_close']['running']
    assert current['read_revisions']['domains']['abnormal_review'] != after['read_revisions']['domains']['abnormal_review']
    assert [key for key, _ in review.calls] == [*store.SOURCES, *public.BENCHMARKS, 'measure']
    assert all(ds == review.days[-30:] for _, ds in review.calls[:3])
    assert all(ds == review.days[-31:] for _, ds in review.calls[3:])
    review.calls.clear()
    for slot in ('20:30', '21:00'):
        evening(review, slot)
    assert len(reviews()) == 1 and not review.calls and len(review.provider.calls) == 1
    result = {'items': [], 'monitor_observed_date': DAY}
    read.enrich(result, review.market, review.market.status(), DAY)
    report = result['abnormal_review']
    assert report['job']['scheduled_slot'] == '20:00'
    assert {e['rule'] for e in report['recent']} == {'up_100', 'up_200'}
    assert report['rolling']['date'] == DAY and not review.calls


def test_retry_only_gaps_in_next_existing_slot_and_keep_prior_measurement(review):
    review.gaps.update(('sse_main', '399107.SZ'))
    start(review)
    first = run(reviews()[0]['job_id'])
    assert first['status'] == 'partial' and 'fixture response' not in first['error_summary']
    known = store.load(review.days[-30:], 'fixture-market')
    assert known[0]['sse_star'] and known[2] and len(known[2]['benchmarks']) == 3
    review.gaps.remove('399107.SZ')
    review.calls.clear()
    evening(review, '20:30')
    assert run(reviews()[-1]['job_id'])['status'] == 'partial'
    assert [s for s, _ in review.calls] == ['sse_main', '399107.SZ', 'measure']
    review.gaps.clear()
    review.calls.clear()
    measured = store.load([DAY], 'fixture-market')[2]['evidence_sha256']
    evening(review, '21:00')
    assert run(reviews()[-1]['job_id'])['status'] == 'succeeded'
    assert review.calls == [('sse_main', review.days[-30:])]
    assert store.load([DAY], 'fixture-market')[2]['evidence_sha256'] == measured
    assert not tick(review.clock, '21:01') and len(reviews()) == 3


@pytest.mark.parametrize('condition', ['disabled', 'revision', 'calendar', 'head', 'next_slot', 'next_day', 'hosted'])
def test_queued_review_rechecks_authorization_before_fetch(review, condition, monkeypatch):
    start(review)
    (child,) = reviews()
    if condition == 'disabled':
        configure(False)
    elif condition == 'revision':
        configure(False)
        configure()
    elif condition == 'calendar':
        with core.connect() as db:
            auto._save(db, auto.CALENDAR_KEY, {**auto._json(db, auto.CALENDAR_KEY, {}), 'source_sha256': 'f'*64})
    elif condition == 'head':
        path = core.published_dir() / 'replaced.json'
        core.atomic_json(path, {'moved': True})
        core.publish_snapshot(module='daily_raw', job_id=child['job_id'], start=DAY, end=DAY,
                              artifacts=[{'object_key': path.name, 'sha256': core.hash_file(path),
                                          'byte_count': path.stat().st_size, 'row_count': 1}],
                              lineage={'market_snapshot_id': 'other'})
    elif condition == 'next_slot':
        review.clock[0] += timedelta(minutes=30)
    elif condition == 'next_day':
        review.clock[0] += timedelta(days=1)
    elif condition == 'hosted':
        monkeypatch.setenv('SHIXU_HOSTED', '1')
    assert run(child['job_id'])['status'] == 'partial'
    assert not review.calls and not store.load([DAY], 'fixture-market')[2]


def test_opt_out_while_fetching_prevents_even_a_partial_commit(review, monkeypatch):
    start(review)
    original = public.leaderboard

    def disable(*args, **kwargs):
        answer = original(*args, **kwargs)
        configure(False)
        return answer

    monkeypatch.setattr(public, 'leaderboard', disable)
    result = run(reviews()[0]['job_id'])
    assert result['status'] == 'partial'
    assert [s for s, _ in review.calls] == list(store.SOURCES)
    sources, events, rolling_row, _ = store.load([DAY], 'fixture-market')
    assert not any(sources.values()) and not events and not rolling_row


def test_cannot_replay_or_restart_cancelled_automatic_review(review):
    start(review)
    (row,) = reviews()
    for action in ('pause', 'resume', 'retry'):
        with pytest.raises(HTTPException):
            tasks.change_task(row['job_id'], action)
    with pytest.raises(HTTPException):
        tasks.create_task('source_check', json.loads(row['parameters_json']), DAY, 'not-an-approved-slot')
    tasks.change_task(row['job_id'], 'cancel')
    evening(review, '20:30')
    evening(review, '21:00')
    assert len(reviews()) == 1 and reviews()[0]['status'] == 'cancelled' and not review.calls


def test_manual_in_flight_or_completed_takes_precedence(review):
    publish()
    configure()
    identifier = jobs.create(jobs.Request(date=DAY, request_key='user-refresh'))['task_id']
    evening(review)
    assert len(reviews()) == 1
    assert run(identifier)['status'] == 'succeeded'
    evening(review, '20:30')
    assert len(reviews()) == 1
    assert store.load([DAY], 'fixture-market')[3]['scheduled_slot'] is None


def test_frozen_older_evening_job_does_not_expand(review):
    publish()
    configure()
    (identifier,) = tick(review.clock, '20:00')
    with core.connect() as db:
        raw = db.execute("SELECT parameters_json FROM job WHERE job_id=?", (identifier,)).fetchone()[0]
        params = json.loads(raw)
        del params[after_close.MARKER]
        db.execute('UPDATE job SET parameters_json=?,parameters_hash=? WHERE job_id=?',
                   (core.dumps(params), core.digest(params), identifier))
    assert run(identifier)['status'] == 'succeeded'
    assert not reviews() and not review.calls


def test_queue_failure_does_not_roll_back_evening_or_expose_raw_errors(review, monkeypatch):
    def fails(*_):
        raise RuntimeError('fixture-private-supplier-error')
    monkeypatch.setattr(after_close, '_register', fails)
    parent = start(review)
    view = tasks.task_view(parent)
    assert view['status'] == 'succeeded' and not reviews()
    assert 'close_abnormal_skipped' in str(view['logs'])
    assert 'fixture-private-supplier-error' not in str(view)
    assert close_plan.LABELS['evening'] and not review.calls


def _fake_increment(monkeypatch, *, publish_today=True):
    """Keep the real automatic creator and increment finish transaction."""
    from app.services import sync_service

    def execute(identifier, progress):
        if publish_today:
            path = core.published_dir() / 'market-clock.json'
            core.atomic_json(path, {'day': DAY})
            core.publish_snapshot(module='daily_raw', job_id=identifier, start='2026-10-27', end=DAY,
                                  artifacts=[{'object_key': path.name, 'sha256': core.hash_file(path),
                                              'byte_count': path.stat().st_size, 'row_count': 1}],
                                  lineage={'market_snapshot_id': 'fixture-market'})
        return {'quality': 'complete', 'date': DAY, 'no_change': not publish_today}
    monkeypatch.setattr(sync_service, 'execute_sync', execute)
    for name in ('_prepare_home', '_noon_close_after_increment', '_noon_after_increment',
                 '_auction_after_increment', '_queue_local_sync_checks', '_queue_followup', '_workspace_after_data'):
        monkeypatch.setattr(worker, name, lambda *args, **kwargs: None)


@pytest.mark.parametrize('case', ['published', 'old_head', 'closed', 'manual', 'restart'])
def test_fixed_clock_only_follows_a_verified_new_automatic_increment(review, monkeypatch, case):
    from app.services.sync_requests import create_sync_request
    _fake_increment(monkeypatch, publish_today=case != 'old_head')
    enable(noon=False, after_close=True, close_time='18:30')
    if case == 'manual':
        assert not tick(review.clock, '18:29')
        parent = create_sync_request({'mode': 'increment', 'request_key': 'manual-close'})['task_id']
    else:
        (parent,) = tick(review.clock, '18:30')
    frozen = tasks.task_view(parent)['parameters']
    assert (after_close.MARKER in frozen) == (case != 'manual')
    if case == 'closed':
        enable(noon=False, after_close=False)
    assert run(parent)['status'] in ('succeeded', 'no_change')
    assert not tick(review.clock, '18:31')
    if case not in ('published', 'restart'):
        assert not reviews() and not review.calls
        return
    (child,) = reviews()
    assert child['request_key'] == after_close.key(DAY, after_close.FIXED)
    if case == 'restart':
        claimed = tasks.claim_next('prior-owner')
        assert claimed['job_id'] == child['job_id']
        with core.connect() as db:
            db.execute('UPDATE job SET lease_expires_at_ms=0 WHERE job_id=?', (claimed['job_id'],))
    done = run(child['job_id'])
    assert done['status'] == 'succeeded', done.get('error_summary')
    assert len(reviews()) == 1 and len(review.calls) == 8
    assert not tick(review.clock, '23:59')
    assert len(reviews()) == 1
    with core.connect() as db:
        from app.services import sync_progress
        assert sync_progress.lock_record(db)['root_task_id'] == parent


def test_force_result_rollback_keeps_parent_receipt_and_no_incomplete_links(review, monkeypatch):
    original = tasks.append_event

    def failing(db, identifier, stage, *args, **kwargs):
        if stage == after_close.QUEUED:
            raise ValueError('fixture insert failure')
        return original(db, identifier, stage, *args, **kwargs)
    monkeypatch.setattr(tasks, 'append_event', failing)
    parent = start(review)
    assert not reviews()
    assert tasks.task_view(parent)['status'] == 'succeeded'
    with core.connect() as db:
        assert db.execute('SELECT 1 FROM job_event WHERE job_id=? AND stage=?',
                          (parent, close_plan.RESULT)).fetchone()


def test_expired_lease_recovered_next_day_does_not_fetch_or_schedule(review):
    start(review)
    (child,) = reviews()
    claimed = tasks.claim_next('old-worker')
    with core.connect() as db:
        db.execute('UPDATE job SET lease_expires_at_ms=0 WHERE job_id=?', (child['job_id'],))
    review.clock[0] += timedelta(days=1)
    assert run(child['job_id'])['status'] == 'partial'
    assert not review.calls and len(reviews()) == 1
    assert claimed['job_id'] == child['job_id']


def test_final_commit_fence_keeps_new_artifacts_unpublished_if_plan_changes(review, monkeypatch):
    start(review)
    finish = tasks.finish

    def changed(*args, **kwargs):
        if kwargs.get('on_finish'):
            configure(False)
        return finish(*args, **kwargs)

    monkeypatch.setattr(tasks, 'finish', changed)
    done = run(reviews()[0]['job_id'])
    assert done['status'] == 'partial' and review.calls[-1][0] == 'measure'
    assert not any(store.load([DAY], 'fixture-market')[0].values())
    assert not store.load([DAY], 'fixture-market')[2]


def test_started_lease_is_not_replayed_and_old_owner_cannot_write(review):
    start(review)
    (child,) = reviews()
    job = tasks.claim_next('original')
    with core.connect() as db:
        db.execute('BEGIN IMMEDIATE')
        after_close.begin(db, job)
        db.execute('UPDATE job SET lease_expires_at_ms=0 WHERE job_id=?', (child['job_id'],))
    assert run(child['job_id'])['status'] == 'partial'
    assert not review.calls
    with pytest.raises(tasks.TaskCancelled):
        collect.execute(job)
    assert not review.calls
    evening(review, '20:30')
    assert run(reviews()[-1]['job_id'])['status'] == 'succeeded'


def test_automatic_uses_frozen_dates_only_and_rejects_calendar_mismatch(review):
    start(review)
    review.days.pop(-4)
    assert run(reviews()[0]['job_id'])['status'] == 'partial'
    assert not review.calls and not store.load([DAY], 'fixture-market')[2]


def test_scheduled_projection_is_small_and_round_trips_as_a_cancellable_task(review):
    start(review)
    child = reviews()[0]
    view = tasks.task_view(child['job_id'], view='workbench')
    assert view['title'].startswith('盘后自动') and view['parameters']['scheduled_slot'] == '20:00'
    assert view['interactive_stop_allowed']
    assert not {'days', 'scheduled_review', 'calendar_sha256'} & set(view['parameters'])
    assert tasks.list_tasks(summary=True)['items'][0]['parameters']['scheduled_slot'] == '20:00'


def test_automatic_reuses_verified_points_but_does_not_reuse_a_different_generation(review):
    publish()
    configure()
    with core.connect() as db:
        pointer = store.save(store.ROLLING, [DAY], {'date': DAY, 'snapshot_id': 'unrelated',
            'items': [], 'benchmarks': {key: {'levels': [123] * 31} for key in public.BENCHMARKS}})
        store.publish(db, {DAY: {store.ROLLING: pointer}})
    evening(review)
    assert run(reviews()[0]['job_id'])['status'] == 'succeeded'
    assert [s for s, _ in review.calls][-5:] == [*public.BENCHMARKS, 'measure']
    assert not store.load([DAY], 'unrelated')[2]


def test_short_schedule_never_expands_and_later_manual_review_can_complete_measurement(review):
    review.provider.days = review.days[-12:]
    start(review)
    child = reviews()[0]
    assert jobs.create(jobs.Request(date=DAY, request_key='same'))['task_id'] == child['job_id']
    assert run(child['job_id'])['status'] == 'partial'
    assert all(dates == review.days[-12:] for _, dates in review.calls)
    assert len(store.load([DAY], 'fixture-market')[2]['days']) == 12
    review.calls.clear()
    manual = jobs.create(jobs.Request(date=DAY, request_key='after'))
    assert run(manual['task_id'])['status'] == 'succeeded'
    assert review.calls[-1] == ('measure', review.days[-31:])
    assert len(store.load([DAY], 'fixture-market')[2]['days']) == 31


def test_automatic_review_respects_bj_notice_cooldown_and_keeps_unknown_until_verified(review, monkeypatch):
    from app.services import stock_notices
    from app.services.abnormal_review import notice
    from app.services.abnormal_review.rules import BJ_RULES
    original = public.leaderboard
    def with_beijing(dates, *, guard):
        rows, proof = original(dates, guard=guard)
        rows.append({'TRADE_DATE': DAY, 'SECUCODE': '920001.BJ', 'SECURITY_NAME_ABBR': '合成丙',
                     'EXPLANATION': next(iter(BJ_RULES))})
        return rows, proof
    monkeypatch.setattr(public, 'leaderboard', with_beijing)
    monkeypatch.setattr(stock_notices, '_cooldown', lambda db: 120)
    monkeypatch.setattr(notice, 'confirm', lambda *_: pytest.fail('不得在冷却期请求巨潮'))
    start(review)
    result = run(reviews()[0]['job_id'])
    assert result['status'] == 'partial' and '冷却' in result['error_summary']
    monkeypatch.setattr(stock_notices, '_cooldown', lambda db: 0)
    def confirmed(event, guard):
        guard()
        review.calls.append(('notice', [event['trigger_date']]))
        return {**event, 'source': 'cninfo', 'direction': 'up'}
    monkeypatch.setattr(notice, 'confirm', confirmed)
    review.calls.clear()
    evening(review, '20:30')
    assert run(reviews()[-1]['job_id'])['status'] == 'succeeded'
    assert review.calls == [('notice', [DAY])]


def _measurement(day, snapshot):
    return store.save(store.ROLLING, [day], {'date': day, 'snapshot_id': snapshot, 'items': []})


@pytest.mark.parametrize('mode', ['success', 'gap', 'manual', 'invalid_root', 'symlink'])
def test_retention_only_removes_verified_abandoned_old_calculations_after_success(review, mode):
    old = review.days[-32]
    retired = _measurement(old, 'superseded')
    archived = _measurement(old, 'referenced')
    current = _measurement(review.days[-30], 'recent')
    source = store.save('sse_main', [old], {'events': [], 'response_sha256': ['d' * 64]})
    with core.connect() as db:
        store.publish(db, {old: {store.ROLLING: archived}})
        if mode == 'invalid_root':
            store.publish(db, {review.days[-37]: {store.ROLLING: {'record_ref': '../outside'}}})
    def path(pointer):
        return store.store().root / pointer['record_ref']
    if mode == 'symlink':
        (path(current).parent / ('f' * 64 + '.json')).symlink_to(path(archived))
    if mode == 'manual':
        publish()
        job = jobs.create(jobs.Request(date=DAY, request_key='manual-prune'))['task_id']
    else:
        start(review)
        job = reviews()[0]['job_id']
    if mode == 'gap':
        review.gaps.add('sse_star')
    assert run(job)['status'] == ('partial' if mode == 'gap' else 'succeeded')
    assert path(retired).exists() == (mode != 'success')
    for pointer in (archived, current, source):
        assert store.store().object(pointer)
    assert store.load([DAY], 'fixture-market')[2]['date'] == DAY


def test_only_unstarted_automatic_review_yields_to_opening_same_close_notices(review):
    from app.services import stock_notices
    from app.services.queue_admission import foreground_pending
    start(review)

    def pending(date=DAY, snapshot='fixture-market'):
        with core.connect() as db:
            return foreground_pending(db, can_queue_behind=lambda r: stock_notices._can_queue(
                r, '600001.SH', date, snapshot))
    assert not pending()
    assert pending('2026-10-20') and pending(snapshot='unrelated')
    with core.connect() as db:
        assert foreground_pending(db)  # Other admission controls stay unchanged.
    child = tasks.claim_next('test')
    assert pending()
    tasks.finish(child['job_id'], 'succeeded', lease_owner=child['lease_owner'])
    jobs.create(jobs.Request(date=DAY, request_key='manual-priority'))
    assert pending()
