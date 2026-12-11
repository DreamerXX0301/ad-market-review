"""Review the prior day's immutable prices against the original monitoring inputs."""
from datetime import datetime
from hashlib import sha256
import json
import re

from app.analytics.market_storage import safe_object, verify_immutable_file
from app.core import digest, dumps, published_dir
from app.services.chart_read_cache import ChartReadCache
from app.services.intraday_close import MAX_ACTIONS, _action_days, _prices
from app.services.intraday_monitor_levels import automatic_baseline
from app.services.intraday_monitor_rules import CONFIRMED_VERSIONS
from app.services.noon_collection import CHINA, finite
from app.services.noon_prior_events import _file, _json, MAX_MANIFEST

_replayed = ChartReadCache(entries=12, bytes_limit=3 * 1024 * 1024)


def inputs(connection, day, batches, now_ms):
    row = connection.execute("""SELECT b.batch_id,b.manifest_json,j.parameters_json,j.parameters_hash
        FROM intraday_monitor_batch b JOIN job j USING(job_id) WHERE b.trade_date=? AND b.slot_key='15:00'
        AND b.status IN ('succeeded','partial') AND b.valid_count>0 AND b.completed_at_ms<=?
        AND b.purged_at_ms IS NULL""", (day, now_ms)).fetchone()
    return receipt_input(connection, day, '15:00', row, batches) if row else None


def receipt_input(connection, day, slot, row, batches):
    """Bind a monitor receipt to the manual pool and exact frozen price generation."""
    params, manifest = json.loads(row['parameters_json']), json.loads(row['manifest_json'])
    head = params.get('head') or {}
    dates = manifest.get('calendar')
    generation = head.get('market_snapshot_id')
    # New jobs retain the canonical JSON bytes that were originally hashed.
    # Preserve support for older JSON written with different whitespace.
    valid_hash = (sha256(row['parameters_json'].encode()).hexdigest() == row['parameters_hash']
                  or digest(params) == row['parameters_hash'])
    if (not valid_hash or params.get('operation') != 'intraday_monitor'
            or params.get('batch_id') != row['batch_id'] or params.get('date') != day or params.get('slot_key') != slot
            or manifest.get('publication_state') != 'published' or params.get('rules_version') not in CONFIRMED_VERSIONS
            or not params.get('config', {}).get('automatic_enabled') or not isinstance(dates, list)
            or not 2 <= len(dates) <= 15000 or not all(isinstance(d, str) for d in dates)
            or dates != sorted(set(dates)) or day not in dates or dates.index(day) == 0
            or dates[dates.index(day) - 1] != head.get('business_date')
            or not isinstance(generation, str) or not re.fullmatch(r'market-[A-Za-z0-9_-]{1,160}', generation)
            or any(not head.get(k) or head[k] != manifest.get(k) for k in ('market_snapshot_id','primary_snapshot_id'))):
        return None
    pool = {m['instrument_id'] for _, plan in batches.values() if plan.get('head') == head
            for m in plan['members']}
    universe = pool.intersection(m['instrument_id'] for m in params['universe'])
    if not universe:
        return None
    cache = {r['instrument_id']: json.loads(r['baseline_json']) for r in connection.execute("""
        SELECT instrument_id,baseline_json FROM intraday_monitor_baseline
        WHERE trade_date=? AND market_snapshot_id=? AND instrument_id IN (SELECT value FROM json_each(?))
        AND json_extract(baseline_json,'$.rules_version')=?""",
        (day, generation, dumps(sorted(universe)), params['rules_version']))}
    rules = params.get('automatic_rules', {})
    return dict(day=day, head=head, dates=dates, batch=row['batch_id'], rules={s: rules.get(s) for s in cache},
                revision=params['config'].get('revision'), saved=cache)


def _checked_levels(saved, replay, rule):
    if (saved.get('configuration_signature') != digest(rule) or saved.get('rules_version') not in CONFIRMED_VERSIONS
            or any(saved.get(k) != replay[k] for k in ('baseline_date','snapshot_id','instrument_id','previous_close'))):
        return []
    matches = []
    for zone in replay['levels']:
        if zone in saved.get('levels', ()):
            matches.append((zone['kind'], zone['label'], zone['lower'], zone['upper']))
    fresh, original = replay.get('monitoring_baseline') or {}, saved.get('monitoring_baseline') or {}
    if not fresh or any(original.get(k) != fresh.get(k) for k in (
            'primary_snapshot_id','snapshot_id','as_of','price_basis','profile','rule_id','rule_revision')):
        return matches
    for key, kind, label in [('support', 'support', '前日结构支撑'), ('breakout','resistance','前日突破参考'),
                             ('stop','risk','短线风险边界')]:
        level = (fresh.get('levels') or {}).get(key)
        original_level = (original.get('levels') or {}).get(key)
        if (not level or not original_level or not finite(level.get('price')) or level['price'] <= 0
                or level != original_level):
            continue
        if key == 'stop' and (level.get('state') != 'monitoring' or fresh.get('risk_anchor') != original.get('risk_anchor')):
            continue
        matches.append((kind, label, level['price'], level['price']))
    return matches


