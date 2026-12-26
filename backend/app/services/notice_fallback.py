"""A single Hithink notice page for a missing CNInfo window. Never official evidence."""
from __future__ import annotations

from datetime import datetime
import json
import os
import re

from app import core
from app.adapters.providers import ProviderError, provider_connection_scope
from app.adapters.stock_notices import spec
from app.hosted import hosted_site
from . import close_plan, source_service as sources, stock_view_cache as cache, task_service as tasks
from .fuyao_review.collect import collect_section
from .fuyao_review.fields import check, china_day, digits, iso_day, text
from .fuyao_review.jobs import source_state
from .fuyao_review.store import head, load, slot
from .stock_tape_history import ERRORS
from .sync_clock import CHINA

MARKER = 'notice_fallback'
VERSION = 'notice-fallback-v1'
ATTEMPT = 'notice_fallback_attempt'
EMPTY = '同花顺首批未找到区间内的公告，仍待巨潮核验'
FAILED = '同花顺备用暂不可用，公告仍待核验'
BLOCKED = '同花顺授权已变更或额度不足，公告仍待核验'
EXPIRED = '同花顺备用暂存已清理、过期或无法核验'
LIMITED = '同花顺限流或额度不足，已停止本次补查'
SHA = re.compile('[a-f0-9]{64}')


def enabled():
    return os.environ.get('SHIXU_NOTICE_FALLBACK') == '1' and not hosted_site()


def _state(db):
    if not enabled():
        return None, None
    try:
        return source_state(db)
    except ERRORS:
        return None, '同花顺备用配置暂不可用'


def status(db):
    revision, reason = _state(db)
    return {'enabled': enabled(), 'ready': bool(revision), 'reason': reason}


def freeze(db):
    """Only new, authorized local jobs may use this metered provider."""
    revision, _ = _state(db)
    return {MARKER: {'version': VERSION, 'credential_hash': revision}} if revision else {}


def frozen(params):
    if MARKER not in params:
        return {}
    grant = params[MARKER]
    check(isinstance(grant, dict) and set(grant) == {'version', 'credential_hash'}
          and grant['version'] == VERSION and isinstance(grant['credential_hash'], str)
          and SHA.fullmatch(grant['credential_hash']), '近期公告备用授权不符')
    return {MARKER: grant}


def _keys(symbol, day):
    from .stock_notices import _key
    return [_key(symbol, day), *(close_plan.key(day, 'evening', s) for s in close_plan.EVENING)]


def _events(db, symbol, day, stage):
    # Start with the four keys. With IN (...) SQLite can instead walk every
    # source_check job, even when none of these requests exists.
    keys = _keys(symbol, day)
    slots = ','.join('(?)' for _ in keys)
    return db.execute(f"""WITH requested(request_key) AS (VALUES {slots})
        SELECT j.request_key,j.parameters_json,j.parameters_hash,j.status,e.details_json
        FROM requested CROSS JOIN job j USING(request_key) JOIN job_event e USING(job_id)
        WHERE j.kind='source_check' AND j.target_date=?
        AND e.stage=? AND json_extract(e.details_json,'$.instrument_id')=?
        ORDER BY e.occurred_at_ms DESC LIMIT 4""", [*keys, day, stage, symbol]).fetchall()


def _page(section, symbol, snapshot, *, saved=False):
    """Only an acknowledged first page can substitute for this exact stock request."""
    proof, = section['_proofs']
    previous = section.get('_previous')
    check(previous is None or isinstance(previous, str) and SHA.fullmatch(previous))
    check(section['mode'] == 'first' and section['snapshot_id'] == snapshot
          and proof['path'] == '/api/news/notice/list' and SHA.fullmatch(proof['sha256'])
          and proof['request_sha256'] == core.digest({'thscode': symbol, 'ctime': '0', 'limit': 20})
          and section['source_sha256'] == core.digest({'requests': [proof], 'previous': previous})
          and isinstance(section['items'], list) and type(section['received']) is int
          and len(section['items']) <= section['received'] <= 20
          and (saved or section['received'] == len(section['items']))
          and 0 <= section['fetched_at_ms'] - proof['at_ms'] < 60_000)
    return {k: section[k] for k in ('items', 'snapshot_id', 'mode', 'received', 'fetched_at_ms',
                                     '_proofs', 'source_sha256', '_previous')}


