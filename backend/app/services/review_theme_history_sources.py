"""Read one V2 observation and up to four strictly adjacent, verified closes."""
from datetime import date

from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking
from app.services import intraday_service as intraday
from app.services import review_theme_map, review_themes

WINDOW = 5
UNVERIFIED = (*review_themes.PROOF, StopIteration)


def _eligible(row, body, point, now):
    day, slot = point['date'], point['slot']
    observed = sources.local_time(point['observed_at'])
    available = sources.local_time(point['available_at'])
    recorded = sources.local_stamp(row['recorded_at_ms'])
    return (row['ordinal'] == sources.SLOTS.index(slot) and review_themes._covered(body)
            and day == observed.date().isoformat() == available.date().isoformat()
            and observed <= available <= recorded <= now
            and (slot != 'close' or observed == sources.closing(day)))


def _adjacent(conn, body, selected, previous):
    """Cross-check V2's link against the calendar or member reference in the original source."""
    point = body['point']
    day, slot = point['date'], point['slot']
    if slot == 'close':
        days = selected['reference']['calendar']
        index = days.index(day)
        return index > 0 and days[index - 1] == previous
    record = sources.capture_record(conn, day, slot)
    value, captured, proof = sources.capture_input(record)
    source = body['source']
    if captured != point or any(source.get(k) != v for k, v in proof.items()):
        return False
    return capture_reference(body, value, previous)


def capture_reference(body, value, previous):
    source = body['source']
    if body['point']['slot'] == 'noon':
        return (value['calendar']['previous_day'] == previous
                and value['sector_memberships']['source_snapshot_id'] == source['membership_generation'])
    return (value['member_reference']['date'] == previous == value['relay_feedback']['prior_session']['date']
            and value['member_reference']['generation'] == source['membership_generation'])


def load(conn, day, slot, snapshot_id, *, now=None, review_feedback=False):
    """Return chronological snapshots, selected raw source and the first gap, in one caller-owned read."""
    now = now or intraday.now_china()
    snapshots = []
    selected = None
    gap = f'{day} 所选档位或快照身份未通过核验。'
    if slot not in sources.SLOTS or not snapshot_id:
        return [], None, gap
    try:
        row = archive._read_frame(conn, day, slot, snapshot_id)
        if not row:
            return [], None, f'{day} 所选档位没有主线留档。'
        body, point = archive._frame_point(row)
        gap = f'{day} 所选档位的行情覆盖、可知时间或留档时间待核。'
        if not _eligible(row, body, point, now):
            return [], None, gap
        gap = f'{day} 题材冻结名单缺失或未通过核验。'
        catalog = tracking.membership_catalog(conn, body)
        # The hash is checked once. Reuse the identical roster only while every member
        # reference is already observable at the earlier close.
        stamp = max(entry['topic']['membership_date'] for entry in catalog.values())
        if date.fromisoformat(stamp).isoformat() != stamp or stamp > day:
            return [], None, gap
        industries = review_theme_map._industry_names(catalog, point)
        while True:
            gap = f'{point["date"]} 原始行情、封板池或连板高度不完整。'
            source = body['source']
            raw = (sources.read_frame_close(conn, row, point, source, review_feedback=review_feedback)
                   if point['slot'] == 'close'
                   else sources.read_frame_slot(conn, row, point, source=source, with_names=True))
            snapshots.append(review_themes._snapshot(conn, row, point, raw, catalog, industries))
            if selected is None:
                selected = raw
            if len(snapshots) == WINDOW:
                gap = None
                break

            gap = f'{point["date"]} 前一交易日的日历或归属凭证待核。'
            previous = source.get('previous_date')
            if (not previous or date.fromisoformat(previous).isoformat() != previous
                    or previous >= point['date'] or not _adjacent(conn, body, raw, previous)):
                break
            gap = f'{previous} 正式收盘留档、发布代际或可知时间待核。'
            row, _ = tracking._previous_close(conn, body, point)
            if row is None:
                break
            prior, at = archive._frame_point(row)
            if (at['date'] != previous or at['slot'] != 'close' or not _eligible(row, prior, at, now)
                    or not tracking._known(at, point)):
                break
            if stamp > previous or prior.get('membership_catalog') != body['membership_catalog']:
                gap = f'{previous} 冻结名单与所选档位不一致，停止跨日比较。'
                break
            body, point = prior, at
    except UNVERIFIED:
        # A damaged older close must not discard a newer, independently verified observation.
        pass
    return snapshots[::-1], selected, gap
