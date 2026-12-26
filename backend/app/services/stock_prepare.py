"""Local chart settings, bounded watch lists, and explicit post-close permission."""

from __future__ import annotations

import json
import re

from fastapi import HTTPException

from app.adapters import baostock_access, free_turnover, stock_tape as source
from app.core import connect, digest, dumps, get_market, new_id, now_ms
from app.hosted import hosted_site
from app.services import stock_turnover, task_service as tasks
from app.services.increment_access import require_business_unlocked
from app.services.stock_tape_history import FOCUS, POLICY, OPEN_POLICY, GAP_POLICIES, SCOPES, public_task
from app.services.sync_clock import now_china

OPTIONS = 'stock-tape-options-v1'
MARKER = 'stock_chart_preparation'
DELIVERED = 'stock_chart_preparation_checked'
LIMIT = 100
SYMBOL = re.compile(r'[0-9]{6}\.(?:SH|SZ|BJ)')


def options(db=None):
    if db is None:
        with connect() as connection:
            return options(connection)
    row = db.execute('SELECT value_json FROM platform_setting WHERE key=?', (OPTIONS,)).fetchone()
    saved = json.loads(row[0]) if row else {}
    return {
        'on_open': saved.get('on_open') is True,
        'recent_notices': saved.get('recent_notices', True) is True,
        'notices_id': saved.get('notices_id'),
        'company_evidence': saved.get('company_evidence') is True,
        'company_id': saved.get('company_id'),
        'after_close': saved.get('after_close') is True,
        'grant_id': saved.get('grant_id'),
        'open_id': saved.get('open_id'),
    }


def save(payload):
    if (set(payload) - {'recent_notices', 'company_evidence'} != {'on_open', 'after_close'}
            or any(type(value) is not bool for value in payload.values())):
        raise HTTPException(422, '请分别指定首次打开和盘后准备开关')
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        require_business_unlocked(db)
        current = options(db)
        grant = current['grant_id'] or new_id('prepare')
        open_id = current['open_id'] if current['on_open'] and current['open_id'] else new_id('opening')
        recent = payload.get('recent_notices', current['recent_notices'])
        notices_id = current['notices_id'] if current['recent_notices'] else new_id('notices')
        company = payload.get('company_evidence', current['company_evidence'])
        company_id = current['company_id'] if current['company_evidence'] else None
        value = {
            **payload,
            'recent_notices': recent,
            'notices_id': notices_id if recent else None,
            'company_evidence': company,
            'company_id': (company_id or new_id('company')) if company else None,
            'grant_id': grant if payload['after_close'] else None,
            'open_id': open_id if payload['on_open'] else None,
        }
        db.execute(
            """INSERT INTO platform_setting VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET
            value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms""",
            (OPTIONS, dumps(value), now_ms()),
        )
    return payload


def company_grant(db):
    """Old chart permissions never imply permission to fetch annual reports."""
    current = options(db)
    if (current['on_open'] and current['company_evidence'] and current['open_id']
            and current['company_id'] and not hosted_site()):
        return digest([current['open_id'], current['company_id']])
    return None


def freeze():
    from app.services.stock_evening import SCHEDULE

    if hosted_site():
        return None
    value = options()
    if value['after_close'] and value['grant_id']:
        return {'version': FOCUS, 'grant_id': value['grant_id'], 'schedule': SCHEDULE, 'backup': free_turnover.DAY}
    return None


def require_grant(db, grant, day, *, operation=None):
    from app.services.stock_evening import SCHEDULE, valid_slot
    from app.services.sync_workspace_followup import dependency_state

    current, now = options(db), now_china()
    timed = isinstance(grant, dict) and grant.get('schedule') == SCHEDULE
    if (
        hosted_site()
        or not current['after_close']
        or not current['grant_id']
        or not isinstance(grant, dict)
        or grant.get('grant_id') != current['grant_id']
        or grant.get('version') != FOCUS
        or now.date().isoformat() != day
        or not timed and now.hour < 17
        or timed and not valid_slot(grant.get('slot'), operation, now)
        or operation == 'stock_close_turnover' and (
            not timed or grant.get('backup') not in (free_turnover.CLOSE, free_turnover.DAY) or now.hour >= 21
        )
        or operation == 'stock_day_turnover' and (
            not timed or grant.get('backup') != free_turnover.DAY or now.hour >= 21
        )
    ):
        raise ValueError('盘后准备未授权或已离开当日有效时间')
    root = db.execute("SELECT * FROM job WHERE job_id=? AND kind='increment'", (grant.get('root'),)).fetchone()
    if root is not None and root['status'] in ('succeeded', 'partial', 'no_change'):
        p = json.loads(root['parameters_json'])
        state = dependency_state(db, root)
        expected = {'version': FOCUS, 'grant_id': current['grant_id']}
        if timed:
            expected['schedule'] = SCHEDULE
            if grant.get('backup') in (free_turnover.CLOSE, free_turnover.DAY):
                expected['backup'] = grant['backup']
        if (
            digest(p) == root['parameters_hash']
            and p.get('sync_completion_date') == day
            and p.get(MARKER) == expected
            and {k: v for k, v in grant.items() if k not in ('root', 'slot')} == expected
            and state.get('state') == 'completed'
            and state.get('target_date') == day
        ):
            return
    raise ValueError('盘后增量未完成当日核验或已停止')


