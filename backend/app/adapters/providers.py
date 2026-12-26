"""Small bounded HTTP adapters, with sanitized errors and no credential logging."""
from __future__ import annotations
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
import os
import re
from threading import RLock
import time
from urllib.parse import urlparse
import httpx
from app.infrastructure import worker_timing
from app.adapters.source_catalog import CATALOG, account_probes, free_source


class ProviderError(ValueError):
    def __init__(self, message, status=None, code=None, *, failure_kind=None):
        super().__init__(message)
        self.status, self.code = status, code
        self.failure_kind = failure_kind


def quota_day():
    return datetime.now(ZoneInfo('Asia/Shanghai')).date().isoformat()


def _daily_limit():
    return ProviderError('同花顺当日额度已用完，已停止请求，请明日再试', status=429, code=4001,
                         failure_kind='daily_limited')


def _transport_failure(error):
    # Persist only a fixed category, never exception text, headers or URLs.
    for cls, kind in ((httpx.ConnectTimeout, 'connect_timeout'), (httpx.ReadTimeout, 'read_timeout'),
                      (httpx.PoolTimeout, 'pool_timeout'), (httpx.WriteTimeout, 'write_timeout'),
                      (httpx.NetworkError, 'network'), (ValueError, 'format')):
        if isinstance(error, cls):
            return kind
    return 'transport'


_CONNECTION_SCOPE = ContextVar('provider_connection_scope', default=None)
_SECTOR_TAIL_PACING = ContextVar('sector_tail_pacing', default=None)
SECTOR_TAIL_PACING_VERSION = 'sector-tail-pacing-v2'
SECTOR_TAIL_BATCH_VERSION = 'sector-tail-batch-v1'
SECTOR_INITIAL_BATCH_VERSION = 'sector-initial-batch-v1'
SECTOR_TAIL_BATCH_PATH = '/api/a-share-index/prices/historical-batch'
INDEX_TAIL_BATCH_VERSION = 'market-index-tail-batch-v1'


def index_tail_batch_enabled():
    return os.environ.get('SHIXU_INDEX_TAIL_BATCH') == '1' and os.environ.get('SHIXU_HOSTED', '0') == '0'


def sector_tail_batch_enabled():
    # Only an explicit operator grant may select the additional Fuyao endpoint.
    return os.environ.get('SHIXU_SECTOR_TAIL_BATCH') == '1' and os.environ.get('SHIXU_HOSTED', '0') == '0'


def new_sector_tail_policy():
    return SECTOR_TAIL_BATCH_VERSION if sector_tail_batch_enabled() else SECTOR_TAIL_PACING_VERSION


def initial_batch_enabled():
    return os.environ.get('SHIXU_SECTOR_INITIAL_BATCH') == '1' and os.environ.get('SHIXU_HOSTED', '0') == '0'


def initial_batch_policy():
    return {'sector_initial_batch': SECTOR_INITIAL_BATCH_VERSION} if initial_batch_enabled() else {}


def validate_sector_tail_pacing(version):
    if version not in (None, SECTOR_TAIL_PACING_VERSION, SECTOR_TAIL_BATCH_VERSION):
        raise ValueError('板块尾部请求节奏版本不受支持')
    return version


class _PacingInterrupted(Exception):
    pass


