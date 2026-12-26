"""A candidate is never a receipt. A stock requires an acknowledged batch and both originals."""
from array import array
from bisect import bisect_left
from collections import Counter
from functools import lru_cache
import json

from app.adapters import day_turnover as upstream, free_turnover as feed
from app.analytics import day_turnover as check
from app.core import digest
from app.services import stock_market_ledger as market, stock_tape_objects as objects
from app.services.queue_admission import DAY_REPAIR as OPERATION

VERSION = feed.DAY
SOURCE = 'eastmoney-valuation-close'
OPEN = VERSION + '-valuation'
GROUP = VERSION + '-group'
REVIEW = VERSION + '-review'
STOP = VERSION + '-stop'
SINA_HOLD = VERSION + '-sina-hold'
DONE = VERSION + '-result'
STEPS = (OPEN, GROUP, REVIEW)
EXCEPTIONS = 20
REVIEW_MS = 30_000


def valid(p, day):
    if not isinstance(p, dict) or not {'mode', 'basis', 'grant', 'operation', 'source_id', 'version'} <= p.keys():
        return False
    shape = {k: v for k, v in p.items() if k not in ('mode', 'grant', 'basis')}
    shape.update(operation=market.OPERATION, source_id=market.SOURCE, version=market.VERSION)
    return (p['version'] == VERSION and p['operation'] == OPERATION and p['source_id'] == SOURCE
            and market.valid(shape, day) and p['days'] == [day] and p['counts'][day] == p['total']
            and (p['mode'] == 'fill' and p['basis'] is None or p['mode'] == 'audit' and isinstance(p['basis'], dict)
                 and set(p['basis']) in ({'sha256'}, {'sha256', 'object_id'})
                 and all(market.HASH.fullmatch(str(v)) for v in p['basis'].values()))
            and (p['grant'] is None or
                 p['mode'] == 'fill' and isinstance(p['grant'], dict)
                 and p['grant'].get('backup') == VERSION and p['grant'].get('slot') == 'batch'))


def _stamp(sha, key):
    path = objects.object_path(key or sha)
    stat = path.lstat()
    return str(path), stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def _code(symbol):
    return int(symbol[:6]) * 2 + int(symbol.endswith('.SH'))


@lru_cache(maxsize=424)
def _capitals(sha, key, stamp, day):
    # About 0.1 MB/day. Avoid parsing all 5,000 rows for every stock. A changed
    # file, path or inode is always re-opened and its original SHA rechecked.
    original = objects.read_object(sha, key)
    data = upstream.rows(original, day)
    screen = original.get('screen')
    previous, listed = array('d'), array('Q')
    if screen is not None:
        if not isinstance(screen, dict) or not screen['day'] < day:
            raise ValueError('股本对照日期无效')
        baseline, current = screen['previous'], screen['listing']['shares']
    codes, shares, prices = array('I'), array('Q'), array('Q')
    for symbol, row in data.items():
        cap = check.capital(row)
        if cap and market.SYMBOL.fullmatch(symbol):
            codes.append(_code(symbol))
            shares.append(cap[0])
            prices.append(cap[1])
            if screen is not None:
                previous.append(baseline.get(symbol, 0))
                listed.append(current.get(symbol, 0))
    return codes, shares, prices, previous, listed


def capitals(proof, day):
    sha, key = proof['sha256'], proof.get('object_id')
    return _capitals(sha, key, _stamp(sha, key), day)


def lookup(values, symbol):
    codes, shares, prices = values[:3]
    code = _code(symbol)
    index = bisect_left(codes, code)
    if index < len(codes) and codes[index] == code:
        return shares[index], prices[index]
    return None


def screening(values, symbol):
    codes, _, _, previous, listed = values
    if len(previous) != len(codes) or len(listed) != len(codes):
        raise ValueError('当日股本核对资料不完整')
    code = _code(symbol)
    index = bisect_left(codes, code)
    if index < len(codes) and codes[index] == code:
        return previous[index], listed[index]
    return 0, 0


def row(body, proof, symbol, day, raw):
    if (body['provider'] != VERSION or body['day'] != day or body['plan'] != proof['plan']
            or body['valuation'] != proof['valuation'] or symbol not in body['accepted']):
        raise ValueError('换手原件与批次不符')
    values = capitals(body['valuation'], day)
    return check.verified(body['inputs'][symbol], symbol, day, raw, lookup(values, symbol), screening(values, symbol))


