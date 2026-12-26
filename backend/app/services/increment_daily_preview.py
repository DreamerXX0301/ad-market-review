"""A session-bound read of a single published CN stock, with no worker file access."""
from datetime import date
from hashlib import sha256
import json
import math
import re

import duckdb
from fastapi import HTTPException

from app.analytics.market_storage import (
    REFERENCE_VERSION, load_reference, manifest_name, parquet_input, safe_object, verify_immutable_file,
)
from app.core import connect, digest, now_ms, published_dir
from .sync_progress import lock_record

WINDOW = 20
STOCK = re.compile(r'[0-9]{6}\.(?:SH|SZ|BJ)\Z')
MODULES = ('calendar', 'security_identity', 'daily_raw', 'analysis_bars')
STALE = '增量会话或日线版本已切换，请重新查看当前进度'
UNAVAILABLE = '这一版的日线证据暂不可核验，完整任务仍按原进度执行'


def _publication(db, root):
    """One small grouped SQLite receipt. No directory traversal on polling."""
    rows = {r['module']: dict(r) for r in db.execute("""SELECT h.module,h.changed_at_ms,s.snapshot_id,
        s.data_end,s.price_basis,s.quality,s.job_id,s.published_at_ms,
        json_extract(s.lineage_json,'$.market_snapshot_id') AS generation,
        json_extract(s.lineage_json,'$.source') AS source
        FROM published_head h JOIN dataset_snapshot s USING(snapshot_id)
        WHERE h.scope_key='CN_A' AND h.scope_key=s.scope_key AND h.module=s.module
        AND h.module IN ('calendar','security_identity','daily_raw','analysis_bars')
        AND s.state='published' AND json_valid(s.lineage_json)""")}
    if rows.keys() != set(MODULES):
        return None
    clock = db.execute('SELECT business_date,calendar_snapshot_id FROM business_clock WHERE singleton=1').fetchone()
    primary = rows['daily_raw']
    day, generation = primary['data_end'], primary['generation']
    if (not isinstance(generation, str) or not re.fullmatch('market-[0-9a-f]{24}', generation)
            or not clock or tuple(clock) != (day, rows['calendar']['snapshot_id'])
            or not isinstance(day, str) or date.fromisoformat(day).isoformat() != day
            or any(r['generation'] != generation or r['source'] != 'fuyao' or r['data_end'] != day
                   or r['job_id'] != primary['job_id'] or not r['published_at_ms']
                   or r['snapshot_id'] != name + '-' + generation[7:]
                   for name,r in rows.items())
            or any(rows[m]['price_basis'] != 'none' for m in ('daily_raw','analysis_bars'))):
        return None
    this_run = primary['job_id'] == root['job_id']
    if this_run and (root['status'] not in ('succeeded', 'partial') or root['phase'] != 'published'
                     or root['target_date'] and day != root['target_date']):
        return None
    if not this_run and primary['published_at_ms'] > root['created_at_ms']:
        return None
    return {'token': digest(rows), 'date': day, 'generation': generation, 'this_run': this_run,
            'quality': primary['quality'], 'published_at_ms': max(r['changed_at_ms'] for r in rows.values())}


def header(db, root):
    try:
        return _publication(db, root)
    except (TypeError, ValueError, OverflowError):
        return None


def _bind(task_id, request_key, epoch, token):
    with connect() as db:
        db.execute('BEGIN')
        lock = lock_record(db)
        if not lock or lock.get('attempt_task_id') or (
                lock.get('root_task_id'),lock.get('request_key'),lock.get('epoch')) != (task_id,request_key,epoch):
            raise HTTPException(409, STALE)
        root = db.execute("""SELECT job_id,created_at_ms,target_date,status,phase FROM job
            WHERE kind='increment' AND job_id=? AND request_key=?""", (task_id, request_key)).fetchone()
        if not root or root['created_at_ms'] != lock.get('root_created_at_ms'):
            raise HTTPException(409, STALE)
        proof = header(db, root)
        if not proof or proof['token'] != token:
            raise HTTPException(409, STALE)
        files = db.execute("""SELECT h.module,a.role,a.object_key,a.sha256,a.byte_count
            FROM published_head h JOIN snapshot_artifact a USING(snapshot_id)
            WHERE h.scope_key='CN_A' AND ((h.module IN ('calendar','security_identity') AND a.role='reference.json')
                OR (h.module='analysis_bars' AND a.role='daily.parquet')) ORDER BY h.module""").fetchall()
        if len(files) != 3 or [f['module'] for f in files] != ['analysis_bars','calendar','security_identity']:
            raise HTTPException(409, UNAVAILABLE)
        if tuple(files[1])[1:] != tuple(files[2])[1:]:
            raise HTTPException(409, UNAVAILABLE)
        return proof, dict(files[1]), dict(files[0])


