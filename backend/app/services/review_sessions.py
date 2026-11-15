"""Read-only calendar evidence for the intraday review pages."""
import json
import re
from datetime import date

from app.services.automatic_tasks import CALENDAR_KEY, MAX_CALENDAR_DAYS


def retained_session_state(connection, day, *, captured=False):
    if captured:
        return 'trading'
    receipts = connection.execute("""SELECT value_json FROM platform_setting
        WHERE key IN (?,?)""", (CALENDAR_KEY, 'intraday-automation-calendar-v1'))
    states = set()
    for row in receipts:
        try:
            receipt = json.loads(row['value_json'])
            days = receipt.get('days')
            if (receipt.get('state') != 'ready' or receipt.get('source_id') != 'fuyao'
                    or not re.fullmatch(r'[a-f0-9]{64}', str(receipt.get('source_sha256')))
                    or not isinstance(days, list) or not 0 < len(days) <= MAX_CALENDAR_DAYS
                    or not all(isinstance(item, str) and date.fromisoformat(item).isoformat() == item
                               for item in days)):
                continue
            if day in days:
                states.add('trading')
            elif min(days) < day < max(days):
                states.add('non_trading')
        except (ValueError, TypeError, AttributeError):
            continue
    return states.pop() if len(states) == 1 else 'unverified'
