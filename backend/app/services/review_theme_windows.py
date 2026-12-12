"""Dated V2 theme archive directory. Read only one day's frame bodies."""
from datetime import date as calendar_date

from app.services import intraday_mainline as archive, intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking, intraday_service as intraday
from app.services import review_theme_history_sources as history, review_themes as themes


def _summary(conn, row, now):
    day, slot, identity = row['trade_date'], row['slot'], row['source_id']
    item = {'date': day, 'slot': slot, 'snapshot_id': identity, 'mode': 'unknown',
            'reason': '本档原件、覆盖或可知时间待核。', 'count': None}
    try:
        body, point = archive._frame_point(row)
        if not history._eligible(row, body, point, now):
            return item
        if slot == 'close' and not tracking._covered(body):
            return item
        catalog = tracking.membership_catalog(conn, body)
        source = (sources.read_frame_close(conn, row, point, body['source']) if slot == 'close'
                  else sources.read_frame_slot(conn, row, point, source=body['source'], with_names=True))
        current = themes.build(conn, row, body, catalog, lambda: source)
        item.update(available_at=point['available_at'], reason=current.get('reason'))
        if current.get('items'):
            return dict(item, mode='current', count=len(current['items']))
        # An incomplete attribution can still have a verifiable yesterday.
        # Only inspect adjacent closes under the original calendar and roster.
        chain, _, reason = history.load(conn, day, slot, identity, now=now)
        if len(chain) >= 2:
            previous = themes.project(chain[-2], chain[-3] if len(chain) > 2 else None)
            count = sum(bool(v['sealed']) for v in previous)
            if count:
                return dict(item, mode='past', count=count)
        item['reason'] = item.get('reason') or reason or '未留存可查题材。'
    except history.UNVERIFIED:
        item['reason'] = '该档的题材依据未通过核验。'
    return item


def _day(value):
    try:
        return calendar_date.fromisoformat(value).isoformat() == value
    except (TypeError, ValueError):
        return False


def read(day=None, *, connection=None, now=None):
    """A missing explicit day stays empty. No URL-supplied theme enters the calculation."""
    now = now or intraday.now_china()
    day = intraday.day_value(day) if day is not None else None
    cutoff = int(now.timestamp() * 1000)
    with (connection or archive.connect)() as conn:
        conn.execute('PRAGMA query_only=ON')
        conn.execute('BEGIN')
        bounds = (archive.VERSION, now.date().isoformat(), cutoff, *sources.SLOTS)
        slots = ','.join('?' for _ in sources.SLOTS)
        where = f'version=? AND trade_date<=? AND recorded_at_ms<=? AND slot IN ({slots})'
        counts = conn.execute(f'''SELECT trade_date, count(*) FROM intraday_mainline_frame
            WHERE {where} GROUP BY trade_date ORDER BY trade_date DESC''', bounds)
        dates = [{'date': date, 'count': count} for date, count in counts if _day(date)]
        selected = day or (dates[0]['date'] if dates else None)
        rows = conn.execute(f'''SELECT * FROM intraday_mainline_frame
            WHERE {where} AND trade_date=? ORDER BY ordinal''', (*bounds, selected))
        items = [_summary(conn, row, now) for row in rows]
    return {'version': 'theme-windows-v1', 'date': selected, 'dates': dates, 'items': items}
