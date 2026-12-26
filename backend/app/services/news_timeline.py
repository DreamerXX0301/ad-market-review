"""Read-only projection of immutable news versions and original stage archives."""
from __future__ import annotations

from datetime import datetime, time, timedelta
from fastapi import HTTPException

from app.services.queue_admission import foreground_pending
from app.core import connect, digest, dumps
from app.services import news_events as archives, news_plan as plan, news_recovery as recovery
from app.services.sync_clock import CHINA
from app.services.fuyao_review import flash_archive

MAX_PAGE = 500


def _revision(db, today):
    # No body reads in the visibility poll. A new version, snapshot, expiry
    # or calendar revision invalidates pagination, never a heartbeat.
    versions = tuple(db.execute("""SELECT (SELECT min(version_id) FROM market_news_version),
        (SELECT max(version_id) FROM market_news_version)""").fetchone())
    snapshots = [tuple(row) for row in db.execute("""SELECT trade_date,stage,captured_at,content_sha256
        FROM market_news_snapshot ORDER BY trade_date,stage""")]
    calendar = [tuple(row) for row in db.execute("""SELECT source,captured_at,content_sha256
        FROM market_news_calendar_archive ORDER BY source,captured_at""")]
    proof = tuple(db.execute("""SELECT min(check_id),max(check_id) FROM market_news_check
        WHERE verified_from IS NOT NULL""").fetchone())
    dates = [tuple(row) for row in db.execute("""SELECT key,updated_at_ms FROM platform_setting
        WHERE key IN (?,?,?) ORDER BY key""", plan.CALENDAR_KEYS)]
    latest = db.execute("""SELECT snapshot_id FROM dataset_snapshot WHERE module='calendar'
        AND state='published' ORDER BY published_at_ms DESC LIMIT 1""").fetchone()
    return digest([today, versions, snapshots, calendar, proof, dates, latest[0] if latest else None,
                   flash_archive.revision(db)])


def _bounds(spans):
    return [{'start': plan.iso(lo), 'end': plan.iso(hi)} for lo, hi in spans]


def _recovery(db, history):
    active = history.recovery
    if not active:
        return None
    key = active['recovery_id']
    # Keep the first batch attribution, but a correction can move an item
    # beyond this recovery window. Count the same latest versions as the list.
    rows = db.execute("""WITH versions AS (
        SELECT min(check_id) AS batch,max(version_id) AS latest
        FROM market_news_version WHERE recovery_id=? GROUP BY source,source_id)
        SELECT batch AS check_id,count(*) AS n FROM versions
        JOIN market_news_version ON version_id=latest
        WHERE published_at>? AND published_at<=? GROUP BY batch ORDER BY batch DESC""",
        (key, active['recovery_start'], active['recovery_end'])).fetchall()
    return {'id': key, 'start': plan.iso(active['recovery_start']), 'end': plan.iso(active['recovery_end']),
            'count': sum(r['n'] for r in rows), 'batch_id': rows[0]['check_id'] if rows else None,
            'batch_count': rows[0]['n'] if rows else 0}


def status(day=None):
    now = archives.now_china()
    today = now.date()
    selected = today if day is None else archives._day(day)
    with connect() as db:
        db.execute('BEGIN')
        config = plan.settings(db)
        worker = plan.worker_info(db, int(now.timestamp() * 1000))
        trading, previous = plan.session(db, selected)
        current = trading if selected == today else plan.session(db, today)[0]
        progress = recovery.history(db, now)
        group = _recovery(db, progress)
        revision = _revision(db, today.isoformat())
        recent_brief = archives.recent_brief(db, today)
        queued = foreground_pending(db)
    last = progress.latest
    reason = None
    if not config['enabled']:
        reason = '滚动收录未开启'
    elif not worker['worker_online']:
        reason = '工作进程离线，恢复后检查缺口'
    elif worker['source_authorized'] is False:
        reason = '当前站点未开启财联社快讯采集'
    elif worker['source_authorized'] is None:
        reason = '工作进程未确认快讯来源授权'
    elif time(9, 23) <= now.time() < time(9, 30):
        reason = '竞价保护中，09:30 后等候任务结束'
    elif queued or worker['worker_busy']:
        reason = '优先处理已有任务，空闲后再查'
    elif progress.reason:
        reason = progress.reason
    due = max(recovery.due_at(progress, current, now), progress.resume_at)
    if progress.pending and progress.resume_at > now.timestamp():
        due = progress.resume_at
    confirmed = progress.covered
    continuous = None
    if progress.live:
        origin = max(progress.live['tracking_start'], recovery.floor_time(now))
        continuous = next((hi for lo, hi in confirmed if lo <= origin < hi), None)
    return {'date': selected.isoformat(), 'today': today.isoformat(), 'now': now.isoformat(),
            'settings': {**config, **worker}, 'trading_day': trading,
            'overnight': plan.overnight(selected, trading, previous),
            'content_revision': revision, 'recent_brief': recent_brief, 'phase': plan.phase(now, current),
            'interval_minutes': plan.interval(now, current), 'reason': reason,
            'last_attempt_at': plan.iso(last['attempted_at']) if last else None,
            'last_result': last['state'] if last else None, 'last_reason': last['reason'] if last else None,
            'next_at': plan.iso(due) if due > now.timestamp() and config['enabled'] else None,
            'verified_until': plan.iso(confirmed[-1][1]) if confirmed else None,
            'continuous_until': plan.iso(continuous),
            'verified': _bounds(confirmed[-8:]), 'pending': _bounds(progress.pending),
            'expired': _bounds(progress.expired), 'exhausted': _bounds(progress.exhausted),
            'recovery': group if selected == today else None}


