"""Real task registration, claims and receipt reuse against a local, network-free market."""

from datetime import datetime, timedelta
import json

from fastapi import HTTPException
import pandas as pd
import pytest

from app import worker
from app.adapters import baostock_access as access, baostock_public as bao, stock_tape as provider
from app.adapters.providers import ProviderError
from app.core import connect
from app.services import stock_evening as evening, stock_prepare as prep, stock_turnover as rates
from app.services import sync_workspace_followup as followup, task_service as tasks
from app.services.sync_clock import CHINA
from test_platform import isolated as isolated
from test_stock_prepare import enable, open_chart, read
from test_stock_tape import DAY, SYMBOL, local as local, consume, quotes, trends
from test_stock_turnover import session


def register(*, legacy=False, backup=None):
    token = prep.freeze()
    if legacy:
        token.pop('backup')
    elif backup:
        token['backup'] = backup
    params = {prep.MARKER: token, followup.MARKER: followup.VERSION, 'sync_completion_date': DAY}
    root = tasks.create_task('increment', params)['job_id']
    tasks.finish(root)
    with connect() as db:
        tasks.append_event(db, root, 'chain_authorized', '允许继续采集')
        tasks.append_event(db, root, followup.COMPLETE, '已交付', details={'target_date': DAY})
    assert followup.recover() == [{'state': 'completed'}]
    return root


class Day:
    def __init__(self, market, clock):
        self.market = market
        self.clock = clock
        self.worker = evening.EveningChecks()

    def at(self, time, *, restart=False):
        self.clock[0] = datetime.fromisoformat(DAY + 'T' + time).replace(tzinfo=CHINA)
        if restart:
            self.worker = evening.EveningChecks()
        self.worker.next_check = 0
        self.worker.tick()

    def run(self, operation):
        job = tasks.claim_next('charts')
        assert job and json.loads(job['parameters_json'])['operation'] == operation
        worker.dispatch(job)
        return tasks.task_view(job['job_id'])

    def view(self):
        return prep.view(self.market)['evening']


@pytest.fixture
def same_day(local, monkeypatch):
    market, client, hits = local
    enable(client)
    now = [datetime.fromisoformat(DAY + 'T17:19').replace(tzinfo=CHINA)]
    for module in (prep, evening, rates):
        monkeypatch.setattr(module, 'get_market', lambda: market)
    for module in (prep, rates):
        monkeypatch.setattr(module, 'now_china', lambda: now[0])
    monkeypatch.setattr(prep, '_roster', lambda db, day: [SYMBOL])
    monkeypatch.setattr(market, 'stock_daily_for_turnover',
                        lambda day: pd.DataFrame([market.stock[day]]), raising=False)

    def fetch(day, **kwargs):
        hits.append((day, kwargs))
        return session(day)

    def collect(symbol, day, field, *, guard, window=None):
        assert symbol == SYMBOL and day == DAY
        guard()
        hits.append(field)
        if field in ('intraday', 'm5'):
            assert window == [DAY, DAY, 1]
            return trends([day]) if field == 'intraday' else quotes(5)
        assert field == 'm1' and window is None
        return quotes(1)

    monkeypatch.setattr(provider, 'collect', collect)
    monkeypatch.setattr(bao, 'collect', fetch)
    return Day(market, now), client, hits


