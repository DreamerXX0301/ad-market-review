"""Test receipt clocks and latest-per-symbol state with synthetic, offline observations."""
from datetime import timedelta
import json
import httpx
import pytest

from app import core
from app.adapters import providers
from app.services import core_observation_manual as manual, core_observation_sampling as sampling
from app.services.core_observation_manual_session import _delivery
from test_core_observation_cadence import _enable, _view
from test_core_observation_manual import A_STOCK, B_STOCK, manual_env, add_stock, sample
from test_intraday_monitor import monitored, set_clock
from test_intraday_monitor_capture import collect, FIRST
from test_workspace import ws


def test_live_and_compact_count_only_authorized_due_slots_and_split_receipt_clocks(manual_env, monkeypatch):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    add_stock(env, B_STOCK, [], 1)
    _enable(env)
    sample(env, '09:30:05', monkeypatch, {A_STOCK: 17})
    sample(env, '09:31:06', monkeypatch, {B_STOCK: 16})
    sample(env, '09:32:02', monkeypatch, {})
    set_clock(env, '09:33:19')
    first = _view(env, compact=True)
    assert first['delivery']['consecutive_gaps'] == 1 and first['delivery']['due'] == 3
    set_clock(env, '09:33:20')
    view = _view(env)
    compact = _view(env, compact=True)
    stats = view['delivery']
    assert stats == compact['delivery']
    assert (stats['due'], stats['within_5s'], stats['late'], stats['invalid'], stats['unregistered']) == (4, 1, 1, 1, 1)
    assert stats['expected_stocks'] == 8 and stats['observed_stocks'] == 2
    assert stats['last_valid_slot'] == '09:31' and '09:31:06' in stats['last_received_at']
    assert stats['longest_gap'] == stats['consecutive_gaps'] == 2
    assert compact['slots'][0]['receipt_lag_ms'] == 5000
    assert compact['slots'][1]['receipt_lag_ms'] == 6000
    assert 'received_at' not in compact['slots'][2]
    assert stats['last_reason']['slot'] == '09:33'
    assert len(env.source.calls) == 3


def test_last_state_can_be_invalid_and_does_not_cross_dates_or_cadences(manual_env, monkeypatch):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    _enable(env)
    sample(env, '09:30:02', monkeypatch, {A_STOCK: 16})
    add_stock(env, B_STOCK, [], 1)
    sample(env, '09:31:01', monkeypatch, {B_STOCK: 17})
    manual.update_stock(A_STOCK, 2, delete=True)
    sample(env, '09:32:01', monkeypatch, {B_STOCK: 16})
    with core.connect() as db:
        ids = [A_STOCK, B_STOCK, '600000.SH']
        rows = sampling._prior_samples(db, ids, env.day, '09:33', manual.MINUTE_VERSION)
        assert set(rows) == {A_STOCK, B_STOCK}
        last = json.loads(rows[A_STOCK])
        assert last['valid'] is False and last['slot_key'] == '09:31' and last['last_source_time_ms']
        assert json.loads(rows[B_STOCK])['slot_key'] == '09:32'
        assert not sampling._prior_samples(db, ids, env.day, '09:30', manual.MINUTE_VERSION)
        assert not sampling._prior_samples(db, ids, env.day, '09:33', manual.SAMPLE_VERSION)
        assert not sampling._prior_samples(db, ids, '2020-01-01', '09:33', manual.MINUTE_VERSION)


def test_gap_resets_at_lunch_and_old_records_do_not_fabricate_timestamps(manual_env):
    env = manual_env
    set_clock(env, '13:00:01')
    missed = {'status': 'missed', 'coverage': {'expected': 1, 'observed': 0}, 'items': [], 'reason': '缺档'}
    old = dict(slot='11:27', status='partial', coverage={'expected': 1, 'observed': 1}, items=[{}], reason=None)
    seq = [old, dict(missed, slot='11:28'), dict(missed, slot='11:29'), dict(missed, slot='13:00', status='pending')]
    result = _delivery(seq, env.day, env.clock[0])
    assert result['consecutive_gaps'] == 0 and result['longest_gap'] == 2
    assert result['within_5s'] == result['late'] == 0 and result['no_receipt_time'] == 1
    assert result['last_received_at'] is None
    seq[-1]['status'] = 'disabled'
    assert _delivery(seq, env.day, env.clock[0] + timedelta(minutes=1))['due'] == 3


@pytest.mark.parametrize('error,label', [
    (httpx.ReadTimeout, '读取超时'), (httpx.ConnectTimeout, '建连超时'),
    (httpx.PoolTimeout, '等待连接超时'), (httpx.WriteTimeout, '发送超时'),
    (httpx.ConnectError, '网络异常'), (ValueError, '响应格式异常')])
def test_transport_failure_is_categorized_without_logging_exception_or_retry(monkeypatch, error, label):
    count = []
    def respond(_request):
        count.append(1)
        raise error('synthetic-private-text')
    monkeypatch.setattr(providers, '_http_client', lambda: httpx.Client(transport=httpx.MockTransport(respond)))
    result = collect([FIRST], providers.ProviderClient('fuyao', 'synthetic-test'))
    assert count == [1] and result['request_count'] == 1
    assert label in result['gaps'][0]['reason'] and 'synthetic-' not in str(result)
