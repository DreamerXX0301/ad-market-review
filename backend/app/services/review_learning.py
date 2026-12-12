"""Read-only, walk-forward checks on the bounded V2 close ledger."""

from app.services.intraday_mainline_rules import VERSION as ARCHIVE_VERSION
from app.services.intraday_mainline_sources import local_stamp

VERSION = 'review-learning-v1'
WINDOWS = (20, 60)
LOOKBACK = 20
MIN_PRIOR = 5
MIN_DAYS = 20


def _exclusion(item, day, following, cutoff):
    # P0 proves adjacency, membership and round. Never bridge an absent ledger row.
    next_date = item['next_date']
    if day == cutoff or (next_date and next_date > cutoff) or item['outcome'] == 'pending':
        return 'pending'
    if (not next_date or next_date <= day or not following or next_date != following['date']
            or following.get('state') == 'unknown'
            or item['outcome'] not in ('met', 'not_met')):
        return 'unknown'
    if type(item['predicted']) is not bool:
        return 'unpredicted'
    return None


def _trial(item, previous, day):
    # Only earlier, fully revealed labels may change this day's rule. The
    # direction, its next rank, risks and team retention are never features.
    prior = [old for row in previous for old in row['items']
             if old['next_date'] < day and (row['replay'] or not old['late_feedback'])
             and old['rank'] == item['rank']
             and old['predicted'] == item['predicted']]
    errors = sum(old['met'] != old['predicted'] for old in prior)
    flip = len(prior) >= MIN_PRIOR and 2 * errors > len(prior)
    return {'prior': len(prior), 'prior_errors': errors, 'candidate': item['predicted'] != flip}


def _score(item, trial):
    met = item['outcome'] == 'met'
    checked = item.get('checked_at_ms')
    late_feedback = item.get('next_replay') is True or (
        checked is not None and local_stamp(checked).date().isoformat() != item['next_date'])
    original, retained = item['original_count'], item['retained']
    if type(original) is not int or original <= 0:
        original = None
    if original is None or type(retained) is not int or not 0 <= retained <= original:
        retained = None
    risk = item['risk'] if type(item['risk']) is bool else None
    risk_note = item.get('risk_reason') if risk is None else None
    if risk:
        events = (item.get('risk_events') or [])[:2]
        risk_note = '、'.join(f"{e['code']} {e['cause']}" for e in events)
    return {
        **{field: item[field] for field in ('key', 'name', 'rank', 'round_id', 'predicted', 'next_date')},
        **trial, 'met': met, 'reason': (item['reason'] or '')[:120] or None,
        'late_feedback': late_feedback, 'next_count': item.get('next_count'),
        'dropped_met': met if item['shown_next'] is False else None,
        'risk': risk, 'risk_note': (risk_note or '')[:120] or None,
        'original_count': original, 'retained': retained,
        'change_reason': (item.get('change_reason') or '')[:120] or None,
        'team_loss': retained * 2 < original if retained is not None else None,
        'early_switch': None, 'replacement': None,
    }


def _switches(records, daily):
    # This is an ex-post diagnostic only. Do not feed D+2 evidence to _trial.
    for index, (old, new) in enumerate(zip(daily, daily[1:])):
        leader = next((i for i in old['items'] if i['rank'] == 1), None)
        if not leader or leader['dropped_met'] is None or old['replay'] != new['replay']:
            continue
        before, after = records[index]['items'], records[index + 1]['items']
        first = next((i for i in after if i['rank'] == 1), None)
        if (not first or any(i['key'] == leader['key'] for i in after)
                or any(i['key'] == first['key'] for i in before)):
            continue
        replacement = next((i for i in new['items'] if i['rank'] == 1), None)
        if not replacement:
            old['switch_unverified'] += 1
            continue
        leader['early_switch'] = leader['met'] and not replacement['met']
        leader['replacement'] = {k: replacement[k] for k in (
            'key', 'name', 'round_id', 'next_date', 'met', 'reason', 'late_feedback')}


def _walk(records, cutoff):
    daily = []
    for index, record in enumerate(records):
        day, replay = record['date'], record['replay']
        following = records[index + 1] if index + 1 < len(records) else None
        previous = [r for r in daily[-LOOKBACK:] if r['replay'] == replay]
        gap = (record.get('reason') or '收盘证据待核') if record.get('state') == 'unknown' else None
        row = {'date': day, 'replay': replay, 'gap': gap, 'total': len(record['items']), 'items': [],
               'pending': 0, 'unknown': 0, 'unpredicted': 0, 'issues': [], 'switch_unverified': 0}
        for item in record['items']:
            excluded = 'unknown' if gap else _exclusion(item, day, following, cutoff)
            if excluded:
                row[excluded] += 1
                if excluded == 'unknown' and not gap:
                    reason = item['reason'] if item['outcome'] == 'unknown' else None
                    row['issues'].append(f"{item['name']} · {(reason or '严格次日收盘证据待核')[:120]}")
            else:
                row['items'].append(_score(item, _trial(item, previous, day)))
        daily.append(row)
    _switches(records, daily)
    return daily


