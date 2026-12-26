"""Stock-scoped history is usable immediately. Only a full roster sweep can attest a day."""

from __future__ import annotations

from collections import Counter
import json
import re

from app.adapters import free_turnover as feed
from app.core import digest
from app.services import stock_tape_objects as objects
from app.services.queue_admission import MARKET_REPAIR as OPERATION

VERSION = 'stock-market-turnover-v1'
SOURCE = 'akshare-sina-history'
STEP = VERSION + ':'
DAY = VERSION + '-day'
HOLD = VERSION + '-hold'
RETRY = VERSION + '-retry'
LIMIT = 10
SYMBOL = re.compile(r'[0-9]{6}\.(?:SH|SZ)')
HASH = re.compile('[0-9a-f]{64}')


def valid(p, day):
    if not isinstance(p, dict) or set(p) != {
        'operation', 'source_id', 'version', 'as_of', 'snapshot_id', 'days', 'priority',
        'total', 'counts', 'universe_hash'
    }:
        return False
    try:
        feed.validate_dates(p['days'])
    except (ValueError, TypeError, AttributeError):
        return False
    priority = p['priority']
    return (p['operation'] == OPERATION and p['source_id'] == SOURCE and p['version'] == VERSION
            and p['as_of'] == day and isinstance(day, str) and p['days'][-1] <= day
            and isinstance(p['snapshot_id'], str) and bool(p['snapshot_id'])
            and len(p['days']) <= LIMIT and isinstance(priority, list) and len(priority) <= 100
            and all(isinstance(s, str) and SYMBOL.fullmatch(s) for s in priority)
            and len(set(priority)) == len(priority) and type(p['total']) is int and 0 < p['total'] <= 10000
            and isinstance(p['counts'], dict) and set(p['counts']) == set(p['days'])
            and all(type(n) is int and 0 < n <= p['total'] for n in p['counts'].values())
            and HASH.fullmatch(str(p['universe_hash'])) is not None)


def hold_until(db):
    row = db.execute(
        """SELECT e.details_json FROM job j JOIN job_event e USING(job_id)
           WHERE j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')=? AND e.stage IN (?,?)
           ORDER BY j.created_at_ms DESC,j.rowid DESC,e.seq DESC LIMIT 1""",
        (OPERATION, HOLD, RETRY),
    ).fetchone()
    from app.services.stock_day_ledger import SINA_HOLD, OPERATION as DAY_REPAIR
    value = db.execute(
        """SELECT max(json_extract(e.details_json,'$.retry_at_ms')) FROM job j JOIN job_event e USING(job_id)
           WHERE j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')=? AND e.stage=?""",
        (DAY_REPAIR, SINA_HOLD),
    ).fetchone()[0]
    return max(value or 0, json.loads(row[0])['retry_at_ms'] if row else 0)


def pending_retry(db, job_id):
    """Retry the same uncommitted stock. A hold or a stock receipt ends the retry series."""
    row = db.execute(
        """SELECT stage,details_json FROM job_event WHERE job_id=?
           AND (stage IN (?,?) OR stage LIKE ?) ORDER BY seq DESC LIMIT 1""",
        (job_id, RETRY, HOLD, STEP + '%'),
    ).fetchone()
    return json.loads(row[1]) if row and row[0] == RETRY else None


def recent_pace(db, job_id, now):
    """Observed wall time, including scheduler overhead. Don't extrapolate across manual stops."""
    times = []
    for row in db.execute('SELECT stage,occurred_at_ms FROM job_event WHERE job_id=? ORDER BY seq DESC LIMIT 21',
                          (job_id,)):
        if row[0].startswith(STEP):
            times.append(row[1])
        elif row[0] != RETRY:
            break
    if len(times) < 6 or not 0 <= now - times[0] <= 20_000 or times[0] <= times[-1]:
        return None
    return round((times[0] - times[-1]) / (len(times) - 1))


def _jobs(db, days, exclude=None):
    if not days:
        return
    wanted = set(days)
    for row in db.execute(
        """SELECT job_id,parameters_json,parameters_hash,target_date FROM job
           WHERE kind='source_check' AND json_extract(parameters_json,'$.operation')=?
           AND target_date>=? AND job_id<>? ORDER BY created_at_ms DESC,rowid DESC""",
        (OPERATION, min(days), exclude or ''),
    ):
        p = json.loads(row['parameters_json'])
        if valid(p, row['target_date']) and digest(p) == row['parameters_hash'] and wanted.intersection(p['days']):
            yield row['job_id'], p


def stock_receipts(db, symbol, days, *, exclude=None):
    """A paused or cancelled sweep keeps only already committed individual proofs."""
    receipts = []
    for job_id, plan in _jobs(db, days, exclude):
        row = db.execute(
            'SELECT details_json FROM job_event WHERE job_id=? AND stage=? ORDER BY seq DESC LIMIT 1',
            (job_id, STEP + symbol),
        ).fetchone()
        if not row:
            continue
        proof = json.loads(row[0]).get('proof')
        if not isinstance(proof, dict):
            continue
        dates, accepted = proof.get('dates'), proof.get('accepted')
        if (proof.get('provider') == feed.HISTORY and proof.get('instrument_id') == symbol
                and proof.get('snapshot_id') == plan['snapshot_id'] and proof.get('fetched_at')
                and HASH.fullmatch(str(proof.get('sha256')))
                and isinstance(dates, list) and dates == [d for d in plan['days'] if d in dates]
                and isinstance(accepted, list) and accepted == [d for d in dates if d in accepted]
                and set(days).intersection(accepted)):
            receipts.append({**proof, 'first': dates[0], 'last': dates[-1], 'bulk': True})
    return receipts


