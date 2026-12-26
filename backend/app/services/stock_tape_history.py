"""Resolve acknowledged files by the dates they cover, never by directory scan."""

from __future__ import annotations

from collections import defaultdict
import json
import re

from app.adapters import stock_tape as source
from app.adapters import baostock_public, free_turnover as feed, stock_extended, stock_recovery
from app.analytics import free_turnover as checked_rates
from app.analytics.stock_recovery import recover
from app.analytics.stock_tape import (
    minute_detail,
    minute_window,
    notice_window,
    rate_days,
    rate_matches,
    rate_rows,
)
from app.core import digest
from app.services import stock_turnover
from app.services.market_suspensions import suspensions_for_symbol

VERSION = 'stock-tape-v1'
POLICY = 'stock-tape-gaps-v5'
RECOVERY_POLICY = 'stock-tape-gaps-v6'
OPEN_POLICY = 'stock-tape-open-v7'
SINA_POLICIES = ('stock-tape-gaps-v4', POLICY, RECOVERY_POLICY, OPEN_POLICY)
RECONNECT_POLICIES = ('stock-tape-gaps-v3', *SINA_POLICIES)
BAO_DAILY_POLICIES = ('stock-tape-gaps-v2', *RECONNECT_POLICIES)
GAP_POLICIES = ('stock-tape-gaps-v1', *BAO_DAILY_POLICIES)
FOCUS = 'stock-focus-v1'
FIELDS = ('m1', 'm5', 'intraday', 'chips', 'notices')
SCOPES = {
    'minutes': FIELDS[:3],
    'chips': ('chips',),
    'notices': ('notices',),
    'all': FIELDS,
    'chart': FIELDS[:4],
}
DEPTH = {'m1': 1, 'm5': 20, 'intraday': 5, 'chips': 420, 'notices': 1}
LABELS = {'m1': '1 分钟', 'm5': '5 分钟', 'intraday': '五日分时', 'chips': '日换手', 'notices': '巨潮公告'}
ERRORS = (OSError, ValueError, TypeError, KeyError, IndexError, RecursionError, AttributeError, OverflowError)


def recovery_plan(params):
    """The per-stock opening grant and explicit minute jobs have separate frozen budgets."""
    if (params.get('operation') != 'stock_tape' or not isinstance(params.get('instrument_id'), str)
            or not params['instrument_id'].endswith(('.SH', '.SZ'))):
        return False
    if params.get('policy') == OPEN_POLICY:
        return (params.get('scope') == 'chart' and params.get('trigger') == 'open'
                and type(params.get('distance')) is int and 1 <= params['distance'] <= 5)
    return (params.get('policy') == RECOVERY_POLICY and params.get('scope') in ('minutes', 'all')
            and not params.get('trigger'))


def public_task(job):
    return {k: job[k] for k in ('job_id', 'status', 'phase', 'accepted_batches', 'error_summary')}


def _job_records(db, symbol, first, last, day):
    # A focus job independently commits each verified symbol. A regular job
    # only publishes its receipt when it has finished successfully or partially.
    return db.execute(
        """SELECT j.job_id,j.status,j.phase,j.accepted_batches,j.error_summary,
            j.parameters_json,j.parameters_hash,j.target_date,
            (SELECT details_json FROM job_event e WHERE e.job_id=j.job_id AND e.stage=CASE
              WHEN json_extract(j.parameters_json,'$.operation')='stock_focus' THEN ? ELSE ? END
              ORDER BY seq DESC LIMIT 1) AS receipt
            FROM job j WHERE j.kind='source_check' AND j.target_date BETWEEN ? AND ?
            AND json_extract(j.parameters_json,'$.operation') IN ('stock_tape','stock_focus')
            AND (json_extract(j.parameters_json,'$.instrument_id')=?
                 OR json_extract(j.parameters_json,'$.operation')='stock_focus')
            ORDER BY (j.target_date=?) DESC,
                (j.status IN ('queued','running','paused')) DESC, j.created_at_ms DESC,j.rowid DESC""",
        (FOCUS + ':' + symbol, VERSION, first, last, symbol, day),
    ).fetchall()


