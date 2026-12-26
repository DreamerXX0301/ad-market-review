"""Interval arithmetic and request admission for rolling news, in Unix seconds.

Each attempt covers (start, end]. An attempted end is never a completeness
watermark. Coverage comes only from a committed source receipt.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import datetime, time, timedelta

from app.core import new_id
from app.services import news_plan as plan
from app.services.sync_clock import CHINA

HOUR = 3600
DAY = 24 * HOUR
SLICE = 6 * HOUR
MAX_PAGES = 8
HOUR_PAGES = 100
DAY_PAGES = 500
RETRIES = 3
RESERVATION_SECONDS = 30
DISPATCH_GRACE = 60


def merge(spans):
    result = []
    for lo, hi in sorted(spans):
        if lo >= hi:
            continue
        if result and result[-1][1] >= lo:
            result[-1] = (result[-1][0], max(hi, result[-1][1]))
        else:
            result.append((lo, hi))
    return result


def holes(start, end, covered):
    result = []
    for lo, hi in covered:
        if lo >= end:
            break
        if start < lo:
            result.append((start, lo))
        start = max(start, hi)
    if start < end:
        result.append((start, end))
    return result


def clip(spans, start, end):
    return [(max(lo, start), min(end, hi)) for lo, hi in spans if lo < end and hi > start]


def floor_time(observed, days=30):
    return int(datetime.combine(observed.date() - timedelta(days=days - 1), time(), CHINA).timestamp())


@dataclass
class History:
    latest: dict | None
    live: dict | None
    recovery: dict | None
    covered: list
    pending: list
    expired: list
    exhausted: list
    resume_at: int
    remaining: int
    reason: str | None


def history(db, observed):
    now = int(observed.timestamp())
    floor = floor_time(observed)
    rows = [dict(r) for r in db.execute('''SELECT * FROM market_news_check
        WHERE attempted_at>=? ORDER BY check_id DESC''', (floor,))]
    last = rows[0] if rows else None
    live = next((r for r in rows if r['kind'] == 'live'), None)
    if live is None:
        # After a long shutdown, the first idle tick runs before pruning.
        # An old receipt distinguishes a returning installation from a new
        # one without re-exposing expired payloads or reusing old coverage.
        anchor = db.execute("""SELECT * FROM market_news_check WHERE kind='live'
            AND attempted_at<? ORDER BY check_id DESC LIMIT 1""", (floor,)).fetchone()
        if anchor:
            live = {**dict(anchor), 'tracking_start': floor}
    recovery = next((r for r in rows if r['recovery_id']), None)
    confirmed = merge((r['verified_from'], r['end_at']) for r in rows if r['verified_from'] is not None)
    gaps = holes(max(floor, live['tracking_start']), live['end_at'], confirmed) if live else []
    eligible = clip(gaps, now - plan.LOOKBACK, now)
    expired = clip(gaps, floor, now - plan.LOOKBACK)
    # The 7-day lower bound moves every second. Count by the fixed upper
    # cursor, and never exhaust a gap solely because the worker stopped.
    failures = [r for r in rows if r['kind'] == 'repair' and r['verified_from'] is None
                and r['state'] in ('partial', 'unavailable')]
    attempts = Counter(r['end_at'] for r in failures)
    stopped = merge((r['target_start'], r['end_at']) for r in failures if attempts[r['end_at']] >= RETRIES)
    pending = [interval for lo, hi in eligible for interval in holes(lo, hi, stopped)]
    exhausted = [interval for lo, hi in eligible for interval in clip(stopped, lo, hi)]

    # Keep the latest recovery while any of its original backlog is unresolved
    # or it has received a batch today. Never relabel an old recovery as new.
    if (recovery and recovery['attempted_at'] < floor_time(observed, 1)
            and not clip(eligible, recovery['recovery_start'], recovery['recovery_end'])):
        recovery = None

    resume_at, reason = 0, None
    if last:
        failed = 0
        for row in rows:
            if row['verified_from'] is not None:
                break
            failed += 1
        if last['state'] == 'reserved':
            resume_at, reason = last['attempted_at'] + RESERVATION_SECONDS, '等候上次请求结束'
        elif last['reason'] == '来源限流':
            resume_at, reason = last['attempted_at'] + 15 * 60, '来源限流，稍后再查'
        elif failed:
            delay = min(HOUR, 60 * 2**min(6, failed - 1))
            resume_at, reason = last['attempted_at'] + delay, '来源未核验，稍后重试'
    remaining = MAX_PAGES
    for window, budget in ((HOUR, HOUR_PAGES), (DAY, DAY_PAGES)):
        recent = [r for r in rows if r['attempted_at'] > now - window]
        left = budget - sum(r['page_count'] for r in recent)
        remaining = min(remaining, left)
        if left <= 0:
            resume_at = max(resume_at, recent[-1]['attempted_at'] + window)
            reason = '已达到快讯来源分页预算'
    if resume_at <= now:
        reason = None
    return History(last, live, recovery, confirmed, pending, expired, exhausted, resume_at, remaining, reason)


def first_start(observed, previous):
    if previous is None:
        return int(observed.timestamp()) - DAY
    # The display starts at 15:00 inclusive; source timestamps are whole seconds.
    return int(datetime.combine(previous, time(15), CHINA).timestamp()) - 1


def due_at(progress, trading, observed):
    if not progress.live:
        return 0
    end = plan.stamp(progress.live['end_at'])
    if end.date() != observed.date():
        return int((end.replace(hour=0, minute=0, second=0) + timedelta(days=1)).timestamp())
    return int(plan.next_check(end, trading).timestamp())


def propose(progress, observed, trading, previous, *, force_live=False):
    now = int(observed.timestamp())
    if now < progress.resume_at or progress.remaining <= 0:
        return None
    live = progress.live
    due = due_at(progress, trading, observed)
    prior = live['end_at'] if live else first_start(observed, previous)
    tracking = live['tracking_start'] if live else prior
    lower = now - plan.LOOKBACK
    recovery = progress.recovery
    if not live or now >= due or force_live:
        if now <= prior:
            return None
        # The worker checks on an idle tick, not at precisely :00. An hourly
        # tick a few seconds later than its predecessor is still continuous.
        # Keep its five-minute overlap and avoid creating a spurious repair.
        missed = not live or now > due + DISPATCH_GRACE or now - prior > HOUR + DISPATCH_GRACE
        kind, target, end = 'live', max(prior, now - HOUR) if missed else prior, now
        if not missed:
            recovery = None
        elif not recovery or not clip(progress.pending, recovery['recovery_start'], recovery['recovery_end']):
            recovery = {'recovery_id': new_id('news'), 'recovery_start': max(lower, prior), 'recovery_end': end}
        else:
            recovery = {**recovery, 'recovery_end': end}
    elif progress.pending:
        # Split at an actual midnight if nearer, so repeated checks always
        # have a stable end even while the rolling seven-day limit advances.
        lower_gap, end = progress.pending[-1]
        midnight = int(plan.stamp(end - 1).replace(hour=0, minute=0, second=0).timestamp())
        kind, target = 'repair', max(lower_gap, end - SLICE, midnight)
        if not recovery or not clip([(target, end)], recovery['recovery_start'], recovery['recovery_end']):
            recovery = {'recovery_id': new_id('news'), 'recovery_start': progress.pending[0][0],
                        'recovery_end': end}
    else:
        return None
    return {'kind': kind, 'tracking_start': tracking, 'target_start': target,
            'start_at': max(lower, target - plan.OVERLAP if live and target == prior else target),
            'end_at': end, 'attempted_at': now, 'page_count': progress.remaining,
            **{key: (recovery or {}).get(key) for key in ('recovery_id', 'recovery_start', 'recovery_end')}}
