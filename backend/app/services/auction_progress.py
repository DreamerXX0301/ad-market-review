"""Show a committed primary auction only while independent work is still running."""
from datetime import datetime
import json
import math

from app.core import connect, digest
from . import auction_automation, auction_service
from .auction_analysis import normalize_snapshot
from .auction_integrity import validate_snapshot


def _summary(row, params):
    payload = validate_snapshot(row)
    if payload['universe'] != params['frozen_inputs']['universe']:
        return None
    codes = [item['instrument_id'] for item in payload['universe']['items']]
    source = next(item for item in payload['evidence'] if item['name'] == 'auction')
    quotes = normalize_snapshot(source['body'], codes, row['trade_date'], source['received_at'])
    summary = quotes['summary']
    if (quotes['source_timestamp']['state'] != 'observed' or not summary['valid']
            or not math.isfinite(summary['median_pct']) or quotes != payload['quotes']):
        return None
    return {'snapshot_id': row['snapshot_id'], 'job_id':row['job_id'], 'date':row['trade_date'],
            'quality':row['quality'], 'received_at':source['received_at'], 'recorded_at_ms':row['recorded_at_ms'],
            'scheduled_at':params['window_start_at'],
            **{k:summary[k] for k in ('requested','valid','missing','up','down','flat','median_pct')}}


def primary(task):
    params = task.get('parameters') or {}
    day = task.get('target_date')
    now = auction_service.now_china()
    if (task.get('kind') != 'source_check' or task.get('status') != 'running'
            or params.get('operation') != 'auction_snapshot' or params.get('date') != day
            or params.get('stage') != 'final' or params.get('version') != auction_service.VERSION
            or params.get('source_id') != 'fuyao' or not params.get('window_start_at')
            or params.get('core_auction_authorization') is not None
            or not auction_automation.in_task_window(day,params,now)):
        return None
    with connect() as db:
        row = db.execute("""SELECT s.* FROM market_auction_snapshot s
            JOIN market_auction_capture c USING(trade_date,job_id) JOIN job j USING(job_id)
            WHERE s.job_id=? AND s.trade_date=? AND j.kind='source_check' AND j.status='running'
            AND j.target_date=s.trade_date AND j.request_key=c.request_key AND j.request_key=?
            AND j.parameters_hash=? AND j.lease_owner=?""",
            (task['job_id'],day,task['request_key'],digest(params),task['lease_owner'])).fetchone()
    if not row:
        return None
    try:
        result = _summary(row,params)
        end = auction_service.now_china()
        if (result and auction_automation.in_task_window(day,params,end)
                and datetime.fromisoformat(result['scheduled_at']) <= datetime.fromisoformat(result['received_at']) <= end
                and row['recorded_at_ms'] <= int(end.timestamp()*1000)):
            return {**result,'observed_at_ms':int(end.timestamp()*1000)}
    except (KeyError, TypeError, ValueError, StopIteration, OverflowError, RecursionError):
        pass  # Invalid evidence suppresses only this early read.
    return None