def _part(part, params, symbol, anchor, field, calendar, at):
    if (
        not isinstance(part, dict)
        or part.get('snapshot_id') != params.get('snapshot_id')
        or not part.get('fetched_at')
        or not re.fullmatch('[a-f0-9]{64}', str(part.get('sha256')))
    ):
        return None
    first = calendar[max(0, at + 1 - DEPTH[field])]
    last = anchor
    window = part.get('window')
    if window is not None:
        if (
            params.get('policy') not in GAP_POLICIES
            or field not in ('chips', 'm5', 'intraday')
            or not isinstance(window, list)
            or len(window) != 3
        ):
            return None
        a, b, n = window
        available = calendar[max(0, at + 1 - DEPTH[field]) : at + 1]
        if (
            a not in available
            or b not in available
            or a > b
            or type(n) is not int
            or n != available.index(b) - available.index(a) + 1
        ):
            return None
        first, last = a, b
    is_bao = part.get('provider') == baostock_public.SOURCE
    if is_bao and (
        field not in ('chips', 'm5')
        or params.get('policy') not in GAP_POLICIES
        or not symbol.endswith(('.SH', '.SZ'))
        or window is None
        or field == 'chips'
        and params.get('policy') not in BAO_DAILY_POLICIES
    ):
        return None
    sina = part.get('provider') == stock_extended.SOURCE
    extended = recovery_plan(params)
    if params.get('policy') in (OPEN_POLICY, RECOVERY_POLICY) and not extended:
        return None
    if sina and (
        field != 'm5' or params.get('policy') not in SINA_POLICIES or window is None
        or not (extended or params.get('scope') in ('minutes', 'all')) or not symbol.endswith(('.SH', '.SZ'))
    ):
        return None
    provider = part.get('provider')
    if provider == feed.HISTORY:
        dates, accepted = part.get('dates'), part.get('accepted')
        available = calendar[max(0, at + 1 - DEPTH[field]): at + 1]
        if (params.get('operation') != 'stock_tape' or params.get('turnover_policy') != feed.HISTORY
                or params.get('policy') not in (OPEN_POLICY, RECOVERY_POLICY, POLICY)
                or not symbol.endswith(('.SH', '.SZ')) or field != 'chips' or window is not None
                or not isinstance(dates, list) or not 1 <= len(dates) <= len(available)
                or not all(isinstance(d, str) for d in dates) or dates != sorted(set(dates))
                or not set(dates).issubset(available) or not isinstance(accepted, list)
                or len(accepted) > len(dates) or not all(isinstance(d, str) for d in accepted)
                or accepted != sorted(set(accepted)) or not set(accepted).issubset(dates)):
            return None
        return {**part, 'first': dates[0], 'last': dates[-1]}
    recovery = provider in (stock_recovery.TENCENT, stock_recovery.SINA)
    if recovery and (not extended or window is not None
                     or field != ('intraday' if provider == stock_recovery.TENCENT else 'm1')
                     or type(params.get('distance')) is not int or not 1 <= params['distance'] <= 5):
        return None
    if not recovery and provider not in (None, source.SOURCE, baostock_public.SOURCE, stock_extended.SOURCE, 'cninfo'):
        return None
    return {
        **part,
        'first': first,
        'last': last,
        'captured_for': anchor,
        'baostock': is_bao,
        'sina': sina,
        'trailing': sina and extended,
        'recovery': provider if recovery else None,
        'distance': params.get('distance'),
        'source': (stock_recovery.NAMES[provider] if recovery else '新浪财经' if sina
                   else '巨潮资讯' if field == 'notices' else 'BaoStock' if is_bao else '东方财富'),
    }