def test_split_evening_and_local_review_do_not_repeat_or_pull_history(same_day):
    day, client, hits = same_day
    assert day.view()['state'] == 'waiting'
    register()
    assert day.view()['next']['time'] == '17:45'
    day.at('17:44:59')
    assert tasks.claim_next('idle') is None
    day.at('17:45')
    day.at('17:46', restart=True)
    job = day.run('stock_turnover')
    assert job['parameters']['days'] == [DAY] and job['status'] == 'succeeded'
    compact = tasks.task_view(job['job_id'], view='workbench')['parameters']
    assert compact['chart_slot'] == 'daily' and 'grant' not in compact
    assert day.view()['next']['time'] == '20:15'
    register()
    day.at('18:15')
    day.at('20:14')
    assert not tasks.claim_next('idle') and hits == [(DAY, {})]
    day.at('20:15')
    assert day.run('stock_focus')['parameters']['symbols'] == [SYMBOL]
    day.at('20:30', restart=True)
    assert not tasks.claim_next('idle')
    seen = [(DAY, {}), 'm1', 'm5', 'intraday']
    assert hits == seen
    data = read(client)
    assert data['chips']['days'][-1]['turnover_pct'] == 2.5013
    assert [s['date'] for s in data['m5']['sessions']] == [DAY]
    assert day.view()['next']['time'] == '21:00'
    day.at('21:00')
    day.at('21:01', restart=True)
    assert day.view()['review'] == {'turnover': True, 'count': 1, 'missing': 0,
                                     'fields': dict(m1=0, m5=0, intraday=0, chips=0, unknown=0)}
    assert not tasks.claim_next('idle') and hits == seen


@pytest.mark.parametrize('failure', ['not_ready', 'incomplete', 'access_denied', 'network', 'timeout', 'validation'])
def test_delayed_recheck_only_for_empty_or_incomplete(same_day, monkeypatch, failure):
    day, client, hits = same_day
    register(legacy=True)

    def collect(d, **kwargs):
        hits.append(d)
        if len(hits) == 1:
            if failure == 'not_ready':
                return []
            if failure == 'incomplete':
                return session(d)[1:]
            if failure == 'access_denied':
                access.record_denial()
                raise access.AccessDenied()
            if failure == 'validation':
                return session('2026-10-19')
            raise ProviderError('网络故障', failure_kind=failure)
        return session(d)

    monkeypatch.setattr(bao, 'collect', collect)
    day.at('17:45')
    job = day.run('stock_turnover')
    assert job['status'] == 'partial'
    assert not tasks.claim_next('idle')
    with connect() as db:
        detail = db.execute('SELECT details_json FROM job_event WHERE job_id=? AND stage=?',
                            (job['job_id'], rates.REJECTED)).fetchone()
        assert json.loads(detail[0])['failure_kind'] == failure
    with pytest.raises(HTTPException):
        tasks.change_task(job['job_id'], 'retry')
    day.at('18:14:59')
    assert not tasks.claim_next('idle') and hits == [DAY]
    day.at('18:15', restart=True)
    if failure in ('not_ready', 'incomplete'):
        assert day.run('stock_turnover')['status'] == 'succeeded'
        assert hits == [DAY, DAY]
    else:
        assert hits == [DAY]
    day.at('19:00', restart=True)
    assert not tasks.claim_next('idle')
    day.at('20:15')
    day.run('stock_focus')
    assert hits[-3:] == ['m1', 'm5', 'intraday']
    day.at('21:00')
    assert day.view()['review']['missing'] == int(len(hits) == 4)
    assert not tasks.claim_next('idle')


def test_late_first_and_second_failure_cannot_spin(same_day, monkeypatch):
    day, _, hits = same_day
    register(legacy=True)
    monkeypatch.setattr(bao, 'collect', lambda stamp: hits.append(stamp) or [])
    day.at('18:14:59')
    day.run('stock_turnover')
    day.at('18:15')
    assert not tasks.claim_next('idle')
    assert day.view()['next'] == {'slot': 'retry', 'time': '18:29:59', 'due': False}
    day.at('18:30')
    assert day.run('stock_turnover')['status'] == 'partial'
    day.at('19:30', restart=True)
    assert hits == [DAY, DAY] and not tasks.claim_next('idle')


