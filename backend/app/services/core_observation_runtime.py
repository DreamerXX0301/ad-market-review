"""Idle sole-worker preparation; never a quote request or a task scheduler.

The protected window uses materialized discovery/background only and bounded
31-session small-pool history, with cached long-period metrics or explicit
unknowns. Full-universe discovery and long-history preparation run outside it.
"""
from __future__ import annotations

from datetime import datetime
import json
import logging
from pathlib import Path
import time

from app.core import connect, data_dir, digest, dumps, hash_file, now_ms
from app.services import core_observation as domain
from app.services import core_observation_worker as preparation
from app.services import core_observation_sampling as sampling
from app.services.core_observation_discovery import _override_sha
from app.services.increment_access import require_business_unlocked
from app.services.sync_progress import lock_record

logger = logging.getLogger('shixu.core-observation')
STATUS_KEY = 'core-observation-runtime-v1'
CHECK_SECONDS = 60
_next_checks = {}
_completed = {}


def now_china():
    return datetime.now(domain.CHINA)


def protected_window(at):
    return '09:25' <= at.strftime('%H:%M') < '15:05'


def _pool_key(connection, day):
    # Only identities/revision numbers; do not decode every evidence body here.
    rows = connection.execute('''SELECT c.candidate_id,e.revision FROM core_observation_candidate c
        JOIN core_observation_event e USING(candidate_id) WHERE e.effective_date<=? AND e.knowledge_date<=?
        AND NOT EXISTS(SELECT 1 FROM core_observation_event n WHERE n.candidate_id=c.candidate_id
            AND n.effective_date<=? AND n.knowledge_date<=? AND n.revision>e.revision)
        ORDER BY c.instrument_id''', (day,day,day,day)).fetchall()
    return digest([{'candidate_id':r['candidate_id'],'revision':r['revision']} for r in rows])


def _blocked(connection):
    if connection.execute("SELECT 1 FROM job WHERE status IN ('queued','running') LIMIT 1").fetchone():
        return 'worker_busy'
    if lock_record(connection) is not None:
        return 'workbench_locked'
    require_business_unlocked(connection)
    return None


def _state(connection, day):
    from app.services.core_observation_topics import classification_source_sql
    head = preparation._head(connection)
    if not head:
        return None
    basis = head['business_date']
    calendar = sampling._calendar(connection, day)
    plan_calendar = sampling._calendar(connection, day, include_closed=True)
    metadata = connection.execute("SELECT updated_at_ms FROM platform_setting WHERE key='intraday-monitor-metadata-v1'").fetchone()
    discovery = connection.execute('''SELECT discovery_id,source_fingerprint FROM core_observation_discovery
        WHERE basis_date=? AND market_snapshot_id=? AND primary_snapshot_id=? ORDER BY created_at_ms DESC,discovery_id DESC LIMIT 1''',
        (basis,head['market_snapshot_id'],head['primary_snapshot_id'])).fetchone()
    guard_input = {'head':head,'pool_basis':_pool_key(connection,basis),'pool_today':_pool_key(connection,day),
        'source_sql':preparation._source_sql(connection,head),'overrides':_override_sha(connection,basis),
        'classification_sql':classification_source_sql(connection,basis),
        'plan_calendar_sha256':digest(plan_calendar) if plan_calendar else None,
        'calendar_sha256':calendar.get('source_sha256') if calendar else None}
    if basis == day:
        plan_calendar = preparation._plan_calendar_receipt(calendar, day)
        guard_input['next_session_calendar_sha256'] = digest(plan_calendar) if plan_calendar else None
    config = sampling._config(connection)
    cache = {'metadata_revision':metadata[0] if metadata else None,
             'board_source_text_version':preparation.BOARD_SOURCE_TEXT_VERSION,
             'evaluation_version':preparation.EVALUATION_VERSION,
             'next_session_calendar_version':preparation.NEXT_SESSION_CALENDAR_VERSION,
             'discovery_id':discovery['discovery_id'] if discovery else None,
             'discovery_fingerprint':discovery['source_fingerprint'] if discovery else None}
    return {'head':head,'calendar':calendar,'plan_calendar':plan_calendar,'priority_symbols':[row['instrument_id'] for row in sampling._members(connection,config,day)][:5]
            if sampling._selection_mode(config)=='automatic_focus' else config['instrument_ids'][:5],
            'sampling_enabled':config['enabled'],
            'guard_input':guard_input,'cache':cache}


