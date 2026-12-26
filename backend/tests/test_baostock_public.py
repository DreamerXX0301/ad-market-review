"""The public reader has no account, application path or arbitrary URL inputs."""

import json
from types import SimpleNamespace

import pytest

from app.adapters import baostock_public as provider
from app.adapters import baostock_access as access
from app.adapters.providers import ProviderError

DAY = '2026-12-18'


class SDK:
    def __init__(self):
        self.called = []
        self.error_code = '0'

    def login(self):
        self.called.append('login')
        return self

    def logout(self):
        self.called.append('logout')

    def _result(self, fields):
        self.fields = ['ignored', *reversed(fields)]
        self.next = iter([True, False]).__next__
        self.get_row_data = lambda: list(self.fields)
        return self

    def query_history_k_data_plus(self, code, columns, **kwargs):
        self.called.append(('history', code, kwargs))
        return self._result(columns.split(','))

    def query_daily_history_k_AStock(self, **kwargs):
        self.called.append(('stocks', kwargs))
        return self._result(provider.DAY_FIELDS)

    def query_trade_dates(self, **kwargs):
        self.called.append(('calendar', kwargs))
        return self._result(['calendar_date', 'is_trading_day'])


def test_sdk_uses_explicit_unadjusted_projection_and_calendar():
    client = SDK()
    assert provider._query(client, DAY) == [list(provider.DAY_FIELDS)]
    assert client.called == ['login', ('stocks', {'date': DAY}), 'logout']
    for daily, frequency, columns in [(True, 'd', provider.DAY_FIELDS), (False, '5', provider.MINUTE_FIELDS)]:
        rows = provider._query(client, DAY, symbol='000818.SZ', end=DAY, daily=daily)
        assert rows == [list(columns)]
        assert client.called[-2] == (
            'history',
            'sz.000818',
            {'start_date': DAY, 'end_date': DAY, 'frequency': frequency, 'adjustflag': '3'},
        )
    assert provider._query(client, DAY, calendar=True) == [['calendar_date', 'is_trading_day']]
    assert client.called[-2] == ('calendar', {'start_date': '2026-11-20', 'end_date': DAY})


def test_sdk_cannot_expand_the_request_or_inherit_app_secrets(monkeypatch):
    def subproc(cmd, **kwargs):
        assert cmd[1:3] == ['-I', '-B'] and len(cmd) == 4
        assert set(kwargs['env']) <= {'PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL'}
        assert 'SHIXU_DATA_DIR' not in kwargs['env']
        assert json.loads(kwargs['input']) == {'day': DAY}
        assert kwargs['timeout'] <= 45 and kwargs['check'] is True
        return SimpleNamespace(stdout=b'[["test"]]')

    monkeypatch.setattr(provider.subprocess, 'run', subproc)
    monkeypatch.setenv('SHIXU_DATA_DIR', 'isolated')
    assert provider.collect(DAY) == [['test']]
    for params in [
        dict(symbol='000818.BJ', end=DAY),
        dict(symbol='000818.SZ', end='2027-05-01'),
        dict(symbol='600000.SH', end='2030-12-31', daily=True),
        dict(symbol='000818.SZ', end=None),
    ]:
        with pytest.raises(ValueError):
            provider.collect(DAY, **params)
    for body in (b'[]', b'{', b' ', b'0' * (provider.BYTE_LIMIT + 1)):
        monkeypatch.setattr(provider.subprocess, 'run', lambda *a, body=body, **k: SimpleNamespace(stdout=body))
        with pytest.raises(ProviderError):
            provider.collect(DAY)


@pytest.mark.parametrize('stage', ['login', 'query', 'next'])
def test_access_denial_is_not_an_empty_trading_session(stage):
    sdk = SDK()
    answer = SimpleNamespace(error_code='10001011', error_msg='private-vendor-detail')
    if stage == 'login':
        sdk.login = lambda: answer
    elif stage == 'query':
        sdk.query_daily_history_k_AStock = lambda **kwargs: answer
    else:
        def query(**kwargs):
            reply = sdk._result(provider.DAY_FIELDS)
            def stop():
                reply.error_code = answer.error_code
                return False
            reply.next = stop
            return reply
        sdk.query_daily_history_k_AStock = query
    with pytest.raises(provider._Denied) as exc:
        provider._query(sdk, DAY)
    assert 'private-vendor-detail' not in str(exc.value)
    if stage == 'login':
        assert sdk.called == []


