"""Chart-only recent CNInfo notices, with separate, non-official fallback titles."""
from __future__ import annotations

import json
from datetime import datetime

from fastapi import HTTPException

from app.services.queue_admission import foreground_pending
from app.adapters import stock_notices as source
from app.adapters.research_public import AnnouncementDataError, announcement_rows
from app.analytics.stock_tape import _raw_ok, notice_window
from app.core import connect, digest, get_market, now_ms
from app.hosted import hosted_site
from app.services import notice_fallback, stock_tape as tape, stock_view_cache as cache, task_service as tasks
from app.services.stock_prepare import options
from app.services.stock_tape_history import ERRORS, public_task
from app.services.stock_turnover import check_owner
from app.services.sync_clock import CHINA

OPERATION = 'stock_notices'
VERSION = 'stock-notices-v1'
UNAVAILABLE = '巨潮近期公告未通过核验，自动查询暂停 15 分钟'
COOLING = '巨潮公告冷却中，本次未重复请求巨潮'
BUSY = '工作进程正忙，本次跳过近期公告'
UNVERIFIED = '该股近期公告的身份或内容未通过核验，未记为无公告'


def _local():
    if hosted_site():
        raise HTTPException(403, '近期公告暂存仅限本机')


def _key(symbol, day):
    # One foreground attempt per stock per published close, even across tabs.
    return ':'.join((VERSION, symbol, day))


def _plan(symbol, day, snapshot, grants):
    return {
        'operation': OPERATION, 'version': VERSION, 'source_id': source.SOURCE,
        'instrument_id': symbol, 'as_of': day, 'snapshot_id': snapshot,
        'open_id': grants['open_id'], 'notices_id': grants['notices_id'],
        'request': source.spec(day),
        **notice_fallback.frozen(grants),
    }


def _checked(body, symbol, day):
    spec = source.spec(day)
    view = notice_window(body, symbol, spec)
    coverage = body['coverage']
    declared = coverage.get('declared_total')
    pages = body.get('raw_pages')
    if (type(declared) is not int or declared < len(view['items'])
            or coverage.get('pages') != 1 or coverage.get('max_pages') != 1
            or not isinstance(pages, list) or len(pages) != 1 or not isinstance(pages[0], dict)
            or pages[0].get('totalAnnouncement') != declared):
        raise ValueError('近期公告窗口未通过核验')
    rows = announcement_rows(pages[0], first_page=True)
    if (len(rows) > spec['page_size']
            or any(not isinstance(raw, dict) or not isinstance(raw.get('announcementTitle'), str)
                   for raw in rows)
            or len(view['items']) > spec['page_size']
            or any(len(item['title']) > 1000 for item in view['items'])
            or (view['complete'] and declared != len(view['items']))
            or (not view['items'] and not view['complete'])):
        raise ValueError('近期公告窗口未通过核验')
    return {**view, 'declared': declared}


def preview(db, symbol, day, snapshot):
    from .close_sources import notice_preview
    view = _on_open_preview(db, symbol, day, snapshot)
    evening = notice_preview(db, symbol, day, snapshot)
    if evening and (evening['fetched_at'] > (view.get('fetched_at') or '')):
        return {**view, **evening}
    if not view['available']:
        view.update(notice_fallback.preview(db, symbol, day, snapshot))
    return view


def chart_preview(db, symbol, day, snapshot):
    """Show a previous on-open receipt separately while the new close is unchecked."""
    view = preview(db, symbol, day, snapshot)
    if view['available']:
        return view
    start = source.spec(day)['start']
    # Indexed lookup only. Never try to reconstruct a cleared file from job logs.
    prior = db.execute(
        """SELECT request_key,target_date,parameters_json FROM job
           WHERE request_key>=? AND request_key<? AND kind='source_check'
             AND status IN ('succeeded','partial')
             AND EXISTS (SELECT 1 FROM job_event e WHERE e.job_id=job.job_id AND e.stage=?)
           ORDER BY request_key DESC LIMIT 1""",
        (_key(symbol, start), _key(symbol, day), VERSION),
    ).fetchone()
    if prior:
        try:
            stamp = prior['target_date']
            generation = json.loads(prior['parameters_json'])['snapshot_id']
            if (not isinstance(generation, str) or not generation or not start <= stamp < day
                    or prior['request_key'] != _key(symbol, stamp)):
                return view
            saved = _on_open_preview(db, symbol, stamp, generation)
            if saved['available'] and any(row['published_date'] >= start for row in saved['items']):
                view['previous'] = {
                    **{k: saved[k] for k in ('instrument_id', 'as_of', 'snapshot_id', 'source',
                                             'fetched_at', 'expires_ms', 'sha256', 'available', 'reason')},
                    'start': start, 'end': stamp, 'complete': saved['complete'],
                    'items': [row for row in saved['items'] if row['published_date'] >= start],
                }
        except ERRORS:
            pass
    return view


