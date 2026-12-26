"""Bounded, anonymous reads. Only the market worker invokes this adapter.

BaoStock has a process-global connection and can block on a closed socket.
Run the vendor SDK in a short-lived, time-limited pipe with no access to app
settings. The child never opens a data store, a job or a worker lock.
"""

from __future__ import annotations

import contextlib
from datetime import date, timedelta
import io
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys

SOURCE = 'baostock-public'
DAY_FIELDS = (
    'date',
    'code',
    'open',
    'high',
    'low',
    'close',
    'volume',
    'amount',
    'adjustflag',
    'turn',
    'tradestatus',
)
MINUTE_FIELDS = ('date', 'time', 'code', 'open', 'high', 'low', 'close', 'volume', 'amount', 'adjustflag')
BYTE_LIMIT = 4 * 1024 * 1024
_DENIED_EXIT = 73
_TIMEOUT_EXIT = 74
_NETWORK_EXIT = 75
_EMPTY_EXIT = 76
_LOGIN_EXIT = 77
_INVALID_EXIT = 78
_SDK_EXIT = 79
_FAILURES = {
    _TIMEOUT_EXIT: ('timeout', 'BaoStock 连接或读取超时'),
    _NETWORK_EXIT: ('network', 'BaoStock 连接失败或中断'),
    _EMPTY_EXIT: ('not_ready', 'BaoStock 已连接，所查日期暂无数据'),
    _LOGIN_EXIT: ('login', 'BaoStock 匿名登录未成功，原因待核'),
    _INVALID_EXIT: ('validation', 'BaoStock 响应格式未通过核验'),
    _SDK_EXIT: ('sdk', '本机 BaoStock 组件不可用'),
}


class _Denied(Exception):
    """Private to the anonymous SDK child. Only its exit status crosses the pipe."""


class _Unavailable(Exception):
    pass


def _check(response, *, login=False):
    code = str(response.error_code)
    if code == '10001011':
        raise _Denied()
    if code in ('10002003', '10002006', '10002008'):
        raise TimeoutError()
    if code.startswith('10002'):
        raise ConnectionError()
    if code != '0':
        raise _Unavailable(_LOGIN_EXIT if login else 1)


def _request(day, symbol, end, *, daily=False):
    if date.fromisoformat(day).isoformat() != day:
        raise ValueError('须指定交易日')
    if symbol is None and end is None and not daily:
        return {'day': day}
    if (
        type(daily) is not bool
        or not re.fullmatch(r'[0-9]{6}\.(?:SH|SZ)', symbol or '')
        or not isinstance(end, str)
        or date.fromisoformat(end).isoformat() != end
        or not 0 <= (date.fromisoformat(end) - date.fromisoformat(day)).days <= (720 if daily else 60)
    ):
        raise ValueError('超出沪深个股的日线或分钟窗口')
    return {'day': day, 'end': end, 'symbol': symbol, 'daily': daily}


def _query(client, day, symbol=None, end=None, daily=False, calendar=False):
    _request(day, symbol, end, daily=daily)
    _check(client.login(), login=True)
    try:
        if calendar:
            fields = ('calendar_date', 'is_trading_day')
            limit = 29
            first = date.fromisoformat(day) - timedelta(days=limit - 1)
            result = client.query_trade_dates(start_date=first.isoformat(), end_date=day)
        elif symbol:
            fields = DAY_FIELDS if daily else MINUTE_FIELDS
            limit = 420 if daily else 960
            result = client.query_history_k_data_plus(
                symbol[-2:].lower() + '.' + symbol[:6],
                ','.join(fields),
                start_date=day,
                end_date=end,
                frequency='d' if daily else '5',
                adjustflag='3',
            )
        else:
            fields = DAY_FIELDS
            limit = 10000
            result = client.query_daily_history_k_AStock(date=day)
        _check(result)
        if not result.fields:
            raise _Unavailable(_EMPTY_EXIT)
        if len(set(result.fields)) != len(result.fields):
            raise ValueError('未取得行情')
        columns = [result.fields.index(key) for key in fields]
        rows = []
        while True:
            more = result.next()
            _check(result)
            if not more:
                break
            row = result.get_row_data()
            _check(result)
            if (
                len(row) != len(result.fields)
                or len(rows) >= limit
                or any(not isinstance(row[i], str) or len(row[i]) > 48 for i in columns)
            ):
                raise ValueError('来源行格式或条数异常')
            rows.append([row[i] for i in columns])
        if not rows:
            raise _Unavailable(_EMPTY_EXIT)
        return rows
    finally:
        # A secondary disconnect during logout must not obscure a denial.
        with contextlib.suppress(Exception):
            client.logout()