def _jobs(db, days, exclude=None):
    if not days:
        return
    for item in db.execute(
        """SELECT j.job_id,j.parameters_json,j.parameters_hash,j.target_date,
             (SELECT details_json FROM job_event e WHERE e.job_id=j.job_id AND e.stage=? ORDER BY seq DESC LIMIT 1)
           FROM job j WHERE j.kind='source_check' AND j.target_date BETWEEN ? AND ?
           AND json_extract(j.parameters_json,'$.operation')=? AND j.job_id<>?
           ORDER BY j.created_at_ms DESC,j.rowid DESC""", (DONE, min(days), max(days), OPERATION, exclude or '')):
        identifier, frozen, key, day, finished = item
        if day not in days:
            continue
        p = json.loads(frozen)
        if valid(p, day) and p['mode'] == 'fill' and digest(p) == key:
            yield identifier, p, key, json.loads(finished) if finished else {}


@lru_cache(maxsize=424)
def _index(sha, key, stamp, plan, day):
    body = objects.read_object(sha, key)
    if body['day'] != day or body['plan'] != plan or body['version'] != VERSION:
        raise ValueError('当日换手索引与任务不符')
    groups = body['groups']
    pairs = sorted((_code(s), i) for i, rec in enumerate(groups) for s in rec['accepted'])
    return (array('I', (k for k, _ in pairs)), array('H', (i for _, i in pairs)),
            [{k: v for k, v in rec.items() if k != 'accepted'} for rec in groups])


def _find(db, identifier, symbol, day, plan, final):
    if final.get('sha256'):
        try:
            sha, key = final['sha256'], final.get('object_id')
            codes, indices, groups = _index(sha, key, _stamp(sha, key), plan, day)
            code = _code(symbol)
            index = bisect_left(codes, code)
            if index < len(codes) and codes[index] == code:
                return groups[indices[index]]
            return None
        except (ValueError, TypeError, KeyError, OSError, AttributeError, IndexError, OverflowError):
            pass  # The index is dispensable. The committed batch originals are not.
    for item in db.execute(
        """SELECT details_json FROM job_event WHERE job_id=? AND stage IN (?,?) AND instr(details_json,?)>0
           ORDER BY seq DESC""", (identifier, GROUP, REVIEW, '"' + symbol + '"')):
        group = json.loads(item[0]).get('proof')
        if group and symbol in group['accepted']:
            return group
    return None


def stock_receipts(db, symbol, days, *, exclude=None):
    if not market.SYMBOL.fullmatch(symbol):
        return []
    results = []
    for identifier, p, plan, final in _jobs(db, days, exclude):
        d = p['as_of']
        group = _find(db, identifier, symbol, d, plan, final)
        if group and group.get('fetched_at') and market.HASH.fullmatch(str(group.get('sha256'))):
            results.append({**group, 'snapshot_id': p['snapshot_id'], 'plan': plan, 'accepted': [d],
                            'dates': [d], 'first': d, 'last': d, 'bulk': True, 'provider': VERSION})
    return results


def last(db, identifier):
    item = db.execute("""SELECT details_json FROM job_event WHERE job_id=? AND stage IN (?,?,?)
                         ORDER BY seq DESC LIMIT 1""", (identifier, *STEPS)).fetchone()
    return json.loads(item[0]) if item else {}


def steps(db, identifier):
    for entry in db.execute('SELECT stage,details_json FROM job_event WHERE job_id=? AND stage IN (?,?) ORDER BY seq',
                            (identifier, GROUP, REVIEW)):
        yield entry[0], json.loads(entry[1])


def _intact(record, p, cache):
    try:
        body = objects.read_object(record['sha256'], record.get('object_id'))
        refs = body['references']
        day = p['as_of']
        if (body['day'] != day or body['version'] != VERSION or body['plan'] != digest(p)
                or len(refs) != record['matched'] or sorted({s[-2:] for s in refs}) != record['venues']
                or Counter(r['source'] for r in refs.values()) != record['sources']):
            return False
        for symbol, proof in refs.items():
            if not market.SYMBOL.fullmatch(symbol) or not market._file_ok(cache, proof['sha256'], proof.get('object_id')):
                return False
        return True
    except (KeyError, OSError, TypeError, AttributeError, ValueError):
        return False


def coverage(db, days, *, verify=False):
    results, cache = {}, {}
    for _, p, _, record in _jobs(db, days):
        day = p['as_of']
        if (day in results or record.get('day') != day or record.get('covered') is not True
                or record.get('snapshot_id') != p['snapshot_id'] or record.get('local_count') != p['total']
                or not market.HASH.fullmatch(str(record.get('sha256')))
                or type(record.get('matched')) is not int or record['matched'] > p['total']
                or not isinstance(record.get('sources'), dict) or record.get('required') not in (['SH'], ['SZ'], ['SH', 'SZ'])
                or not all(isinstance(k, str) and type(n) is int and n > 0 for k, n in record['sources'].items())
                or sum(record['sources'].values()) != record['matched']
                or not market._enough(p['total'], record['matched'], record.get('venues'), record['required'])
                or verify and not _intact(record, p, cache)):
            continue
        results[day] = {**{k: record[k] for k in ('day', 'local_count', 'matched', 'sources')}, 'batch': True}
    return results
