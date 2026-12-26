"""Worker-only Hithink review collection. No external calls inside a transaction."""
from __future__ import annotations

import json

from app import core
from app.adapters.providers import ProviderError, provider_connection_scope
from app.hosted import hosted_site
from app.services import source_service as sources, task_service as tasks
from . import market, news
from .fields import Invalid, check
from .jobs import STALE, _validate_selection, market_inputs
from .store import (ACTIONS, DETAIL, LABELS, MORE, OPERATION, SCOPES, VERSION,
                    bind, head, load, save, slot)


def _provider_failure(error):
    code = str(error.code)
    if error.failure_kind == 'daily_limited':
        return '同花顺当日额度已用完，请明日再试', True
    if error.status == 429 or code == '4001':
        return '来源限流，已停止本次剩余请求，请稍后再试', True
    if error.status in (401, 403) or code in ('2001', '2003', '2004'):
        return '来源拒绝访问，请核对凭据及权限', True
    if code == '3002':
        return '来源暂无该范围的数据', False
    return '未取得可核验的来源响应，请稍后再试', False


def _owned(db, job, plan):
    row = db.execute("""SELECT status,lease_owner,lease_expires_at_ms,kind,target_date,parameters_hash,
                       parameters_json FROM job WHERE job_id=?""", (job['job_id'],)).fetchone()
    if row and row['status'] == 'paused':
        raise tasks.TaskPaused()
    if (not row or row['status'] != 'running' or not job.get('lease_owner') or
            job['lease_owner'] != row['lease_owner'] or (row['lease_expires_at_ms'] or 0) <= core.now_ms()):
        raise tasks.TaskCancelled()
    if (hosted_site() or row['kind'] != 'source_check' or row['target_date'] != plan.get('date')
            or row['parameters_hash'] != core.digest(plan) or row['parameters_json'] != job['parameters_json']
            or not sources.configured(db, 'fuyao')
            or core.digest(sources._credential_revision(db, 'fuyao')) != plan.get('credential_hash')):
        raise ValueError('任务或同花顺授权已变化，请重新提交')
    if head(db, plan['slot']).get('sha') != plan['base']:
        raise ValueError(STALE)
    if plan['snapshot_id'] is not None:
        current = db.execute("""SELECT json_extract(s.lineage_json,'$.market_snapshot_id')
            FROM published_head h JOIN dataset_snapshot s ON h.snapshot_id=s.snapshot_id
            WHERE h.module='daily_raw' ORDER BY h.changed_at_ms DESC LIMIT 1""").fetchone()
        if current and current[0] != plan['snapshot_id']:
            raise ValueError('本机行情代际已变化，请重新提交')


def _collect(name, fetch, plan, old, master):
    if plan['action'] in DETAIL:
        return news.detail(fetch, plan, old, core.now_ms)
    if name in ('flash', 'topics', 'timeline', 'notices'):
        return news.listing(fetch, name, plan, old, core.now_ms)
    if name == 'boards':
        return market.boards(fetch, plan, master)
    if name == 'anomaly':
        return market.anomaly(fetch, plan, master)
    if name == 'auction':
        return market.auction(fetch, plan, old)
    return {'trend': market.trend, 'institution': market.institution, 'hot': market.hot}[name](fetch, plan)


def collect_section(name, client, guard, plan, old, master, *, max_attempts=2, timeout=12):
    """Share the same response checks and evidence for explicit and post-close requests."""
    proofs = []

    def fetch(path, **params):
        guard()
        payload = client.request(path, params, before_attempt=guard, max_attempts=max_attempts, timeout=timeout)
        guard()
        check(isinstance(payload, dict) and payload.get('code') == 0 and isinstance(payload.get('data'), dict))
        check(not client.key or client.key not in core.dumps(payload), '来源响应包含敏感字段，已拒绝留存')
        proofs.append({'path': path, 'sha256': core.digest(payload), 'request_sha256': core.digest(params),
                       'at_ms': core.now_ms()})
        return payload['data']

    result = _collect(name, fetch, plan, old, master)
    guard()
    if plan['action'] not in DETAIL:
        result['fetched_at_ms'] = core.now_ms()
    result['_proofs'] = proofs
    result['_previous'] = plan['base'] if old else None
    result['source_sha256'] = core.digest({'requests': proofs, 'previous': result['_previous']})
    result['snapshot_id'] = plan['snapshot_id']
    return result


