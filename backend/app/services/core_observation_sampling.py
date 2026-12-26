"""Opt-in, quality-only minute pilot for the sole market worker.

This is not a preemptive scheduler or a trading signal engine. Only one batch of
at most five explicitly selected research candidates is requested. A missed
minute is never caught up. HTTP reads/configuration never request market data.
"""
from __future__ import annotations

from datetime import datetime, timedelta
import json
import math
import re
import time
import httpx

from fastapi import HTTPException
from app.services.queue_admission import foreground_pending
from app.infrastructure import worker_timing
from app.core import connect, digest, dumps, new_id, now_ms
from app.services import task_service as tasks
from app.services import core_observation as domain
from app.services import core_observation_manual as manual
from app.services import core_observation_hot as hot
from app.services import intraday_monitor as monitor
from app.services.increment_access import require_business_unlocked
from app.services.intraday_monitor_capture import collect_quotes
from app.services.noon_collection import CHINA
from app.services.core_observation_sample_clock import SOURCE_BOUNDARY_TOLERANCE_MS, source_clock_lower_bound

VERSION = 'core-observation-sampling-pilot-v1'
OPERATION = 'core_observation_sample'
CONFIG_KEY = 'core-observation-sampling-v1'
CALENDAR_KEY = 'core-observation-sampling-calendar-v1'
CALENDAR_AUTH_KEY = 'core-observation-calendar-authorization-v1'
CALENDAR_ATTEMPT_KEY = 'core-observation-calendar-attempt-v1'
CALENDAR_OPERATION = 'core_observation_calendar'
CALENDAR_VERSION = 'core-observation-calendar-v1'
AUTO_CALENDAR_VERSION = 'core-observation-calendar-auto-v1'
MANUAL_CALENDAR_VERSION = 'core-observation-manual-calendar-v1'
CALENDAR_VERSIONS = (CALENDAR_VERSION, AUTO_CALENDAR_VERSION, MANUAL_CALENDAR_VERSION)
MAX_STOCKS = 5
CREATION_SECONDS = 15
CAPTURE_SECONDS = 20
SLOTS = tuple(f'{m // 60:02d}:{m % 60:02d}' for start in (570, 780) for m in range(start, start + 120))
SLOT_POSITIONS = {key: i for i, key in enumerate(SLOTS)}
MANUAL_SLOTS = SLOTS[::manual.INTERVAL_MINUTES]
MANUAL_POSITIONS = {key: i for i, key in enumerate(MANUAL_SLOTS)}
_next_check = 0.0


def now_china():
    return datetime.now(CHINA)


def _local(at):
    if not isinstance(at, datetime) or at.tzinfo is None or at.utcoffset() is None:
        raise ValueError('核心采样时刻必须包含时区')
    return at.astimezone(CHINA)


def slot_at(at, *, creation=False, manual_mode=False):
    at = _local(at)
    key = at.strftime('%H:%M')
    if at.weekday() >= 5 or key not in (MANUAL_POSITIONS if manual_mode else SLOT_POSITIONS):
        return None
    scheduled = at.replace(second=0, microsecond=0)
    if not 0 <= (at - scheduled).total_seconds() < (CREATION_SECONDS if creation else CAPTURE_SECONDS):
        return None
    return {'key': key, 'scheduled_at': scheduled, 'deadline_at': scheduled + timedelta(seconds=CAPTURE_SECONDS)}


def _config(connection):
    value = monitor._json(connection, CONFIG_KEY, {'enabled': False, 'mode': 'validation_only',
        'revision': 0, 'interval_seconds': 60, 'instrument_ids': [], 'selection_mode': 'automatic_focus'})
    fields = {'enabled', 'mode', 'revision', 'interval_seconds', 'instrument_ids'}
    if (not isinstance(value, dict) or not fields <= set(value) or set(value) - fields - {'selection_mode'}
            or type(value.get('enabled')) is not bool or value.get('mode') != 'validation_only'
            or type(value.get('revision')) is not int or value['revision'] < 0
            or type(value.get('interval_seconds')) is not int or value['interval_seconds'] != 60
            or not isinstance(value.get('instrument_ids'), list) or len(value['instrument_ids']) > MAX_STOCKS
            or len(set(map(str, value['instrument_ids']))) != len(value['instrument_ids'])
            or any(not isinstance(s, str) or not monitor.SYMBOL.fullmatch(s) for s in value['instrument_ids'])
            or value.get('selection_mode', 'fixed') not in ('fixed', 'automatic_focus')
            or value.get('selection_mode') == 'automatic_focus' and value['instrument_ids']
            or value['enabled'] and value.get('selection_mode', 'fixed') == 'fixed' and not value['instrument_ids']):
        raise ValueError('核心采样配置无效；仅支持独立关闭默认的1分钟验证模式、最多5只')
    return value


def _selection_mode(config):
    # Keep legacy frozen configurations byte-for-byte comparable. An absent
    # field always means the former explicitly fixed list, never new consent.
    return config.get('selection_mode', 'fixed')


def _members(connection, config, day, *, pool=None):
    if pool is None:
        pool = {row['instrument_id']: row for row in domain.pool_at(connection, day)}
    if _selection_mode(config) == 'automatic_focus':
        assessed = domain.attention_candidates(connection, day, pool=pool)
        symbols = [row['instrument_id'] for row in assessed
            if row['scope'] == 'mainboard_core' and row.get('system_observation_priority') == 'focus'
            and row['lifecycle'] not in ('negative_feedback', 'ebb', 'archived')][:MAX_STOCKS]
    else:
        symbols = config['instrument_ids']
    selected = []
    for symbol in symbols:
        row = pool.get(symbol)
        if not row or row['scope'] != 'mainboard_core' or row['lifecycle'] == 'archived':
            raise ValueError('核心分钟验证只接受当日已知且未归档的主板研究候选；名单不会自动替换')
        selected.append({key: row[key] for key in ('candidate_id', 'instrument_id', 'revision', 'scope', 'lifecycle')})
    return selected


def _selection_projection(connection, config, day):
    pool = {row['instrument_id']: row for row in domain.pool_at(connection, day)}
    try:
        members = _members(connection, config, day, pool=pool)
    except ValueError as error:
        return {'selection_mode': _selection_mode(config), 'selection_date': day,
            'selection_state': 'blocked', 'selection_reason': str(error),
            'effective_instrument_ids': [], 'selection_members': []}
    automatic = _selection_mode(config) == 'automatic_focus'
    assessed = domain.attention_candidates(connection, day, pool=pool) if automatic else []
    included = {m['instrument_id'] for m in members}
    exclusions = [{'instrument_id':p['instrument_id'], 'reason':
        '分钟采样上限5只，按修复、加速、结构保持顺序跟随；仍保留重点评估。' if p.get('system_observation_priority')=='focus' else
        '风险跟踪，等待独立修复后重新评估。' if p.get('attention_assessment',{}).get('state')=='risk' else
        '候选等待系统核验，尚未取得重点条件。'} for p in assessed if p['instrument_id'] not in included]
    return {'selection_mode': _selection_mode(config), 'selection_date': day,
        'selection_state': 'ready' if automatic and members else 'waiting_pool' if automatic else 'fixed',
        'selection_reason': ('自动跟随当前主板重点，纳入、降级与退出在下一采样档重新冻结；无需逐只开启。' if members else
            '当前没有系统主板重点，保持待命；出现有据重点后自动纳入，不发送空名单请求。') if automatic else '沿用原固定验证名单；不会自动扩大旧授权。',
        'selection_exclusions':exclusions,
        'excluded_focus_count':sum(p.get('system_observation_priority')=='focus' and p['instrument_id'] not in included for p in assessed),
        'effective_instrument_ids': [m['instrument_id'] for m in members],
        'selection_members': [{**m, 'name': pool[m['instrument_id']]['name']} for m in members]}