def _local_page(db, symbol, day, snapshot):
    key = slot('current', symbol=symbol)
    try:
        section = load(key, head(db, key).get('sha')).get('notices')
        if (section and 0 <= core.now_ms() - section['fetched_at_ms'] < 24 * cache.HOUR
                and china_day(section['fetched_at_ms']) >= day):
            return _page(section, symbol, snapshot)
    except ERRORS:
        pass
    return None


def _items(page, day):
    start = spec(day)['start']
    result, seen = [], set()
    for row in page['items']:
        seq = digits(row['id'])
        check(seq not in seen)
        seen.add(seq)
        stamp = iso_day(row['date'])
        if start <= stamp <= day:
            title = text(row['title'], 2000, required=True)
            path = 'news.10jqka.com.cn/field/sn/' + stamp.replace('-', '') + '/' + seq + '.shtml'
            url = row.get('url')
            # Missing links are allowed. Never turn a secondary title into a CNInfo link.
            result.append({'announcement_id': seq, 'title': title, 'published_date': stamp,
                           'url': url if url in ('https://' + path, 'http://' + path) else None})
    return sorted(result, key=lambda x: (x['published_date'], int(x['announcement_id'])), reverse=True)


def _read(proof, symbol, day, snapshot):
    body = cache.read('notices', symbol, VERSION + ':' + day, proof)
    check(body['version'] == VERSION and body['instrument_id'] == symbol and body['as_of'] == day)
    page = _page(body['page'], symbol, snapshot, saved=True)
    items = _items(page, day)
    stamp = page['fetched_at_ms']
    check(items and len(items) == len(page['items']) and china_day(stamp) >= day
          and 0 <= proof['stored_ms'] - stamp < 24 * cache.HOUR
          and core.now_ms() - stamp < cache.LIMITS['notices'][2])
    return {'version': VERSION, 'instrument_id': symbol, 'as_of': day, 'snapshot_id': snapshot,
            'source': '同花顺', 'available': True, 'complete': False, 'official_document': False,
            'reason': '巨潮暂未核验，仅供查阅同花顺首批标题', 'start': spec(day)['start'], 'end': day,
            'items': items, 'reused': body['reused'], 'sha256': proof['sha256'],
            'fetched_at': datetime.fromtimestamp(stamp / 1000, CHINA).isoformat(),
            'expires_ms': stamp + cache.LIMITS['notices'][2]}


def preview(db, symbol, day, snapshot):
    """Called only when neither official short window is usable. No reads of live credentials."""
    from . import stock_notices
    reason = None
    for row in _events(db, symbol, day, VERSION):
        if row['status'] not in ('partial', 'succeeded'):
            continue
        try:
            p = json.loads(row['parameters_json'])
            if not frozen(p) or core.digest(p) != row['parameters_hash']:
                continue
            if row['request_key'] == stock_notices._key(symbol, day):
                if p != stock_notices._plan(symbol, day, snapshot, p):
                    continue
            elif not (p['operation'] == close_plan.OPERATION and p['version'] == close_plan.PLAN
                      and p['stage'] == 'evening' and p['generation'] == snapshot
                      and p['slot'] in close_plan.EVENING and symbol in p['symbols']
                      and row['request_key'] == close_plan.key(day, 'evening', p['slot'])):
                continue
            details = json.loads(row['details_json'])
            if details.get('proof'):
                return {'fallback': _read(details['proof'], symbol, day, snapshot)}
            if not reason and details.get('reason') in (EMPTY, FAILED, BLOCKED, LIMITED):
                reason = details['reason']
        except ERRORS:
            reason = reason or EXPIRED
    return {'fallback_reason': reason} if reason else {}