def _on_open_preview(db, symbol, day, snapshot):
    """One indexed receipt lookup on the initial chart read. No directory walks or downloads."""
    _local()
    row = db.execute(
        """SELECT j.job_id,j.status,j.phase,j.accepted_batches,j.error_summary,j.parameters_json,
                  j.parameters_hash,j.target_date,e.details_json
           FROM job j LEFT JOIN job_event e ON e.job_id=j.job_id AND e.stage=?
           WHERE j.kind='source_check' AND j.request_key=? ORDER BY e.seq DESC LIMIT 1""",
        (VERSION, _key(symbol, day)),
    ).fetchone()
    settings = options(db)
    view = {'version': VERSION, 'instrument_id': symbol, 'as_of': day, 'snapshot_id': snapshot,
            'source': '巨潮资讯', 'available': False, 'complete': False, 'items': [], 'reason': None,
            'task': public_task(row) if row else None,
            'can_auto': bool(not row and settings['on_open'] and settings['recent_notices'])}
    if not row:
        return view
    if row['status'] not in ('succeeded', 'partial') or not row['details_json']:
        if row['status'] not in ('running', 'queued'):
            view['reason'] = row['error_summary'] or '本次未取得近期公告'
        return view
    try:
        plan = json.loads(row['parameters_json'])
        if (digest(plan) != row['parameters_hash'] or row['target_date'] != day
                or plan != _plan(symbol, day, snapshot, plan)):
            raise ValueError('近期公告任务与当前行情不符')
        proof = json.loads(row['details_json'])
        body = cache.read('notices', symbol, VERSION, proof)
        return {**view, **_checked(body, symbol, day), 'sha256': proof['sha256'],
                'fetched_at': datetime.fromtimestamp(proof['stored_ms'] / 1000, CHINA).isoformat(),
                'expires_ms': proof['stored_ms'] + cache.LIMITS['notices'][2]}
    except ERRORS:
        return {**view, 'reason': '近期公告暂存已清理、过期或无法核验'}


def _current(market, symbol, day):
    _local()
    status = tape._check(market, symbol, day)
    if day != status['data_end']:
        raise HTTPException(409, '历史观察日仅查留档或手动加载公告')
    return status['snapshot_id']


def read(market, symbol, day):
    snapshot = _current(market, symbol, day)
    with connect() as db:
        view = preview(db, symbol, day, snapshot)
    if market.status()['snapshot_id'] != snapshot:
        raise HTTPException(409, '主行情已切换，请重新核对公告')
    return view


def _cooldown(db):
    now = now_ms()
    row = db.execute(
        """SELECT max(created_at_ms) FROM job WHERE kind='source_check'
           AND json_extract(parameters_json,'$.operation')='stock_notices'
           AND created_at_ms>? AND status='partial' AND error_summary=?""",
        (now - 15 * 60_000, UNAVAILABLE),
    ).fetchone()
    return row[0] + 15 * 60_000 - now if row and row[0] is not None else 0


def _archived(market, symbol, day):
    if not _raw_ok(tape._context(market, symbol, day)[0].get(day)):
        raise ValueError('当前交易日缺少可核验的个股收盘，不自动查询公告')
    values, _, _ = tape._view(market, symbol, day, ('notices',))
    return values['notices']['available']


def _can_queue(row, symbol, day, snapshot):
    # An unstarted automatic review can yield to an interactive request for this
    # close. Running reviews and unrelated manual work still own their place.
    if row['kind'] != 'source_check' or row['target_date'] != day:
        return False
    plan = json.loads(row['parameters_json'])
    if not isinstance(plan, dict) or plan.get('snapshot_id') != snapshot:
        return False
    if plan.get('operation') == 'abnormal_review':
        return row['status'] == 'queued' and isinstance(plan.get('scheduled_review'), dict)
    if plan.get('instrument_id') != symbol or plan.get('as_of') != day:
        return False
    if plan.get('operation') == 'stock_tape':
        return plan.get('trigger') == 'open' and plan.get('scope') == 'chart'
    if plan.get('operation') == 'company_verification':
        from .company_verification import is_automatic
        return is_automatic(row['request_key'], symbol, day)
    return False