def _roster(db, day):
    from app.services.core_observation_manual import pool

    core = [item.get('instrument_id') for item in pool(db)['items']]
    sampled = db.execute(
        """SELECT DISTINCT s.instrument_id FROM core_observation_sample s
        JOIN core_observation_sample_batch b USING(batch_id) WHERE b.trade_date=?
        AND b.status IN ('succeeded','partial') ORDER BY s.instrument_id""",
        (day,),
    )
    watch = db.execute(
        """SELECT instrument_id FROM watchlist_item WHERE added_business_date<=?
        ORDER BY created_at_ms DESC,instrument_id""",
        (day,),
    )
    tracking = db.execute(
        """SELECT instrument_id FROM tracking_round WHERE status='tracking'
        AND entry_business_date<=? GROUP BY instrument_id ORDER BY max(created_at_ms) DESC,instrument_id""",
        (day,),
    )
    ordered = core + [r[0] for cursor in (sampled, watch, tracking) for r in cursor]
    return list(dict.fromkeys(s for s in ordered if isinstance(s, str) and SYMBOL.fullmatch(s)))


def _latest(db, operation):
    job = db.execute(
        """SELECT job_id,status,phase,accepted_batches,error_summary,target_date
        FROM job WHERE kind='source_check' AND json_extract(parameters_json,'$.operation')=?
        ORDER BY (status IN ('running','queued','paused')) DESC,created_at_ms DESC,rowid DESC LIMIT 1""",
        (operation,),
    ).fetchone()
    if not job:
        return None
    message = db.execute(
        'SELECT message,occurred_at_ms FROM job_event WHERE job_id=? ORDER BY seq DESC LIMIT 1', (job['job_id'],)
    ).fetchone()
    return {**public_task(job), 'date': job['target_date'], 'message': message[0] if message else '',
            'updated_at_ms': message[1] if message else None}


def _focus_receipts(db, day, snapshot, symbols):
    """Count real per-symbol acknowledgements for today's selection, including work before cancellation."""
    wanted = set(symbols)
    checked = {}
    if not wanted:
        return checked
    jobs = db.execute(
        """SELECT job_id,parameters_json,parameters_hash FROM job
           WHERE kind='source_check' AND target_date=? AND json_extract(parameters_json,'$.operation')='stock_focus'
           AND json_extract(parameters_json,'$.snapshot_id')=? ORDER BY created_at_ms DESC,rowid DESC""",
        (day, snapshot),
    )
    for row in jobs:
        plan = json.loads(row['parameters_json'])
        if (plan.get('version') != FOCUS or plan.get('as_of') != day or plan.get('source_id') != source.SOURCE
                or digest(plan) != row['parameters_hash'] or not isinstance(plan.get('symbols'), list)):
            continue
        selected = wanted.intersection(plan['symbols'])
        if not selected:
            continue
        for event in db.execute(
            'SELECT stage,level FROM job_event WHERE job_id=? AND stage LIKE ? ORDER BY seq DESC',
            (row['job_id'], FOCUS + ':%'),
        ):
            symbol = event['stage'].removeprefix(FOCUS + ':')
            if symbol in selected and symbol in wanted:
                checked[symbol] = event['level'] == 'info'
                wanted.remove(symbol)
        if not wanted:
            break
    return checked