class _Revoked(Exception):
    pass


class _Removed(Exception):
    pass


def _one(job, params, symbol, snapshot, guard):
    day, identifier = job['target_date'], job['job_id']

    def authorized(db=None):
        if db is None:
            with core.connect() as connection:
                authorized(connection)
            return
        guard(db)
        row = db.execute('SELECT lease_expires_at_ms,parameters_json,parameters_hash FROM job WHERE job_id=?',
                         (identifier,)).fetchone()
        if (not row or (row[0] or 0) <= tasks.now_ms() or row[1] != job['parameters_json']
                or row[2] != core.digest(params) or not enabled() or freeze(db) != frozen(params)):
            raise _Revoked()
        if 'symbols' in params and (symbol not in params['symbols'] or symbol not in close_plan._symbols(db, day)):
            raise _Removed()

    with core.connect() as db:
        authorized(db)
        if _events(db, symbol, day, ATTEMPT):
            return None  # Includes interrupted calls and failed or empty responses.
        page = _local_page(db, symbol, day, snapshot)
    reused = page is not None
    client = None
    if not reused:
        client, revision = sources._session('fuyao')
        if not client.key or core.digest(revision) != params[MARKER]['credential_hash']:
            raise _Revoked()
    with core.connect() as db:
        db.execute('BEGIN IMMEDIATE')
        authorized(db)
        if _events(db, symbol, day, ATTEMPT):
            return None
        tasks.append_event(db, identifier, ATTEMPT, '复用同花顺公告首页' if reused else '一次补查同花顺公告首页',
                           details={'instrument_id': symbol, 'reused': reused})
    if not reused:
        plan = {'action': 'notices', 'instrument_id': symbol, 'snapshot_id': snapshot, 'base': None}
        section = collect_section('notices', client, authorized, plan, {}, None, max_attempts=1, timeout=4)
        page = _page(section, symbol, snapshot)
    authorized()
    items = _items(page, day)
    if not items:
        return {'reason': EMPTY}
    # Keep the response and request hashes but no unrelated dates, detail text or cursors.
    page['items'] = [{'id': r['announcement_id'], 'title': r['title'], 'date': r['published_date'],
                      'url': r['url']} for r in items]
    body = {'version': VERSION, 'instrument_id': symbol, 'as_of': day, 'page': page, 'reused': reused}
    proof = cache.store('notices', symbol, VERSION + ':' + day, body)
    _read(proof, symbol, day, snapshot)
    with core.connect() as db:
        db.execute('BEGIN IMMEDIATE')
        authorized(db)
        tasks.append_event(db, identifier, VERSION, '同花顺备用标题已暂存，巨潮原文仍待核验',
                           details={'instrument_id': symbol, 'proof': proof})
    return {'proof': proof}


@provider_connection_scope()
def supplement(job, params, symbols, guard):
    """Keep the official receipt untouched, including its failure and cooldown semantics."""
    count, issue = 0, None
    if MARKER not in params:
        return count, issue
    snapshot = params.get('generation', params['snapshot_id'])
    for symbol in symbols:
        stop = False
        try:
            outcome = _one(job, params, symbol, snapshot, guard)
            if not outcome:
                continue
            if 'proof' in outcome:
                count += 1
                continue
            reason = outcome['reason']
        except _Removed:
            continue
        except _Revoked:
            reason, stop = BLOCKED, True
        except ProviderError as error:
            limited = error.status == 429 or str(error.code) == '4001'
            stop = limited or str(error.code) != '3002'
            reason = LIMITED if limited else FAILED if stop else EMPTY
        except OSError:
            reason, stop = FAILED, True
        except ERRORS:
            reason = FAILED
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            guard(db)
            tasks.append_event(db, job['job_id'], VERSION, reason, 'warning',
                               details={'instrument_id': symbol, 'reason': reason})
        issue = reason
        if stop:
            break
    return count, issue
