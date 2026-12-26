"""Small UI projection, in the existing task-activity read transaction."""
from __future__ import annotations

import json

from . import automatic_tasks as auto, close_plan as plan, sync_progress, task_service as tasks
from .sync_clock import local_now


def _latest(db, day, stage, ids):
    rows = plan._rows(db, day, stage)
    if not rows:
        return None
    ids.extend(r['job_id'] for r in rows)
    row = rows[0]
    event = db.execute('SELECT details_json FROM job_event WHERE job_id=? AND stage=? ORDER BY seq DESC LIMIT 1',
                       (row['job_id'], plan.RESULT)).fetchone()
    result = json.loads(event[0]) if event else {}
    fields = ('ready', 'message', 'supplier_count', 'notices_planned', 'notices_checked',
              'incomplete_windows', 'new_or_changed', 'notice_issue', 'notices_fallback', 'fallback_issue')
    return {'slot': row['request_key'][-5:], 'status': row['status'], 'id': row['job_id'],
            **{k: result[k] for k in fields if k in result}}


def _review(db, day, ids):
    from .abnormal_review.after_close import key
    keys = [key(day, slot) for slot in plan.EVENING]
    rows = db.execute("""SELECT job_id,request_key,status FROM job
        WHERE request_key IN (?,?,?) AND kind='source_check' AND target_date=?
        AND json_extract(parameters_json,'$.operation')='abnormal_review'
        ORDER BY request_key DESC""", (*keys, day)).fetchall()
    if not rows:
        return None
    ids.extend(row['job_id'] for row in rows)
    row = rows[0]
    return {'slot': row['request_key'][-5:], 'status': row['status'], 'id': row['job_id']}


def progress(db):
    now = local_now()
    day, clock = now.date().isoformat(), now.strftime('%H:%M')
    lock = sync_progress.lock_record(db)
    if lock and not lock.get('background'):
        return None
    head = auto._json(db, sync_progress.BACKGROUND_HEAD, {})
    current = head.get('day') == day or bool(lock)
    config = auto._json(db, auto.CONFIG_KEY, {}).get('after_close', {})
    scheduled = plan.selected(config) and config.get('enabled') is True
    if not current and not (scheduled and clock >= plan.PROBES[0]):
        return None
    if lock:
        day = head['day']
    ids = []
    checks = {name: _latest(db, day, name, ids) for name in plan.SLOTS}
    if review := _review(db, day, ids):
        checks['abnormal'] = review
    root = db.execute("SELECT * FROM job WHERE job_id=? AND kind='increment'", (head['id'],)).fetchone() if current else None
    if not root and not ids:
        return None
    result = {'date': day, 'published_date': tasks.initialization_state(db)['data_end'],
              'scheduled': scheduled, 'checks': checks, 'ids': ids, 'running': bool(lock),
              'closed': day < now.date().isoformat() or clock > plan.EVENING[-1]}
    if root:
        items, _, issues, state, _, _ = sync_progress._chain_state(db, root)
        step = next((r for r in items if r['status'] == 'running'), None)
        ids.extend(r['job_id'] for r in items)
        board = next((r for r in reversed(items) if r.get('operation') == 'sector_charts'), None)
        result.update(root_id=root['job_id'], status=state, issues=issues[:2],
                      board=board.get('coverage_summary') if board else None,
                      current=step['title'] if step else None,
                      finished=sum(r['status'] in sync_progress.SUCCESS for r in items), total=len(items))
    active = next((v for v in checks.values() if v and v['status'] in ('queued', 'running')), None)
    if active:
        result['running'] = True
        result['current'] = ('异动提醒与收盘测算' if active is review else
                             plan.LABELS[next(k for k, v in checks.items() if v is active)])
    return result