def replay_levels(proof):
    if not proof or not proof['saved']:
        return {}
    root = published_dir().resolve()
    head = proof['head']
    generation, basis = head['market_snapshot_id'], head['business_date']
    result = {}
    try:
        document = _json(safe_object(root, generation + '/manifest.json'), MAX_MANIFEST)
        summary = document['summary']
        published = datetime.fromisoformat(document['published_at'])
        start = datetime.fromisoformat(proof['day'] + 'T09:30:00').replace(tzinfo=CHINA)
        if (published.tzinfo is None or published >= start or summary.get('snapshot_id') != generation
                or summary.get('source') != 'fuyao' or summary.get('data_end') != basis or summary.get('price_basis') != 'none'):
            return {}
        pos = proof['dates'].index(proof['day'])
        days = proof['dates'][max(0, pos - 130):pos]
        # Recheck the current immutable descriptors even for cached results.
        _, price_sha = _file(root, generation, summary, 'daily.parquet', ('daily.manifest.json',), MAX_MANIFEST)
        _, action_sha = _file(root, generation, summary, 'corporate-actions.parquet', ('corporate-actions.parquet',), MAX_ACTIONS)
        key = (str(root), generation, proof['batch'], price_sha, action_sha, digest(days),
               digest(proof['saved']), digest({s: proof['rules'].get(s) for s in proof['saved']}))
        def verify(parts):
            for sha, size in parts:
                path = safe_object(root, f'market-objects/daily/{sha[:2]}/{sha}.parquet')
                verify_immutable_file(path, sha, size)
        hit = _replayed.read(key, revalidate=verify)
        if hit is not None:
            return hit
        symbols = sorted(proof['saved'])
        parts = set()
        for offset in range(0, len(symbols), 100):
            group = symbols[offset:offset + 100]
            prices, _, hashes = _prices(root, generation, summary, days, symbols=group)
            actions, _ = _action_days(root, generation, summary, group)
            if actions is None:
                continue
            for sha in set(hashes.values()):
                path = safe_object(root, f'market-objects/daily/{sha[:2]}/{sha}.parquet')
                parts.add((sha, path.stat().st_size))
            for symbol in group:
                blocked = actions.get(symbol, set())
                if None in blocked or proof['day'] in blocked:
                    continue
                bars = [dict(prices[(d,symbol)], corporate_action_coverage_known=True, corporate_action=d in blocked)
                        for d in days if (d,symbol) in prices]
                rule = proof['rules'].get(symbol)
                replay = automatic_baseline(symbol, bars, previous_day=basis, calendar=proof['dates'],
                    snapshot=generation, primary_snapshot=head['primary_snapshot_id'], rule=rule)
                refs = _checked_levels(proof['saved'][symbol], replay, rule)
                if refs:
                    result[symbol] = refs
        if parts:
            _replayed.remember(key, result, evidence=sorted(parts))
    except (KeyError, OSError, TypeError, ValueError, OverflowError):
        return {}
    return result


def _compare(kind, label, lower, upper, raw):
    low, high, close = raw['low'], raw['high'], raw['latest_price']
    band = f'{lower:.2f}' if lower == upper else f'{lower:.2f}–{upper:.2f}'
    prefix = f'{label} {band} 元'
    if low > upper:
        state = 'above_all_day'
        detail = f'全天在上方，日低 {low:.2f} 元仍高出 {(low / upper - 1) * 100:.2f}%'
    elif high < lower:
        state = 'below_all_day'
        detail = f'全天在下方，日高 {high:.2f} 元仍低 {(1 - high / lower) * 100:.2f}%'
    elif close > upper:
        state = 'closed_above'
        if lower < upper and low >= lower:
            detail = f'日低 {low:.2f} 元落在区间内，收盘 {close:.2f} 元回到上沿之上'
        else:
            detail = f'日低 {low:.2f} 元，收盘 {close:.2f} 元已在上方'
    elif close < lower:
        state = 'closed_below'
        if lower < upper and high <= upper:
            detail = f'日高 {high:.2f} 元进入区间，收盘 {close:.2f} 元退回下沿以下'
        elif lower < upper and high > upper:
            detail = f'日高 {high:.2f} 元越过上沿，收盘 {close:.2f} 元未守住该区间'
        else:
            detail = f'日高 {high:.2f} 元，收盘 {close:.2f} 元已在下方'
    else:
        state = 'closed_inside'
        detail = f'收盘 {close:.2f} 元正处于该区间' if lower < upper else f'收盘 {close:.2f} 元与参照持平'
    return {'kind': kind, 'label': label, 'lower': lower, 'upper': upper, 'state': state,
            'detail': prefix + '，' + detail}


def close_references(close, raw, prior, automatic, proof):
    if not close or not raw or not prior:
        return []
    fields = [raw.get(k) for k in ('open','high','low','latest_price','prev_close')]
    if (not all(finite(n) and n > 0 for n in fields)
            or not raw['low'] <= min(raw['open'], raw['latest_price']) <= max(raw['open'],raw['latest_price']) <= raw['high']
            or raw['latest_price'] != close.get('price') or raw['prev_close'] != prior['close']
            or raw.get('source') != 'fuyao' or raw.get('price_basis') != 'none'):
        return []
    origin = {'source_id': prior['source_id'], 'basis_date': prior['basis_date'], 'price_basis': 'none'}
    refs = []
    if proof and proof['head']['market_snapshot_id'] == prior['source_id']:
        for kind, label, lower, upper in automatic:
            refs.append({**_compare(kind, label, lower, upper, raw), **origin, 'basis': 'automatic',
                         'batch_id': proof['batch']})
    for kind, bound, name in [('support','low','昨低参照'), ('resistance','high','昨高参照')]:
        if not any(item['kind'] == kind for item in refs):
            refs.append({**_compare(kind, name, prior[bound], prior[bound], raw), **origin, 'basis': 'previous_session'})
    # Highlight a crossed or tested level before a distant one. Prefer a
    # corroborated automatic level when multiple references describe that day.
    rank = {'closed_inside': 0, 'closed_below': 0, 'closed_above': 0, 'above_all_day': 1, 'below_all_day': 1}
    return sorted(refs, key=lambda item: (rank[item['state']], item['basis'] != 'automatic',
        min(abs(raw['low'] / item['upper'] - 1), abs(raw['high'] / item['lower'] - 1))))
