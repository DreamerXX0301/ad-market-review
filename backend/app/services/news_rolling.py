"""Low-priority rolling collection inside the existing exclusive worker."""
from __future__ import annotations

from datetime import datetime, time, timedelta
import os
import subprocess

from app.core import connect, digest, dumps
from app.services import news_events as archives, news_plan as plan, news_recovery as recovery
from app.services import news_scheduler as schedule
from app.services.sync_clock import CHINA

REQUEST_MARGIN = schedule.CHILD_TIMEOUT_SECONDS + 3


def safe_start(now):
    """Leave one hard child timeout plus dispatch time before priority work."""
    end = now + timedelta(seconds=REQUEST_MARGIN)
    if end.date() != now.date() or now.time() < schedule.PROTECTED_END and end.time() >= schedule.PROTECTED_START:
        return False
    if now.weekday() < 5:
        if any(now.time() < edge <= end.time() for edge in
               (time(9), time(9, 30), time(11, 31), time(12, 30), time(13), time(17))):
            return False
        if plan.phase(now, True) == 'during':
            # Existing worker has already admitted due quotes and jobs. Avoid
            # occupying the next quote's 20-second acceptance period.
            if now.second < 20 or now.minute != end.minute:
                return False
    return True


def permitted(db, scheduler, revision, observed, *, starting=False):
    now = scheduler.clock()
    if (not scheduler.flash_enabled or os.environ.get('SHIXU_NEWS_CLS_LOCAL_AUTHORIZED') != '1'
            or now.date() != observed.date() or not 0 <= (now - observed).total_seconds() <= REQUEST_MARGIN
            or schedule.PROTECTED_START <= now.time() < schedule.PROTECTED_END
            or (starting and not safe_start(now)) or schedule._busy(db)):
        return False
    return plan.settings(db) == {'enabled': True, 'revision': revision}


def _reserve(scheduler, observed, revision, request, history):
    with connect() as db:
        db.execute('PRAGMA busy_timeout=250')
        db.execute('BEGIN IMMEDIATE')
        if not permitted(db, scheduler, revision, observed, starting=True):
            return None
        latest = db.execute('SELECT max(check_id) FROM market_news_check').fetchone()[0]
        if history.latest and latest != history.latest['check_id']:
            return None
        db.execute("""UPDATE market_news_check SET state='interrupted',reason='上次请求未完成',
            finished_at=? WHERE state='reserved'""", (request['attempted_at'],))
        result = db.execute("""INSERT INTO market_news_check(revision,kind,tracking_start,target_start,
            start_at,end_at,attempted_at,recovery_id,recovery_start,recovery_end,page_count,state)
            VALUES(:revision,:kind,:tracking_start,:target_start,:start_at,:end_at,:attempted_at,
            :recovery_id,:recovery_start,:recovery_end,:page_count,'reserved')""", {**request, 'revision': revision})
        return result.lastrowid


def _normalize(result, request, captured):
    state = result['status']
    items = result['items']
    budget = request['page_count']
    pages = result.get('pages')
    if (state not in archives.STATUSES or not isinstance(items, list) or len(items) > budget * 20
            or (state == 'unavailable' and items) or type(pages) is not int or not 1 <= pages <= budget
            or len(items) > pages * 20 or type(result.get('limited', False)) is not bool
            or (state == 'complete' and result.get('limited'))):
        raise ValueError('滚动来源回执无效')
    start, end = request['start_at'], request['end_at']
    proof = result.get('verified_from', start if state == 'complete' else None)
    if state == 'complete' and proof != start:
        raise ValueError('完整回执未覆盖请求起点')
    if proof is not None and (state == 'unavailable' or type(proof) is not int or not start <= proof < end
                              or (state == 'partial' and proof == start)):
        raise ValueError('滚动来源核验范围无效')
    values = {}
    for raw in items:
        item = archives._news_item(raw, plan.stamp(start), plan.stamp(end), captured)
        key = item['source'], item['id']
        if key in values:
            raise ValueError('快讯批次内标识重复')
        values[key] = item
    # Do not persist exception messages or arbitrary excerpts from the source.
    reason = ('来源限流' if result.get('limited') else '来源暂不可用' if state == 'unavailable'
              else '分页或字段核验未完成' if state == 'partial' else None)
    return state, pages, proof, reason, values


