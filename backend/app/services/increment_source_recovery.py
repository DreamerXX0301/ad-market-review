"""Delayed retries for verified Fuyao failures in a frozen main-market increment."""
from contextlib import contextmanager
from datetime import datetime
import json
import re

from app.adapters.providers import ProviderError
from app.core import connect
from .sync_clock import CHINA


MARKER = 'source_recovery_version'
VERSION = 'increment-source-recovery-v1'
WAIT = 'increment_source_retry_wait'
EXHAUSTED = 'increment_source_retry_exhausted'
DELAYS_MINUTES = (2, 5, 15)

# The cheap admission hint only honors a bounded, same-day clock. A malformed
# clock selects the row for final validation instead of leaving the session locked.
MAX_DELAY_MS = max(DELAYS_MINUTES) * 60_000
READY_SQL = f"""(j.phase != '{WAIT}' OR COALESCE((
    SELECT CASE WHEN json_type(e.details_json,'$.due_ms')='integer'
        AND e.occurred_at_ms <= ?
        AND json_extract(e.details_json,'$.due_ms') BETWEEN e.occurred_at_ms AND e.occurred_at_ms + {MAX_DELAY_MS}
        AND date(json_extract(e.details_json,'$.due_ms')/1000,'unixepoch','+8 hours')=json_extract(e.details_json,'$.target_date')
        AND json_extract(e.details_json,'$.target_date')=json_extract(j.parameters_json,'$.sync_completion_date')
        AND (j.target_date IS NULL OR j.target_date=json_extract(e.details_json,'$.target_date'))
        THEN json_extract(e.details_json,'$.due_ms') ELSE 0 END FROM job_event e
    WHERE e.job_id=j.job_id AND e.stage='{WAIT}'
    ORDER BY e.seq DESC LIMIT 1), 0) <= ?)"""


def enabled(kind, parameters):
    return (kind == 'increment' and parameters.get('source_id') == 'fuyao'
            and parameters.get(MARKER) == VERSION)


class TemporaryBatchFailure(ProviderError):
    def __init__(self, batch, target, code):
        super().__init__(f'扶摇数据源暂不可用（{code}），批次 {batch}', code=code)
        self.batch = batch
        self.target = target


@contextmanager
def classify_request(batch, target):
    try:
        yield
    except ProviderError as error:
        if target and error.status in (None, 200) and str(error.code) in ('5002', '5003'):
            raise TemporaryBatchFailure(batch, target, int(error.code)) from None
        raise


def _day(timestamp):
    return datetime.fromtimestamp(timestamp / 1000, CHINA).date().isoformat()


def _fail(connection, job, details, reason, at_ms):
    from .task_service import append_event
    explanation = {
        'attempt_limit': '三次延迟重试后来源仍不可用',
        'day_expired': '重试已超出冻结目标交易日',
        'missing_receipt': '缺少可核验的重试回执',
    }[reason]
    failure = f"扶摇返回 {details['code']}（{details['batch_key']}）。" if details else ''
    message = f'{failure}{explanation}。请在数据中心核对后手动重试。'
    connection.execute("""UPDATE job SET status='failed',phase=?,finished_at_ms=?,
        error_summary=?,lease_owner=NULL,lease_expires_at_ms=NULL WHERE job_id=?""",
        (EXHAUSTED, at_ms, message, job['job_id']))
    append_event(connection, job['job_id'], EXHAUSTED, message, 'error', {**details, 'reason': reason})