class _SectorTailPacing:
    """One explicit serial batch; real transport starts share the same clock."""
    interval = .6

    def __init__(self, guard, *, grouped=False, initial=False, indices=False):
        self.guard = guard
        self.grouped = grouped
        self.initial = initial
        self.indices = indices
        if grouped:
            self.interval = 1.2
        self.last_start = None
        self.blocked = None
        self.closed = False
        self.attempts = 0

    def check(self):
        if self.closed:
            raise ProviderError('本次板块尾部请求范围已结束')
        try:
            if self.guard:
                self.guard()
        except Exception as error:
            raise _PacingInterrupted() from error

    def wait(self, seconds):
        deadline = time.monotonic()+seconds
        while True:
            self.check()
            remaining = deadline-time.monotonic()
            if remaining <= 0:
                return
            time.sleep(min(.2, remaining))

    def before_request(self, last_response=None):
        self.check()
        if self.grouped and last_response is not None:
            self.last_start = max(self.last_start or 0, last_response)
        if self.blocked is not None:
            raise self.blocked
        if self.last_start is not None:
            self.wait(max(0, self.interval-(time.monotonic()-self.last_start)))
        self.check()
        if self.grouped and not self.authorized():
            raise ProviderError('板块批量请求授权已关闭，未再发送请求', status=403)
        self.last_start = time.monotonic()
        self.attempts += 1

    def authorized(self):
        if self.indices:
            return index_tail_batch_enabled()
        return initial_batch_enabled() if self.initial else sector_tail_batch_enabled()


@contextmanager
def sector_tail_request_scope(version, guard=None, *, initial_batch=None, index_batch=None):
    """Initial boards, incremental boards and benchmark tails have independent grants."""
    validate_sector_tail_pacing(version)
    if index_batch is not None:
        if initial_batch is not None or version is not None or index_batch != INDEX_TAIL_BATCH_VERSION:
            raise ValueError('大盘指数批量策略与请求范围不符')
        pacing = _SectorTailPacing(guard, grouped=True, indices=True)
    elif initial_batch is not None:
        if version is not None or initial_batch != SECTOR_INITIAL_BATCH_VERSION:
            raise ValueError('板块首次与增量批量策略冲突')
        pacing = _SectorTailPacing(guard, grouped=True, initial=True)
    else:
        pacing = _SectorTailPacing(guard, grouped=version == SECTOR_TAIL_BATCH_VERSION) if version is not None else None
    token = _SECTOR_TAIL_PACING.set(pacing)
    try:
        yield pacing
    except _PacingInterrupted as error:
        raise error.__cause__
    finally:
        if pacing is not None:
            pacing.closed = True
        _SECTOR_TAIL_PACING.reset(token)


def _http_client():
    return httpx.Client(timeout=httpx.Timeout(45, connect=12), follow_redirects=False,
        event_hooks={"request": [worker_timing.on_request]},
        limits=httpx.Limits(max_connections=1, max_keepalive_connections=1, keepalive_expiry=30))


class _ConnectionScope:
    """Task-owned transport reuse, never a process-wide credential cache."""
    def __init__(self):
        self.entries = {}
        self.lock = RLock()
        self.closed = False

    def connection(self, adapter):
        if self.closed:
            raise ProviderError('本次任务的数据源连接范围已结束')
        identity = (adapter.source_id, adapter.key)
        if identity not in self.entries:
            if len(self.entries) >= 8:
                raise ProviderError('本次任务的数据源连接范围超出限制')
            self.entries[identity] = (_http_client(), {'last_request': adapter.last_request})
        return self.entries[identity]

    def close(self):
        # A failed close must not retain the other connections or replace the
        # task's original exception. There are no durable cookies or secrets.
        with self.lock:
            self.closed = True
            for client, _ in self.entries.values():
                try:
                    client.close()
                except Exception:
                    pass
            self.entries.clear()


@contextmanager
def provider_connection_scope():
    """Reuse bounded HTTP connections until one explicit task finishes.

    Nested helpers share the current task's scope; all success, cancellation
    and error exits close its transports. A later task starts a fresh scope.
    """
    existing = _CONNECTION_SCOPE.get()
    if existing is not None:
        yield
        return
    scope = _ConnectionScope()
    token = _CONNECTION_SCOPE.set(scope)
    try:
        yield
    finally:
        _CONNECTION_SCOPE.reset(token)
        scope.close()