def _known_briefs(scheduler, values, captured):
    """A correction can move outside the original brief's time window.

    Index only identities from the retained, immutable briefs on this worker.
    On a hit re-read and verify the actual payload before the write transaction.
    """
    known, unseen = {}, set(values)
    index = scheduler.brief_ids
    with connect() as db:
        slots = db.execute("""SELECT trade_date,stage,content_sha256 FROM market_news_snapshot
            WHERE trade_date>=? AND captured_at<=? AND status IN ('complete','partial')
            ORDER BY captured_at DESC""",
            (plan.iso(recovery.floor_time(captured))[:10], captured.isoformat())).fetchall()
        retained = {s['content_sha256'] for s in slots}
        for signature in index.keys() - retained:
            del index[signature]
        for slot in slots:
            signature = slot['content_sha256']
            if not unseen:
                break
            if signature in index and unseen.isdisjoint(index[signature]):
                continue
            row = db.execute("""SELECT payload_json,content_sha256 FROM market_news_snapshot
                WHERE trade_date=? AND stage=? AND content_sha256=?""", tuple(slot)).fetchone()
            if not row:
                continue
            try:
                items = {(i['source'], i['id']): i for i in archives._read_payload(row)}
            except (ValueError, TypeError, KeyError):
                continue
            index[signature] = set(items)
            for key in unseen.intersection(items):
                known[key] = items[key]
                unseen.remove(key)
    return known


def _append(db, check_id, request, captured, values, briefs):
    for (source, identifier), item in values.items():
        previous = db.execute("""SELECT payload_json,content_sha256,recovery_id FROM market_news_version
            WHERE source=? AND source_id=? ORDER BY version_id DESC LIMIT 1""", (source, identifier)).fetchone()
        published = int(archives._time(item['published_at']).timestamp())
        group = request['recovery_id']
        if group and not request['recovery_start'] < published <= request['recovery_end']:
            group = None
        old = archives._read_payload(previous) if previous else briefs.get((source, identifier))
        if old:
            item['first_seen_at'] = old['first_seen_at']
            if old == item:
                continue
            if item['first_seen_at'] and archives._time(item['first_seen_at']) < archives._time(item['published_at']):
                item['first_seen_at'] = None
            group = previous['recovery_id'] if previous else None
        db.execute("""INSERT INTO market_news_version(check_id,source,source_id,published_at,archived_at,
            recovery_id,payload_json,content_sha256) VALUES(?,?,?,?,?,?,?,?)""",
            (check_id, source, identifier, published, captured.isoformat(timespec='microseconds'),
             group, dumps(item), digest(item)))


def collect(scheduler, observed, revision, request, history):
    check_id = _reserve(scheduler, observed, revision, request, history)
    if check_id is None:
        return
    # Reservation committed before the disposable source process starts.
    try:
        result = scheduler.collector('rolling_flash', plan.iso(request['start_at']), plan.iso(request['end_at']),
                                     str(request['page_count']))
        state, pages, proof, reason, values = _normalize(result, request, scheduler.clock())
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError, subprocess.SubprocessError):
        state, pages, proof, reason, values = 'unavailable', request['page_count'], None, '未取得可核验的快讯回执', {}
    briefs = _known_briefs(scheduler, values, scheduler.clock()) if values else {}
    with connect() as db:
        db.execute('PRAGMA busy_timeout=250')
        db.execute('BEGIN IMMEDIATE')
        if not permitted(db, scheduler, revision, observed):
            # Never publish after revocation or when a higher priority task
            # arrived. Leave the debit in place for the next eligible worker.
            return
        captured = scheduler.clock()
        updated = db.execute("""UPDATE market_news_check SET state=?,page_count=?,verified_from=?,reason=?,
            finished_at=? WHERE check_id=? AND revision=? AND state='reserved'""",
            (state, pages, proof, reason, int(captured.timestamp()), check_id, revision))
        if updated.rowcount != 1:
            return
        _append(db, check_id, request, captured, values, briefs)
        if not permitted(db, scheduler, revision, observed):
            db.rollback()