def _verified(file, generation):
    role = file['role']
    names = [role] if role == 'reference.json' else [role, manifest_name(role)]
    if file['object_key'] not in (generation+'/'+name for name in names):
        raise ValueError('日线目录与版本不符')
    path = safe_object(published_dir(), file['object_key'])
    verify_immutable_file(path, file['sha256'], file['byte_count'])
    return path


def _reference(file, generation):
    path = _verified(file, generation)
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != file['sha256']:
        raise ValueError('目录读取中发生变化')
    doc = json.loads(raw)
    if doc.get('storage_version') in ('market-reference-parts-v1', REFERENCE_VERSION):
        doc['fields'] = {k:v for k,v in doc['fields'].items() if k in ('master','calendar')}
        doc['indices'] = {}
        if master := doc.get('master_columns'):
            master['columns'] = {k:v for k,v in master['columns'].items() if k in ('instrument_id','name','kind')}
        doc = load_reference(path, document=doc)
    return doc['master'], doc['calendar']


def _bars(file, proof, symbol, window):
    # Follow the exact registered descriptor, never an unregistered sibling file.
    path = _verified(file, proof['generation'])
    inputs = parquet_input(path, start=window[0], end=window[-1])
    with duckdb.connect(':memory:', config={'threads': 1, 'memory_limit': '96MB', 'temp_directory': ''}) as db:
        rows = db.execute('''SELECT date,open,high,low,close,volume,amount,source,price_basis
            FROM read_parquet(?) WHERE instrument_id=? AND date BETWEEN ? AND ?
            ORDER BY date LIMIT ?''', [inputs, symbol, window[0], window[-1], WINDOW+1]).fetchall()
    found = {}
    for day,o,h,lo,c,volume,amount,source,basis in rows:
        if day not in window or day in found or source != 'fuyao' or basis != 'none':
            raise ValueError('日线重复或来源不明')
        if (not all(type(v) in (int,float) and math.isfinite(v) and v>0 for v in (o,h,lo,c))
                or not lo <= min(o,c) <= max(o,c) <= h):
            found[day] = None
            continue
        def optional(value):
            return value if type(value) in (int,float) and math.isfinite(value) and value >= 0 else None
        found[day] = dict(date=day, open=o, high=h, low=lo, close=c,
                          volume=optional(volume), amount=optional(amount))
    if inputs != parquet_input(_verified(file, proof['generation']), start=window[0], end=window[-1]):
        raise ValueError('行情依据变化')
    return [found.get(day) or {'date':day,'reason':'价格核验未通过' if day in found else '无原始日线'} for day in window]


def read(*, task_id, request_key, session_epoch, token, query='', instrument_id=''):
    args = (task_id, request_key, session_epoch, token)
    bound = _bind(*args)
    proof, reference, prices = bound
    query = query.strip().casefold()
    if bool(query) == bool(instrument_id) or instrument_id and not STOCK.fullmatch(instrument_id):
        raise HTTPException(422, '请指定股票代码或一个搜索词')
    try:
        master, days = _reference(reference, proof['generation'])
        if not days or days != sorted(set(days)) or days[-1] != proof['date'] or not isinstance(master, dict):
            raise ValueError('日历与正式业务日不符')
        window = days[-WINDOW:]
        if any(date.fromisoformat(d).isoformat()!=d for d in window):
            raise ValueError('交易日无效')
        def valid(code, stock):
            return (STOCK.fullmatch(code) and isinstance(stock,dict) and stock.get('kind') == 'stock'
                    and stock.get('instrument_id') == code and isinstance(stock.get('name'),str) and stock['name'].strip())
        if query:
            matches = [{'instrument_id':key, 'name': info['name']} for key,info in master.items()
                       if valid(key,info) and query in (key+' '+info['name']).casefold()]
            matches.sort(key=lambda row: (not row['instrument_id'].casefold().startswith(query), row['instrument_id']))
            result = {'matches':matches[:12], 'has_more':len(matches)>12}
        else:
            info = master.get(instrument_id)
            if not valid(instrument_id, info):
                raise HTTPException(404, '已发布目录中未核到该股票')
            result = {'instrument_id':instrument_id, 'name':info['name'], 'price_basis':'none',
                      'volume_unit':'股', 'amount_unit':'CNY', 'source':'fuyao',
                      'bars': _bars(prices,proof,instrument_id,window)}
        _verified(reference, proof['generation'])
    except (ValueError, OSError, AttributeError, KeyError, TypeError, OverflowError, duckdb.Error):
        raise HTTPException(409, UNAVAILABLE) from None
    if _bind(*args) != bound:
        raise HTTPException(409, STALE)
    return {'root_task_id':task_id, 'request_key':request_key, 'session_epoch':session_epoch,
            'publication':proof, 'observed_at_ms':now_ms(), **result}