def _frozen(db, start, end, now):
    """Bound the legacy read to overlapping stage archives."""
    oldest = recovery.floor_time(now)
    rows = []
    errors = False
    verified = []
    for slot in db.execute("""SELECT * FROM market_news_snapshot WHERE trade_date>=?
            AND cutoff_at>=? AND (window_start_at IS NULL OR window_start_at<?)
            AND status IN ('complete','partial') ORDER BY captured_at""",
            (plan.iso(oldest)[:10], start.isoformat(), end.isoformat())):
        try:
            values = archives._read_payload(slot)
            captured = archives._time(slot['captured_at'])
            if captured > now:
                continue
            for item in values:
                published = archives._time(item['published_at'])
                if start <= published < end:
                    rows.append((item, captured, None, None, slot['trade_date'], slot['stage']))
            if slot['status'] == 'complete' and slot['window_start_at']:
                verified.append((captured, int(archives._time(slot['window_start_at']).timestamp()),
                                 int(archives._time(slot['cutoff_at']).timestamp())))
        except (ValueError, KeyError, TypeError):
            errors = True
    return rows, verified, errors


def _records(db, start, end, now, *, group=None, batch=None):
    """Fetch intersecting windows, not every payload in the retention period.

    Time-axis selection is by publication. Availability is independently
    constrained by actual archive time. Bounds here are inclusive/exclusive.
    """
    oldest = recovery.floor_time(now)
    rows, verified, errors = _frozen(db, start, end, now) if group is None else ([], [], False)
    # A correction may move the publication across the selected boundary.
    # Find only candidate IDs by the indexed range, then read their versions.
    query = """WITH candidates AS (
        SELECT DISTINCT source,source_id FROM market_news_version
        WHERE published_at>=? AND published_at<?"""
    args = [int(start.timestamp()), int(end.timestamp())]
    if group is not None:
        query += ' AND recovery_id=?'
        args.append(group)
    elif rows:
        # A legacy original can have its only rolling version on another
        # date. Include these IDs before resolving the as-of version.
        query += """ UNION SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]')
            FROM json_each(?)"""
        args.append(dumps([[item['source'], item['id']] for item, *_ in rows]))
    query += """) SELECT v.* FROM candidates c JOIN market_news_version v
        ON v.source=c.source AND v.source_id=c.source_id
        WHERE v.archived_at>=? ORDER BY v.version_id"""
    args.append(plan.iso(oldest))
    first_batch = {}
    for row in db.execute(query, args):
        try:
            item = archives._read_payload(row)
            captured = archives._time(row['archived_at'])
            if captured <= now:
                key = item['source'], item['id']
                first_batch.setdefault(key, row['check_id'])
                if batch is not None and first_batch[key] != batch:
                    continue
                rows.append((item, captured, row['recovery_id'], first_batch[key], None, None))
        except (ValueError, KeyError, TypeError):
            errors = True
    for row in db.execute("""SELECT finished_at,verified_from,end_at FROM market_news_check
            WHERE verified_from IS NOT NULL AND end_at>=? AND verified_from<? AND attempted_at>=?""",
            (int(start.timestamp()), int(end.timestamp()), oldest)):
        verified.append((plan.stamp(row[0]), row[1], row[2]))
    return rows, verified, errors


def screen_records(db, start, end, now, *, group=None, batch=None):
    """Only human-facing timeline/search. A supplementary feed certifies no coverage."""
    rows, verified, errors = _records(db, start, end, now, group=group, batch=batch)
    if group is None and batch is None:
        extra, failed = flash_archive.records(db, start, end, now)
        rows.extend(extra)
        errors |= failed
    return rows, verified, errors


def _select(rows, horizon, as_of, *, start=None, end=None):
    # Compare content, not mere re-observations. Only a real new version
    # can mark a row late, increment the counter, or replace the known title.
    items, late, latest, original = {}, set(), {}, {}
    for item, captured, group, batch, day, stage in sorted(rows, key=lambda row: row[1]):
        key = item['source'], item['id']
        prior = latest.get(key)
        if prior:
            first = prior['first_seen_at']
            if first and archives._time(first) < archives._time(item['published_at']):
                first = None
            item = {**item, 'first_seen_at': first}
            if item == prior:
                if day and key in items and captured <= as_of:
                    items[key].update(brief_date=day, brief_stage=stage)
                continue
        latest[key] = item
        published = archives._time(item['published_at'])
        inside = (start is None or published >= start) and (end is None or published < end)
        if captured > horizon:
            # Compare what was actually visible at the cutoff with the
            # final correction. A transient late version moved to another
            # date must not advertise a story which neither view contains.
            original.setdefault(key, items[key]['item'] if key in items else None)
            if original[key] != (item if inside else None):
                late.add(key)
            else:
                late.discard(key)
        if captured > as_of:
            continue
        if not inside:
            items.pop(key, None)
            continue
        items[key] = {'item': item, 'archived_at': captured.isoformat(),
                      'recovered': group is not None, 'batch_id': batch,
                      'brief_date': day, 'brief_stage': stage,
                      'late': captured.date() > published.date()}
    return sorted(items.values(), key=lambda x: (x['item']['published_at'], x['item']['source'],
                                                 x['item']['id']), reverse=True), len(late)