def _comparison(items, rule):
    # Compare all rules on the identical eligible set, including every missed continuation.
    positives = [i for i in items if rule and i[rule]]
    true_positive = sum(i['met'] for i in positives)
    false_positive = len(positives) - true_positive
    false_negative = sum(i['met'] for i in items) - true_positive
    return {
        'correct': len(items) - false_positive - false_negative,
        'true_positive': true_positive, 'false_positive': false_positive, 'false_negative': false_negative,
    }


def _summary(rows):
    items = [i for r in rows for i in r['items']]
    scored_days = sum(bool(r['items']) for r in rows)
    changed = sum(i['predicted'] != i['candidate'] for i in items)
    return {
        'days': len(rows), 'empty_days': sum(not r['total'] and not r['gap'] for r in rows),
        'unknown_days': sum(bool(r['gap']) for r in rows),
        **{k: sum(r[k] for r in rows) for k in ('total', 'pending', 'unknown', 'unpredicted', 'switch_unverified')},
        'scored_days': scored_days, 'scored': len(items), 'met': sum(i['met'] for i in items),
        'baseline': _comparison(items, 'predicted'), 'candidate': _comparison(items, 'candidate'),
        'always_negative': _comparison(items, None),
        'changed': changed, 'insufficient': scored_days < MIN_DAYS,
        'checks': {
            k: {'count': sum(i[k] is True for i in items), 'known': sum(i[k] is not None for i in items)}
            for k in ('dropped_met', 'risk', 'team_loss', 'early_switch')
        },
    }


def _project(history, cutoff):
    records = [r for r in history if r['date'] <= cutoff][-max(WINDOWS):]
    if not records or records[-1]['date'] != cutoff:
        return {'state': 'unknown', 'reason': '缺少所选交易日的收盘复核记录。'}
    # Where the ledger supplies a previous-session receipt, a broken link
    # leaves an unknown number of missing sessions. Never widen a window to fill it.
    interrupted = False
    for i in range(len(records) - 1, 0, -1):
        if 'previous_date' in records[i] and records[i]['previous_date'] != records[i - 1]['date']:
            records, interrupted = records[i:], True
            break
    daily = _walk(records, cutoff)
    windows = []
    for size in WINDOWS:
        rows = daily[-size:]
        windows.append({
            'size': size, 'start': rows[0]['date'], 'days': len(rows),
            'live': _summary([r for r in rows if not r['replay']]),
            'replay': _summary([r for r in rows if r['replay']]),
        })
    gaps = any(r['gap'] or r['unknown'] or r['unpredicted'] for r in daily)
    if not any(r['total'] for r in daily) and not gaps:
        state, reason = 'empty', '留存收盘榜均为空，没有可核对的方向。'
    elif not any(r['items'] for r in daily):
        if gaps:
            state, reason = 'unknown', '缺少明确的原判断或同轮次日证据，暂不能计分。'
        else:
            state, reason = 'pending', '等待下一交易日的正式收盘证据。'
    elif len(daily) < max(WINDOWS) or gaps:
        state, reason = 'partial', '仅计算留存范围内可核对的方向，缺档和待核不计对错。'
    else:
        state, reason = 'available', None
    if interrupted:
        reason = '前一交易日记录不连续，仅列断档后可核对的收盘。' + (reason or '')
    return {'version': VERSION, 'state': state, 'reason': reason, 'as_of': cutoff, 'windows': windows, 'daily': daily,
            'lookback': LOOKBACK, 'min_prior': MIN_PRIOR, 'min_days': MIN_DAYS}


def build(conn, frame, body, tracking) -> dict:
    """Use the caller's read transaction and the exact frame already verified by V2."""
    point = body['point']
    if (frame['version'] != ARCHIVE_VERSION or frame['slot'] != 'close' or point['slot'] != 'close'
            or point['date'] != frame['trade_date'] or point['snapshot_id'] != frame['source_id']):
        return {'state': 'unknown', 'reason': '仅支持所选交易日的正式 V2 收盘档。'}
    from app.services.review_ledger import history

    return _project(history(conn, frame, limit=max(WINDOWS)), point['date'])