def defer(job, failure):
    """Replace only this running lease with one durable wait or terminal event."""
    from . import task_service as tasks
    from .sync_progress import chain_stop_action
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        current = connection.execute('SELECT * FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
        if (not current or current['status'] != 'running' or not job.get('lease_owner')
                or current['lease_owner'] != job['lease_owner']):
            return
        if not enabled(current['kind'], json.loads(current['parameters_json'])):
            raise failure
        if chain_stop_action(connection, current):
            return
        used = connection.execute('SELECT count(*) FROM job_event WHERE job_id=? AND stage=?',
                                  (job['job_id'], WAIT)).fetchone()[0]
        at_ms = tasks.now_ms()
        details = {'source_id': 'fuyao', 'code': failure.code, 'batch_key': failure.batch,
                   'target_date': failure.target, 'attempt': used, 'max_attempts': len(DELAYS_MINUTES)}
        if used >= len(DELAYS_MINUTES):
            _fail(connection, current, details, 'attempt_limit', at_ms)
            return
        delay = DELAYS_MINUTES[used]
        due = at_ms + delay * 60_000
        if _day(at_ms) != failure.target or _day(due) != failure.target:
            _fail(connection, current, details, 'day_expired', at_ms)
            return
        details.update(attempt=used + 1, due_ms=due)
        message = f'扶摇返回 {failure.code}，{delay} 分钟后可继续采集 {failure.batch}'
        connection.execute("""UPDATE job SET status='queued',phase=?,lease_owner=NULL,
            lease_expires_at_ms=NULL WHERE job_id=?""", (WAIT, job['job_id']))
        tasks.append_event(connection, job['job_id'], WAIT, message, 'warning', details, occurred_at_ms=at_ms)


def expire_on_claim(connection, job, at_ms):
    """Also guard a recovered lease. A later explicit resume uses its normal rules."""
    parameters = json.loads(job['parameters_json'])
    if job['phase'] != WAIT and not enabled(job['kind'], parameters):
        return False
    receipt = connection.execute("""SELECT stage,occurred_at_ms,details_json FROM job_event WHERE job_id=?
        AND stage IN (?, 'queued') ORDER BY seq DESC LIMIT 1""", (job['job_id'], WAIT)).fetchone()
    if receipt and receipt['stage'] == WAIT:
        details = verified_wait_details(connection, job, receipt, at_ms=at_ms)
        if not details:
            _fail(connection, job, {}, 'missing_receipt', at_ms)
        elif _day(at_ms) == details['target_date']:
            return False
        else:
            _fail(connection, job, details, 'day_expired', at_ms)
        return True
    if job['phase'] == WAIT:
        _fail(connection, job, {}, 'missing_receipt', at_ms)
        return True
    return False


def verified_wait_details(connection, job, receipt, *, at_ms=None):
    """Return bounded evidence for a pending wait or claim, including after a restart."""
    parameters = json.loads(job['parameters_json'])
    details = json.loads(receipt['details_json']) if receipt else None
    if not enabled(job['kind'], parameters) or not isinstance(details, dict):
        return None
    issued = receipt['occurred_at_ms']
    if at_ms is None:
        from .task_service import now_ms
        at_ms = now_ms()
    attempt, due, target = (details.get(key) for key in ('attempt', 'due_ms', 'target_date'))
    batch = details.get('batch_key')
    if (issued > at_ms or type(attempt) is not int or not 1 <= attempt <= len(DELAYS_MINUTES)
            or type(details.get('max_attempts')) is not int or details['max_attempts'] != len(DELAYS_MINUTES)
            or type(due) is not int or due != issued + DELAYS_MINUTES[attempt - 1] * 60_000
            or details.get('source_id') != 'fuyao'
            or type(details.get('code')) is not int or details['code'] not in (5002, 5003)
            or not isinstance(batch, str)):
        return None
    from app.adapters.providers import INDEX_TAIL_BATCH_VERSION
    from app.analytics.market import INDEX_NAMES
    grouped = (parameters.get('index_tail_batch') == INDEX_TAIL_BATCH_VERSION
               and batch in {'index-group-' + code + '.json' for code in INDEX_NAMES})
    if (not grouped and batch not in ('master.json', 'daily-k-10d.parquet', 'daily-k.parquet', 'adjustment-factors.parquet')
            and not re.fullmatch(r'index-[0-9]{6}\.(?:SH|SZ|BJ)\.json', batch)):
        return None
    try:
        same_day = target == parameters.get('sync_completion_date') == _day(issued) == _day(due)
    except (ValueError, OverflowError, OSError):
        return None
    if not same_day or (job['target_date'] is not None and job['target_date'] != target):
        return None
    count = connection.execute('SELECT count(*) FROM job_event WHERE job_id=? AND stage=?',
                               (job['job_id'], WAIT)).fetchone()[0]
    if count != attempt:
        return None
    return {key: details[key] for key in ('source_id', 'code', 'batch_key', 'target_date', 'attempt', 'max_attempts', 'due_ms')}