def _official_calendar(scheduler, observed, revision):
    """Independent calendar permission. Reserve one attempt per calendar day."""
    from app.infrastructure.database import EVENT_CALENDAR_INSTALL_DEFAULT
    day = observed.date().isoformat()
    key = schedule.EVENT_CALENDAR_RECEIPT
    def allowed(db):
        flag = os.environ.get('SHIXU_EVENT_CALENDAR_ENABLED')
        if scheduler.calendar_enabled is False or flag == '0':
            return False
        if flag == '1':
            return True
        return db.execute("SELECT 1 FROM platform_setting WHERE key=? AND value_json='true'",
                          (EVENT_CALENDAR_INSTALL_DEFAULT,)).fetchone() is not None

    with connect() as db:
        if not allowed(db):
            return False
        previous = schedule._receipt(db, key)
        if previous.get('date') == day and (previous.get('ready') or previous.get('rolling')):
            return False
        db.execute('PRAGMA busy_timeout=250')
        db.execute('BEGIN IMMEDIATE')
        if not allowed(db) or not permitted(db, scheduler, revision, observed, starting=True):
            return False
        receipt = {**(previous if previous.get('date') == day else {}), 'date': day, 'rolling': True}
        _save_receipt(db, key, receipt, observed)
    try:
        result = scheduler.collector('calendar', day)
        if result is None:
            return True
        def guard(db):
            return allowed(db) and permitted(db, scheduler, revision, observed)
        archives.publish_calendar(**result, write_guard=guard)
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if guard(db):
                _save_receipt(db, key, {**receipt, 'ready': True}, scheduler.clock())
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        pass
    return True


def _save_receipt(db, key, value, observed):
    db.execute("""INSERT INTO platform_setting(key,value_json,updated_at_ms) VALUES(?,?,?)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms""",
        (key, dumps(value), int(observed.timestamp() * 1000)))


def _trade_calendar(scheduler, observed, revision):
    """Use the existing authorized calendar adapter at most once per day."""
    day = observed.date().isoformat()
    key = schedule.TRADE_CALENDAR_RECEIPT
    with connect() as db:
        prior = schedule._receipt(db, key)
        if prior.get('date') == day:
            return False
        preserved = prior if prior.get('state') == 'ready' else prior.get('last_ready')
        receipt = {'date': day, 'state': 'checking'}
        if isinstance(preserved, dict) and plan.verified_calendar(preserved, preserved.get('date', '')):
            receipt['last_ready'] = {k: preserved[k] for k in
                                     ('date', 'source_id', 'source_sha256', 'days', 'state')}
        db.execute('PRAGMA busy_timeout=250')
        db.execute('BEGIN IMMEDIATE')
        if not permitted(db, scheduler, revision, observed, starting=True):
            return False
        _save_receipt(db, key, receipt, observed)
    try:
        result = scheduler.collector('trade_calendar')
    except (OSError, ValueError, subprocess.SubprocessError):
        result = None
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        if permitted(db, scheduler, revision, observed):
            if plan.verified_calendar(result, day):
                receipt = {**result, 'date': day}
            else:
                receipt['state'] = 'failed'
            _save_receipt(db, key, receipt, scheduler.clock())
            if receipt['state'] == 'ready':
                _extend_first_window(db, scheduler, observed, revision)
    return True


def _extend_first_window(db, scheduler, observed, revision):
    """Honor a calendar verified later by any of the worker's schedules.

    The provisional origin belongs to the first live check. Later live
    checks may have superseded it by the time the calendar becomes available.
    Only the plan expands. Attempted and verified boundaries never change.
    """
    row = db.execute("""SELECT * FROM market_news_check WHERE kind='live'
        ORDER BY check_id LIMIT 1""").fetchone()
    if (not row or not row['recovery_id'] or row['tracking_start'] != row['end_at'] - recovery.DAY
            or row['recovery_start'] != row['tracking_start']
            or row['end_at'] < recovery.floor_time(observed)):
        return
    first = plan.stamp(row['end_at'])
    _, previous = plan.session(db, first.date())
    if not previous:
        return
    origin = recovery.first_start(first, previous)
    if origin >= row['tracking_start']:
        return
    if not db.in_transaction:
        db.execute('PRAGMA busy_timeout=250')
        db.execute('BEGIN IMMEDIATE')
    if not permitted(db, scheduler, revision, observed, starting=True):
        return
    db.execute("""UPDATE market_news_check SET tracking_start=?,recovery_start=
        CASE WHEN recovery_id=? THEN ? ELSE recovery_start END WHERE tracking_start=?""",
        (origin, row['recovery_id'], max(origin, row['end_at'] - plan.LOOKBACK), row['tracking_start']))


