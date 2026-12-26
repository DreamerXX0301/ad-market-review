"""One day's missing focus-stock rates. These receipts never stand for a whole-market day."""

from __future__ import annotations

import json
import re

from fastapi import HTTPException

from app.adapters import free_turnover as feed
from app.adapters.providers import ProviderError
from app.analytics import free_turnover as verify
from app.analytics.stock_tape import _raw_ok, rate_days
from app.core import connect, digest
from app.hosted import hosted_site
from app.services import stock_prepare as prep, stock_turnover as rates, task_service as tasks
from app.services.stock_tape_history import merge, records
from app.services.stock_tape_objects import read_object, store

OPERATION = 'stock_close_turnover'
VERSION = feed.CLOSE
SOURCE = 'tencent-stock-close'
STAGE = VERSION + ':'
STOPPED = VERSION + '-stopped'


def roster(symbols):
    return [s for s in symbols[:prep.LIMIT] if s.endswith(('.SH', '.SZ'))]


def _plan(day, snapshot, symbols, grant):
    return {'operation': OPERATION, 'source_id': SOURCE, 'version': VERSION, 'as_of': day,
            'snapshot_id': snapshot, 'symbols': symbols, 'grant': grant}


def _valid(p, day, snapshot):
    symbols = p.get('symbols')
    return (isinstance(symbols, list) and 0 < len(symbols) <= prep.LIMIT
            and all(isinstance(s, str) and re.fullmatch(r'[0-9]{6}\.(?:SH|SZ)', s) for s in symbols)
            and len(symbols) == len(set(symbols)) and snapshot
            and p == _plan(day, snapshot, symbols, p.get('grant')))


def receipts(db, symbol, days):
    if not days:
        return []
    rows = db.execute(
        """SELECT j.parameters_json, j.parameters_hash, j.target_date, e.details_json
        FROM job j JOIN job_event e USING(job_id)
        WHERE j.kind='source_check' AND j.target_date BETWEEN ? AND ?
        AND json_extract(j.parameters_json,'$.operation')=? AND e.stage=?
        ORDER BY j.created_at_ms DESC,j.rowid DESC""", (days[0], days[-1], OPERATION, STAGE + symbol),
    )
    result = []
    for job in rows:
        day = job['target_date']
        p = json.loads(job['parameters_json'])
        proof = json.loads(job['details_json'])
        if (day in days and isinstance(proof, dict) and proof.get('accepted') == [day]
                and proof.get('provider') == VERSION and proof.get('fetched_at')
                and _valid(p, day, proof.get('snapshot_id')) and symbol in p['symbols']
                and digest(p) == job['parameters_hash'] and re.fullmatch('[a-f0-9]{64}', str(proof.get('sha256')))):
            result.append({**proof, 'first': day, 'last': day})
    return result


def progress(db, job, day, snapshot, symbols, *, verify_market=None):
    """The dashboard reports a dated batch receipt, never a full-market coverage estimate."""
    if not job or job['date'] != day:
        return None
    row = db.execute('SELECT parameters_json,parameters_hash FROM job WHERE job_id=?',
                     (job['job_id'],)).fetchone()
    p = json.loads(row[0])
    if not _valid(p, day, snapshot) or digest(p) != row[1] or p['symbols'] != symbols:
        return None
    results = {stage.removeprefix(STAGE): json.loads(details) for stage, details in db.execute(
        'SELECT stage,details_json FROM job_event WHERE job_id=? AND stage LIKE ?',
        (job['job_id'], STAGE + '%')) if stage.removeprefix(STAGE) in symbols}
    valid = {s for s, r in results.items() if r.get('accepted') == [day] or r.get('reused') is True}
    if verify_market is not None and valid:
        # Explicit refresh only. Restore the repair action if underlying
        # evidence was lost, even if the batch was previously complete.
        _, retained = _pending(verify_market, sorted(valid), day, rates.window(verify_market))
        valid = {s for s, r in retained.items() if r.get('reused') is True}
    return {'checked': len(results), 'added': sum(results[s].get('accepted') == [day] for s in valid),
            'reused': sum(results[s].get('reused') is True for s in valid)}


def create(market, request_key=None, *, grant=None):
    if hosted_site():
        raise HTTPException(403, '重点股收盘换手仅支持本机留存')
    day = rates.window(market)[-1]
    snapshot = market.status()['snapshot_id']
    with connect() as db:
        symbols = roster(prep._roster(db, day))
        if request_key:
            old = db.execute('SELECT * FROM job WHERE request_key=?', (request_key,)).fetchone()
            if old:
                prior = json.loads(old['parameters_json'])
                if (old['kind'] != 'source_check' or old['target_date'] != day or prior.get('grant') != grant
                        or not _valid(prior, day, snapshot) or digest(prior) != old['parameters_hash']):
                    raise HTTPException(409, '请求标识已用于其他任务')
                return tasks.task_view(old['job_id'])
        active = prep._latest(db, OPERATION)
        if active and active['status'] in ('queued', 'running', 'paused'):
            return tasks.task_view(active['job_id'])
    if not symbols or rates.day_covered(day):
        return {'cache_hit': True, 'empty': not symbols, 'as_of': day}
    return tasks.create_task('source_check', _plan(day, snapshot, symbols, grant),
                             target_date=day, request_key=request_key)