def _window(selected, now, scope, overnight, group):
    if scope == 'day':
        start = datetime.combine(selected, time(), CHINA)
        return start, start + timedelta(days=1)
    if scope == 'overnight' and overnight:
        return archives._time(overnight['start']), archives._time(overnight['end'])
    if scope == 'recovery' and selected == now.date() and group:
        return plan.stamp(group['recovery_start'] + 1), plan.stamp(group['recovery_end'] + 1)
    raise ValueError('当前日期没有可核验的对应消息范围')


def timeline(day=None, *, scope='day', include_late=False, as_of=None, batch_id=None, recovery_id=None,
             offset=0, limit=MAX_PAGE, revision=None):
    now = archives.now_china()
    selected = now.date() if day is None else archives._day(day)
    if (not 1 <= limit <= MAX_PAGE or offset < 0 or (offset and not revision)
            or (batch_id is not None and (scope != 'recovery' or not 0 < batch_id < 2**53))
            or (recovery_id is not None and scope != 'recovery')
            or (as_of is not None and include_late) or scope == 'recovery' and (include_late or as_of)):
        raise ValueError('快讯范围、时间口径或分页参数不匹配')
    horizon = min(now, datetime.combine(selected, time.max, CHINA))
    if as_of is not None:
        horizon = min(horizon, archives._time(as_of))
    view_at = now if include_late else horizon
    with connect() as db:
        db.execute('BEGIN')
        trading, previous = plan.session(db, selected)
        overnight = plan.overnight(selected, trading, previous)
        group = recovery.history(db, now).recovery if scope == 'recovery' else None
        if recovery_id is not None and (not group or group['recovery_id'] != recovery_id):
            raise HTTPException(409, '本次补收已变化，请重新读取收录状态')
        start, end = _window(selected, now, scope, overnight, group)
        if batch_id is not None and not db.execute(
                'SELECT 1 FROM market_news_check WHERE check_id=? AND recovery_id=?',
                (batch_id, group['recovery_id'])).fetchone():
            raise HTTPException(409, '所选批次不属于本次补收，请重新读取')
        content = _revision(db, now.date().isoformat())
        token = digest([content, selected.isoformat(), scope, start.isoformat(), end.isoformat(),
                        include_late, as_of, batch_id, group and group['recovery_id'], trading])
        if revision is not None and token != revision:
            raise HTTPException(409, '快讯版本已更新，请从第一页重新读取')
        rows, evidence, errors = screen_records(db, start, end, now,
            group=group and group['recovery_id'], batch=batch_id)
        items, late_count = _select(rows, horizon, view_at, start=start, end=end)
        if as_of is not None:
            late_count = 0
        days = {selected: trading}
        page = items[offset:offset + limit]
        for row in page:
            published = archives._time(row['item']['published_at'])
            if published.date() not in days:
                days[published.date()] = plan.session(db, published.date())[0]
            row['phase'] = plan.phase(published, days[published.date()])
    lo, hi = int(start.timestamp()) - 1, min(int(end.timestamp()) - 1, int(view_at.timestamp()))
    confirmed = recovery.merge((a, b) for saved, a, b in evidence if saved <= view_at)
    gaps = recovery.holes(lo, hi, confirmed) if hi > lo else []
    reason = None
    if not archives._retained(selected, now.date()):
        reason = '已超出 30 个自然日留存范围'
    elif errors:
        reason = '部分留存记录校验失败，仅展示校验通过的内容'
    elif selected > now.date():
        reason = '尚未到观察日'
    elif hi <= lo:
        reason = '指定截止时刻早于当前消息范围'
    elif trading is None:
        reason = '交易日待核验，按自然日展示'
    elif gaps:
        reason = '仅展示已收录内容，部分时段未核验'
    return {'date': selected.isoformat(), 'today': now.date().isoformat(), 'scope': scope,
            'recovery_id': group and group['recovery_id'],
            'revision': token, 'content_revision': content, 'start': start.isoformat(),
            'end': end.isoformat(), 'as_of': view_at.isoformat(), 'trading_day': trading,
            'overnight': overnight, 'late_count': late_count, 'reason': reason,
            'coverage_complete': hi > lo and not gaps and not errors,
            'verified': _bounds(recovery.clip(confirmed, lo, hi)) if hi > lo else [],
            'gaps': _bounds(gaps), 'total': len(items), 'offset': offset, 'items': page,
            'next_offset': offset + limit if offset + limit < len(items) else None}