def test_worker_remembers_only_confirmed_denial_and_all_bao_reads_wait(tmp_path, monkeypatch):
    import subprocess

    root = tmp_path / 'data'
    monkeypatch.setenv('SHIXU_DATA_DIR', str(root))
    monkeypatch.delenv('SHIXU_WORK_DIR', raising=False)
    monkeypatch.setattr(access, '_memory', {})
    clock, calls = [1_800_000_000_000], []
    monkeypatch.setattr(access, 'now_ms', lambda: clock[0])
    def child(cmd, **kwargs):
        calls.append(cmd)
        if len(calls) <= 2:
            raise subprocess.CalledProcessError(1 if len(calls) == 1 else provider._DENIED_EXIT,
                                                cmd, output=b'private-vendor-detail')
        return SimpleNamespace(stdout=b'[["resumed"]]')
    monkeypatch.setattr(provider.subprocess, 'run', child)
    with pytest.raises(ProviderError):
        provider.collect(DAY)
    assert access.restriction() is None and not root.exists()
    with pytest.raises(access.AccessDenied, match='10001011') as err:
        provider.collect(DAY)
    assert 'private-vendor-detail' not in str(err.value)
    saved = root / 'work' / 'baostock-access-v1' / 'denied.json'
    assert json.loads(saved.read_bytes()) == {'code': '10001011', 'observed_at_ms': clock[0]}
    # Simulate API and worker restart. Local reads must not move the deadline.
    access._memory.clear()
    until = clock[0] + access.QUIET_MS
    clock[0] = until - 1
    for read in [lambda: provider.trading_calendar(DAY), lambda: provider.single_day(DAY, '600519.SH'),
                 lambda: provider.collect(DAY), lambda: provider.collect(DAY, symbol='600519.SH', end=DAY, daily=True)]:
        with pytest.raises(access.AccessDenied):
            read()
    assert len(calls) == 2 and access.restriction()['retry_at_ms'] == until
    clock[0] = until
    assert access.restriction()['can_verify'] and len(calls) == 2
    with pytest.raises(access.AccessDenied):
        provider.collect(DAY)
    with pytest.raises(ValueError):
        provider.collect(DAY, symbol='600519.SH', end=DAY, probe=until - access.QUIET_MS)
    stamp = until - access.QUIET_MS
    assert provider.collect(DAY, probe=stamp) == [['resumed']] and len(calls) == 3
    assert access.restriction()  # Transport success isn't a reconciled market day.
    access.verified(stamp + 1)
    assert access.restriction()
    access.verified(stamp)
    assert not access.restriction()


def test_unknown_or_damaged_local_marker_is_not_a_vendor_denial(tmp_path, monkeypatch):
    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    monkeypatch.delenv('SHIXU_WORK_DIR', raising=False)
    folder = access.private_directory('baostock-access-v1', create=True)
    file = folder / 'denied.json'
    for raw in ['not json', '[]', json.dumps({'code': 'unknown', 'observed_at_ms': access.now_ms()}),
                json.dumps({'code': access.CODE, 'observed_at_ms': access.now_ms() + 90_000})]:
        file.write_text(raw)
        assert access.restriction() is None


@pytest.mark.parametrize('failure,expected', [
    (provider._NETWORK_EXIT, 'network'), (provider._TIMEOUT_EXIT, 'timeout'),
    (provider._LOGIN_EXIT, 'login'), (provider._EMPTY_EXIT, 'not_ready'),
    (provider._INVALID_EXIT, 'validation'), (provider._SDK_EXIT, 'sdk'),
    (1, 'source'), (None, 'timeout'),
])
def test_failure_classification_does_not_leak_vendor_text_or_ban_other_reads(tmp_path, monkeypatch, failure, expected):
    import subprocess

    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    monkeypatch.setattr(access, 'INTERVAL', 0)

    def fail(cmd, **kwargs):
        if failure is None:
            raise subprocess.TimeoutExpired(cmd, 1, output=b'private-vendor-detail')
        raise subprocess.CalledProcessError(failure, cmd, output=b'private-vendor-detail')

    monkeypatch.setattr(provider.subprocess, 'run', fail)
    with pytest.raises(ProviderError) as err:
        provider.collect(DAY)
    assert err.value.failure_kind == expected
    assert 'private' not in str(err.value)
    assert not access.restriction()


def test_one_serial_sdk_pipe_including_calendar_and_intraday(tmp_path, monkeypatch):
    import concurrent.futures
    import time

    monkeypatch.setenv('SHIXU_DATA_DIR', str(tmp_path))
    monkeypatch.setattr(access, 'INTERVAL', 0.03)
    monkeypatch.setattr(access, '_last_end', None)
    intervals = []

    def child(*args, **kwargs):
        start = time.monotonic()
        time.sleep(0.01)
        intervals.append((start, time.monotonic()))
        return SimpleNamespace(stdout=b'[["ok"]]')

    monkeypatch.setattr(provider.subprocess, 'run', child)
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        futures = [pool.submit(f, DAY, *args) for f, args in [
            (provider.collect, []), (provider.trading_calendar, []),
            (provider.single_day, ['600519.SH']), (provider.collect, []),
        ]]
        assert all(f.result() == [['ok']] for f in futures)
    assert len(intervals) == 4
    assert all(start - end >= 0.029 for (_, end), (start, _) in zip(intervals, intervals[1:]))


def test_login_network_or_failed_logout_is_not_mislabeled():
    sdk = SDK()
    sdk.login = lambda: SimpleNamespace(error_code='10002003')
    with pytest.raises(TimeoutError):
        provider._query(sdk, DAY)
    sdk = SDK()
    sdk.logout = lambda: 1 / 0
    sdk.query_daily_history_k_AStock = lambda **kw: SimpleNamespace(error_code='10001011')
    with pytest.raises(provider._Denied):
        provider._query(sdk, DAY)