def view(market, *, verify=False):
    from app.services import stock_close_turnover, stock_evening, stock_market_ledger, stock_market_turnover, stock_day_turnover
    from . import notice_fallback

    status = market.status()
    days = stock_turnover.window(market) if status.get('ready') else []
    # Light dashboard only. Full digests are checked on the actual chart and
    # again at job creation; the status poll never opens hundreds of files.
    with connect() as db:
        receipts = stock_turnover.receipts(days, db=db) if not verify else None
        settings = options(db)
        fallback = notice_fallback.status(db)
        symbols = _roster(db, days[-1]) if days else []
        checked = _focus_receipts(db, days[-1], status['snapshot_id'], symbols[:LIMIT]) if days else {}
        jobs = {key: _latest(db, 'stock_' + key) for key in ('turnover', 'focus')}
        jobs['close_turnover'] = _latest(db, stock_close_turnover.OPERATION)
        candidates = stock_close_turnover.roster(symbols)
        close_progress = (stock_close_turnover.progress(
            db, jobs['close_turnover'], days[-1], status['snapshot_id'], candidates,
            verify_market=market if verify else None,
        ) if candidates else None)
        evening = stock_evening.status(db, status, settings, now_china())
        repair = stock_market_turnover.status(db, status.get('snapshot_id'))
    if verify:
        receipts = stock_turnover.checked(days)
    primary_count = len(receipts)
    with connect() as db:
        extra = stock_market_ledger.coverage(db, [d for d in days if d not in receipts], verify=verify)
        day = days[-1] if days else None
        batch = stock_day_turnover.status(db, status.get('snapshot_id'), day, day in receipts or day in extra,
                                          day in extra and not extra[day].get('batch'))
    receipts = {**extra, **receipts}
    latest = receipts.get(days[-1], {}) if days else {}
    missing = [d for d in reversed(days) if d not in receipts]
    return {
        'as_of': days[-1] if days else None,
        'snapshot_id': status.get('snapshot_id'),
        'on_open': settings['on_open'],
        'recent_notices': settings['recent_notices'],
        'notice_fallback': fallback,
        'company_evidence': settings['company_evidence'],
        'after_close': settings['after_close'],
        'covered': len(receipts),
        'total': len(days),
        'missing_days': missing[:10],
        'evening': evening,
        'turnover_restriction': baostock_access.restriction() if primary_count < len(days) else None,
        'day_turnover': batch,
        'market_turnover': {
            **repair, 'primary_covered': primary_count, 'supplemented_count': len(extra),
            'primary_days': [d for d in repair.get('days', []) if d in receipts and d not in extra],
            'supplemented': [extra[d] for d in sorted(extra, reverse=True)[:stock_market_ledger.LIMIT]],
        },
        'chip_window': len(days[-210:]),
        'recent': sum(d in receipts for d in days[-210:]),
        'matched': latest.get('matched'),
        'focus_total': len(symbols),
        'close_candidates': len(candidates),
        'close_progress': close_progress,
        'focus_limit': LIMIT,
        'focus_progress': {'planned': min(len(symbols), LIMIT), 'checked': len(checked),
                           'complete': sum(checked.values())},
        'jobs': jobs,
    }


def _focus_plan(market, symbols, grant, *, policy=POLICY):
    s = market.status()
    return {
        'operation': 'stock_focus',
        'version': FOCUS,
        'policy': policy,
        'source_id': source.SOURCE,
        'symbols': symbols,
        'as_of': s['data_end'],
        'snapshot_id': s['snapshot_id'],
        'grant': grant,
        'trigger': 'focus',
    }


def focus(market, request_key=None, *, grant=None):
    day = stock_turnover.window(market)[-1]
    with connect() as db:
        if request_key:
            saved = db.execute('SELECT parameters_json FROM job WHERE request_key=?', (request_key,)).fetchone()
            if saved and json.loads(saved[0]).get('operation') == 'stock_focus':
                plan = json.loads(saved[0])
                if plan.get('grant') == grant and plan['as_of'] == day:
                    return tasks.task_view(
                        db.execute('SELECT job_id FROM job WHERE request_key=?', (request_key,)).fetchone()[0]
                    )
        symbols = _roster(db, day)[:LIMIT]
        if symbols:
            checked = _focus_receipts(db, day, market.status()['snapshot_id'], symbols)
            symbols = [symbol for symbol in symbols if symbol not in checked]
            if not symbols:
                return {'cache_hit': True, 'as_of': day}
            active = _latest(db, 'stock_focus')
            if active and active['status'] in ('queued', 'running', 'paused'):
                return tasks.task_view(active['job_id'])
    if not symbols:
        return {'cache_hit': True, 'as_of': day, 'empty': True}
    plan = _focus_plan(market, symbols, grant)
    return tasks.create_task('source_check', plan, target_date=day, request_key=request_key)


def after_sync(root):
    """Optional, low-priority addendum. Never change the original sync result."""
    plan = json.loads(root['parameters_json']).get(MARKER)
    if not plan or hosted_site():
        return
    grant = {**plan, 'root': root['job_id']}
    market = get_market()
    day = market.status()['data_end']
    with connect() as db:
        require_grant(db, grant, day)
    if 'schedule' in plan:
        # Register now. The sole worker admits each job in its own window.
        return {'schedule': plan['schedule'], 'target_date': day, 'snapshot_id': market.status()['snapshot_id']}
    outcome = {}
    for scope, prepare in [('turnover', stock_turnover.create), ('focus', focus)]:
        key = f'chart-after-sync:{root["job_id"]}:{scope}'
        with connect() as db:
            require_grant(db, grant, day)
        try:
            item = prepare(market, key, grant=grant)
            outcome[scope] = item.get('job_id') or ('empty' if item.get('empty') else 'cache_hit')
        except (HTTPException, ValueError, OSError):
            outcome[scope] = 'unavailable'
    return outcome