def collect(day, *, symbol=None, end=None, daily=False, probe=None):
    request = _request(day, symbol, end, daily=daily)
    if probe is not None and set(request) != {'day'}:
        raise ValueError('仅可核验整日沪深换手')
    return _run(request, probe=probe)


def trading_calendar(day):
    return _run({**_request(day, None, None), 'calendar': True})


def single_day(day, symbol):
    return _run(_request(day, symbol, day), timeout=8)


def _run(request, *, timeout=None, probe=None):
    from app.adapters import baostock_access

    with baostock_access.serial_request(probe=probe):
        try:
            return _read(request, timeout)
        except _Denied:
            baostock_access.record_denial()
            raise baostock_access.AccessDenied() from None


def _read(request, timeout):
    from app.adapters.providers import ProviderError

    # Keep any user's tokens, application paths and worker environment out
    # of the anonymous SDK process, including its errors and console output.
    env = {
        k: os.environ[k]
        for k in ('PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL')
        if k in os.environ
    }
    try:
        result = subprocess.run(
            [sys.executable, '-I', '-B', str(Path(__file__).resolve())],
            input=json.dumps(request).encode(),
            env=env,
            timeout=timeout or (16 if request.get('calendar') else 45),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=True,
        )
        if not 0 < len(result.stdout) <= BYTE_LIMIT:
            raise ValueError('超出响应范围')
        rows = json.loads(result.stdout)
        if not isinstance(rows, list):
            raise ValueError('来源缺档')
        if not rows:
            raise _Unavailable(_EMPTY_EXIT)
        return rows
    except subprocess.CalledProcessError as exc:
        if exc.returncode == _DENIED_EXIT:
            raise _Denied() from None
        status = exc.returncode
    except _Unavailable as exc:
        status = exc.args[0]
    except (subprocess.TimeoutExpired, TimeoutError):
        status = _TIMEOUT_EXIT
    except (OSError, subprocess.SubprocessError):
        status = _SDK_EXIT
    except (ValueError, RecursionError):
        status = _INVALID_EXIT
    kind, message = _FAILURES.get(status, ('source', 'BaoStock 查询未成功，原因待核'))
    raise ProviderError(message, failure_kind=kind)


if __name__ == '__main__':
    socket.setdefaulttimeout(16)
    with contextlib.redirect_stdout(io.StringIO()):
        try:
            import baostock
            payload = _query(baostock, **json.load(sys.stdin))
        except ImportError:
            sys.exit(_SDK_EXIT)
        except _Denied:
            sys.exit(_DENIED_EXIT)
        except _Unavailable as error:
            sys.exit(error.args[0])
        except TimeoutError:
            sys.exit(_TIMEOUT_EXIT)
        except OSError:
            sys.exit(_NETWORK_EXIT)
        except (ValueError, KeyError, IndexError, TypeError, AttributeError):
            sys.exit(_INVALID_EXIT)
    response = json.dumps(payload, separators=(',', ':'), ensure_ascii=True)
    if len(response) > BYTE_LIMIT:
        sys.exit(_INVALID_EXIT)
    sys.stdout.write(response)
