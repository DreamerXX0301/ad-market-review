"""Small, temporary view of fully enumerated stock pages during a live capture."""
from datetime import datetime, timedelta
import json
import re
import sqlite3

from app.core import connect, digest
from . import intraday_service as service, task_service as tasks
from .intraday_feedback import stock_breadth
from .noon_collection import CHINA

STAGE = 'intraday_stock_breadth'


def _at(day, hm):
    return datetime.fromisoformat(day + 'T' + hm).replace(tzinfo=CHINA)


def _active(db, day, slot):
    return db.execute('''SELECT j.job_id,j.status,j.lease_owner,j.parameters_hash,j.parameters_json,
        j.recovery_count,j.target_date,c.snapshot_id IS NOT NULL AS published
        FROM market_intraday_capture c JOIN job j USING(job_id)
        WHERE c.trade_date=? AND c.slot=? AND j.kind='source_check' ''', (day, slot['key'])).fetchone()


def _identity(db, row, day, slot):
    params = json.loads(row['parameters_json'])
    if isinstance(params, dict) and params.get('automation') is not None:
        from .automatic_tasks import _json
        config = service._automation_config(db)
        calendar = _json(db, service.AUTOMATION_CALENDAR_KEY, {})
        if (not config['enabled'] or calendar.get('date') != day or calendar.get('state') != 'ready'
                or calendar.get('source_id') != 'fuyao' or day not in calendar.get('days', ())
                or params['automation'] != {'revision': config['revision'],
                                            'calendar_sha256': calendar.get('source_sha256')}):
            return None
    if (row['target_date'] == day and isinstance(params, dict) and digest(params) == row['parameters_hash']
            and params.get('operation') == service.OPERATION and params.get('version') == service.VERSION
            and params.get('source_id') == 'fuyao' and params.get('date') == day
            and params.get('slot') == slot['key'] and row['lease_owner']):
        return digest([row['job_id'], row['recovery_count'], row['parameters_hash'], row['lease_owner']])
    return None


def _validated(payload, day, slot, now):
    breadth, pages = payload['breadth'], payload['pages']
    if not isinstance(breadth, dict) or set(breadth) != {'observed', 'valid', 'up', 'flat', 'down'}:
        return None
    if (any(type(v) is not int or v < 0 for v in breadth.values())
            or not 0 < breadth['valid'] <= breadth['observed'] <= 8000
            or breadth['up'] + breadth['down'] + breadth['flat'] != breadth['valid']
            or not isinstance(pages, list) or len(pages) != (breadth['observed'] + 999) // 1000):
        return None
    anchor = _at(day, slot['scheduled_at'])
    sources, receipts = [], []
    for i, page in enumerate(pages, 1):
        if (page['domain'] != f'stocks_page_{i}' or page['state'] != 'accepted'
                or not re.fullmatch('[a-f0-9]{64}', page['response_sha256'])):
            return None
        source = datetime.fromisoformat(page['source_time'])
        received = datetime.fromisoformat(page['received_at'])
        if (not anchor <= received <= now or not anchor - timedelta(seconds=60) <= source <= received + timedelta(seconds=5)
                or receipts and received < receipts[-1]):
            return None
        sources.append(source)
        receipts.append(received)
    return {'date': day, 'slot': slot['key'], 'scheduled_at': anchor.isoformat(),
            'source_start_at': min(sources).isoformat(), 'source_end_at': max(sources).isoformat(),
            'received_at': receipts[-1].isoformat(), 'breadth': breadth}


def record(capture, stocks, now):
    """A busy store can suppress a preview, never slow the capture by a busy timeout."""
    day, slot = capture.day, capture.slot
    if service.slot_for(day, now) != slot:
        return
    payload = {'breadth': stock_breadth(stocks),
               'pages': [c for c in capture.checks if c['domain'].startswith('stocks_page_')]}
    if payload['breadth']['observed'] != len(stocks) or not _validated(payload, day, slot, now):
        return
    try:
        with connect() as db:
            db.execute('PRAGMA busy_timeout=50')
            db.execute('BEGIN IMMEDIATE')
            row = _active(db, day, slot)
            if (not row or row['job_id'] != capture.job['job_id'] or row['status'] != 'running'
                    or row['published'] or row['lease_owner'] != capture.job.get('lease_owner')):
                return
            identity = _identity(db, row, day, slot)
            if identity and row['parameters_hash'] == capture.job.get('parameters_hash'):
                tasks.append_event(db, row['job_id'], STAGE, '股票分页核验完成，板块与方向仍待核',
                    details={'payload': payload, 'sha256': digest([identity, payload])},
                    occurred_at_ms=int(now.timestamp() * 1000))
    except sqlite3.OperationalError as error:
        if (getattr(error, 'sqlite_errorcode', 0) & 255) not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            raise


def read(day, now):
    """Read only a slot header and a single bounded event, never the full timeline."""
    result = dict(date=day, now=now.isoformat(), preview=None, next_check_ms=None, state=None)
    if day != now.date().isoformat() or now.weekday() >= 5:
        return result
    upcoming = next((_at(day, s['start']) for s in service.SLOTS if _at(day, s['start']) > now), None)
    if upcoming:
        result['next_check_ms'] = max(1000, round((upcoming-now).total_seconds()*1000))
    slot = service.slot_for(day, now)
    if not slot:
        return result
    result.update(slot=slot['key'])
    with connect() as db:
        db.execute('BEGIN')
        row = _active(db, day, slot)
        if not row:
            if service.slot_for(day, now, creation=True):
                result['next_check_ms'] = 2500
            return result
        result.update(job_id=row['job_id'], state=row['status'], published=bool(row['published']))
        if row['status'] in ('queued', 'running'):
            result['next_check_ms'] = 2500
        if row['status'] != 'running' or row['published']:
            return result
        event = db.execute("""SELECT details_json FROM job_event WHERE job_id=? AND stage=?
            ORDER BY seq DESC LIMIT 1""", (row['job_id'], STAGE)).fetchone()
        if not event or len(event[0]) > 8192:
            return result
        try:
            identity = _identity(db, row, day, slot)
            details = json.loads(event[0])
            if identity and details['sha256'] == digest([identity, details['payload']]):
                preview = _validated(details['payload'], day, slot, now)
                if preview:
                    result['preview'] = {**preview, 'job_id': row['job_id']}
        except (ValueError, TypeError, KeyError, OverflowError, RecursionError):
            pass  # Damaged or incompatible evidence is not a quote.
    return result