def deliver(root):
    """A worker crash between primary completion and enqueue is recoverable.

    Each child has its own idempotent key. Also acknowledge empty rosters and
    revoked grants, so recovery never revisits them after circumstances change.
    """
    identifier = root['job_id']
    query = 'SELECT 1 FROM job_event WHERE job_id=? AND stage=?'
    with connect() as db:
        if db.execute(query, (identifier, DELIVERED)).fetchone():
            return
    try:
        details = after_sync(root) or {}
    except (ValueError, HTTPException):
        details = {}
    ok = bool(details) and 'unavailable' not in details.values()
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        if not db.execute(query, (identifier, DELIVERED)).fetchone():
            tasks.append_event(
                db,
                identifier,
                DELIVERED,
                ('已安排分时段核对沪深换手及重点股' if details.get('schedule') else
                 '已核对盘后图表准备' if ok else '本次未启动全部图表准备，请查看图表资料'),
                'info' if ok else 'warning',
                details=details,
            )


def execute(job):
    """Commit one focus symbol before yielding the only worker."""
    from app.services import stock_tape as tape

    p = json.loads(job['parameters_json'])
    market = get_market()
    symbols, day, identifier = p.get('symbols'), p.get('as_of'), job['job_id']
    if (
        not isinstance(symbols, list)
        or not 0 < len(symbols) <= LIMIT
        or not all(isinstance(s, str) and SYMBOL.fullmatch(s) for s in symbols)
        or len(set(symbols)) != len(symbols)
        or job['kind'] != 'source_check'
        or day != job['target_date']
        or digest(p) != job['parameters_hash']
        or p.get('policy') not in GAP_POLICIES
        or p.get('policy') == OPEN_POLICY
        or p != _focus_plan(market, symbols, p.get('grant'), policy=p.get('policy'))
    ):
        raise ValueError('重点股名单或主行情已变化，请重新准备')

    def check(db):
        stock_turnover.check_owner(db, job, p['snapshot_id'])
        if p['grant']:
            require_grant(db, p['grant'], day, operation='stock_focus')

    def guard():
        with connect() as db:
            check(db)

    with connect() as db:
        check(db)
        done = {
            r[0].split(':', 1)[1]: r[1]
            for r in db.execute(
                """SELECT stage,level FROM job_event
            WHERE job_id=? AND stage LIKE ?""",
                (identifier, FOCUS + ':%'),
            )
        }
    pending = [s for s in symbols if s not in done]
    if pending:
        symbol = pending[0]
        try:
            params = tape._plan(market, symbol, day, 'chart', policy=p['policy'])
            cached, task, missing = tape._view(market, symbol, day, SCOPES['chart'])
            if task and task['status'] in ('paused', 'cancelled', 'failed', 'running', 'queued'):
                raise ValueError('已停止或已有独立任务，未重复请求')
            timed = bool(p['grant'] and p['grant'].get('schedule'))
            if timed and symbol.endswith(('.SH', '.SZ')):
                # Missing whole-market turnover must not trigger 100 backup
                # logins. A foreground opening can still repair its own gaps.
                missing = [field for field in missing if field != 'chips']
            evidence, complete = tape.collect_fields(
                identifier, params, market, cached, missing, guard, lambda *_: guard(), today_only=timed
            )
            success = complete == len(SCOPES['chart'])
            message = f'{symbol} 已核验 {complete}/4 项图表资料'
        except ValueError as error:
            evidence, success, message = {}, False, f'{symbol} · {str(error)[:120]}'
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            check(db)
            level = 'info' if success else 'warning'
            tasks.append_event(db, identifier, FOCUS + ':' + symbol, message, level, details=evidence)
            done[symbol] = level
            if len(pending) > 1:
                db.execute(
                    """UPDATE job SET status='queued',lease_owner=NULL,lease_expires_at_ms=NULL,
                    phase=?,accepted_batches=? WHERE job_id=?""",
                    (
                        f'重点股已核验 {len(done)}/{len(symbols)} 只',
                        len(done) * 100 // len(symbols),
                        identifier,
                    ),
                )
                return
    count = sum(v == 'info' for v in done.values())
    tasks.finish(
        identifier,
        'succeeded' if count == len(symbols) else 'partial',
        f'重点股完整 {count}/{len(symbols)} 只，缺口请查看个股资料',
        lease_owner=job['lease_owner'],
    )