def _calendar(connection, day, *, include_closed=False, fallback_since=None):
    # No slow calendar request in the protected minute fast path. Missing
    # receipts block this pilot; the existing authorized worker may prewarm it.
    from app.services.intraday_service import AUTOMATION_CALENDAR_KEY
    from app.services.automatic_tasks import CALENDAR_KEY as AUTOMATIC_CALENDAR_KEY
    fallback = None
    for key in (CALENDAR_KEY, monitor.CALENDAR_KEY, AUTOMATION_CALENDAR_KEY, AUTOMATIC_CALENDAR_KEY):
        receipt = monitor._json(connection, key, {})
        if not isinstance(receipt, dict):
            continue
        receipt_day, days = receipt.get('date'), receipt.get('days')
        if receipt_day != day and (fallback_since is None or not monitor._day(receipt_day)
                or not fallback_since <= receipt_day < day):
            continue
        if (receipt.get('state') != 'ready'
                or receipt.get('source_id') != 'fuyao' or not isinstance(days, list) or not 0 < len(days) <= 4096
                or not all(monitor._day(d) for d in days) or days != sorted(set(days))
                or not days[0] <= day <= days[-1] or not isinstance(receipt.get('source_sha256'), str)
                or not re.fullmatch(r'[a-f0-9]{64}', receipt['source_sha256'])):
            continue
        # An explicit verified closed receipt must not fall through to an
        # older conflicting cache that happens to list today as open.
        if receipt_day == day:
            return receipt if day in days or include_closed else None
        if fallback is None or receipt_day > fallback['date']:
            fallback = receipt
    return fallback if fallback and (day in fallback['days'] or include_closed) else None


def _source_signature(connection):
    profile = connection.execute("SELECT enabled,credential_ref FROM provider_connection WHERE connection_id='fuyao'").fetchone()
    return digest({'profile': list(profile) if profile else None,
        'revision': monitor._json(connection, 'source-credential-revision:fuyao', 'legacy')})


def _calendar_config_matches(connection, current, frozen):
    if current == frozen:
        return True
    # The new UI default is not a stored authorization. A legacy, explicitly
    # prepared calendar may have frozen the former absent/disabled default;
    # keep that exact task usable without rewriting its parameters or widening
    # it to quotes. Any stored setting, enabled config or revision still wins.
    return (isinstance(frozen, dict) and 'selection_mode' not in frozen
        and current.get('selection_mode') == 'automatic_focus' and current.get('enabled') is False
        and current.get('revision') == 0 and current.get('instrument_ids') == []
        and {k:v for k,v in current.items() if k != 'selection_mode'} == frozen
        and connection.execute('SELECT 1 FROM platform_setting WHERE key=?', (CONFIG_KEY,)).fetchone() is None)