def _pending(market, symbols, day, calendar):
    """One small raw daily slice. Verify retained objects before sending any quote query."""
    data = (market.stock_closes_for_turnover(symbols, calendar[-2:])
            if hasattr(market, 'stock_closes_for_turnover') else
            {symbol: market.bars(symbol, day)[-2:] for symbol in symbols})
    context, results = {}, {}
    with connect() as db:
        for symbol in symbols:
            bars = data.get(symbol, [])
            daily = {r['date']: r for r in bars}
            raw = daily.get(day)
            if (len(daily) != len(bars) or not _raw_ok(raw) or raw.get('instrument_id') != symbol
                    or raw.get('corporate_action_coverage_known') is not True):
                results[symbol] = {'reason': '当日未复权报价或公司行动不足'}
                continue
            found, problems, task, _ = records(db, symbol, day, calendar, ('chips',))
            result = merge(db, market, symbol, day, 'chips', found['chips'], problems.get('chips'),
                           (daily, calendar[-2:]), read_object, one_day=True)
            if any(r['date'] == day and 'reason' not in r for r in result.get('days', [])):
                results[symbol] = {'reused': True}
            elif task and task['status'] in ('paused', 'cancelled', 'running', 'queued', 'failed'):
                results[symbol] = {'reason': '已有单股任务，未重复请求'}
            else:
                context[symbol] = daily
    return context, results


def _collect(job, market, p, symbols, guard):
    day = p['as_of']
    calendar = rates.window(market)
    rates._source_proof(market)
    pending, results = _pending(market, symbols, day, calendar)
    if not pending:
        return results, None
    try:
        received = feed.tencent(list(pending), guard=guard)
    except ProviderError as exc:
        guard()
        return results, str(exc)
    guard()
    rates._source_proof(market)
    for symbol, daily in pending.items():
        if symbol not in received:
            results[symbol] = {'reason': '腾讯没有该股收盘快照'}
            continue
        body = {**received[symbol], 'provider': VERSION, 'instrument_id': symbol, 'dates': [day]}
        try:
            row = verify.close(body, symbol, day, daily[day])
            checked = rate_days({day: row}, symbol, day, daily, calendar[-2:],
                                market.actions(symbol, start=day, end=day))
            latest = checked['days'][-1]
            if latest.get('reason') or latest['date'] != day:
                raise ValueError(latest.get('reason') or '当日换手未通过核对')
        except ValueError as exc:
            results[symbol] = {'reason': str(exc)[:100]}
            continue
        results[symbol] = {
            **store(body, job['job_id']), 'provider': VERSION, 'snapshot_id': p['snapshot_id'],
            'fetched_at': prep.now_china().isoformat(timespec='seconds'), 'accepted': [day],
        }
    if not any(results[s].get('accepted') for s in pending):
        return results, '本批没有可核验的腾讯收盘快照，后续批次已停止'
    return results, None


def execute(job):
    """Commit a bounded batch then yield to foreground jobs, also after a worker restart."""
    p = json.loads(job['parameters_json'])
    market = prep.get_market()
    day, identifier = job['target_date'], job['job_id']
    if (hosted_site() or job['kind'] != 'source_check' or not _valid(p, day, market.status()['snapshot_id'])
            or digest(p) != job['parameters_hash'] or rates.window(market)[-1] != day):
        raise ValueError('重点股收盘换手任务或主行情已变化')

    def check(db):
        rates.check_owner(db, job, p['snapshot_id'])
        if p['grant'] is not None:
            prep.require_grant(db, p['grant'], day, operation=OPERATION)

    def guard():
        with connect() as db:
            check(db)

    with connect() as db:
        check(db)
        done = {stage.removeprefix(STAGE): json.loads(details) for stage, details in db.execute(
            'SELECT stage,details_json FROM job_event WHERE job_id=? AND stage LIKE ?',
            (identifier, STAGE + '%'))}
        stopped = db.execute('SELECT message FROM job_event WHERE job_id=? AND stage=?',
                             (identifier, STOPPED)).fetchone()
    symbols = p['symbols']
    pending = [s for s in symbols if s not in done]
    problem = stopped[0] if stopped else None
    if pending and not stopped:
        results, problem = _collect(job, market, p, pending[:feed.BATCH], guard)
        done.update(results)
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            check(db)
            for symbol, details in results.items():
                msg = details.get('reason') or ('已复用' if details.get('reused') else '已留存腾讯收盘换手')
                tasks.append_event(db, identifier, STAGE + symbol, f'{symbol} · {msg}',
                                   'warning' if 'reason' in details else 'info', details=details)
            if problem:
                # Persist one stop event atomically. Unsent stocks must not look
                # checked or trigger more calls after a worker restart.
                tasks.append_event(db, identifier, STOPPED, problem, 'warning',
                                   details={'unchecked': len(symbols) - len(done)})
            elif len(done) < len(symbols):
                db.execute("""UPDATE job SET status='queued',lease_owner=NULL,lease_expires_at_ms=NULL,
                    phase=?,accepted_batches=? WHERE job_id=?""",
                    (f'重点股日换手 · 已核对 {len(done)}/{len(symbols)} 只',
                     len(done) * 100 // len(symbols), identifier))
                return
    added = sum(bool(d.get('accepted')) for d in done.values())
    cached = sum(bool(d.get('reused')) for d in done.values())
    missing = len(symbols) - added - cached
    message = f'{day} · 腾讯补齐 {added} 只，复用 {cached} 只' + (f'，待核 {missing} 只' if missing else '')
    if problem:
        message += ' · ' + problem
    elif missing and not added:
        message += ' · ' + next(d['reason'] for d in done.values() if 'reason' in d)
    tasks.finish(identifier, 'partial' if missing else 'succeeded', message, lease_owner=job['lease_owner'])
