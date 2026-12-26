"""One immutable close and a single SQLite read snapshot for review panels and opt-in forecasts."""
from functools import cache
import json
import sqlite3
import zlib

from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking
from app.services import intraday_service as intraday
from app.services import review_themes
from app.services import review_focus, review_forecast, review_height, review_learning, review_ledger, review_rotation, review_stocks

VERSION = 'mainline-review-v1'
PANELS = {'focus': review_focus, 'ledger': review_ledger, 'rotation': review_rotation, 'learning': review_learning}
UNVERIFIED = (OSError, EOFError, zlib.error, ValueError, TypeError, KeyError, IndexError,
              AttributeError, ArithmeticError, sqlite3.Error)


def _panel(module, conn, frame, body, today, *args):
    try:
        data = module.build(conn, frame, body, today, *args)
        if data['state'] not in ('available', 'partial', 'empty', 'unknown', 'pending'):
            raise ValueError('复盘状态无效')
        # Reject non-finite metrics here, before one panel can break the entire HTTP response.
        if len(json.dumps(data, ensure_ascii=False, allow_nan=False).encode()) > 512 * 1024:
            raise ValueError('超出复盘容量')
        return data
    except UNVERIFIED:
        return {'state': 'unknown', 'unverified': True, 'reason': '本项留档或来源未通过核验，暂无法判断。'}


def read(day, snapshot_id, *, connection=None, now=None, denied=None, desk=False):
    day = intraday.day_value(day)
    now = now or intraday.now_china()
    base = {'version': VERSION, 'date': day, 'snapshot_id': snapshot_id, 'slot': 'close'}
    if desk:
        base['view'] = 'desk'
    if now < sources.closing(day):
        return {**base, 'state': 'pending', 'reason': '等待所选交易日正式收盘。'}
    with (connection or archive.connect)() as conn:
        conn.execute('PRAGMA query_only=ON')
        conn.execute('BEGIN')
        frame = archive._read_frame(conn, day, 'close', snapshot_id)
        if frame is None:
            return {**base, 'state': 'empty', 'reason': '所选交易日暂无正式收盘主线留档。'}
        try:
            body, point = archive._frame_point(frame)
            if denied and denied(body):
                return {**base, 'state': 'unknown', 'reason': '来源禁止 AI 处理或外发。'}
            if not tracking._covered(body):
                return {**base, 'state': 'unknown', 'reason': body.get('reason') or '收盘行情或可比成交额覆盖不足。'}
            observed, available = map(sources.local_time, (point['observed_at'], point['available_at']))
            recorded = sources.local_stamp(frame['recorded_at_ms'])
            source = body['source']
            binding = source['close']
            if (frame['ordinal'] != sources.SLOTS.index('close') or observed != sources.closing(day)
                    or available.date() != observed.date() or available < observed or recorded < available
                    or source['sql_sha256'] != frame['source_sha256']
                    or (binding['date'], binding['slot'], binding['snapshot_id'], binding['content_sha256'])
                    != (day, 'close', snapshot_id, source['sha256'])):
                raise ValueError('收盘时点不符')
            if max(available, recorded) > now:
                return {**base, 'state': 'pending', 'reason': '尚未到达这份收盘留档的可知时间。'}
            count = conn.execute('''SELECT count(*) FROM intraday_mainline_direction
                WHERE version=? AND trade_date=? AND ordinal=?''', (archive.VERSION, day, frame['ordinal'])).fetchone()[0]
            if count != body['coverage']['tracked']:
                raise ValueError('收盘方向数量不一致')
            catalog = tracking.membership_catalog(conn, body)
            today = tracking.summarize(conn, frame, body, catalog=catalog, compare_slots=False)
        except UNVERIFIED:
            return {**base, 'state': 'unknown', 'reason': '收盘原档、时点或方向身份未通过核验。'}
        # Rotation examples and stock feedback must use the same verified close.
        # Keep this cache strictly local to the request.
        @cache
        def selected_close():
            return sources.read_frame_close(conn, frame, point, source, review_feedback=denied is None)

        @cache
        def previous_ranking():
            return tracking.prior_ranking(conn, body)

        panels = {}
        inputs = {review_focus: (previous_ranking,), review_rotation: (selected_close, previous_ranking)}
        for key, module in PANELS.items():
            if desk and key not in ('focus', 'ledger'):
                continue
            panels[key] = _panel(module, conn, frame, body, today, *inputs.get(module, ()))
        previous_ranking.cache_clear()
        # AI reads get only their own opt-in aggregate via the dedicated overview path.
        extras = {}
        if denied is None:
            if not desk:
                panels['forecast'] = _panel(review_forecast, conn, frame, body, today)
            try:
                extras['close_stocks'] = review_stocks.build(conn, {'rotation': {}, **panels}, selected_close)
            except UNVERIFIED:
                extras['close_stocks'] = {}
            extras['height'] = review_height.build(conn, frame, point, catalog, panels['focus'], selected_close,
                                                   named=extras['close_stocks'])
            extras['themes'] = review_themes.build(conn, frame, body, catalog, selected_close, display_placements=True)
    if desk:
        extras.pop('close_stocks', None)
    states = {panel['state'] for panel in panels.values()}
    state = 'available' if states <= {'available', 'empty'} else 'partial'
    return {**base, 'point': point, 'frame_sha256': frame['content_sha256'],
            'topics_scanned': body['coverage'].get('topics_scanned'),
            'topics_comparable': body['coverage'].get('topics_comparable'),
            'recorded_at_ms': frame['recorded_at_ms'], 'replay': recorded.date().isoformat() > day,
            'state': state, 'reason': None, **panels, **extras}