def _existing(state, day, *, session=False):
    """Reuse a frozen matching projection, then verify its actual CAS file."""
    head = state['head']; guard = state['guard_input']
    table,column = ('core_observation_session_plan','session_date') if session else ('core_observation_snapshot','trade_date')
    pool = guard['pool_today'] if session else guard['pool_basis']
    with connect() as c:
        row = c.execute(f'''SELECT file_json,projection_json FROM {table} WHERE {column}=? AND version=?
            AND market_snapshot_id=? AND primary_snapshot_id=? AND pool_sha256=?
            ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',
            (day,domain.VERSION,head['market_snapshot_id'],head['primary_snapshot_id'],pool)).fetchone()
    if row is None:
        return False
    value = json.loads(row['projection_json']); source = value.get('source', {})
    if (source.get('sql_inputs_sha256') != guard['source_sql']
            or source.get('engine_source_sha256') != state['cache']['code_sha256'].get('core_observation_engine.py')
            or source.get('board_source_text_version') != preparation.BOARD_SOURCE_TEXT_VERSION
            or source.get('next_session_calendar_version') != preparation.NEXT_SESSION_CALENDAR_VERSION
            or session and source.get('calendar_sha256') != guard['calendar_sha256']):
        return False
    if not session and 'next_session_calendar_sha256' in guard:
        receipt = source.get('next_session_calendar_receipt')
        if (digest(receipt) if receipt else None) != guard['next_session_calendar_sha256']:
            return False
    if (source.get('evaluation_version') != preparation.EVALUATION_VERSION
            or source.get('attention_policy_sha256') != state['cache']['code_sha256'].get('core_observation_policy.py')
            or source.get('auction_summary_sha256') != state['cache']['code_sha256'].get('core_observation_auction.py')):
        return False
    classification = source.get('classification') or {}
    if (classification.get('catalog_sha256') != guard['classification_sql']
            or classification.get('algorithm_sha256') != state['cache']['code_sha256'].get('core_observation_topics.py')):
        return False
    if source.get('suspensions_sha256') != state['cache'].get('suspensions_sha256'):
        return False
    expected_discovery = state['cache']['discovery_fingerprint']
    if expected_discovery and source.get('discovery_source_fingerprint') != expected_discovery:
        return False
    return preparation._verified_projection_file(json.loads(row['file_json']))


def _status(value):
    """A small operational projection; never write while the workbench is locked."""
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        if _blocked(c):
            return
        old = c.execute('SELECT value_json FROM platform_setting WHERE key=?',(STATUS_KEY,)).fetchone()
        if old and json.loads(old[0]) == value:
            return
        c.execute('''INSERT INTO platform_setting(key,value_json,updated_at_ms) VALUES(?,?,?)
            ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms''',
            (STATUS_KEY,dumps(value),now_ms()))


def idle_maintenance(*, at=None, monotonic=None):
    """Call after authorized schedulers/claims, only under the sole worker lock."""
    observed = at or now_china()
    if observed.tzinfo is None:
        raise ValueError('核心本地维护时刻需要明确时区')
    observed = observed.astimezone(domain.CHINA)
    clock = time.monotonic() if monotonic is None else monotonic
    key = str(data_dir())
    if clock < _next_checks.get(key, float('-inf')):
        return {'state':'throttled'}
    _next_checks.clear(); _next_checks[key] = clock + CHECK_SECONDS
    day = observed.date().isoformat(); protected = protected_window(observed)
    with connect() as c:
        c.execute('BEGIN')
        blocked = _blocked(c)
        if blocked:
            return {'state':blocked}
        state = _state(c,day)
    if state is None:
        return {'state':'no_market','reason':'无已发布本地行情，不创建任务或取数。'}
    if protected and state['sampling_enabled'] and (observed.second < 20 or observed.second >= 50):
        # Leave each pilot's 00–19 acceptance window and the approach to its next
        # minute free. This is a scheduling margin, not a latency guarantee.
        delay=(20-observed.second) if observed.second<20 else (80-observed.second)
        _next_checks[key]=clock+delay
        return {'state':'sampling_window_reserved','reason':'让位核心分钟采样接收窗，本地准备稍后在空闲段检查。'}
    source_files=tuple(Path(__file__).with_name(name) for name in ('core_observation_engine.py',
        'core_observation_discovery.py','core_observation_automation.py','core_observation_policy.py',
        'core_observation_topics.py','core_observation_auction.py'))
    code_versions={p.name:hash_file(p) for p in source_files if p.is_file()}
    from app.services.market_suspensions import suspension_revision
    suspension_sha=digest(suspension_revision())
    state['cache']['code_sha256']=code_versions
    state['cache']['suspensions_sha256']=suspension_sha
    session_open=observed.strftime('%H:%M')<'15:00'
    signature = digest({'date':day,'protected':protected,'session_open':session_open,'input':state['guard_input'],'cache':state['cache']})
    if _completed.get(key) == signature:
        return {'state':'unchanged','protected_window':protected}
    expected = state['guard_input']
    def check_connection(c):
        current_time = observed if at is not None else now_china()
        if (current_time.date().isoformat() != day or (not protected and protected_window(current_time))
                or session_open and current_time.strftime('%H:%M') >= '15:00'):
            raise ValueError('本地预热让位于交易保护时段、会话结束或新日期')
        if _blocked(c):
            raise ValueError('本地准备让位于新任务或业务锁')
        current = _state(c,day)
        if current is None or current['guard_input'] != expected:
            raise ValueError('本地准备期间日期来源或研究池已变化')
    def guard():
        if digest(suspension_revision())!=suspension_sha:
            raise ValueError('本地准备期间停牌来源版本已变化')
        with connect() as c:
            c.execute('BEGIN')
            check_connection(c)
    guard.check_connection = check_connection
    head = state['head']; basis = head['business_date']
    result = {'state':'ready','date':day,'basis_date':basis,'protected_window':protected,
              'checked_at_ms':int(observed.timestamp()*1000),'network_requests':0}
    try:
        daily_exists = _existing(state,basis)
        session_needed = bool(state['calendar'] and basis < day and session_open)
        session_exists = session_needed and _existing(state,day,session=True)
        # Outside the window, re-enter the full path once per changed signature:
        # this upgrades a protected pending projection after sources prewarm.
        needs_market = not protected or not daily_exists or session_needed and not session_exists
        if needs_market:
            guard()
            from app.core import get_market
            market = get_market()  # worker-only, never called by any HTTP route.
            options = {'allow_discovery_scan':not protected,'bounded_session':protected,
                       'priority_symbols':state['priority_symbols']}
            if not daily_exists or not protected:
                result['daily'] = preparation.prepare_core_observation(market,head,guard=guard,**options)
            else:
                result['daily'] = {'state':'cached'}
            guard()
            if session_needed and (not session_exists or not protected):
                result['session'] = preparation.prepare_core_session_plan(day,head,state['calendar'],
                    market=market,guard=guard,**options)
            elif session_exists:
                result['session'] = {'state':'cached'}
        else:
            result['daily'] = {'state':'cached'}
            if session_exists:
                result['session'] = {'state':'cached'}
        # First freeze the input facts, then append automatic ledger changes.
        # Only the exact before/after vectors committed by our transaction may
        # advance the guard; a concurrent human edit still aborts publication.
        from app.services.core_observation_automation import synchronize
        converged = False
        for iteration in range(4):
            # Broader identities are admitted first; their own current, dated
            # background is then assessed before assigning attention.
            if basis < day:
                guard()
                from app.core import get_market
                result['research_background'] = preparation.prepare_research_background(day, head,
                    market=get_market(), guard=guard, bounded_session=protected,
                    priority_symbols=state['priority_symbols'],calendar_receipt=state['plan_calendar'])
            update = synchronize(head, guard=guard, date=day, adopt=iteration == 0)
            previous_update = result.get('automatic_observation', {})
            summary = {k:v for k,v in update.items() if k not in ('before','after')}
            for field in ('created_count','revised_count'):
                summary[field] = previous_update.get(field,0) + update.get(field,0)
            summary['skipped_capacity_count'] = max(previous_update.get('skipped_capacity_count',0),update.get('skipped_capacity_count',0))
            if summary['skipped_capacity_count']:
                summary.update(capacity_state='blocked',reason=update.get('reason') or f'持续档案达到{domain.MAX_CANDIDATES}条；未删除历史以腾位。')
            result['automatic_observation'] = summary
            if not update.get('changed'):
                converged = True
                break
            changed_expected = dict(expected)
            if (expected['pool_basis'] != update['before'][basis]
                    or expected['pool_today'] != update['before'][day]):
                raise ValueError('自动观察同步前研究修订向量已变化')
            changed_expected.update(pool_basis=update['after'][basis], pool_today=update['after'][day])
            with connect() as c:
                c.execute('BEGIN')
                refreshed = _state(c, day)
            if refreshed is None or refreshed['guard_input'] != changed_expected:
                raise ValueError('自动观察同步后有并发变更，等待下一次核验')
            expected = changed_expected
            state = refreshed
            state['cache']['code_sha256'] = code_versions
            state['cache']['suspensions_sha256'] = suspension_sha
            guard()
            from app.core import get_market
            market = get_market()
            options = {'allow_discovery_scan':not protected, 'bounded_session':protected,
                       'priority_symbols':state['priority_symbols']}
            result['daily'] = preparation.prepare_core_observation(market,head,guard=guard,**options)
            if session_needed:
                result['session'] = preparation.prepare_core_session_plan(day,head,state['calendar'],
                    market=market,guard=guard,**options)
        if not session_open and basis < day:
            result['session']={'state':'session_elapsed','reason':'已过当日交易时段，不补造新的盘前或盘中计划；旧计划保留档案。'}
        elif not state['calendar'] and basis < day:
            result['session'] = {'state':'calendar_unknown','reason':'当日日历未核验，不猜交易日，不联网补日历。'}
        if basis < day and not converged:
            guard()
            from app.core import get_market
            result['research_background'] = preparation.prepare_research_background(day, head,
                market=get_market(), guard=guard, bounded_session=protected,
                priority_symbols=state['priority_symbols'],calendar_receipt=state['plan_calendar'])
        if not converged:
            result.update(state='pending', reason='候选事实和注意力分层仍在有界同步，后续空闲检查继续；未截断或删除档案。')
            _status(result)
            return result
        guard()
        # Our own publication can advance discovery/cache revision. Remember the
        # resulting cheap signature, not the pre-publication revision.
        with connect() as c:
            c.execute('BEGIN')
            latest = _state(c,day)
        if latest is None or latest['guard_input'] != expected:
            raise ValueError('本地准备完成时研究池或来源已变化，等待下一次核验')
        latest['cache']['code_sha256']=code_versions
        latest['cache']['suspensions_sha256']=suspension_sha
        final_signature = digest({'date':day,'protected':protected,'session_open':session_open,'input':latest['guard_input'],'cache':latest['cache']})
        _completed.clear(); _completed[key] = final_signature
        _status(result)
        return result
    except Exception as error:
        result.update(state='pending',reason=str(error) if isinstance(error,ValueError) else '本地准备待核验：'+type(error).__name__)
        _status(result)
        logger.warning('核心本地准备稍后重试 %s',type(error).__name__)
        return result
