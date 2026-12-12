"""Exact, unadjusted index endpoint returns for the editable topic directory."""
from collections import defaultdict
from functools import partial
from math import isclose, isfinite

from app.core import digest
from app.services import sector_charts as charts
from app.services.chart_read_cache import ChartReadCache
from app.services.market_supplement import load_supplement
from app.services.sector_history import sector_prices_for_date
from app.services.sector_strategies import RECENT_CLOSE_SESSIONS, verified_recent_closes


# Only point projections with a verified source closure. Counting the serialized
# proof against the byte limit also bounds the cost of many long merge chains.
_points_cache = ChartReadCache(entries=1600, bytes_limit=32 * 1024 * 1024)


def _supplement_dates(snapshot_id, needed):
    fields = ('sector_index_history',)
    try:
        document = load_supplement(snapshot_id, dates=needed, fields=fields)
    except (OSError, ValueError, TypeError, AttributeError):
        return {}
    if not document.get('failure_reason'):
        return {day: sector_prices_for_date(document, day)['items'] for day in needed}
    # A failed dated CAS leaf must not discard other validated dates in the batch.
    result = {}
    for day in needed:
        try:
            local = load_supplement(snapshot_id, dates=(day,), fields=fields)
            result[day] = sector_prices_for_date(local, day)['items']
        except (OSError, ValueError, TypeError, AttributeError):
            continue
    return result


def _record_point(points, conflicts, date, close):
    if date not in points:
        points[date] = close
    elif not isclose(points[date], close, rel_tol=1e-10, abs_tol=1e-10):
        conflicts.add(date)


def _published_points(snapshot_id, needed, previous, identities):
    by_code = defaultdict(dict)
    conflicts = defaultdict(set)
    for date, rows in _supplement_dates(snapshot_id, needed).items():
        for row in rows:
            code = row['topic_code']
            identity = identities.get(code)
            if identity is None:
                continue
            prior = row['previous_date']
            if (row['kind'] != identity['kind'] or row['topic_id'] != identity['topic_id']
                    or row.get('price_basis') != 'none' or prior != previous[date]):
                conflicts[code].add(date)
                continue
            _record_point(by_code[code], conflicts[code], date, row['close'])
            if prior in needed:
                _record_point(by_code[code], conflicts[code], prior, row['previous_close'])
    return by_code, conflicts


def _chart_prefix(plan_for_date, code, calendar, dates_by_stamp, anchors, recent_days, missing):
    """Use the first accepted window that proves every required close."""
    root = charts._root().resolve()
    if not (root/'accepted/fuyao/sector-chart').is_dir():
        return None
    last_missing = max(missing)
    absent = []
    for anchor in anchors:
        if anchor < last_missing:
            continue
        relative = f'accepted/fuyao/sector-chart/{anchor}-{code}.json'
        if not (root/relative).is_file():
            absent.append(relative)
            continue
        try:
            prefix_plan = plan_for_date(code, anchor)
            cached = charts.read_cached_closes(prefix_plan, calendar, dates_by_stamp, recent_days)
            if cached is not None and missing <= cached.points.keys():
                return cached.points, (*cached.view_evidence[:3], tuple(absent))
        except (OSError, ValueError, TypeError, AttributeError, KeyError):
            pass
        # If the first usable span still has a gap, prefer the regular latest
        # chain once, rather than replaying every intermediate day's history.
        break
    return None


def _recent_points(cached, recent_days, anchor):
    return {row['date']: row['close'] for row in cached[0]['bars'][-RECENT_CLOSE_SESSIONS:]
            if row['date'] in recent_days and row['date'] <= anchor}