def last_step(db, job_id):
    row = db.execute(
        'SELECT details_json FROM job_event WHERE job_id=? AND stage LIKE ? ORDER BY seq DESC LIMIT 1',
        (job_id, STEP + '%'),
    ).fetchone()
    return json.loads(row[0]) if row else {}


def _file_ok(cache, sha, object_id):
    key = (sha, object_id)
    if key not in cache:
        try:
            body = objects.read_object(sha, object_id)
            if isinstance(body, dict) and body.get('provider') == feed.DAY:
                from app.services.stock_day_ledger import capitals
                capitals(body['valuation'], body['day'])
        except (ValueError, OSError, KeyError, TypeError, AttributeError):
            cache[key] = False
        else:
            cache[key] = True
    return cache[key]


def _enough(expected, matched, venues, required):
    # Same admission standard as the BaoStock daily receipt. Individual
    # failures stay unknown even on a day which passes this market-wide test.
    return bool(required) and matched * 10 >= expected * 9 and venues == required


def publishable(db, job_id, p, universe, primary):
    """Replay the ordered, immutable work log. No network and no SQLite write lock here."""
    members = {day: {} for day in p['days'] if day not in primary}
    if not members:
        return {}
    rows = db.execute(
        'SELECT stage,details_json FROM job_event WHERE job_id=? AND stage LIKE ? ORDER BY seq',
        (job_id, STEP + '%'),
    ).fetchall()
    if len(rows) != p['total']:
        raise ValueError('名单未核对完，保留已验收的个股换手')
    cache = {}
    for symbol, event in zip(universe.symbols, rows, strict=True):
        if event[0] != STEP + symbol:
            raise ValueError('换手名单与回执顺序不一致')
        for day, item in json.loads(event[1])['references'].items():
            if day not in members or symbol not in universe.by_day[day]:
                continue
            if not _file_ok(cache, item['sha256'], item.get('object_id')):
                raise ValueError('已核验的换手原件发生变化，保留完整个股，请重新查看缺口')
            members[day][symbol] = item
    result = {}
    for day, refs in members.items():
        expected = p['counts'][day]
        required = {s[-2:] for s in universe.by_day[day]}
        venues = {s[-2:] for s in refs}
        enough = _enough(expected, len(refs), venues, required)
        record = dict(day=day, snapshot_id=p['snapshot_id'], matched=len(refs),
                      local_count=expected, venues=sorted(venues), required=sorted(required), covered=enough,
                      sources=dict(Counter(item['source'] for item in refs.values())))
        if enough:
            body = {'version': VERSION, 'plan': digest(p), 'day': day, 'references': refs}
            record.update(objects.store(body, job_id))
        result[day] = record
    return result


def _intact(record, plan, cache):
    try:
        body = objects.read_object(record['sha256'], record.get('object_id'))
        refs = body['references']
        return (body['day'] == record['day'] and body['version'] == VERSION and body['plan'] == digest(plan)
                and len(refs) == record['matched'] and sorted({s[-2:] for s in refs}) == record['venues']
                and Counter(item['source'] for item in refs.values()) == record['sources']
                and all(SYMBOL.fullmatch(symbol) and _file_ok(cache, item['sha256'], item.get('object_id'))
                        for symbol, item in refs.items()))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return False


def coverage(db, days, *, verify=False):
    """Light status reads only the small end receipts. A refresh rechecks referenced originals."""
    result, cache = {}, {}
    for job_id, p in _jobs(db, days):
        for row in db.execute('SELECT details_json FROM job_event WHERE job_id=? AND stage=?', (job_id, DAY)):
            item = json.loads(row[0])
            day = item.get('day')
            if (day in result or day not in days or day not in p['days']
                    or item.get('snapshot_id') != p['snapshot_id'] or item.get('covered') is not True
                    or not HASH.fullmatch(str(item.get('sha256'))) or item.get('local_count') != p['counts'][day]
                    or type(item.get('matched')) is not int or item['matched'] > p['counts'][day]
                    or not isinstance(item.get('sources'), dict)
                    or not all(isinstance(s, str) and type(n) is int and n > 0 for s, n in item['sources'].items())
                    or sum(item['sources'].values()) != item['matched']
                    or item.get('required') not in (['SH'], ['SZ'], ['SH', 'SZ'])
                    or not _enough(p['counts'][day], item['matched'], item.get('venues'), item.get('required'))
                    or verify and not _intact(item, p, cache)):
                continue
            result[day] = {k: item[k] for k in ('day', 'matched', 'local_count', 'sources')}
    from app.services import stock_day_ledger
    return {**stock_day_ledger.coverage(db, [d for d in days if d not in result], verify=verify), **result}
