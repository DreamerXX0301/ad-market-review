"""Pure Beijing-time cutoff rules; never fetch calendars or create tasks."""
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

CHINA = ZoneInfo('Asia/Shanghai')
CUTOFF_HOUR = 17


def now_china():
    return datetime.now(CHINA)


def local_now(at=None):
    value = now_china() if at is None else at
    if value.tzinfo is None:
        raise ValueError('同步时钟必须带时区')
    return value.astimezone(CHINA)


def aligned_check_delay(observed, interval, slots):
    """Only defer a redundant poll. Never shorten the existing cooldown.

    A poll at 16:58:58 followed by the normal one at 16:59:58 would
    block the 17:00 check. In this case make 17:00 the next poll.
    A late start inside the cooldown still obeys the original limit.
    """
    local = local_now(observed)
    for slot in slots:
        target = datetime.combine(local.date(), time.fromisoformat(slot), CHINA)
        left = (target - local).total_seconds()
        if interval <= left < 2 * interval:
            return left
    return interval


def safe_completion_date(at=None):
    value = local_now(at)
    return (value.date() if value.hour >= CUTOFF_HOUR else value.date() - timedelta(days=1)).isoformat()


def sync_window(at=None):
    value = local_now(at)
    allowed = value.hour >= CUTOFF_HOUR
    next_at = None if allowed else datetime.combine(value.date(), time(CUTOFF_HOUR), CHINA).isoformat()
    return {'increment_allowed': allowed,
            'reason': None if allowed else '盘后增量需在北京时间17:00后运行；17:00前不抓取未完成的当日行情',
            'timezone': 'Asia/Shanghai', 'cutoff': '17:00', 'now': value.isoformat(),
            'next_available_at': next_at, 'completion_safe_date': safe_completion_date(value)}


def require_new_increment(at=None):
    state = sync_window(at)
    if not state['increment_allowed']:
        raise ValueError(state['reason'])


def validate_frozen_target(target, at=None):
    try:
        valid = isinstance(target, str) and date.fromisoformat(target).isoformat() == target
    except ValueError:
        valid = False
    if not valid:
        raise ValueError('恢复任务缺少有效冻结交易日期，不猜测新的目标日')
    if target > safe_completion_date(at):
        raise ValueError('冻结目标日尚未到北京时间17:00安全时点，不发布当日未完成行情；稍后继续原任务')


def require_resume(frozen_target=None, at=None):
    if frozen_target is None:
        require_new_increment(at)
    else:
        validate_frozen_target(frozen_target, at)