def tick(scheduler, observed, slot, revision):
    """One bounded source call per idle turn. Old slots have no replay path."""
    if not safe_start(observed):
        return
    day = observed.date().isoformat()
    with connect() as db:
        if not permitted(db, scheduler, revision, observed, starting=True):
            return
        trading, previous = plan.session(db, observed.date())
        close_ready = slot == 'after_close' and schedule._published_increment(db, day)
        if close_ready:
            trading = True
        active = bool(slot and trading and (slot != 'after_close' or close_ready))
        needs_brief = active and not db.execute(
            'SELECT 1 FROM market_news_snapshot WHERE trade_date=? AND stage=?', (day, slot)).fetchone()
        if previous is not None:
            _extend_first_window(db, scheduler, observed, revision)
        history = recovery.history(db, observed)
    if slot and trading is None and _trade_calendar(scheduler, observed, revision):
        return
    live = history.live
    # A regular 17:00 observation may precede the close's market increment.
    # Only a live request admitted with that prerequisite can seal the close.
    in_slot = bool(slot != 'after_close' and live and live['revision'] == revision
                   and live['state'] not in ('reserved', 'interrupted')
                   and plan.stamp(live['end_at']).date() == observed.date()
                   and schedule.capture_slot(plan.stamp(live['end_at'])) == slot)
    request = recovery.propose(history, observed, trading, previous, force_live=needs_brief and not in_slot)
    if request and request['kind'] == 'live':
        collect(scheduler, observed, revision, request, history)
    elif not needs_brief:
        if previous is None and _trade_calendar(scheduler, observed, revision):
            return
        if _official_calendar(scheduler, observed, revision):
            return
        if request:
            collect(scheduler, observed, revision, request, history)
    if needs_brief and (in_slot or (request and request['kind'] == 'live')):
        expected_end = request['end_at'] if request and request['kind'] == 'live' else live['end_at']
        freeze(scheduler, observed, revision, slot, expected_end)


def freeze(scheduler, observed, revision, slot, expected_end):
    """Seal only a fresh, in-window observation. A later catch-up cannot seal it."""
    from app.services.news_timeline import _records, _select
    day = observed.date().isoformat()

    def guard(db):
        if not permitted(db, scheduler, revision, observed) or schedule.capture_slot(scheduler.clock()) != slot:
            return False
        return slot != 'after_close' or schedule._published_increment(db, day)

    with connect() as db:
        if not guard(db):
            return
        previous = schedule._previous_published_day(db, day)
        check = db.execute("""SELECT end_at,state FROM market_news_check WHERE kind='live' AND revision=?
            ORDER BY check_id DESC LIMIT 1""", (revision,)).fetchone()
    if not check or check['end_at'] != expected_end or check['state'] in ('reserved', 'interrupted'):
        return
    cutoff = plan.stamp(check['end_at'])
    if cutoff.date() != observed.date() or schedule.capture_slot(cutoff) != slot:
        return
    start, group, group_cutoff, gap = schedule.brief_window(day, previous, cutoff)
    if start >= cutoff:
        return
    captured = scheduler.clock()
    with connect() as db:
        db.execute('BEGIN')
        rows, proof, errors = _records(db, start, cutoff + timedelta(seconds=1), captured)
    visible, _ = _select(rows, captured, captured, start=start, end=cutoff + timedelta(seconds=1))
    values = [v['item'] for v in visible if start < archives._time(v['item']['published_at']) <= cutoff]
    spans = recovery.merge((a, b) for saved, a, b in proof if saved <= captured)
    missing = recovery.holes(int(start.timestamp()), int(cutoff.timestamp()), spans)
    reasons = [gap] if gap else []
    if missing or errors:
        reasons.append('本档部分时段未核验，后续补收只进入时间轴')
    if len(values) > archives.MAX_ITEMS:
        reasons.append('本档只保留最近 500 条，更多内容见时间轴')
        values = values[:archives.MAX_ITEMS]
    state = 'complete' if not reasons else 'partial'
    if check['state'] == 'unavailable' and not values:
        state = 'unavailable'
    deadline = datetime.combine(observed.date(), schedule.ADMISSION_END[slot], CHINA)
    try:
        archives.publish_snapshot(day, slot, cutoff_at=cutoff, captured_at=captured, status=state, items=values,
            window_start_at=start, window_group=group, group_cutoff_at=group_cutoff,
            latest_write_at=deadline, reason='。'.join(reasons) or None, write_guard=guard)
    except TimeoutError:
        return