def create(market, payload):
    _local()
    if (set(payload) != {'instrument_id', 'date', 'snapshot_id', 'trigger'}
            or payload['trigger'] != 'open'):
        raise ValueError('只接受从当前个股资料栏发起的近期公告请求')
    symbol, day = payload['instrument_id'], payload['date']
    snapshot = _current(market, symbol, day)
    if payload['snapshot_id'] != snapshot:
        raise HTTPException(409, '主行情已切换，请重新核对公告')
    with connect() as db:
        current = options(db)
        if not current['on_open'] or not current['recent_notices']:
            raise HTTPException(403, '打开资料栏时查询近期公告尚未开启')
        view = preview(db, symbol, day, snapshot)
        if not view['can_auto']:
            return view
        extra = notice_fallback.freeze(db)
        wait = _cooldown(db)
        if wait and (not extra or view.get('fallback') or view.get('fallback_reason')):
            return {**view, 'can_auto': False, 'reason': UNAVAILABLE, 'retry_after_ms': wait}
        if foreground_pending(db, can_queue_behind=lambda row: _can_queue(row, symbol, day, snapshot)):
            return {**view, 'can_auto': False, 'reason': BUSY, 'retry_after_ms': 3000}
    if _archived(market, symbol, day):
        return {**view, 'can_auto': False, 'reason': '已有手动留存公告，请刷新查看'}
    tasks.create_task('source_check', _plan(symbol, day, snapshot, {**current, **extra}), target_date=day,
                      request_key=_key(symbol, day))
    return read(market, symbol, day)


def execute(job):
    _local()
    market = get_market()
    p = json.loads(job['parameters_json'])
    symbol, day = p['instrument_id'], p['as_of']
    snapshot = _current(market, symbol, day)
    if (job['kind'] != 'source_check' or job['target_date'] != day or job['parameters_hash'] != digest(p)
            or job['request_key'] != _key(symbol, day) or p != _plan(symbol, day, snapshot, p)):
        raise ValueError('近期公告任务与原计划不符')
    identifier, owner = job['job_id'], job['lease_owner']

    def guard(db=None):
        _local()
        if db is None:
            with connect() as connection:
                guard(connection)
            return
        check_owner(db, job, snapshot)
        current = options(db)
        if (not current['on_open'] or not current['recent_notices']
                or any(p[k] != current[k] for k in ('open_id', 'notices_id'))):
            raise ValueError('近期公告授权已变更，未继续请求')

    def unavailable(reason):
        guard()
        count, issue = notice_fallback.supplement(job, p, [symbol], guard)
        guard()
        note = '已显示同花顺备用标题，巨潮原文待核验' if count else issue or reason
        tasks.finish(identifier, 'partial', note, reason, lease_owner=owner)

    with connect() as db:
        guard(db)
        wait = _cooldown(db)
        # An evening batch may have supplied an official receipt while this job was queued.
        ready = preview(db, symbol, day, snapshot)['available']
    if (ready or now_ms() - job['created_at_ms'] > 60_000
            or (wait and notice_fallback.MARKER not in p) or _archived(market, symbol, day)):
        guard()
        tasks.finish(identifier, 'succeeded', '本次已跳过近期公告，未联网', lease_owner=owner)
        return
    if wait:
        # Supplying other stocks during an outage must not renew CNInfo's cooldown.
        return unavailable(COOLING)
    try:
        body = source.collect(symbol, day, guard=guard)
    except AnnouncementDataError:
        return unavailable(UNVERIFIED)
    except ERRORS:
        return unavailable(UNAVAILABLE)
    try:
        view = _checked(body, symbol, day)
    except ERRORS:
        return unavailable(UNVERIFIED)
    guard()
    proof = cache.store('notices', symbol, VERSION, body)
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        guard(db)
        tasks.append_event(db, identifier, VERSION, '核验公告证券、日期和原文地址后暂存', details=proof)
    count = len(view['items'])
    note = f'近 30 日公告已暂存 {count} 条'
    tasks.finish(identifier, 'succeeded' if view['complete'] else 'partial', note, view['reason'], lease_owner=owner)
