"""Evaluate a frozen reclaim plan using already verified observation samples."""

from datetime import datetime
from math import isfinite

from app.services.intraday_monitor_rules import CHINA, SLOT_POSITIONS, SOURCE_CLOCK_SKEW_MS


MAX_TOPIC_AGE_MINUTES = 45
TOPIC_STATES = {'strong', 'weak', 'neutral', 'unknown'}
LABELS = {
    'unknown': '待核验',
    'waiting_topic': '等题材确认',
    'waiting_price': '等个股到位',
    'ready_for_review': '满足条件，待复核',
    'over_maximum': '超过计划价',
    'invalidated': '计划失效',
}


def _number(value):
    return type(value) is int or type(value) is float and isfinite(value)


def _positive(value):
    return _number(value) and value > 0


def _moment(stamp):
    if type(stamp) is not int or stamp <= 0:
        return None
    try:
        return datetime.fromtimestamp(stamp / 1_000, CHINA)
    except (OSError, OverflowError, ValueError):
        return None


def _sample(raw):
    if not isinstance(raw, dict) or raw.get('comparable') is not True:
        return None
    received = _moment(raw.get('at_ms'))
    slot_key = raw.get('slot_key')
    if not isinstance(slot_key, str) or slot_key not in SLOT_POSITIONS or not received or not _positive(raw.get('price')):
        return None
    result = {key: raw[key] for key in ('price', 'at_ms', 'slot_key')}
    if raw.get('source_time_ms') is not None:
        source = _moment(raw['source_time_ms'])
        if not source or source.date() != received.date() or raw['source_time_ms'] > raw['at_ms'] + SOURCE_CLOCK_SKEW_MS:
            return None
        result['source_time_ms'] = raw['source_time_ms']
    if _number(raw.get('change_pct')):
        result['change_pct'] = raw['change_pct']
    return result


def _topic_view(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get('state'), str) or raw['state'] not in TOPIC_STATES:
        return None
    result = {key: raw.get(key) for key in ('state', 'observed_at_ms', 'snapshot_id', 'reason')}
    if raw.get('previous_snapshot_id'):
        result['previous_snapshot_id'] = raw['previous_snapshot_id']
    for key in ('change_pct', 'up_ratio', 'median_change_pct', 'member_coverage_pct'):
        if _number(raw.get(key)):
            result[key] = raw[key]
    return result


def _topic_reason(topic, quote):
    """Use the age during market hours, excluding the midday break."""
    if not topic or not topic['snapshot_id'] or not _moment(topic['observed_at_ms']):
        return '缺少同日已留存的题材观察依据'
    observed = _moment(topic['observed_at_ms'])
    sample = _moment(quote['at_ms'])
    if observed.date() != sample.date() or observed > sample:
        return '题材观察与个股采样时间无法对齐'
    noon_start = observed.replace(hour=11, minute=30, second=0, microsecond=0)
    noon_end = noon_start.replace(hour=13, minute=0)
    recess = max(0.0, (min(sample, noon_end) - max(observed, noon_start)).total_seconds())
    if (sample - observed).total_seconds() - recess > MAX_TOPIC_AGE_MINUTES * 60:
        return '距最近可比题材观察已超过45个盘中分钟'
    if topic['state'] != 'strong':
        return topic['reason'] or '题材尚没有同时走强的证据'
    return None


def _contiguous(previous, current):
    if previous is None:
        return False
    prior_source = previous.get('source_time_ms')
    source = current.get('source_time_ms')
    return (SLOT_POSITIONS[current['slot_key']] == SLOT_POSITIONS[previous['slot_key']] + 1
            and current['at_ms'] > previous['at_ms']
            and _moment(current['at_ms']).date() == _moment(previous['at_ms']).date()
            and (prior_source is None or source is None or source > prior_source))


def evaluate_core_status(levels, quotes, topic):
    """Return status from a plan and its ordered samples, without fetching data.

    The caller supplies one stock and one verified market day in slot order.
    Missing or non-comparable observations break the sequence. A later
    sequence can rearm by observing the price at or below the reference.
    """
    topic_view = _topic_view(topic)
    latest = _sample(quotes[-1]) if quotes else None

    def result(state, reason, quote=latest):
        return {'state': state, 'label': LABELS[state], 'reason': reason, 'quote': quote, 'topic': topic_view}

    levels = levels if isinstance(levels, dict) else {}
    observation = levels.get('observation_price')
    ceiling = levels.get('maximum_price')
    floor = levels.get('invalidation_price')
    if not all(_positive(price) for price in (observation, ceiling, floor)) or not floor < observation < ceiling:
        return result('unknown', '前一交易日的观察位、最高接受价和失效位未能完整核验')

    previous, armed, above_count = None, False, 0
    for raw in quotes:
        current = _sample(raw)
        if current is None:
            previous, armed, above_count = None, False, 0
            continue
        if current['price'] < floor:
            return result('invalidated', '已有可比采样价跌破冻结的失效位，本日计划失效', current)
        if not _contiguous(previous, current):
            armed, above_count = False, 0
        previous = current
        if raw.get('tradability') not in (None, 'normal') or current['price'] > ceiling:
            armed, above_count = False, 0
        elif current['price'] <= observation:
            armed, above_count = True, 0
        elif armed:
            above_count += 1

    if latest is None:
        return result('unknown', '最新一轮没有可比的个股报价')
    if latest['price'] > ceiling:
        return result('over_maximum', '最新采样价高于预先冻结的最高接受价')
    if quotes[-1].get('tradability') not in (None, 'normal'):
        return result('unknown', '该采样存在价格锁定或其他交易状态疑点')
    if reason := _topic_reason(topic_view, latest):
        return result('waiting_topic', reason)
    if above_count >= 2:
        return result('ready_for_review', '已有采样到过观察位，且相邻两次采样均站在观察位上方和最高接受价以内')
    if armed and above_count == 1:
        return result('waiting_price', '本轮站上观察位，等待相邻下一轮确认仍在计划区间')
    return result('waiting_price', '等待从观察位站回并连续保持，缺档或超出计划价后重新观察')