def prepare_calendar(payload):
    """Explicit HTTP intent only registers work; never performs a source GET."""
    if (not isinstance(payload, dict) or set(payload) != {'expected_revision'}
            or type(payload.get('expected_revision')) is not int or payload['expected_revision'] < 0):
        raise HTTPException(422, '准备今日验证日历只接受当前expected_revision，不接受历史日期或隐式开启')
    observed = _local(now_china())
    if observed.weekday() >= 5 or observed.strftime('%H:%M') >= '15:00':
        raise HTTPException(409, '仅当日收盘前显式准备验证日历，不补历史或次日授权')
    day = observed.date().isoformat()
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        config = _config(connection)
        if config['revision'] != payload['expected_revision']:
            raise HTTPException(409, '核心验证配置已变化，请重新读取')
        allowed, reason = monitor._preconditions(connection, observed)
        if not allowed:
            raise HTTPException(409, reason)
        auth = monitor._json(connection, CALENDAR_AUTH_KEY, {})
        prior = connection.execute('SELECT * FROM job WHERE job_id=?', (auth.get('job_id'),)).fetchone()
        if prior and prior['status'] in ('queued', 'running') and auth.get('date') == day:
            identifier = prior['job_id']
        else:
            if foreground_pending(connection):
                raise HTTPException(409, '唯一worker已有任务，空闲后再显式准备；不叠加慢日历任务')
            attempted = monitor._json(connection, CALENDAR_ATTEMPT_KEY, {})
            if attempted.get('date') == day and attempted.get('attempted') and not _calendar(connection, day, include_closed=True):
                raise HTTPException(409, '今日日历来源尝试授权已使用且未就绪；不再次联网，下一交易日需重新明确准备')
            identifier = new_id('job')
            deadline = min(observed + timedelta(seconds=30), observed.replace(hour=15, minute=0, second=0, microsecond=0))
            params = {'operation': CALENDAR_OPERATION, 'version': CALENDAR_VERSION, 'date': day,
                'created_at_ms': int(observed.timestamp() * 1000), 'deadline_at_ms': int(deadline.timestamp() * 1000),
                'config': config, 'head': monitor._head(connection), 'source_signature': _source_signature(connection)}
            connection.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,target_date,requested_by,
                parameters_json,parameters_hash,status,planned_batches,created_at_ms)
                VALUES(?,?,?,'source_check',?,'manual',?,?,'queued',100,?)''',
                (identifier, 'core-observation-calendar:' + identifier, digest(params), day, dumps(params), digest(params), now_ms()))
            monitor._save(connection, CALENDAR_AUTH_KEY, {'date': day, 'job_id': identifier,
                'parameters_hash': digest(params), 'state': 'queued'})
            tasks.append_event(connection, identifier, 'queued', '已显式登记今日验证日历准备；不采股票、不打开分钟开关')
    return tasks.task_view(identifier)


def calendar_committed(connection, job):
    receipt = monitor._json(connection, CALENDAR_KEY, {})
    params = json.loads(job['parameters_json'])
    return (receipt.get('job_id') == job['job_id'] and receipt.get('date') == params.get('date')
        and receipt.get('state') == 'ready' and isinstance(receipt.get('source_sha256'), str)
        and len(receipt['source_sha256']) == 64 and isinstance(receipt.get('days'), list))


def stop_calendar(connection, job, reason):
    auth = monitor._json(connection, CALENDAR_AUTH_KEY, {})
    if auth.get('job_id') == job['job_id']:
        monitor._save(connection, CALENDAR_AUTH_KEY, {**auth, 'state': 'stopped', 'reason': reason})


def claim_calendar_rejection(connection, job, *, at_ms):
    try:
        params = json.loads(job['parameters_json'])
        auth = monitor._json(connection, CALENDAR_AUTH_KEY, {})
        automatic = params.get('version') != CALENDAR_VERSION
        manual_mode = params.get('version') == MANUAL_CALENDAR_VERSION
        if (job['kind'] != 'source_check' or job['requested_by'] != ('automatic' if automatic else 'manual')
                or params.get('operation') != CALENDAR_OPERATION or params.get('version') not in CALENDAR_VERSIONS
                or job['parameters_hash'] != digest(params) or auth.get('parameters_hash') != digest(params)
                or auth.get('job_id') != job['job_id'] or auth.get('date') != params.get('date')
                or job['target_date'] != params.get('date') or auth.get('state') not in ('queued', 'running')
                or type(params.get('created_at_ms')) is not int or type(params.get('deadline_at_ms')) is not int
                or not 0 < params['deadline_at_ms'] - params['created_at_ms'] <= 30_000):
            return '日历准备缺少原显式授权或冻结参数不一致'
        observed = datetime.fromtimestamp(at_ms / 1000, CHINA)
        if (not params['created_at_ms'] <= at_ms < params['deadline_at_ms']
                or observed.date().isoformat() != params['date'] or observed.weekday() >= 5
                or observed.strftime('%H:%M') >= '15:00'):
            return '日历准备已错过原当日有界窗口，不自动继续或跨日补跑'
        if manual_mode:
            current = manual.calendar_config(connection)
            authorized = any(current[key] and params['config'][key] and current[key.replace('_enabled', '_revision')]
                == params['config'][key.replace('_enabled', '_revision')] for key in ('sampling_enabled', 'auction_enabled'))
            auto = (current['sampling_enabled'] and params['config']['sampling_enabled']
                and current['sampling_revision'] == params['config']['sampling_revision']
                and manual.policy(connection, current['sampling_revision'])['include_hot'])
            allowed_config = authorized and (auto or bool(manual.pool(connection)['items']))
        else:
            allowed_config = _calendar_config_matches(connection, _config(connection), params['config'])
            if automatic:
                allowed_config = allowed_config and params['config'].get('selection_mode') == 'automatic_focus' and params['config']['enabled']
        if automatic and observed.strftime('%H:%M') < '08:30':
            return '自动日历准备已离开授权窗口'
        if (not allowed_config or monitor._head(connection) != params['head']
                or _source_signature(connection) != params['source_signature']):
            return '日历准备期间来源、核心设置或已发布代际已变化'
        allowed, reason = monitor._preconditions(connection, observed)
        if not allowed:
            return reason
    except (KeyError, TypeError, ValueError):
        return '日历准备原授权证据无效'
    return None


def execute_calendar(job):
    """One short-stage-timeout request, outside all SQLite write transactions.

    httpx stage timeouts are not a hard wall-clock interruption. Guards reject
    late results; this does not make the sole worker preemptible.
    """
    params = json.loads(job['parameters_json'])
    def guard(connection=None):
        def check(current):
            leased = current.execute('SELECT status,lease_owner,parameters_hash FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
            if not job.get('lease_owner') or not leased or leased['status'] != 'running' or leased['lease_owner'] != job['lease_owner']:
                raise tasks.TaskCancelled()
            if leased['parameters_hash'] != digest(params):
                raise ValueError('日历准备任务数据库冻结参数已变化')
            require_business_unlocked(current)
            reason = claim_calendar_rejection(current, job, at_ms=int(now_china().timestamp() * 1000))
            if reason:
                raise ValueError(reason)
        if connection is not None:
            return check(connection)
        with connect() as current:
            check(current)
    guard()
    if params.get('operation') != CALENDAR_OPERATION or params.get('version') not in CALENDAR_VERSIONS:
        raise ValueError('日历准备版本不受支持')
    with connect() as connection:
        ready = _calendar(connection, params['date'], include_closed=True)
    try:
        receipt = dict(ready) if ready else None
        if receipt is None:
            # Persist before transport: a crash or denied source never grants
            # another request to a recovered task or a second explicit click.
            with connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                guard(connection)
                attempted = monitor._json(connection, CALENDAR_ATTEMPT_KEY, {})
                if attempted.get('date') == params['date'] and attempted.get('attempted'):
                    raise ValueError('今天日历来源请求已使用，不重复或重试')
                monitor._save(connection, CALENDAR_ATTEMPT_KEY, {'date': params['date'], 'job_id': job['job_id'],
                    'attempted': True, 'request_count': 0, 'reservation': 'consumed_before_transport'})
            from app.services.source_service import client
            from app.services.noon_collection import canonical, contains_secret, items, trading_days
            adapter = client('fuyao')
            timeout = httpx.Timeout(5.)
            attempts = 0
            def before_attempt():
                nonlocal attempts
                guard()
                if attempts:
                    raise ValueError('日历准备仅允许一次实际来源请求')
                with connect() as connection:
                    connection.execute('BEGIN IMMEDIATE')
                    guard(connection)
                    monitor._save(connection, CALENDAR_ATTEMPT_KEY, {'date': params['date'], 'job_id': job['job_id'],
                        'attempted': True, 'request_count': 1, 'reservation': 'transport_attempt_started'})
                guard()
                remaining = (params['deadline_at_ms'] - int(now_china().timestamp() * 1000)) / 1000
                for part in ('connect', 'read', 'write', 'pool'):
                    setattr(timeout, part, min(5., remaining))
                attempts += 1
            body = adapter.request('/api/a-share/calendar/trading-days', before_attempt=before_attempt, max_attempts=1, timeout=timeout)
            guard()
            if contains_secret(body, getattr(adapter, 'key', None)):
                raise ValueError('日历来源疑似回显凭据，不保存响应')
            encoded = canonical(body)
            rows = items(body)
            if (len(encoded) > 256 * 1024 or not isinstance(body, dict) or type(body.get('code')) is not int or body['code'] != 0
                    or rows is None or not 0 < len(rows) <= 4096):
                raise ValueError('日历来源业务码、结构或容量未通过核验')
            days = trading_days(body)
            if not days or not days[0] <= params['date'] <= days[-1]:
                raise ValueError('日历来源范围未覆盖今日，不能推定今日交易或休市')
            receipt = {'date': params['date'], 'state': 'ready', 'source_id': 'fuyao', 'days': days,
                'source_sha256': digest(body), 'source_payload': body, 'received_at_ms': int(now_china().timestamp() * 1000),
                'source_time_ms': None, 'request_count': attempts, 'is_trading_day': params['date'] in days}
        receipt.update(job_id=job['job_id'], preparation_version=params['version'], reused=bool(ready))
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            guard(connection)
            monitor._save(connection, CALENDAR_KEY, receipt)
            auth = monitor._json(connection, CALENDAR_AUTH_KEY, {})
            monitor._save(connection, CALENDAR_AUTH_KEY, {**auth, 'state': 'ready'})
            # The current-day pointer will advance tomorrow. Keep this exact
            # accepted receipt with its original job so a standard SQLite
            # backup still contains the evidence behind historical samples.
            tasks.append_event(connection, job['job_id'], 'core_calendar_receipt',
                '本次验证日历回执及来源证据已留存；不授予分钟采样开关', details={'calendar': receipt})
        tasks.finish(job['job_id'], 'succeeded', '今日验证日历已准备；未采股票，分钟开关保持原值', lease_owner=job.get('lease_owner'))
    except (tasks.TaskCancelled, tasks.TaskPaused):
        raise
    except Exception:
        with connect() as connection:
            stop_calendar(connection, job, '本次日历准备未完成，未自动重试或启用分钟')
        raise


def _tick_calendar_automatic(observed, *, manual_mode=False):
    """Global opt-in authorizes one bounded current-day calendar preparation.

    Read/configuration never call this hook. Existing attempts, cancellations,
    failures and expired jobs consume the day's automatic registration; only a
    new explicit prepare action can override an unattempted stopped job.
    """
    if observed.weekday() >= 5 or not '08:30' <= observed.strftime('%H:%M') < '15:00':
        return None
    day = observed.date().isoformat()
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        if manual_mode:
            config = manual.calendar_config(connection)
            if not (config['sampling_enabled'] or config['auction_enabled']):
                return None
            if not (manual.pool(connection)['items'] or config['sampling_enabled']
                    and manual.policy(connection, config['sampling_revision'])['include_hot']):
                return None
        else:
            config = _config(connection)
            if not config['enabled'] or _selection_mode(config) != 'automatic_focus':
                return None
        require_business_unlocked(connection)
        if foreground_pending(connection):
            return None
        if _calendar(connection, day, include_closed=True):
            return None
        auth = monitor._json(connection, CALENDAR_AUTH_KEY, {})
        attempt = monitor._json(connection, CALENDAR_ATTEMPT_KEY, {})
        if auth.get('date') == day or attempt.get('date') == day and attempt.get('attempted'):
            return None
        if connection.execute("SELECT 1 FROM job WHERE kind='source_check' AND target_date=? AND json_extract(parameters_json,'$.operation')=? LIMIT 1", (day, CALENDAR_OPERATION)).fetchone():
            return None
        allowed, _reason = monitor._preconditions(connection, observed)
        head = monitor._head(connection)
        if not allowed or head['business_date'] >= day:
            return None
        current = _local(now_china())
        if current.date().isoformat() != day or not '08:30' <= current.strftime('%H:%M') < '15:00':
            return None
        identifier = new_id('job')
        deadline = min(current + timedelta(seconds=30), current.replace(hour=15, minute=0, second=0, microsecond=0))
        params = {'operation': CALENDAR_OPERATION, 'version': MANUAL_CALENDAR_VERSION if manual_mode else AUTO_CALENDAR_VERSION, 'date': day,
            'created_at_ms': int(current.timestamp() * 1000), 'deadline_at_ms': int(deadline.timestamp() * 1000),
            'config': config, 'head': head, 'source_signature': _source_signature(connection)}
        connection.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,target_date,requested_by,
            parameters_json,parameters_hash,status,planned_batches,created_at_ms)
            VALUES(?,?,?,'source_check',?,'automatic',?,?,'queued',100,?)''',
            (identifier, 'core-observation-calendar-auto:' + day, digest(params), day, dumps(params), digest(params), now_ms()))
        monitor._save(connection, CALENDAR_AUTH_KEY, {'date': day, 'job_id': identifier,
            'parameters_hash': digest(params), 'state': 'queued', 'selection_mode': 'manual_pool' if manual_mode else 'automatic_focus'})
        tasks.append_event(connection, identifier, 'queued', '按已保存的全局自动观察授权准备当日日历；不补历史、不单独开启股票')
    return identifier


