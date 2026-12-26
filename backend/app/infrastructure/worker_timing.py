"""Bounded monotonic timing. No URLs, bodies, names or identifiers in receipts."""
from collections import Counter
from contextlib import contextmanager
from contextvars import ContextVar
import json
from time import monotonic_ns as _now, time_ns


_ACTIVE = ContextVar('worker_dispatch_timing', default=None)
_OPERATIONS = frozenset({
    'auction_snapshot', 'core_observation_sample', 'intraday_monitor',
    'intraday_snapshot', 'noon_snapshot', 'sector_charts',
})
_MARKS = frozenset({
    'before_save', 'write_locked', 'committed', 'stock_pages_ready', 'before_publish',
    'before_import', 'registered', 'quotes_ready', 'before_capture',
})
_TRACE = {
    'connection.connect_tcp': 'tcp', 'connection.start_tls': 'tls',
    'http11.receive_response_headers': 'headers', 'http11.receive_response_body': 'body',
    'http2.receive_response_headers': 'headers', 'http2.receive_response_body': 'body',
}
_FAILURES = frozenset({'connect_timeout', 'pool_timeout', 'read_timeout', 'write_timeout',
                       'network', 'transport', 'format', 'provider_denied', 'provider_error'})


class _Timing:
    def __init__(self, job_id):
        self.job_id = job_id
        self.origin = _now()
        self.started_ms = time_ns() // 1_000_000
        self.counts = Counter()
        self.durations = Counter()
        self.offsets = {}
        self._pending = {}
        self.in_request = False

    def trace(self, name, _info):
        # Only the fixed event name is used. The transport's info dictionary
        # can contain hosts, credentials, response headers and exceptions.
        try:
            event, _, phase = name.rpartition('.')
            key = _TRACE.get(event)
            if key is None or not self.in_request:
                return
            if phase == 'started':
                self._pending[key] = _now()
            elif phase in ('complete', 'failed') and key in self._pending:
                self.durations[key] += _now() - self._pending.pop(key)
                self.counts[key + '_spans'] += 1
        except Exception:
            pass  # An unsupported trace event cannot interrupt the transport.

    def receipt(self):
        return {'version': 'worker-timing-v1', 'started_ms': self.started_ms,
                'to_terminal_event_ms': (_now() - self.origin) // 1_000_000,
                'offset_ms': {key: value // 1_000_000 for key, value in self.offsets.items()},
                'total_ms': {key: value // 1_000_000 for key, value in self.durations.items()},
                'counts': dict(self.counts)}


@contextmanager
def scope(job):
    """One claimed job, including its failure handler. No extra database I/O."""
    timing = None
    try:
        kind = job.get('kind')
        operation = (json.loads(job.get('parameters_json', '{}')).get('operation')
                     if kind == 'source_check' else None)
        if kind == 'increment' or operation in _OPERATIONS:
            timing = _Timing(job['job_id'])
    except Exception:
        pass
    token = _ACTIVE.set(timing)
    try:
        yield
    finally:
        _ACTIVE.reset(token)


def details(job_id):
    timing = _ACTIVE.get()
    if timing is not None and timing.job_id == job_id:
        try:
            return {'execution': timing.receipt()}
        except Exception:
            pass
    return None


def mark(name):
    timing = _ACTIVE.get()
    if timing is not None and name in _MARKS:
        timing.offsets[name] = _now() - timing.origin


def on_request(request):
    timing = _ACTIVE.get()
    if timing is not None and timing.in_request:
        request.extensions.setdefault('trace', timing.trace)


@contextmanager
def wait(name):
    timing = _ACTIVE.get()
    if timing is None or name not in ('pacing', 'backoff', 'download'):
        yield
        return
    started = _now()
    try:
        yield
    finally:
        timing.durations[name] += _now() - started


@contextmanager
def transport():
    timing = _ACTIVE.get()
    if timing is None:
        yield
        return
    start = _now()
    timing.offsets.setdefault('first_get', start - timing.origin)
    timing.counts['get_attempts'] += 1
    timing.in_request = True
    try:
        yield
    finally:
        end = _now()
        timing.durations['get'] += end - start
        timing.offsets['last_get_end'] = end - timing.origin
        timing.in_request = False
        timing._pending.clear()


def failure(kind):
    timing = _ACTIVE.get()
    if timing is not None:
        timing.counts[kind if kind in _FAILURES else 'other'] += 1


def response(status):
    timing = _ACTIVE.get()
    if timing is not None:
        key = ('http_ok' if status == 200 else 'http_denied' if status in (401, 403, 429)
               else 'http_server' if 500 <= status < 600 else 'http_other')
        timing.counts[key] += 1