def _chart_points(market, plan, plan_for_date, calendar, dates_by_stamp, prior_days,
                  projection_days, recent_days, key, missing):
    remembered = _points_cache.read(key)
    if remembered is not None and (remembered['full'] or missing <= remembered['points'].keys()):
        try:
            charts._revalidate_view(remembered['evidence'])
            return remembered['points']
        except (OSError, ValueError, TypeError):
            pass

    if plan['as_of'] not in missing:
        prefix = _chart_prefix(plan_for_date, plan['topic_code'], calendar, dates_by_stamp,
                               prior_days, recent_days, missing)
        if prefix is not None:
            points, evidence = prefix
            _points_cache.remember(key, {'points': points, 'evidence': evidence, 'full': False})
            return points

    warmed = verified_recent_closes(plan, calendar, recent_days)
    if warmed is not None:
        points, evidence = warmed
        _points_cache.remember(key, {'points': points, 'evidence': evidence, 'full': True})
        return points

    exact = charts.read_cached_closes(plan, calendar, dates_by_stamp, recent_days)
    if exact is not None:
        _points_cache.remember(key, {'points': exact.points, 'evidence': exact.view_evidence, 'full': True})
        return exact.points

    # Historical observations can predate the first saved K-line window. Read
    # the nearest receipt covering T before replaying all subsequent increments.
    # Only dates <= T are projected. The absence proof includes T itself so
    # a newly accepted exact receipt takes precedence even on a warm read.
    if len(projection_days) > 1:
        projection = _chart_prefix(plan_for_date, plan['topic_code'], calendar, dates_by_stamp,
                                   projection_days, recent_days, missing | {plan['as_of']})
        if projection is not None:
            points, evidence = projection
            _points_cache.remember(key, {'points': points, 'evidence': evidence, 'full': False})
            return points

    cached = charts._read_chart_cache(market, plan, calendar, cache_projection=True, verify_identity=True)
    if cached is None and missing - {plan['as_of']}:
        # The day's standalone price table can publish before its full K line.
        # Earlier accepted K lines can still prove exact earlier endpoints.
        cached = charts._previous_cache(plan, calendar, minimum_day=min(missing), verify_identity=True)
        if cached is None:
            return {}
        return {row['date']: row['close'] for row in cached[0]['bars'] if row['date'] in recent_days}
    if cached is None:
        return {}
    points = _recent_points(cached, recent_days, plan['as_of'])
    evidence = getattr(cached, 'view_evidence', None)
    if evidence is not None:
        _points_cache.remember(key, {'points': points, 'evidence': evidence, 'full': True})
    return points


def index_metrics(market, status, calendar, day, range_start, identities, *, day_only=False, include_30d=True):
    """Load each needed day once, then replay at most one usable K-line per code."""
    if not identities:
        return {}
    position = calendar.index(day)
    offsets = [('daily_return_pct', 1)]
    if not day_only:
        offsets.append(('return_7d_pct', 7))
        # The sector list only compares seven sessions. An absent T-30 price
        # cannot justify replaying the chart of every sector in this view.
        if include_30d:
            offsets.append(('return_30d_pct', 30))
    baseline = {field: calendar[position-offset] if position >= offset else None
                for field, offset in offsets}
    if range_start is not None:
        start = calendar.index(range_start)
        baseline['range_return_pct'] = calendar[start-1] if start else None
    needed = {day, *(date for date in baseline.values() if date is not None)}
    positions = {date: index for index, date in enumerate(calendar)}
    previous = {date: calendar[positions[date]-1] if positions[date] else None for date in needed}
    recent_start = max(0, position - RECENT_CLOSE_SESSIONS + 1)
    prior_days = calendar[recent_start:position]
    recent_days = set(prior_days) | {day}
    projection_days = [anchor for anchor in calendar[position:position+charts.MAX_PROJECTION_DAYS+1]
                       if anchor <= status['data_end']]
    dates_by_stamp = {} if day_only else {charts._midnight(date): date for date in calendar}
    by_code, conflicts = _published_points(status['snapshot_id'], needed, previous, identities)
    context = (str(charts._root().resolve()), status['snapshot_id'], day, digest(calendar))
    plan_for_date = partial(charts._plan_from_inputs, status, set(calendar), identities)

    result = {}
    for code, identity in identities.items():
        known = by_code[code]
        conflicting_dates = conflicts[code]
        missing = needed - known.keys() - conflicting_dates
        if missing and day not in conflicting_dates and not day_only:
            try:
                plan = plan_for_date(code, day)
                key = (*context, code, identity['topic_id'], identity['kind'], charts.NORMALIZATION_VERSION)
                chart_points = _chart_points(market, plan, plan_for_date, calendar, dates_by_stamp, prior_days,
                                             projection_days, recent_days, key, missing)
                for date in chart_points.keys() & needed:
                    _record_point(known, conflicting_dates, date, chart_points[date])
            except (OSError, ValueError, TypeError, AttributeError, KeyError):
                # Published evidence for independent endpoints remains usable.
                pass
        values = {}
        reasons = {}
        for field, date in baseline.items():
            value = None
            if date is None:
                reasons[field] = '已留存交易日历不足，无法确定基准日'
            elif day in conflicting_dates or date in conflicting_dates:
                reasons[field] = '板块指数端点的来源身份、日历或点位证据冲突'
            elif day not in known or date not in known:
                missing_dates = '、'.join(endpoint for endpoint in (date, day) if endpoint not in known)
                reasons[field] = f'{missing_dates} 缺少已核验的板块指数收盘点位'
            else:
                value = (known[day] / known[date] - 1) * 100
                if not isfinite(value):
                    value = None
                    reasons[field] = '板块指数端点计算未得到有效涨跌幅'
            values[field] = value
        result[code] = {**values, 'price_reasons': reasons}
        if day_only:
            prior = baseline['daily_return_pct']
            result[code]['daily_return_pending'] = bool(prior and {day, prior} & missing
                                                       and not {day, prior} & conflicting_dates)
    return result