@contextmanager
def _request_connection(adapter):
    scope = _CONNECTION_SCOPE.get()
    if scope is None:
        with _http_client() as client:
            yield client, {'last_request': adapter.last_request}
    else:
        # The sole worker is sequential. This also makes copied contexts safe
        # if a caller introduces threads: sharing a scope does not add requests.
        with scope.lock:
            yield scope.connection(adapter)


class ProviderClient:
    # Normal adapters (including raw clients) cannot make metered requests.
    _probe_guard = None

    def __init__(self, source_id, key=None):
        if source_id not in CATALOG:
            raise ProviderError("尚未适配该来源")
        self.source_id = source_id
        self.key = key if CATALOG[source_id]['requires_key'] else None
        self.last_request = 0.0
        self.exhausted_on = None
        self.record_daily_limit = None

    def request(self, path, params=None, *, before_attempt=None, max_attempts=3, timeout=None):
        restricted = not free_source(self.source_id)
        if restricted and (self._probe_guard is None or not any(
                path == endpoint and params == sample for _, endpoint, sample in account_probes(self.source_id))):
            raise ProviderError('此来源仅支持单独授权的固定小样验证，未接入付费采集', 403)
        if restricted:
            # A timeout may still have consumed quota. One attempt per sample.
            max_attempts = 1
        if CATALOG[self.source_id]['requires_key'] and not self.key:
            raise ProviderError("请先配置该来源的Key；注册免费Key不等于付费会员", 401)
        headers = {"User-Agent": "ShixuWorkbench/0.1", "Accept": "application/json"}
        if self.key:
            headers["X-api-key"] = self.key
        params = {k: str(v).lower() if isinstance(v, bool) else v for k, v in (params or {}).items()}
        pacing = _SECTOR_TAIL_PACING.get() if self.source_id == 'fuyao' else None
        if self.source_id == 'fuyao' and path == SECTOR_TAIL_BATCH_PATH:
            if pacing is None or not pacing.grouped or not pacing.authorized():
                raise ProviderError('指数批量日线仅供明确授权的冻结板块任务或大盘指数增量使用', status=403)
        elif path != '/api/a-share-index/prices/historical':
            pacing = None
        with _request_connection(self) as (client, state):
            for attempt in range(max_attempts):
                if self.source_id == 'fuyao' and quota_day() in (self.exhausted_on, state.get('exhausted_on')):
                    raise _daily_limit()
                can_retry = attempt + 1 < max_attempts
                with worker_timing.wait('pacing'):
                    if pacing is not None:
                        pacing.before_request(state['last_request'])
                    else:
                        delay = (1.2 if self.source_id == "fuyao" else 6.2) - (time.monotonic() - state['last_request'])
                        if delay > 0:
                            time.sleep(delay)
                # Explicit callers may have a deadline/lease. Keep this outside
                # the parsing retry catch so stopping cannot trigger another GET.
                if before_attempt is not None:
                    before_attempt()
                # A revoke during pacing stops the next transport
                # attempt. Never classify this local rejection as a probe result.
                if restricted:
                    self._probe_guard()
                try:
                    try:
                        options = {'timeout': timeout} if timeout is not None else {}
                        with worker_timing.transport():
                            response = client.get(CATALOG[self.source_id]['base_url'] + path, params=params, headers=headers, **options)
                        worker_timing.response(response.status_code)
                    finally:
                        # Transport failures also consume the request interval.
                        self.last_request = state['last_request'] = time.monotonic()
                        if pacing is not None and pacing.grouped:
                            pacing.last_start = self.last_request
                    body = None
                    if self.source_id == 'fuyao' and response.status_code in (200, 429):
                        try:
                            body = response.json()
                        except ValueError:
                            if response.status_code == 200:
                                raise
                        if (isinstance(body, dict) and body.get('message') == 'daily_limited'
                                and (response.status_code == 429 or str(body.get('code')) == '4001')):
                            self.exhausted_on = state['exhausted_on'] = quota_day()
                            denied = _daily_limit()
                            if pacing is not None:
                                pacing.blocked = denied
                            if self.record_daily_limit is not None:
                                self.record_daily_limit(self.exhausted_on)
                            raise denied
                    if pacing is not None and response.status_code in (401, 403, 429):
                        pacing.blocked = ProviderError('来源拒绝本次板块尾部请求，已停止新增请求', status=response.status_code)
                        raise pacing.blocked
                    if response.status_code == 429 or response.status_code >= 500:
                        if can_retry:
                            with worker_timing.wait('backoff'):
                                (pacing.wait if pacing is not None else time.sleep)(2 ** attempt * 2)
                            continue
                    if response.status_code != 200:
                        raise ProviderError("来源返回HTTP " + str(response.status_code), response.status_code)
                    if self.source_id != 'fuyao':
                        body = response.json()
                    if not isinstance(body, dict):
                        raise ValueError('来源响应格式异常')
                    if restricted and (body.get('error') or body.get('code') not in (None, 0, '0')):
                        raise ProviderError('账号小样响应未通过核验')
                    if self.source_id == "fuyao" and body.get("code") != 0:
                        code = body.get("code")
                        worker_timing.failure('provider_denied' if str(code) in ('2001', '2003', '4001') else 'provider_error')
                        if pacing is not None and str(code) in ('2001', '2003', '2004', '4001'):
                            pacing.blocked = ProviderError('来源认证、权限或限流拒绝，已停止新增板块尾部请求', code=code)
                            raise pacing.blocked
                        if (code == 4001 or str(code).startswith("5")) and can_retry:
                            with worker_timing.wait('backoff'):
                                (pacing.wait if pacing is not None else time.sleep)(2 ** attempt * 2)
                            continue
                        raise ProviderError("来源业务响应未通过（code=" + str(code) + "）", code=code)
                    if body.get("data") is None:
                        raise ProviderError("来源暂无数据，不能当作完整空结果")
                    return body
                except (httpx.HTTPError, ValueError) as error:
                    if isinstance(error, ProviderError):
                        raise
                    worker_timing.failure(_transport_failure(error))
                    if not can_retry:
                        raise ProviderError("来源连接或数据格式异常，已有限重试；请稍后再试",
                                            failure_kind=_transport_failure(error)) from None
                    with worker_timing.wait('backoff'):
                        (pacing.wait if pacing is not None else time.sleep)(2 ** attempt)
        raise ProviderError("来源请求未完成")

    def download(self, kind, target: Path, progress=None):
        if self.source_id != "fuyao":
            raise ProviderError("该来源没有通过本应用全市场批量下载验收")
        payload = self.request("/api/dump/market-dumps/" + kind + "/download-url")
        url = payload["data"].get("presigned_url")
        parsed = urlparse(url or "")
        host = parsed.hostname or ""
        if parsed.scheme != "https" or not (host == "o.thsi.cn" or host.endswith(".amazonaws.com") or host.endswith(".r2.cloudflarestorage.com")):
            raise ProviderError("下载主机不在已验收的供应商对象存储范围")
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(".partial")
        try:
            with worker_timing.wait('download'), httpx.stream("GET", url, timeout=httpx.Timeout(120, connect=15), follow_redirects=False) as response:
                if response.status_code != 200:
                    raise ProviderError("来源文件下载失败（HTTP " + str(response.status_code) + "）")
                declared = int(response.headers.get("Content-Length", 0))
                if declared > 512 * 1024 * 1024:
                    raise ProviderError("数据包超出单次下载容量限制")
                size = 0
                with temporary.open("wb") as writer:
                    for block in response.iter_bytes(1024 * 1024):
                        size += len(block)
                        if size > 512 * 1024 * 1024:
                            raise ProviderError("下载超出容量限制")
                        writer.write(block)
                        if progress:
                            progress(size, declared)
            temporary.replace(target)
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
        return {"bytes": size, "host": host, "request_id": payload.get("request_id")}
