"""Resumable, one-session-at-a-time preparation of free daily turnover."""

from __future__ import annotations

from collections import Counter
from contextlib import nullcontext
import json
import re

from app.adapters import baostock_access, baostock_public as source
from app.adapters.providers import ProviderError
from app.analytics import stock_turnover as store
from app.core import connect, digest, get_market
from app.services import task_service as tasks
from app.services.market_source_proof import verified_price_source
from app.services.sync_clock import now_china

OPERATION = 'stock_turnover'
VERSION = store.VERSION
HISTORY = 420
REJECTED = VERSION + '-gap'


def window(market):
    status = market.status()
    days = [d for d in market.calendar() if d <= status['data_end']][-HISTORY:]
    if not days or days != sorted(set(days)) or not status.get('snapshot_id') or days[-1] != status['data_end']:
        raise ValueError('缺少可核验的收盘交易日')
    return days


def _plan(market, grant=None, *, probe=None):
    days = window(market)
    return {
        'operation': OPERATION,
        'version': VERSION,
        'source_id': source.SOURCE,
        'snapshot_id': market.status()['snapshot_id'],
        'as_of': days[-1],
        'days': days[-1:] if grant else days,
        'grant': grant,
        **({'probe': probe} if probe is not None else {}),
    }


def _valid_plan(p):
    days = p.get('days')
    return (
        p.get('version') == VERSION
        and p.get('source_id') == source.SOURCE
        and p.get('operation') == OPERATION
        and isinstance(days, list)
        and 0 < len(days) <= HISTORY
        and all(isinstance(d, str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', d) for d in days)
        and sorted(set(days)) == days
        and p.get('as_of') == days[-1]
        and p.get('snapshot_id')
        and 'grant' in p
        and ('probe' not in p or p['grant'] is None and type(p['probe']) is int and p['probe'] > 0)
        and (p['grant'] is None or isinstance(p['grant'], dict) and len(days) == 1)
    )


def receipts(days, *, db=None):
    """Each day is committed in its own guarded transaction, including before a pause."""
    wanted, found = set(days), {}
    if not wanted:
        return found
    with connect() if db is None else nullcontext(db) as db:
        jobs = db.execute(
            """SELECT job_id,parameters_json,parameters_hash,target_date FROM job
            WHERE kind='source_check' AND json_extract(parameters_json,'$.operation')='stock_turnover'
                AND target_date>=? ORDER BY created_at_ms DESC,rowid DESC""",
            (min(wanted),),
        )
        for job in jobs:
            p = json.loads(job['parameters_json'])
            if (
                not _valid_plan(p)
                or digest(p) != job['parameters_hash']
                or job['target_date'] != p['as_of']
                or not wanted.intersection(p['days'])
            ):
                continue
            frozen = set(p['days'])
            for r in db.execute(
                """SELECT details_json FROM job_event WHERE job_id=? AND stage=?
                                     ORDER BY seq DESC""",
                (job['job_id'], VERSION),
            ):
                record = json.loads(r[0])
                day = record.get('day')
                if (
                    day not in wanted
                    or day not in frozen
                    or record.get('snapshot_id') != p['snapshot_id']
                    or not record.get('fetched_at')
                    or any(
                        not re.fullmatch('[a-f0-9]{64}', str(record.get(k)))
                        for k in ('sha256', 'source_sha256')
                    )
                ):
                    continue
                found[day] = record
                wanted.remove(day)
            if not wanted:
                break
    return found


def checked(days):
    found = receipts(days)
    directory = store.directory()
    for day, record in list(found.items()):
        try:
            store.verify(record, directory=directory)
        except (ValueError, OSError):
            del found[day]
    return found


def day_covered(day):
    """Combined verified coverage for evening review and the secondary close feed only."""
    from app.services import stock_market_ledger

    if day in checked([day]):
        return True
    with connect() as db:
        return day in stock_market_ledger.coverage(db, [day], verify=True)


def _lookups(originals, *, db=None):
    """A lookup is eligible only for the exact acknowledged source hashes."""
    if not originals:
        return
    with connect() if db is None else nullcontext(db) as db:
        items = db.execute(
            """SELECT e.details_json FROM job j JOIN job_event e ON e.job_id=j.job_id
              WHERE j.kind='source_check' AND j.target_date>=?
              AND json_extract(j.parameters_json,'$.operation')='stock_turnover'
              AND e.stage=? ORDER BY j.created_at_ms DESC,e.seq DESC""",
            (min(originals), store.LOOKUP),
        ).fetchall()
    for item in items:
        try:
            proof = json.loads(item[0])
            members = proof['members']
            if (
                len(members) != store.GROUP_SIZE
                or len({r[0] for r in members}) != len(members)
                or not re.fullmatch('[a-f0-9]{64}', proof['sha256'])
            ):
                continue
            subset = {
                d
                for d, sha, source_sha in members
                if d in originals
                and originals[d]['sha256'] == sha
                and originals[d]['source_sha256'] == source_sha
            }
            if subset:
                yield proof, subset
        except (KeyError, TypeError, ValueError, IndexError):
            continue


def _prepare_lookup(originals):
    """Build at most one small group per worker slice, never on API reads."""
    if len(originals) < store.GROUP_SIZE:
        return None
    pending = set(originals)
    for proof, dates in _lookups(originals):
        try:
            store.verify(proof)
        except (OSError, ValueError, KeyError):
            continue
        pending.difference_update(dates)
    if len(pending) >= store.GROUP_SIZE:
        group = sorted(pending)[-store.GROUP_SIZE :]
        return store.build_lookup([originals[d] for d in group])


def stock_rows(symbol, days, *, db=None, suspension_candidates=()):
    if not days or not symbol.endswith(('.SH', '.SZ')):
        return {}, {}, None
    rows, sources, issue = {}, {}, None
    try:
        directory = store.directory()
    except (OSError, ValueError):
        return {}, {}, 'BaoStock 换手目录不可用，请核验本地资料'
    originals = receipts(days, db=db)
    for day, proof in list(originals.items()):
        try:
            store.verify(proof, directory=directory)
        except (OSError, ValueError):
            issue = '部分 BaoStock 换手原件未通过复核，可重新准备'
            del originals[day]
    remaining = set(originals)
    for proof, dates in _lookups(originals, db=db):
        selected = remaining.intersection(dates)
        if not selected:
            continue
        try:
            values = store.lookup(symbol, proof, directory)
        except (OSError, ValueError, TypeError, KeyError, IndexError):
            continue  # Missing or broken derived data always falls back to the original day.
        for day in selected.intersection(values):
            rows[day], sources[day] = values[day], originals[day]
        remaining.difference_update(selected)
    for day in remaining:
        proof = originals[day]
        try:
            row = store.read(symbol, proof, directory=directory)
        except (OSError, ValueError, TypeError, KeyError, IndexError):
            issue = '部分 BaoStock 换手原件未通过复核，可重新准备'
            continue
        if row:
            rows[day], sources[day] = row, proof
    # Keep the original numeric lookup and its callers unchanged. Only the
    # chip model asks for explicit halt records, never inferred from absence.
    for day in (originals.keys() - rows.keys()).intersection(suspension_candidates):
        proof = originals[day]
        try:
            if store.suspended(symbol, proof, directory=directory):
                rows[day], sources[day] = {'date': day, 'suspended': True}, proof
        except (OSError, ValueError, TypeError, KeyError, IndexError):
            issue = '部分 BaoStock 停牌记录未通过复核'
    return rows, sources, issue


def create(market, request_key=None, *, grant=None, verify_access=False):
    from fastapi import HTTPException

    plan = _plan(market, grant)
    if request_key:
        with connect() as db:
            exists = db.execute('SELECT parameters_json FROM job WHERE request_key=?', (request_key,)).fetchone()
        if exists:
            if verify_access:
                plan['probe'] = json.loads(exists[0]).get('probe')
            return tasks.create_task('source_check', plan, target_date=plan['as_of'], request_key=request_key)
    if len(checked(plan['days'])) == len(plan['days']):
        return {'cache_hit': True, 'as_of': plan['as_of']}
    state = baostock_access.restriction()
    if state and verify_access and not grant and state['can_verify']:
        plan['probe'] = state['observed_at_ms']
    elif state:
        raise HTTPException(409, baostock_access.MESSAGE)
    elif verify_access:
        raise HTTPException(409, '本机访问状态已更新，请刷新后按实际缺口补齐')
    return tasks.create_task('source_check', plan, target_date=plan['as_of'], request_key=request_key)


def check_owner(db, job, snapshot):
    row = db.execute(
        'SELECT status,lease_owner,parameters_hash FROM job WHERE job_id=?', (job['job_id'],)
    ).fetchone()
    if row and row['status'] == 'paused':
        raise tasks.TaskPaused()
    if (
        not row
        or row['status'] != 'running'
        or not job['lease_owner']
        or row['lease_owner'] != job['lease_owner']
        or row['parameters_hash'] != job['parameters_hash']
    ):
        raise tasks.TaskCancelled()
    head = db.execute("""SELECT json_extract(s.lineage_json,'$.market_snapshot_id')
        FROM published_head h JOIN dataset_snapshot s USING(snapshot_id)
        WHERE h.module='daily_raw' ORDER BY h.changed_at_ms DESC LIMIT 1""").fetchone()
    if not head or head[0] != snapshot:
        raise ValueError('主行情代际已切换，已存交易日保留，请按新代际补齐剩余日期')


def _failed(identifier):
    with connect() as db:
        events = db.execute(
            """SELECT stage,json_extract(details_json,'$.day') FROM job_event
            WHERE job_id=? AND stage IN (?,?) ORDER BY seq""",
            (identifier, VERSION, REJECTED),
        )
        attempts = Counter()
        last_gap = {}
        successful = consecutive = 0
        for stage, day in events:
            if stage == VERSION:
                successful += 1
                consecutive = 0
            else:
                attempts[day] += 1
                last_gap[day] = successful
                consecutive += 1
    # A missing recent day blocks all 210-day estimates. Let a transient
    # failure cool down for four other sessions, not the entire backfill.
    return attempts, consecutive, {d: successful - before for d, before in last_gap.items()}


def _source_proof(market):
    status = market.status()
    if isinstance(status.get('files'), list) and not verified_price_source(market, status):
        raise ValueError('换手核验缺少主行情来源证明')


def execute(job):
    """Relinquish the only worker after each day so foreground jobs can run."""
    p = json.loads(job['parameters_json'])
    market = get_market()
    if (
        job['kind'] != 'source_check'
        or not _valid_plan(p)
        or p['as_of'] != job['target_date']
        or p != _plan(market, p['grant'], probe=p.get('probe'))
        or digest(p) != job['parameters_hash']
    ):
        raise ValueError('沪深换手任务或主行情已变化，请按新代际补齐')
    identifier, owner, days = job['job_id'], job['lease_owner'], p['days']
    snapshot = p['snapshot_id']

    def guard(db):
        check_owner(db, job, snapshot)
        if p['grant']:
            from app.services.stock_prepare import require_grant

            require_grant(db, p['grant'], p['as_of'], operation=OPERATION)

    with connect() as db:
        guard(db)
    seen = checked(days)
    failures, streak, successes_since = _failed(identifier)
    # Automatic first check and evening retry are distinct slots. Never issue
    # back-to-back requests for a single day, even on a manual repair.
    def wanted(d, just_accepted=False):
        cooled = successes_since.get(d, 0) + int(just_accepted) >= 4
        return d not in seen and (not failures[d] or not p['grant'] and failures[d] == 1 and cooled)

    pending = [d for d in reversed(days) if wanted(d)]
    reason = failure = None
    probe = p.get('probe') if baostock_access.restriction() else None
    if pending and streak < 4:
        day = pending[-1] if probe else pending[0]
        tasks.progress(
            identifier,
            '沪深换手 · ' + day,
            len(seen) * 100 // len(days),
            f'已留存 {len(seen)}/{len(days)} 日，正在核验 {day}',
            lease_owner=owner,
        )
        _source_proof(market)
        with connect() as db:
            guard(db)
        try:
            baostock_access.require_access(probe)
            rows = source.collect(day, probe=probe) if probe else source.collect(day)
            with connect() as db:
                guard(db)
            _source_proof(market)
            if rows == []:
                raise ProviderError('BaoStock 已连接，所查日期暂无数据', failure_kind='not_ready')
            proof = store.store(day, rows, market.stock_daily_for_turnover(day))
        except ProviderError as error:
            failure = error.failure_kind or 'source'
            reason = str(error)[:150]
            proof = None
        except store.IncompleteDay as error:
            failure, reason = 'incomplete', str(error)
            proof = None
        except ValueError as error:
            failure = 'validation'
            reason = '数据核验失败 · ' + (str(error)[:120] if type(error) is ValueError else '来源格式异常')
            proof = None
        lookup = None
        if proof:
            try:
                available = checked(window(market)) if p['grant'] else seen
                lookup = _prepare_lookup({**available, day: proof})
            except Exception as error:
                # A disposable read accelerator can never veto a verified quote.
                import logging

                logging.getLogger(__name__).warning('日换手索引暂未生成 %s', type(error).__name__)
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            guard(db)
            if proof:
                seen[day] = proof
                proof.update(snapshot_id=snapshot, fetched_at=now_china().isoformat(timespec='seconds'))
                if lookup:
                    tasks.append_event(
                        db, identifier, store.LOOKUP, '已按证券整理本机日换手查询索引', details=lookup
                    )
                tasks.append_event(
                    db,
                    identifier,
                    VERSION,
                    f'{day} 已对账 {proof["matched"]}/{proof["local_count"]} 只沪深股票',
                    details=proof,
                )
                streak = 0
            else:
                failures[day] += 1
                streak += 1
                tasks.append_event(
                    db,
                    identifier,
                    REJECTED,
                    day + ' · ' + reason,
                    'warning',
                    details={'day': day, 'reason': reason, 'failure_kind': failure,
                             'checked_at': now_china().isoformat(timespec='seconds'),
                             **({'code': baostock_access.CODE} if failure == 'access_denied' else {})},
                )
            requeue = (not (probe and not proof) and failure not in ('access_denied', 'sdk', 'login')
                       and streak < 4 and any(wanted(d, bool(proof)) for d in days))
            if requeue:
                db.execute(
                    """UPDATE job SET status='queued',lease_owner=NULL,lease_expires_at_ms=NULL,
                    phase=?,accepted_batches=max(accepted_batches,?) WHERE job_id=?""",
                    (
                        f'沪深换手 · 已留存 {len(seen)}/{len(days)} 日',
                        min(99, len(seen) * 100 // len(days)),
                        identifier,
                    ),
                )
        if proof and probe:
            baostock_access.verified(probe)
        if requeue:
            return
    message = f'沪深换手已留存 {len(seen)}/{len(days)} 个交易日'
    if reason:
        message += f'。{day} · {reason}'
        if probe and failure != 'access_denied':
            message += '。首日未通过，未继续补缺'
        elif streak >= 4:
            message += '。连续 4 次未通过，本次已停止'
    tasks.finish(identifier, 'succeeded' if len(seen) == len(days) else 'partial', message, lease_owner=owner)