def _market_preflight(connection, at):
    allowed, reason = monitor._preconditions(connection, at)
    if not allowed:
        raise ValueError(reason)
    day = at.date().isoformat()
    receipt = _calendar(connection, day)
    if not receipt:
        if _calendar(connection, day, include_closed=True):
            raise ValueError('来源正式日历已核验今天非交易日，不启动核心分钟验证')
        raise ValueError('当天正式交易日历未核验；分钟快路径不联网补日历，不补采错过时段')
    position = receipt['days'].index(day)
    head = monitor._head(connection)
    if not position or head['business_date'] != receipt['days'][position - 1]:
        raise ValueError('严格前一市场交易日行情尚未发布，核心验证不启动')
    return head, receipt


def _preflight(connection, at, config):
    head, receipt = _market_preflight(connection, at)
    members = _members(connection, config, at.date().isoformat())
    if not members:
        raise ValueError('系统主板重点池为空，自动观察保持待命；无需逐只开启，不发送空名单请求')
    return head, receipt, members


def acceptance():
    return {'state': 'not_live_validated', 'mode': 'validation_only', 'minute_signals_verified': False,
        'non_preemptive_worker': True, 'soft_confirmation_enabled': False,
        'reason': '仅采样质量与连续批次验证；长任务不可抢占，不能保证每分钟到达，不生成参与或弱转强信号',
        'interval_seconds': 60, 'creation_window_seconds': CREATION_SECONDS, 'capture_window_seconds': CAPTURE_SECONDS,
        'slots': len(SLOTS), 'max_stocks': MAX_STOCKS, 'max_quote_requests_per_slot': 1,
        'source_clock': '来源批次、本机接收与单股时刻分别保留；单股时刻缺失不补造',
        'must_measure': ['schedule_lag_ms', 'provider_elapsed_ms', 'source_age_ms', 'persistence_elapsed_ms', 'missed_slots', 'rate_limits']}


def read_settings():
    with connect() as connection:
        connection.execute('BEGIN')
        config = _config(connection)
        selection = _selection_projection(connection, config, domain.today())
    return {**config, **selection, 'acceptance': acceptance()}


def save_settings(payload):
    expected = {'expected_revision', 'enabled', 'mode', 'instrument_ids'}
    if (not isinstance(payload, dict) or not expected <= set(payload) or set(payload) - expected - {'selection_mode'}
            or type(payload.get('expected_revision')) is not int or payload['expected_revision'] < 0
            or type(payload.get('enabled')) is not bool or payload.get('mode') != 'validation_only'
            or not isinstance(payload.get('instrument_ids'), list) or len(payload['instrument_ids']) > MAX_STOCKS
            or len(set(map(str, payload['instrument_ids']))) != len(payload['instrument_ids'])
            or payload.get('selection_mode', 'fixed') not in ('fixed', 'automatic_focus')):
        raise HTTPException(422, '需要完整核心验证开关、当前版本及最多5只去重名单；不支持生产模式或改动60秒间隔')
    for symbol in payload['instrument_ids']:
        if domain.symbol_scope(symbol) != 'mainboard_core':
            raise HTTPException(422, '创业板套利与主板核心分开；本分钟验证仅接受主板核心')
    automatic = payload.get('selection_mode') == 'automatic_focus'
    if automatic and payload['instrument_ids']:
        raise HTTPException(422, '自动模式跟随系统重点，instrument_ids必须为空，不接受逐只指定名单')
    if payload['enabled'] and not automatic and not payload['instrument_ids']:
        raise HTTPException(422, '启用核心验证至少选择1只、最多5只研究候选')
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        old = _config(connection)
        if old['revision'] != payload['expected_revision']:
            raise HTTPException(409, '核心验证配置已变化，请重新读取')
        new = {key: payload[key] for key in ('enabled', 'mode', 'instrument_ids')}
        if 'selection_mode' in payload:
            new['selection_mode'] = payload['selection_mode']
        new.update(revision=old['revision'], interval_seconds=60)
        if new['enabled']:
            allowed, reason = monitor._preconditions(connection, now_china())
            if not allowed:
                raise HTTPException(409, reason)
            try:
                _members(connection, new, now_china().date().isoformat())
            except ValueError as error:
                raise HTTPException(409, str(error)) from error
        if old != new:
            new['revision'] += 1
            monitor._save(connection, CONFIG_KEY, new)
        selection = _selection_projection(connection, new, domain.today())
    return {**new, **selection, 'acceptance': acceptance()}