def _publish(job, plan, sections, successes, failures):
    key, at = plan['slot'], core.now_ms()
    sha = save(key, sections) if successes else plan['base']
    warnings = [name for name in successes if sections[name].get('warning')]
    status = 'failed' if not successes else 'partial' if failures or warnings else 'succeeded'
    lines = [f'{LABELS[name]} {len(sections[name]["items"])} 条' for name in successes]
    lines.extend(f'{LABELS[name]} · {message}' for name, message in failures.items())
    lines.extend(sections[name]['warning'] for name in warnings)
    message = '，'.join(lines)
    last = {'task_id': job['job_id'], 'status': status, 'at_ms': at, 'action': plan['action'],
            'message': message, 'succeeded': successes}

    def commit(db):
        _owned(db, job, plan)
        errors = head(db, key).get('failures', {})
        for name in successes:
            errors.pop(name, None)
        for name, reason in failures.items():
            errors[name] = {'reason': reason, 'at_ms': at, 'action': plan['action']}
        bind(db, key, {'sha': sha, 'last': last, 'failures': errors})
        if plan['action'] == 'boards' and 'boards' in successes:
            for row in sections['boards']['items']:
                if row['indexes'] is not None:
                    bind(db, slot('membership', symbol=row['id']),
                         {'sha': sha, 'at': sections['boards']['fetched_at_ms']})
        tasks.append_event(db, job['job_id'], VERSION, message,
                           details={'sha256': sha, 'replaced': plan['base'], 'accepted': successes})

    tasks.finish(job['job_id'], status, message, message if status == 'failed' else None,
                 lease_owner=job['lease_owner'], on_finish=commit)


@provider_connection_scope()
def execute(job):
    plan = json.loads(job['parameters_json'])
    action = plan.get('action')
    if (plan.get('version') != VERSION or plan.get('operation') != OPERATION or action not in ACTIONS
            or plan.get('source_id') != 'fuyao' or hosted_site()):
        raise ValueError('同花顺任务版本或数据源未通过核验')
    key, snapshot, master = market_inputs(action, plan['date'], plan['instrument_id'], plan['instrument_ids'])
    if key != plan['slot'] or snapshot != plan['snapshot_id']:
        raise ValueError('本机行情代际或资料范围已变动，请重新提交')

    def guard():
        with core.connect() as db:
            db.execute('BEGIN')
            _owned(db, job, plan)

    guard()
    try:
        sections = load(key, plan['base'])
    except ValueError:
        if action in MORE or action in DETAIL:
            raise
        sections = {}
    _validate_selection(action, sections, plan['item_id'])
    client, revision = sources._session('fuyao')
    if core.digest(revision) != plan['credential_hash']:
        raise ValueError('同花顺凭据已变化，请重新提交')
    scope, single = ACTIONS[action]
    names = (single,) if single else SCOPES[scope]
    successes, failures = [], {}
    stop = None

    for index, name in enumerate(names):
        if stop:
            failures[name] = '未请求，' + stop
            continue
        guard()
        tasks.progress(job['job_id'], 'fuyao_' + name, 5 + 85 * index // len(names),
                       '核验' + LABELS[name], lease_owner=job['lease_owner'])
        old = sections.get(name, {})
        try:
            result = collect_section(name, client, guard, plan, old, master)
        except ProviderError as exc:
            reason, halted = _provider_failure(exc)
            failures[name] = reason
            if halted:
                stop = reason
            continue
        except Invalid as exc:
            failures[name] = str(exc)
            continue
        except (ValueError, TypeError, OverflowError, KeyError):
            guard()  # A changed lease or credential must abort the whole publication.
            failures[name] = '来源格式、股票或日期无法核验'
            continue
        successes.append(name)
        sections[name] = result
    guard()
    _publish(job, plan, sections, successes, failures)
