"""Select the default read-only date from local session evidence."""

from datetime import time

from app.services.noon_collection import CHINA


def default_display_date(connection, at, *known_dates):
    from app.services.core_observation_sampling import _calendar

    at = at.astimezone(CHINA)
    today = at.date().isoformat()
    dates = [day for day in known_dates if day and day <= today]
    if today in dates or not dates:
        return today
    previous = max(dates)
    if at.time() >= time(9, 30) and _calendar(connection, today, fallback_since=previous):
        return today
    return previous