def test_late_status_keeps_focus_before_retry_and_does_not_wait_after_cutoff(same_day, monkeypatch):
    day, _, hits = same_day
    day.at('21:05')
    assert day.view()['state'] == 'closed'
    day.at('20:11')
    register()
    monkeypatch.setattr(bao, 'collect', lambda stamp: hits.append(stamp) or [])
    day.at('20:11:57')
    day.run('stock_turnover')
    assert day.view()['next'] == {'slot': 'focus', 'time': '20:15', 'due': False}
    day.at('20:15')
    day.run('stock_focus')
    assert day.view()['next'] == {'slot': 'retry', 'time': '20:26:57', 'due': False}
    day.at('20:26:56')
    assert not tasks.claim_next('idle')
    day.at('20:26:57')
    assert day.run('stock_turnover')['status'] == 'partial'
    assert day.view()['next'] == {'slot': 'backup', 'time': '18:45', 'due': True}
    day.at('20:27', restart=True)
    assert day.run('stock_close_turnover')['status'] == 'partial'
    assert day.view()['next'] == {'slot': 'review', 'time': '21:00', 'due': False}


@pytest.mark.parametrize('change', ['cancelled', 'paused', 'new-permission', 'snapshot', 'tomorrow', 'no-root',
                                    'different-date', 'hosted', 'no-calendar'])
def test_slots_require_current_grant_and_same_day_completion(same_day, monkeypatch, change):
    day, client, hits = same_day
    if change != 'no-root':
        register()
    if change in ('cancelled', 'paused'):
        day.at('17:45')
        identifier = prep.view(day.market)['jobs']['turnover']['job_id']
        tasks.change_task(identifier, 'cancel' if change == 'cancelled' else 'pause')
    if change == 'new-permission':
        prep.save({'on_open': True, 'after_close': False})
        enable(client)
    if change == 'snapshot':
        day.market.snapshot = 'different'
    if change == 'hosted':
        monkeypatch.setattr(evening, 'hosted_site', lambda: True)
    if change == 'different-date':
        original = day.market.status()
        monkeypatch.setattr(day.market, 'status', lambda: {**original, 'data_end': day.market.dates[-2]})
    if change == 'no-calendar':
        day.market.dates.pop()
        with pytest.raises(ValueError):
            day.at('17:50')
    elif change == 'tomorrow':
        day.clock[0] += timedelta(days=1, hours=3)
        day.worker.tick()
    else:
        day.at('18:15', restart=True)
    assert not tasks.claim_next('idle') and not hits


def test_denial_before_first_slot_still_allows_other_source_and_local_audit(same_day):
    day, _, hits = same_day
    register(legacy=True)
    access.record_denial()
    day.at('17:45')
    day.at('18:15')
    assert not tasks.claim_next('idle')
    day.at('20:15')
    day.run('stock_focus')
    assert hits == ['m1', 'm5', 'intraday']
    day.at('21:00')
    assert day.view()['review']['fields']['chips'] == 1
    assert not day.view()['review']['turnover']
    assert not tasks.claim_next('idle')


def test_legacy_focus_chip_gap_is_recoverable_once_on_open(local, monkeypatch):
    market, client, hits = local
    enable(client)
    monkeypatch.setattr(prep, 'get_market', lambda: market)
    monkeypatch.setattr(prep, '_roster', lambda db, day: [SYMBOL])
    regular = provider.collect

    def unavailable(symbol, day, field, **kwargs):
        if field == 'chips':
            raise ProviderError('暂缺')
        return regular(symbol, day, field, **kwargs)

    def no_fallback(*args, **kwargs):
        raise ProviderError('备用暂缺')

    monkeypatch.setattr(provider, 'collect', unavailable)
    monkeypatch.setattr(bao, 'collect', no_fallback)
    prep.focus(market)
    worker.dispatch(tasks.claim_next('worker'))
    assert read(client)['opening']['missing'] == ['chips']
    monkeypatch.setattr(provider, 'collect', regular)
    assert open_chart(client, market).status_code == 200
    assert consume()['status'] == 'succeeded'
    assert read(client)['chips']['complete']
    assert hits.count('chips') == 1
    assert open_chart(client, market).json()['cache_hit'] and not tasks.claim_next('worker')
