"""Pure clock bounds shared by sampling quality and saved price clues."""
from datetime import datetime
from zoneinfo import ZoneInfo

SOURCE_BOUNDARY_TOLERANCE_MS = 5000
CHINA = ZoneInfo('Asia/Shanghai')


def source_clock_lower_bound(scheduled_at_ms):
    """Allow five seconds of boundary lag, never the prior auction/lunch."""
    scheduled = datetime.fromtimestamp(scheduled_at_ms / 1000, CHINA)
    morning = scheduled.hour < 12
    session_start = scheduled.replace(hour=9 if morning else 13,
        minute=30 if morning else 0, second=0, microsecond=0)
    return max(scheduled_at_ms - SOURCE_BOUNDARY_TOLERANCE_MS,
        int(session_start.timestamp() * 1000))