def evaluate_sample(quote, previous=None, *, trade_date, slot_key, scheduled_at_ms, deadline_at_ms,
                    config_revision, plan_signature, version=VERSION):
    """Pure freshness/continuity reducer; deliberately never confirms a trade.

    Distinct batch timestamps prove distinct source responses, not a continuous
    per-security trade path. Invalid, duplicate and missing samples break the
    soft continuity; a retained high-water mark rejects replay after a gap.
    """
    positions = MANUAL_POSITIONS if version == manual.SAMPLE_VERSION else SLOT_POSITIONS
    if (slot_key not in positions or type(config_revision) is not int or config_revision < 1
            or not isinstance(plan_signature, str) or not plan_signature
            or type(scheduled_at_ms) is not int or type(deadline_at_ms) is not int
            or deadline_at_ms - scheduled_at_ms != CAPTURE_SECONDS * 1000):
        raise ValueError('核心验证冻结时段或规则身份无效')
    scheduled = datetime.fromtimestamp(scheduled_at_ms / 1000, CHINA)
    if scheduled.date().isoformat() != trade_date or scheduled.strftime('%H:%M') != slot_key or scheduled.second or scheduled.microsecond:
        raise ValueError('核心验证日期与分钟时段不一致')
    # Provider batch clocks have second precision and may trail the minute
    # boundary slightly. Never borrow auction/lunch clocks into a new session.
    source_lower = source_clock_lower_bound(scheduled_at_ms)
    quote = quote if isinstance(quote, dict) else {}
    previous = previous if isinstance(previous, dict) else {}
    source = quote.get('source_id', 'fuyao')
    same = (previous.get('trade_date') == trade_date and previous.get('instrument_id') == quote.get('instrument_id')
            and previous.get('source_id') == source)
    prior = previous if same else {}
    fingerprint = digest({k: quote.get(k) for k in ('instrument_id', 'source_id', 'price_basis',
        'latest_price', 'change_pct', 'open', 'high', 'low', 'volume', 'turnover', 'previous_close', 'quote_time_ms')})
    stamp, received, own = (quote.get(k) for k in ('source_time_ms', 'received_at_ms', 'quote_time_ms'))
    reason = None
    if (quote.get('valid') is not True or quote.get('trade_date') != trade_date or quote.get('price_basis') != 'none'
            or not isinstance(quote.get('instrument_id'), str) or not (manual.STOCK_CODE if version in manual.SAMPLE_VERSIONS else monitor.SYMBOL).fullmatch(quote['instrument_id'])
            or not isinstance(source, str) or not source
            or type(quote.get('latest_price')) not in (int, float) or not math.isfinite(quote['latest_price']) or quote['latest_price'] <= 0):
        reason = 'invalid_quote'
    elif type(stamp) is not int or type(received) is not int:
        reason = 'missing_source_clock'
    elif not scheduled_at_ms <= received < deadline_at_ms:
        reason = 'outside_capture_window'
    elif not source_lower <= stamp < deadline_at_ms or stamp > received + SOURCE_BOUNDARY_TOLERANCE_MS:
        reason = 'stale_or_future_source'
    elif own is not None and (type(own) is not int or not source_lower <= own < deadline_at_ms
            or own > min(stamp, received) + SOURCE_BOUNDARY_TOLERANCE_MS):
        reason = 'stale_or_invalid_security_clock'
    elif type(prior.get('last_source_time_ms')) is int and stamp <= prior['last_source_time_ms']:
        reason = 'same_time_conflict' if stamp == prior['last_source_time_ms'] and fingerprint != prior.get('last_sample_fingerprint') else 'duplicate_or_reordered_source'
    valid = reason is None
    continuous = (valid and prior.get('valid') is True and prior.get('config_revision') == config_revision
        and prior.get('plan_signature') == plan_signature and prior.get('slot_key') in positions
        and positions[slot_key] == positions[prior['slot_key']] + 1 and slot_key != '13:00')
    return {'version': version, 'trade_date': trade_date, 'slot_key': slot_key,
        'instrument_id': quote.get('instrument_id'), 'source_id': source, 'config_revision': config_revision,
        'plan_signature': plan_signature, 'valid': valid, 'reason': reason,
        'continuity': 'continuous_batch_samples' if continuous else 'reseeded' if valid else 'unknown',
        'distinct_batch_samples': prior.get('distinct_batch_samples', 0) + 1 if continuous else 1 if valid else 0,
        'last_source_time_ms': stamp if valid else prior.get('last_source_time_ms'),
        'last_sample_fingerprint': fingerprint if valid else prior.get('last_sample_fingerprint'),
        'source_time_ms': stamp, 'received_at_ms': received, 'quote_time_ms': own,
        'clock_quality': 'unknown' if not valid else 'security_time' if own is not None else 'batch_time_only',
        'source_age_ms': received - stamp if type(received) is int and type(stamp) is int else None,
        'signal_status': 'not_evaluated', 'minute_signals_verified': False}


def tick_automatic(*, at=None, monotonic=None, manual_mode=False):
    """Idle-worker hook only; never preempts or stacks behind an active task."""
    global _next_check
    clock = time.monotonic() if monotonic is None else monotonic
    if clock < _next_check:
        return None
    _next_check = clock + 2
    observed = _local(at or now_china())
    calendar_job = _tick_calendar_automatic(observed, manual_mode=True) if manual_mode else _tick_calendar_automatic(observed)
    if calendar_job:
        return calendar_job
    return register_due_sample(observed, manual_mode=manual_mode)