def records(db, symbol, day, calendar, fields, *, jobs=None, allow_open_recovery=False):
    positions = {d: i for i, d in enumerate(calendar)}
    i, depth = positions[day], max(DEPTH[f] for f in fields)
    if jobs is None:
        jobs = _job_records(
            db, symbol, calendar[max(0, i + 1 - depth)], calendar[min(len(calendar) - 1, i + depth - 1)], day
        )
    found, problems, latest, attempted = defaultdict(list), {}, None, set()
    for job in jobs:
        anchor = job['target_date']
        if anchor not in positions:
            continue
        params = json.loads(job['parameters_json'])
        focus = params.get('operation') == 'stock_focus'
        if focus and symbol not in params.get('symbols', []):
            continue
        if not focus and params.get('instrument_id') != symbol:
            continue
        if anchor == day and not focus and latest is None:
            latest = public_task(job)
        if (
            not job['receipt']
            or not focus
            and job['status'] not in ('succeeded', 'partial')
            or digest(params) != job['parameters_hash']
            or params.get('as_of') != anchor
            or params.get('source_id') != source.SOURCE
        ):
            continue
        detail = json.loads(job['receipt'])
        if focus:
            if (params.get('version') != FOCUS or params.get('policy') not in GAP_POLICIES
                    or params.get('policy') == OPEN_POLICY):
                continue
            scope = 'chart'
        else:
            scope = params.get('scope')
            if (
                params.get('version') != VERSION
                or not isinstance(scope, str)
                or scope not in SCOPES
                or not isinstance(params.get('requests'), dict)
            ):
                continue
        if not isinstance(detail, dict):
            continue
        for field in SCOPES[scope]:
            if (
                field not in fields
                or abs(positions[anchor] - i) >= DEPTH[field]
                or not focus
                and params['requests'].get(field) != source.request_spec(symbol, anchor, field)
            ):
                continue
            record = detail.get(field)
            if not isinstance(record, dict):
                continue
            if anchor == day:
                # An older opening or the bulk roster had no per-stock alternative.
                # A foreground v7 opening can cover that hole once. Keep explicit
                # attempts, stopped requests and all existing valid sessions intact.
                eligible = allow_open_recovery and (
                    focus and job['status'] in ('partial', 'succeeded') and field in SCOPES['chart']
                    or not focus and field == 'chips' and params.get('turnover_policy') is None
                    or not focus and field in SCOPES['minutes']
                    and params.get('trigger') == 'open' and params.get('policy') == POLICY
                )
                if not eligible:
                    attempted.add(field)
                if record.get('reason'):
                    problems.setdefault(field, record['reason'])
            parts = record.get('parts', [record])
            if not isinstance(parts, list) or len(parts) > 8:
                continue
            for item in parts:
                proof = _part(item, params, symbol, anchor, field, calendar, positions[anchor])
                if proof and proof['first'] <= day and proof['last'] >= calendar[max(0, i + 1 - DEPTH[field])]:
                    found[field].append(proof)
    return found, problems, latest, attempted


def describe(proofs):
    """Group daily file references by source without sending 420 hashes per chart."""
    groups = defaultdict(list)
    for stamp, record in sorted(proofs.items()):
        groups[record['source']].append((stamp, record))
    result = []
    for name, items in groups.items():
        files = {p['sha256']: p for _, p in items}
        latest = max(files.values(), key=lambda p: p['fetched_at'])
        result.append(
            {
                'source': name,
                'start': items[0][0],
                'end': items[-1][0],
                'days': len(items),
                'sha256': next(iter(files)) if len(files) == 1 else digest(sorted(files)),
                'objects': len(files),
                'fetched_at': latest['fetched_at'],
                'source_snapshot_id': latest['snapshot_id'],
            }
        )
    latest = max(result, key=lambda p: p['fetched_at'])
    return {
        'fetched_at': latest['fetched_at'],
        'source_snapshot_id': latest['source_snapshot_id'],
        'source': '、'.join(groups),
        'sources': result,
        'objects': sum(p['objects'] for p in result),
        'sha256': latest['sha256'] if len(result) == 1 else digest(result),
    }


def minute_fallback(symbol, day, raw, originals, values, read_object):
    """Only the independently verified full raw fields can back a missing m1."""
    line = next((s for s in values['intraday'].get('sessions', []) if s['date'] == day), None)
    if not line:
        return None
    for proof in originals:
        if proof.get('recovery'):
            continue
        if proof['captured_for'] != day or proof['last'] != day or proof['sha256'] != line['sha256']:
            continue
        try:
            body = read_object(proof['sha256'], proof.get('object_id'))
            session = minute_detail(body, symbol, day, raw)
        except ERRORS:
            continue
        session.update(source=proof['source'], sha256=proof['sha256'], previous_close=line['previous_close'])
        return {
            'available': True,
            'complete': True,
            'sessions': [session],
            'rejected': [],
            'step': 1,
            'line_only': False,
            'price_basis': 'none',
            'format': session['format'],
            'primary_reason': values['m1'].get('reason'),
            'reason': None,
            **describe({day: proof}),
        }
    return None


