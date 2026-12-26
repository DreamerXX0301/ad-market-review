"""One read-only, dated batch for the stock header, profile and watchlist."""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta
import re

from fastapi import HTTPException

from app.analytics.company_evidence import ANNUAL_SOURCE, CHINA, Material, assess, calendar_date, local_time
from app.core import connect, now_ms
from app.hosted import hosted_site
from app.services import company_materials, market_service, stock_prepare

VERSION = 'company-evidence-v1'
MAX_SYMBOLS = 20
SYMBOL = re.compile(r'[0-9]{6}\.(?:SH|SZ|BJ)')


def _task(value):
    if (isinstance(value, dict) and isinstance(value.get('job_id'), str)
            and re.fullmatch(r'[A-Za-z0-9_-]{1,120}', value['job_id'])
            and value.get('status') in ('running', 'queued', 'paused', 'succeeded', 'partial',
                                       'no_change', 'failed', 'cancelled')):
        return {'job_id': value['job_id'], 'status': value['status']}
    return None


def _item(symbol, day, snapshot, materials, receipt, *, latest, writable, now):
    # Only the installed worker's verified read adapter supplies this receipt.
    # Older observations may reuse an earlier receipt, never a later one.
    materials = list(materials)
    if (not isinstance(receipt, dict) or receipt.get('instrument_id') != symbol
            or not calendar_date(receipt.get('as_of')) or receipt['as_of'] > day
            or (receipt['as_of'] == day and receipt.get('snapshot_id', snapshot) != snapshot)):
        receipt = {}
    task = None
    if writable and (receipt.get('as_of') == day or (
            receipt.get('task_as_of') == day and receipt.get('task_snapshot_id') == snapshot)):
        task = _task(receipt.get('task'))
        writable = (receipt.get('can_verify', True) is True and receipt.get('cache_hit') is not True
                    and not (task and task['status'] in ('running', 'queued', 'paused', 'succeeded', 'no_change')))
    previous = receipt.get('previous')
    for record in (previous, receipt):
        if (not isinstance(record, dict) or record.get('instrument_id') != symbol
                or not calendar_date(record.get('as_of')) or record['as_of'] > receipt['as_of']
                or (record['as_of'] == day and record.get('snapshot_id', snapshot) != snapshot)):
            continue
        reason = record.get('reason')
        annual, notices = record.get('annual'), record.get('notices')
        materials.append(Material(ANNUAL_SOURCE, record.get('fetched_at'),
            annual=annual if isinstance(annual, list) else [],
            notices=notices if isinstance(notices, list) else [],
            start=record.get('notice_start'), end=record.get('notice_end'),
            complete=record.get('notice_complete') is True,
            reason=reason[:300] if isinstance(reason, str) else None, as_of=record['as_of']))
    timely, later = [], []
    for material in materials:
        stamp = local_time(material.fetched_at)
        if not stamp or stamp > now:
            continue
        material = replace(material, fetched_at=stamp)
        if stamp[:10] <= day:
            timely.append(material)
        elif latest:
            later.append(material)
    return {'instrument_id': symbol, 'as_of': day, 'can_verify': writable, 'task': task,
            'dated': assess(symbol, day, timely),
            'latest': assess(symbol, day, timely + later) if later else None}


def read(day, instrument_ids, *, read_many=None):
    symbols = instrument_ids.split(',')
    if (not calendar_date(day) or not 1 <= len(symbols) <= MAX_SYMBOLS
            or len(set(symbols)) != len(symbols) or not all(SYMBOL.fullmatch(s) for s in symbols)):
        raise HTTPException(422, '请选择交易日和 1 至 20 个不重复的完整股票代码')
    market, status, _ = market_service.context(day)
    snapshot, end = status.get('snapshot_id'), status.get('data_end')
    if not snapshot or not end or day > end:
        raise HTTPException(409, '观察日或行情代际尚未发布')
    master = market.reference().get('master', {})
    stocks = []
    for symbol in symbols:
        identity = master.get(symbol)
        if not identity or identity.get('instrument_id') != symbol:
            if len(symbols) == 1:
                raise HTTPException(404, '未找到该证券的已发布身份')
        elif identity.get('kind') == 'stock':
            stocks.append(symbol)
        elif len(symbols) == 1:
            raise HTTPException(422, '财报与立案仅适用于个股')
    # An obsolete watchlist entry must not suppress valid neighbours.
    if not stocks:
        raise HTTPException(422, '名单中没有可核对的已发布个股')
    hosted, latest, now = hosted_site(), day == end, now_ms()
    writable = latest and not hosted and read_many is not None
    midnight = datetime.fromisoformat(day).replace(tzinfo=CHINA) + timedelta(days=1)
    until = now if latest else min(now, int(midnight.timestamp() * 1000) - 1)
    with connect() as db:
        db.execute('PRAGMA query_only=ON')
        automatic = writable and len(symbols) == 1 and bool(stock_prepare.company_grant(db))
        materials = company_materials.existing(db, stocks, day, snapshot, now, until, hosted=hosted)
        receipts = read_many(db, stocks, day, snapshot) if read_many else {}
    stamp = datetime.fromtimestamp(now / 1000, CHINA).isoformat(timespec='milliseconds')
    items = {s: _item(s, day, snapshot, materials[s], receipts.get(s), latest=latest,
                      writable=writable, now=stamp) for s in stocks}
    if market.status().get('snapshot_id') != snapshot:
        raise HTTPException(409, '行情已更新，请重新核对标识')
    return {'version': VERSION, 'date': day, 'snapshot_id': snapshot, 'data_end': end,
            'verification_available': writable, 'auto_on_open': automatic, 'items': items}
