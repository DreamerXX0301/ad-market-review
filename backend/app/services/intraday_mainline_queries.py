"""Bounded reads for the mainline view and its exact replay.

Only these parameterized SELECTs from the application can be used to verify
worker projections. Unknown reads or external dependencies skip persistence.
"""

TERMINAL = "'succeeded','partial','no_change'"
SCOPE = 'version=? AND trade_date=? AND ordinal=?'
DIRECTIONS = 'SELECT * FROM intraday_mainline_direction WHERE ' + SCOPE
EVENT_DIRECTIONS = DIRECTIONS + ' AND event_count>0'
DIRECTION = DIRECTIONS + ' AND topic_key=?'
COUNT = 'SELECT COUNT(*) FROM intraday_mainline_direction WHERE ' + SCOPE
MEMBERSHIP = 'SELECT * FROM intraday_mainline_membership WHERE content_sha256=?'
HISTORY = 'SELECT * FROM intraday_mainline_frame WHERE version=? AND trade_date=? AND ordinal<? ORDER BY ordinal'
PRIOR_CLOSE = """SELECT * FROM intraday_mainline_frame WHERE version=? AND trade_date=? AND slot='close' AND source_id=?"""
FRAME_BY_SOURCE = 'SELECT * FROM intraday_mainline_frame WHERE version=? AND trade_date=? AND slot=? AND source_id=?'
PARTICIPANTS = 'SELECT payload_gzip FROM intraday_mainline_participants WHERE content_sha256=?'
ACTIVITY_RECEIPT = 'SELECT 1 FROM intraday_mainline_activity_frame WHERE version=? AND trade_date=? AND ordinal=?'
ACTIVITY = """SELECT a.*, base.evidence_json AS anchor_json, af.published_at_ms, vf.recorded_at_ms FROM
    intraday_mainline_activity_day a JOIN intraday_mainline_activity_day base ON
    (base.version,base.trade_date,base.topic_key)=(a.version,a.anchor_date,a.topic_key) JOIN
    intraday_mainline_activity_frame af ON
    (af.version,af.trade_date,af.ordinal)=(a.version,a.trade_date,a.ordinal) JOIN intraday_mainline_frame
    vf ON (vf.version,vf.trade_date,vf.ordinal)=(a.version,a.trade_date,a.ordinal) WHERE a.version=? AND
    a.trade_date=? AND a.ordinal BETWEEN ? AND ? ORDER BY a.ordinal,a.topic_key"""
TOPIC_EVENTS = """SELECT * FROM intraday_mainline_direction WHERE version=? AND topic_key=? AND trade_date=? AND
    round_id=? AND event_count>0 AND ordinal<=? ORDER BY ordinal"""
STOCK_EVENTS = """SELECT * FROM intraday_mainline_direction WHERE version=? AND trade_date=? AND topic_key=? AND
    round_id=? AND event_count>0 AND ordinal BETWEEN 0 AND ? ORDER BY ordinal DESC"""
FRAME = 'SELECT * FROM intraday_mainline_frame WHERE version=? AND trade_date=? AND slot=?'
ORIGIN_ROUND = """SELECT d.round_id FROM intraday_mainline_direction d JOIN intraday_mainline_frame f USING
    (version,trade_date,ordinal) WHERE d.version=? AND d.trade_date=? AND d.ordinal=? AND d.topic_key=? AND
    f.source_id=?"""
ORIGIN_DIRECTION = """SELECT d.* FROM intraday_mainline_direction d JOIN intraday_mainline_frame f USING
    (version,trade_date,ordinal) WHERE d.version=? AND d.trade_date=? AND d.ordinal=? AND d.topic_key=? AND
    d.round_id=? AND f.source_id=?"""
CLOSE = """SELECT * FROM intraday_mainline_frame WHERE version=? AND trade_date=? AND slot='close'"""


def _capture(noon):
    table = 'market_noon_snapshot' if noon else 'market_intraday_capture'
    slot = "'noon' AS slot,s.recorded_at_ms" if noon else 's.slot'
    return f'''SELECT s.trade_date,s.snapshot_id,s.content_sha256,s.payload_json,s.job_id,
        {slot},j.requested_by,j.status,j.parameters_hash,j.parameters_json,j.finished_at_ms
        FROM {table} s JOIN job j ON j.job_id=s.job_id
        WHERE s.trade_date=? AND s.snapshot_id IS NOT NULL AND j.target_date=s.trade_date
          AND j.status IN ({TERMINAL})''' + ('' if noon else ' AND s.slot=?')


CAPTURE, NOON = _capture(False), _capture(True)
READS = {
    'directions': DIRECTIONS,
    'event_directions': EVENT_DIRECTIONS,
    'direction': DIRECTION,
    'count': COUNT,
    'membership': MEMBERSHIP,
    'history': HISTORY,
    'prior_close': PRIOR_CLOSE,
    'frame_by_source': FRAME_BY_SOURCE,
    'participants': PARTICIPANTS,
    'activity_receipt': ACTIVITY_RECEIPT,
    'activity': ACTIVITY,
    'topic_events': TOPIC_EVENTS,
    'stock_events': STOCK_EVENTS,
    'frame': FRAME,
    'origin_round': ORIGIN_ROUND,
    'origin_direction': ORIGIN_DIRECTION,
    'close': CLOSE,
    'capture': CAPTURE,
    'noon': NOON,
}