def _good_rate(raw, row):
    return rate_matches(raw, row) and row.get('turnover_pct') is not None and 0 <= row['turnover_pct'] <= 100


def merge(db, market, symbol, day, field, originals, problem, context, read_object, *, one_day=False,
          rate_audit=None):
    """A source validated for Friday cannot contribute a Monday or future row."""
    daily, calendar = context or ({}, [day])
    wanted = [day] if one_day else calendar[-DEPTH[field] :]
    if rate_audit is not None:
        wanted = rate_audit['dates']
    pending = set(wanted)
    valid, proof_by_day, reasons, seen = {}, {}, {}, set()
    halts = (suspensions_for_symbol(symbol, wanted)
             if field == 'chips' and rate_audit is None else {})
    name = '巨潮资讯' if field == 'notices' else '东方财富'
    if field == 'chips' and symbol.endswith(('.SH', '.SZ')):
        from app.services import stock_day_ledger
        from app.services.stock_close_turnover import receipts as close_receipts
        from app.services.stock_market_ledger import stock_receipts

        originals = [*originals, *close_receipts(db, symbol, wanted),
                     *stock_receipts(db, symbol, wanted, exclude=rate_audit and rate_audit['job_id']),
                     *stock_day_ledger.stock_receipts(db, symbol, wanted, exclude=rate_audit and rate_audit['job_id'])]
    unresolved = {}
    # Prefer the original full data even when a later manual run used an
    # alternate source. Each trading date comes from exactly one object.
    for proof in sorted(originals, key=lambda p: (
            bool(p.get('recovery')), p.get('provider') in (feed.HISTORY, feed.CLOSE, feed.DAY))):
        if not pending:
            break
        if (proof['sha256'], proof['first'], proof['last']) in seen:
            continue
        if not any(proof['first'] <= d <= proof['last'] for d in pending):
            continue
        seen.add((proof['sha256'], proof['first'], proof['last']))
        try:
            body = read_object(proof['sha256'], proof.get('object_id'))
            if field == 'notices':
                value = notice_window(body, symbol, source.request_spec(symbol, day, field))
                return {**value, **describe({day: proof})}
            if field == 'chips' and proof.get('provider') in (feed.HISTORY, feed.CLOSE, feed.DAY):
                if proof['provider'] == feed.DAY:
                    d = proof['last']
                    rows = {d: stock_day_ledger.row(body, proof, symbol, d, daily.get(d))}
                elif proof['provider'] == feed.CLOSE:
                    d = proof['last']
                    rows = {d: checked_rates.close(body, symbol, d, daily.get(d))}
                else:
                    rows, gaps = checked_rates.history(body, symbol, proof['dates'], daily)
                    unresolved.update(gaps)
                for d in set(rows).intersection(pending, proof['accepted']):
                    valid[d] = rows[d]
                    proof_by_day[d] = {**proof, 'source': rows[d]['source']}
                    pending.remove(d)
                continue
            if field == 'chips':
                for d, row in rate_rows(
                    body, symbol, proof['last'], baostock=proof['baostock'], first=proof['first']
                ).items():
                    if d in pending and proof['first'] <= d <= proof['last']:
                        if row.get('suspended') is True:
                            if rate_audit is None:
                                halts.setdefault(d, {'source': 'BaoStock', 'sha256': proof['sha256']})
                        elif _good_rate(daily.get(d), row):
                            valid[d] = {**row, 'source': proof['source']}
                            proof_by_day[d] = proof
                            pending.remove(d)
                        else:
                            reasons[d] = row
            else:
                if proof.get('recovery'):
                    if (body['distance'] != proof['distance']
                            or field == 'intraday' and min(body['dates']) < proof['first']):
                        raise ValueError('备用行情与原请求范围不符')
                    result = recover(body, symbol, proof['recovery'], proof['captured_for'],
                                     daily, calendar, wanted=pending)
                else:
                    result = minute_window(
                        body, symbol, day, field, daily, calendar, anchor=proof['last'],
                        first=day if one_day else proof['first'], baostock=proof['baostock'],
                        sina=proof['sina'], trailing=proof.get('trailing', False),
                    )
                for s in result['sessions']:
                    d = s['date']
                    if d in pending:
                        valid[d] = {**s, 'source': proof['source'], 'sha256': proof['sha256']}
                        proof_by_day[d] = proof
                        pending.remove(d)
                for r in result['rejected']:
                    if r['date'] in pending:
                        reasons.setdefault(r['date'], r['reason'])
        except ERRORS as error:
            problem = str(error) if type(error) is ValueError else '本地原始证据未能通过复核'
    if field == 'chips':
        # In a background supplement the worker resolves primary day receipts
        # separately. A daily BaoStock object must never become a per-stock object.
        if rate_audit is not None:
            rate_audit['conflicts'] = [d for d in pending if unresolved.get(d) == checked_rates.CONFLICT]
        # Recovered primary market evidence takes precedence over a bulk
        # supplement. Original individual archives retain their previous order.
        primary_dates = pending.union(d for d, p in proof_by_day.items() if p.get('bulk'))
        first_quote = min(daily, default=day)
        rows, proofs, issue = (
            stock_turnover.stock_rows(symbol, sorted(primary_dates), db=db,
                                      suspension_candidates={d for d in primary_dates if d >= first_quote})
            if primary_dates and rate_audit is None else ({}, {}, None)
        )
        problem = problem or issue
        if rows or issue:
            name = 'BaoStock'
            for d, row in rows.items():
                if row.get('suspended') is True:
                    halts.setdefault(d, {'source': name, 'sha256': proofs[d]['sha256']})
                elif _good_rate(daily.get(d), row):
                    valid[d] = {**row, 'source': name}
                    proof_by_day[d] = {**proofs[d], 'source': name}
                else:
                    reasons.setdefault(d, row)
        if valid or reasons or halts:
            try:
                actions = market.actions(symbol, start=wanted[0], end=day)
                value = rate_days({**reasons, **valid}, symbol, day, daily, calendar, actions,
                                  suspensions=halts, keep_halts=True)
                for row in value['days']:
                    if row.get('reason') == '无来源换手率' and row['date'] in unresolved:
                        row['reason'] = unresolved[row['date']]
                if rate_audit is not None:
                    rate_audit['proofs'] = {
                        r['date']: proof_by_day[r['date']] for r in value['days']
                        if not r.get('reason') and r['date'] in proof_by_day
                    }
                if not value['available']:
                    sources = dict.fromkeys(r['source'] for r in value['days'] if r.get('suspended'))
                    return {**value, 'source': '、'.join(sources), 'reason': problem or value['reason']}
                return {**value, **describe(proof_by_day)}
            except ERRORS as error:
                problem = str(error) if type(error) is ValueError else '日换手原件未能通过复核'
        if not valid and unresolved:
            problem = (checked_rates.CONFLICT if checked_rates.CONFLICT in unresolved.values()
                       else checked_rates.UNVERIFIED)
    elif valid:
        rejected = [{'date': d, 'reason': reasons.get(d, '未留存该日完整分钟资料')} for d in sorted(pending)]
        gaps = valid.get(day, {}).get('missing_times', [])
        reason = f'已核验 {len(valid)}/{len(wanted)} 日，按实际留存日期查看' if pending else None
        if gaps:
            reason = f'新浪财经提供 {240 - len(gaps)}/240 根，缺少的 {len(gaps)} 个时点留空'
        return {
            'available': True,
            'complete': not pending and not gaps,
            'sessions': [valid[d] for d in sorted(valid)],
            'line_only': field == 'intraday',
            'rejected': rejected,
            'step': source.LIMITS[field][0],
            'price_basis': 'none',
            **describe(proof_by_day),
            'reason': reason,
        }
    return {
        'available': False,
        'complete': False,
        'source': name,
        'reason': problem or ('尚未留存' + LABELS[field]),
    }