def register_due_sample(observed, *, manual_mode):
    """Freeze only the current quote slot, using the already verified day calendar."""
    slot = slot_at(observed, creation=True)
    if not slot:
        return None
    day = observed.date().isoformat()
    version, roster = VERSION, None
    if manual_mode:
        # 本地收盘原件和题材按需读取，写事务只复核原授权、代际、时限和当档唯一性。
        with connect() as connection:
            prepared = manual.switch(connection, 'sampling')
            if not prepared['enabled']:
                return None
            plan = manual.policy(connection, prepared['revision'])
            version = manual.MINUTE_VERSION if plan['interval_minutes'] == 1 else manual.SAMPLE_VERSION
            if version == manual.SAMPLE_VERSION and slot['key'] not in MANUAL_POSITIONS:
                return None
            if manual.stopped(connection, day) or connection.execute(
                    'SELECT 1 FROM core_observation_sample_batch WHERE trade_date=? AND slot_key=?',
                    (day, slot['key'])).fetchone():
                return None
            if plan['include_hot']:
                if foreground_pending(connection):
                    return None
                require_business_unlocked(connection)
                try:
                    basis, _ = _market_preflight(connection, observed)
                    roster = hot.prepare(connection, day, observed, basis, prepared['revision'])
                except ValueError:
                    return None
                if roster is None:
                    return None
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        config = manual.switch(connection, 'sampling') if manual_mode else _config(connection)
        if not config['enabled'] or foreground_pending(connection):
            return None
        require_business_unlocked(connection)
        if connection.execute('SELECT 1 FROM core_observation_sample_batch WHERE trade_date=? AND slot_key=?', (day, slot['key'])).fetchone():
            return None
        try:
            if manual_mode:
                head, calendar = _market_preflight(connection, observed)
                if (prepared != config or manual.stopped(connection, day)
                        or roster and roster['head'] != head):
                    return None
                frozen = hot.merge(manual.pool(connection), roster)
                if roster:
                    actual = _local(now_china())
                    if actual < observed or slot_at(actual, creation=True) != slot:
                        return None
                    hot.freeze(connection, roster, at=actual, observed=observed)
                members = frozen['items']
                if not members:
                    return None
            else:
                head, calendar, members = _preflight(connection, observed, config)
        except ValueError:
            return None
        current = _local(now_china())
        if slot_at(current, creation=True, manual_mode=version == manual.SAMPLE_VERSION) != slot:
            return None
        batch_id, job_id = new_id('core-sample'), new_id('job')
        params = {'operation': OPERATION, 'version': version, 'batch_id': batch_id, 'date': day,
            'slot_key': slot['key'], 'scheduled_at_ms': int(slot['scheduled_at'].timestamp() * 1000),
            'deadline_at_ms': int(slot['deadline_at'].timestamp() * 1000), 'config': config, 'head': head,
            'members': members, 'plan_signature': digest(members), 'calendar_sha256': calendar['source_sha256'],
            'source_signature': _source_signature(connection)}
        if manual_mode:
            position = calendar['days'].index(day)
            if roster:
                params['hot_roster_id'] = roster['roster_id']
            params.update(groups=frozen['groups'], pool_revision=frozen['revision'],
                prior_days=calendar['days'][max(0, position - 6):position],
                support=manual.freeze_support(connection, members, timestamp=int(current.timestamp() * 1000)))
        request_key = f'core-observation-sample:{day}:{slot["key"]}'
        if connection.execute('SELECT 1 FROM job WHERE request_key=?', (request_key,)).fetchone():
            return None
        connection.execute('''INSERT INTO job(job_id,request_key,logical_key,kind,target_date,requested_by,
            parameters_json,parameters_hash,status,planned_batches,created_at_ms)
            VALUES(?,?,?,'source_check',?,'automatic',?,?,'queued',100,?)''',
            (job_id, request_key, digest(params), day, dumps(params), digest(params), now_ms()))
        connection.execute('''INSERT INTO core_observation_sample_batch(batch_id,job_id,trade_date,slot_key,
            scheduled_at_ms,deadline_at_ms,config_revision,requested_count,status,sampling_version) VALUES(?,?,?,?,?,?,?,?,'queued',?)''',
            (batch_id, job_id, day, slot['key'], params['scheduled_at_ms'], params['deadline_at_ms'], config['revision'], len(members), version))
        tasks.append_event(connection, job_id, 'queued', '已冻结本档核心观察股票及分组' if manual_mode else '核心一分钟验证已冻结；仅验证采样，不生成交易信号')
    return job_id


