"""Shanghai chart labels from the same retained SH/SZ breadth as market outlook."""
from collections import Counter, defaultdict

from .market_outlook import _bounded_reading, _breadth_scope, _count, observed_ice
from .sentiment_context import valid_market_calendar


def _master_bound(master):
    # The retained master is a conservative upper bound, not historical membership.
    if not isinstance(master, dict):
        return None
    return sum(isinstance(item, dict) and item.get('kind') == 'stock'
               and str(item.get('instrument_id', '')).endswith(('.SH', '.SZ'))
               for item in master.values()) or None


def attach_advancers(bars, history, master, calendar, as_of, *, same_snapshot, ai_projection=False):
    """A week/month uses only its last actual quotation day, never the period minimum."""
    rows = defaultdict(list)
    for row in history:
        if isinstance(row, dict) and isinstance(row.get('date'), str):
            rows[row['date']].append(row)
    if ai_projection:
        # Preserve the existing outward projection without adding chart-only signals.
        for bar in bars:
            entries = rows[bar['date']]
            row = entries[-1] if entries else None
            bar['advancers'] = row['up'] if row and row['up'] + row['down'] + row['flat'] > 0 else None
        return

    previous = dict(zip(calendar[1:], calendar)) if valid_market_calendar(calendar, as_of) else {}
    counts = Counter(bar['date'] for bar in bars)
    upper = _master_bound(master)
    for bar in bars:
        day = bar['date']
        entries = rows[day]
        row = entries[0] if len(entries) == 1 and same_snapshot else {}
        reading = _bounded_reading(row, upper)
        value, coverage = reading['value'], reading['coverage_pct']
        comparable = sum(_count(row.get(key)) or 0 for key in ('up', 'down', 'flat'))
        observed, unknown = _count(row.get('observed')), _count(row.get('unknown'))
        up = _count(row.get('up')) if value is not None else None

        # A short bar alone is never evidence of an ice day. In particular the
        # very first retained quote has no adjacent-session comparison.
        if not same_snapshot:
            reason = '行情代际未能核对，请刷新'
        elif day not in previous or day > as_of or counts[day] != 1:
            reason = '报价日或前一交易日无法核对'
        elif len(entries) != 1 or len(rows[previous[day]]) > 1:
            reason = '当日沪深广度缺失或相邻记录重复'
        elif row.get('source') != 'fuyao' or _breadth_scope(row.get('scope')) != 'retained-shsz-comparable':
            reason = '沪深广度的来源或统计范围无法核对'
        elif value is None or unknown is None or comparable + unknown != observed:
            reason = '当日可比家数不足或与留存总数不符'
        elif upper is None or coverage is None:
            reason = '沪深个股主表范围缺失，可比率无法核对'
        elif coverage < 80:
            reason = '沪深样本可比率不足 80%'
        else:
            reason = None
        bar.update(advancers=up, breadth_ice=observed_ice(up, value, coverage) if not reason else None,
                   breadth_temperature=value, breadth_coverage_pct=coverage,
                   breadth_comparable=comparable if value is not None else None,
                   breadth_denominator=reading['coverage_denominator_count'], breadth_reason=reason)