def _guard(connection, job, params, *, window=True):
    leased = connection.execute('SELECT status,lease_owner,parameters_hash FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
    if not job.get('lease_owner') or not leased or leased['status'] != 'running' or leased['lease_owner'] != job.get('lease_owner'):
        raise tasks.TaskCancelled()
    if leased['parameters_hash'] != digest(params):
        raise ValueError('核心采样任务冻结参数不一致')
    require_business_unlocked(connection)
    manual_mode = params['version'] in manual.SAMPLE_VERSIONS
    config = manual.switch(connection, 'sampling') if manual_mode else _config(connection)
    if config != params['config'] or not config['enabled'] or monitor._head(connection) != params['head']:
        raise ValueError('核心验证配置或已发布代际已变化，本轮不发布旧结果')
    if 'source_signature' in params and params['source_signature'] != _source_signature(connection):
        raise ValueError('核心采样来源授权已变化，本轮不发布旧结果')
    if manual_mode and manual.stopped(connection, params['date']):
        raise ValueError(manual.DAY_STOP)
    if not manual_mode and _members(connection, config, params['date']) != params['members']:
        raise ValueError('核心候选研究修订已变化，本轮不发布旧结果')
    calendar = _calendar(connection, params['date'])
    if not calendar or calendar['source_sha256'] != params['calendar_sha256']:
        raise ValueError('原交易日历证据已变化')
    current = _local(now_china())
    if current.date().isoformat() != params['date']:
        raise ValueError('核心验证不跨日补采')
    if window and not params['scheduled_at_ms'] <= int(current.timestamp() * 1000) < params['deadline_at_ms']:
        raise ValueError('核心验证分钟窗口已错过，不追赶补采')


def claim_rejection(connection, job, *, at_ms):
    """SQLite-only admission, called inside the ordinary task lease transaction.

    The public generic task creator cannot authorize this operation. Only a
    matching batch registered by tick_automatic is eligible, in its original
    minute and with the original research/configuration/calendar freeze.
    """
    try:
        params = json.loads(job['parameters_json'])
        if (job['kind'] != 'source_check' or job['requested_by'] != 'automatic'
                or params.get('operation') != OPERATION or params.get('version') not in (VERSION, *manual.SAMPLE_VERSIONS)
                or job['parameters_hash'] != digest(params)):
            return '核心采样缺少唯一worker登记授权或原冻结参数不一致'
        batch = connection.execute('SELECT * FROM core_observation_sample_batch WHERE job_id=?', (job['job_id'],)).fetchone()
        if (not batch or batch['batch_id'] != params['batch_id'] or batch['status'] != 'queued'
                or batch['sampling_version'] != params['version'] or job['target_date'] != params['date']
                or (batch['trade_date'], batch['slot_key'], batch['scheduled_at_ms'], batch['deadline_at_ms'], batch['config_revision'], batch['requested_count']) !=
                (params['date'], params['slot_key'], params['scheduled_at_ms'], params['deadline_at_ms'], params['config']['revision'], len(params['members']))
                or job['request_key'] != f'core-observation-sample:{params["date"]}:{params["slot_key"]}'):
            return '核心分钟批次不存在、已执行或登记身份不一致'
        if not params['scheduled_at_ms'] <= at_ms < params['deadline_at_ms']:
            return '核心分钟窗口已错过，不恢复旧档或追赶补采'
        observed = datetime.fromtimestamp(at_ms / 1000, CHINA)
        manual_mode = params['version'] in manual.SAMPLE_VERSIONS
        slot = slot_at(observed, manual_mode=params['version'] == manual.SAMPLE_VERSION)
        if not slot or slot['key'] != params['slot_key'] or observed.date().isoformat() != params['date']:
            return '核心采样不是原合法分钟'
        config = manual.switch(connection, 'sampling') if manual_mode else _config(connection)
        if config != params['config'] or not config['enabled']:
            return '原核心采样开关或配置版本已变化'
        if manual_mode:
            head, calendar = _market_preflight(connection, observed)
            saved = connection.execute('SELECT payload_json FROM core_manual_pool_revision WHERE revision=?',
                (params['pool_revision'],)).fetchone()
            if not saved and params['pool_revision'] != 0 or manual.stopped(connection, params['date']):
                return '手动快照缺失或当日来源已拒绝'
            original = json.loads(saved[0]) if saved else {'items': [], 'groups': []}
            frozen = hot.merge(original, hot.checked(connection, params))
            members = frozen.get('items')
            if frozen.get('groups') != params['groups'] or params['plan_signature'] != digest(params['members']):
                return '分组或手动采样冻结证据无效'
        else:
            head, calendar, members = _preflight(connection, observed, config)
        if head != params['head'] or members != params['members'] or calendar['source_sha256'] != params['calendar_sha256']:
            return '原核心研究、行情或日历冻结已变化'
        if 'source_signature' in params and params['source_signature'] != _source_signature(connection):
            return '原核心采样来源授权已变化'
    except (KeyError, TypeError, ValueError, HTTPException):
        return '核心采样原登记或冻结证据无效，不重新取数'
    return None


def _prior_samples(connection, symbols, day, slot, version):
    """One backwards index walk per frozen symbol, including invalid prior states.

    Do not load every preceding batch on each minute. A re-added symbol still
    needs its *own* last high-water mark even after many missed slots.
    """
    rows = connection.execute('''SELECT ids.value AS instrument_id, (
        SELECT s.state_json FROM core_observation_sample_batch b
        CROSS JOIN core_observation_sample s ON s.batch_id=b.batch_id AND s.instrument_id=ids.value
        WHERE b.trade_date=? AND b.slot_key<? AND b.sampling_version=?
        ORDER BY b.slot_key DESC LIMIT 1) AS state_json FROM json_each(?) ids''',
        (day, slot, version, dumps(symbols)))
    return {row['instrument_id']: row['state_json'] for row in rows if row['state_json'] is not None}


def execute_capture(job):
    params = json.loads(job['parameters_json'])
    if params.get('operation') != OPERATION or params.get('version') not in (VERSION, *manual.SAMPLE_VERSIONS):
        raise ValueError('不支持的核心采样冻结版本')
    batch_id = params['batch_id']
    manual_mode = params['version'] in manual.SAMPLE_VERSIONS
    try:
        with connect() as connection:
            batch = connection.execute('SELECT * FROM core_observation_sample_batch WHERE batch_id=? AND job_id=?', (batch_id, job['job_id'])).fetchone()
            if not batch or batch['sampling_version'] != params['version'] or (batch['trade_date'], batch['slot_key'], batch['config_revision'], batch['scheduled_at_ms'], batch['deadline_at_ms']) != (
                    params['date'], params['slot_key'], params['config']['revision'], params['scheduled_at_ms'], params['deadline_at_ms']):
                raise ValueError('核心验证批次不存在或冻结身份不一致')
            if batch['status'] not in ('queued', 'running'):
                tasks.finish(job['job_id'], 'no_change', '沿用该分钟已保存结果，不重采', lease_owner=job.get('lease_owner'))
                return
            _guard(connection, job, params)
            connection.execute("UPDATE core_observation_sample_batch SET status='running' WHERE batch_id=?", (batch_id,))
        def guard():
            with connect() as connection:
                _guard(connection, job, params)
        started = time.monotonic()
        from app.services.source_service import client
        frozen_symbols = [member['instrument_id'] for member in params['members']]
        worker_timing.mark('before_capture')
        result = collect_quotes(frozen_symbols, day=params['date'],
            scheduled_at=datetime.fromtimestamp(params['scheduled_at_ms'] / 1000, CHINA),
            deadline_at=datetime.fromtimestamp(params['deadline_at_ms'] / 1000, CHINA),
            adapter=client('fuyao'), guard=guard, now=now_china)
        provider_elapsed_ms = round((time.monotonic() - started) * 1000)
        if result['request_count'] > 1:
            raise ValueError('核心验证超过单批来源请求预算')
        worker_timing.mark('quotes_ready')
        states = []
        with connect() as connection:
            prior = _prior_samples(connection, frozen_symbols, params['date'], params['slot_key'], params['version'])
            for symbol in frozen_symbols:
                previous = prior.get(symbol)
                quote = {**result['quotes_by_id'][symbol], 'source_id': 'fuyao'}
                state = evaluate_sample(quote, json.loads(previous) if previous else None,
                    trade_date=params['date'], slot_key=params['slot_key'], scheduled_at_ms=params['scheduled_at_ms'],
                    deadline_at_ms=params['deadline_at_ms'], config_revision=params['config']['revision'], plan_signature=params['plan_signature'], version=params['version'])
                states.append((symbol, quote, state))
        valid = sum(state['valid'] for _, _, state in states)
        status = 'succeeded' if valid == len(states) else 'partial'
        result['pilot'] = {'acceptance': (dict(interval_seconds=60 if params['version'] == manual.MINUTE_VERSION else 300, max_stocks=manual.CAPACITY, max_quote_requests_per_slot=1)
            if manual_mode else acceptance()), 'valid_count': valid,
            'schedule_lag_ms': round((datetime.fromisoformat(result['collected_start_at']).timestamp() * 1000) - params['scheduled_at_ms']),
            'provider_elapsed_ms': provider_elapsed_ms, 'persistence_elapsed_ms': None}
        if len(dumps(result).encode()) > (1048576 if manual_mode else 524288):
            raise ValueError('核心采样证据超过有界存储容量，未保存部分原件')
        worker_timing.mark('before_save')
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            worker_timing.mark('write_locked')
            _guard(connection, job, params, window=False)
            for symbol, quote, state in states:
                connection.execute('''INSERT INTO core_observation_sample(sample_id,batch_id,instrument_id,
                    source_time_ms,received_at_ms,quote_time_ms,quote_json,state_json,observed_at_ms)
                    VALUES(?,?,?,?,?,?,?,?,?)''',
                    (new_id('core-quote'), batch_id, symbol, quote.get('source_time_ms'), quote.get('received_at_ms'), quote.get('quote_time_ms'), dumps(quote), dumps(state), now_ms()))
            reason = None if valid == len(states) else '部分分钟样本无效或过期，未做连续确认'
            if manual_mode and (result.get('stopped_reason') or '').startswith('来源认证、权限或限流拒绝'):
                reason = manual.DAY_STOP
            connection.execute('''UPDATE core_observation_sample_batch SET status=?,capture_json=?,completed_at_ms=?,reason=? WHERE batch_id=?''',
                (status, dumps(result), now_ms(), reason, batch_id))
        worker_timing.mark('committed')
        label = '核心观察采样' if manual_mode else '核心验证采样'
        tasks.finish(job['job_id'], status, f'{label}已保存：{valid}/{len(states)}只', lease_owner=job.get('lease_owner'))
    except (tasks.TaskPaused, tasks.TaskCancelled):
        raise
    except Exception as error:
        with connect() as connection:
            connection.execute('''UPDATE core_observation_sample_batch SET status=?,completed_at_ms=?,reason=?
                WHERE batch_id=? AND job_id=? AND status IN ('queued','running')''',
                ('skipped' if isinstance(error, ValueError) else 'failed', now_ms(), str(error) if isinstance(error, ValueError) else '核心验证采样失败', batch_id, job['job_id']))
        raise


def _execution_summary(connection, day, observed, latest_samples, *, enabled, calendar_state):
    """Read at most one day's 240 batches/1200 immutable sample projections."""
    batches = connection.execute('''SELECT slot_key,status,reason FROM core_observation_sample_batch
        WHERE trade_date=? AND sampling_version=? ORDER BY slot_key LIMIT ?''', (day, VERSION, len(SLOTS))).fetchall()
    totals = connection.execute('''SELECT count(*) AS sample_count,
        coalesce(sum(json_type(state_json,'$.valid')='true'),0) AS valid_sample_count,
        max(received_at_ms) AS last_received_at_ms,max(source_time_ms) AS last_source_time_ms
        FROM (SELECT s.state_json,s.received_at_ms,s.source_time_ms FROM core_observation_sample_batch b
            JOIN core_observation_sample s USING(batch_id) WHERE b.trade_date=? AND b.sampling_version=?
            ORDER BY b.slot_key,s.instrument_id LIMIT ?)''', (day, VERSION, len(SLOTS) * MAX_STOCKS)).fetchone()
    current = observed.date().isoformat()
    authorization = connection.execute('SELECT updated_at_ms FROM platform_setting WHERE key=?', (CONFIG_KEY,)).fetchone()
    authorized_at = authorization['updated_at_ms'] if authorization else None
    elapsed = None
    if day > current:
        scope, reason = 'future_day', '未来日期没有已到期的当日授权采样档。'
    elif day < current:
        scope, reason = 'historical_authorization_unknown', '历史只统计原留存执行；不能用当前开关与日历推断历史应采或缺档。'
    elif calendar_state == 'closed':
        scope, reason, elapsed = 'closed_day', '已核日历确认休市，无应采分钟档。', set()
    elif calendar_state != 'ready':
        scope, reason = 'calendar_unknown', '当日日历未核验，不按星期推断应采或缺档。'
    elif not enabled or authorized_at is None:
        scope, reason = 'disabled', '当前采样未开启，不将全天未登记分钟归为缺档。'
    else:
        scope, reason = 'authorized_current_day', '只统计本次配置授权生效后已过20秒接收截止的标准档；未登记不等于采集失败。'
        elapsed = set()
        selected = datetime.fromisoformat(day).replace(tzinfo=CHINA)
        for slot in SLOTS:
            hour, minute = map(int, slot.split(':'))
            scheduled = selected.replace(hour=hour, minute=minute)
            if (int(scheduled.timestamp() * 1000) >= authorized_at
                    and scheduled + timedelta(seconds=CAPTURE_SECONDS) <= observed):
                elapsed.add(slot)
    counts = {status: sum(row['status'] == status for row in batches)
        for status in ('succeeded', 'partial', 'failed', 'skipped', 'queued', 'running')}
    last_reason = next((json.loads(row['state_json']).get('reason') for row in latest_samples
        if json.loads(row['state_json']).get('reason')), None)
    return {'date': day, 'batch_count': len(batches),
        **{status + '_batch_count': counts[status] for status in ('succeeded', 'partial', 'failed', 'skipped')},
        'pending_batch_count': counts['queued'] + counts['running'], **dict(totals),
        'elapsed_slot_count': len(elapsed) if elapsed is not None else None,
        'missing_slot_count': len(elapsed - {row['slot_key'] for row in batches}) if elapsed is not None else None,
        'scope': scope, 'reason': reason,
        'last_reason': last_reason or (batches[-1]['reason'] if batches else None)}


def read_status(day=None):
    day = domain.valid_day(day or now_china().date().isoformat())
    observed = _local(now_china())
    with connect() as connection:
        connection.execute('BEGIN')
        config = _config(connection)
        selection = _selection_projection(connection, config, day)
        latest = connection.execute('SELECT * FROM core_observation_sample_batch WHERE trade_date=? AND sampling_version=? ORDER BY slot_key DESC LIMIT 1', (day, VERSION)).fetchone()
        samples = connection.execute('SELECT quote_json,state_json FROM core_observation_sample WHERE batch_id=? ORDER BY instrument_id', (latest['batch_id'],)).fetchall() if latest else []
        calendar_ready = _calendar(connection, day) is not None
        calendar_state = 'ready' if calendar_ready else 'closed' if _calendar(connection, day, include_closed=True) else 'unknown'
        execution = _execution_summary(connection, day, observed, samples,
            enabled=config['enabled'], calendar_state=calendar_state)
        from app.services.core_observation_intraday import windows_at
        windows = windows_at(connection, day, observed)
        calendar_auth = monitor._json(connection, CALENDAR_AUTH_KEY, {})
        attempt = monitor._json(connection, CALENDAR_ATTEMPT_KEY, {})
        state, reason = 'disabled', '核心分钟验证未启用；读取页面不采集行情'
        if day != observed.date().isoformat():
            state, reason = 'historical', '只读该日已留存采样；不补造历史分钟'
        elif config['enabled']:
            if selection['selection_state'] == 'waiting_pool':
                state, reason = 'waiting_pool', selection['selection_reason']
            else:
                try:
                    _preflight(connection, observed, config)
                    state, reason = 'validation_only', acceptance()['reason']
                except ValueError as error:
                    state, reason = 'blocked', str(error)
    if state == 'historical':
        fresh, fresh_label = 'historical', '历史证据，不表示当前行情'
    elif state in ('disabled', 'blocked', 'waiting_pool'):
        fresh, fresh_label = state, reason
    elif not latest:
        fresh, fresh_label = 'waiting_sample', '尚无采样批次'
    elif latest['status'] in ('queued', 'running'):
        fresh, fresh_label = 'pending', '最近批次等待接收'
    elif latest['status'] in ('succeeded', 'partial'):
        fresh, fresh_label = 'current', '最近批次已留存'
    else:
        fresh, fresh_label = 'unknown', '最近批次未取得有效采样'
    current_window = not windows or (latest and latest['slot_key'] >= windows[-1][1][0])
    if fresh == 'current' and not current_window:
        fresh, fresh_label = 'retained', '最近收口窗口缺有效批次，保留原样本'
    public_samples = []
    for row in samples:
        quote, original_state = json.loads(row['quote_json']), json.loads(row['state_json'])
        public_samples.append({'quote': quote, 'state': original_state,
            'current_valid': fresh == 'current' and original_state.get('valid') is True,
            'current_reason': original_state.get('reason') if fresh == 'current' else fresh_label})
    return {'date': day, 'state': state, 'reason': reason, 'settings': config, **selection, 'acceptance': acceptance(),
        'freshness': {'state': fresh, 'label': fresh_label, 'expected_slot_key': None,
            'last_slot_key': latest['slot_key'] if latest else None},
        'calendar_ready': calendar_ready, 'calendar_state': calendar_state,
        'calendar_preparation': {'task_id': calendar_auth.get('job_id'), 'state': calendar_auth.get('state'),
            'request_count': attempt.get('request_count', 0) if attempt.get('date') == day else 0}
            if calendar_auth.get('date') == day else None,
        'execution': execution,
        'last_batch': {**{k: latest[k] for k in ('batch_id', 'slot_key', 'status', 'completed_at_ms', 'reason', 'requested_count')},
            'valid_count': sum(json.loads(row['state_json']).get('valid') is True for row in samples)} if latest else None,
        'samples': public_samples}
