"""Manual Fuyao synchronization, resumable accepted batches and grouped publication."""
from __future__ import annotations
from datetime import datetime,date,time,timedelta,timezone
from hashlib import sha256
from pathlib import Path
from zoneinfo import ZoneInfo
import json
import os
import shutil
import re
from tempfile import TemporaryDirectory
from math import isfinite
import duckdb
import pandas as pd

from app.infrastructure import worker_timing
from app.core import connect,data_dir,raw_dir,get_market,setting,now_ms,new_id,dumps,digest,hash_file,atomic_json
from app.analytics.market import MarketData,INDEX_NAMES,MEMBERS,date_ms,fsync_directory,fsync_file,pool_coverage
from app.services import source_service, increment_source_recovery
from app.services.bootstrap import register_market
from app.services.task_service import TaskPaused,TaskCancelled,finish
from app.services.three_year_calendar import validate_history_calendar,index_dates,index_window_begin as index_history_begin
from app.services.three_year_calendar import STAR_PUBLISHED, years_before
from app.services.history_window import resolve_initial_window,window_start
from app.services.sync_clock import safe_completion_date, require_new_increment, validate_frozen_target

CHINA=ZoneInfo('Asia/Shanghai')
INDEX_REQUEST_PLAN = 'bounded-window-v2'
INDEX_TAIL_PLAN = 'verified-index-tail-v3'
MASTER_REQUEST_PARAMS = {'asset_type':'a-share','exchange':'SH,SZ,BJ','limit':10000,'offset':0}
RAW_COLUMNS='thscode,currency,interval,adjusted,date_ms,open_price,high_price,low_price,close_price,volume,turnover'


def now_china():return datetime.now(CHINA)
def midnight_ms(day):return int(datetime.combine(date.fromisoformat(day),time(),CHINA).timestamp()*1000)
def response_items(payload):
    rows=payload.get('data',{}).get('item')
    if not isinstance(rows,list):raise ValueError('来源item格式变化，拒绝将未知结构当空数据')
    return rows


def frozen_master_request_params(plan):
    # No marker means the exact legacy request. Adding exchange to an accepted
    # old batch would change its signature and make paused jobs unresumable.
    if 'master_request_params' not in plan:
        return {'asset_type':'a-share','limit':10000,'offset':0}
    params=plan['master_request_params']
    if (not isinstance(params,dict) or params!={'asset_type':'a-share','exchange':'SH,SZ,BJ','limit':10000,'offset':0}
            or type(params.get('limit')) is not int or type(params.get('offset')) is not int):
        raise ValueError('冻结证券目录请求参数不受支持，拒绝改变已有请求签名')
    return dict(params)


def safe_payload(value):
    if isinstance(value,dict):return {k:safe_payload(v) for k,v in value.items() if k.lower() not in ('authorization','api_key','apikey','token','presigned_url','presigned_url_expires_at')}
    if isinstance(value,list):return [safe_payload(v) for v in value]
    return value


class Collector:
    def __init__(self,job_id,adapter,progress=None):
        self.job_id=job_id;self.adapter=adapter;self.progress=progress
        self.retry_target = None
        self.root=raw_dir()/'sync'/job_id
        if not self.root.exists():
            self.root.mkdir(parents=True,exist_ok=True)
            fsync_directory(self.root.parent)
            fsync_directory(self.root.parent.parent)
        self.state_path=self.root/'checkpoint.json'
        self.state=json.loads(self.state_path.read_text()) if self.state_path.exists() else {'version':1,'files':{}}
        (self.root/'accepted').mkdir(exist_ok=True);(self.root/'raw').mkdir(exist_ok=True)

    def _record_checkpoint(self, name, record):
        if self.state['files'].get(name) != record:
            state = {**self.state, 'files': {**self.state['files'], name: record}}
            atomic_json(self.state_path, state)
            self.state = state

    def _prepared_files(self, name):
        root = self.root / 'prepared'
        return root / (name + '.payload'), root / (name + '.receipt.json')

    def _clear_prepared(self, name):
        payload, metadata = self._prepared_files(name)
        metadata.unlink(missing_ok=True)
        payload.unlink(missing_ok=True)

    def _confirmed_batch(self, name, connection):
        return connection.execute("""SELECT content_sha256, row_count, fetched_at_ms, diagnostic_json
            FROM sync_batch WHERE job_id=? AND capability='sync' AND batch_key=? AND status='accepted'""",
            (self.job_id, name)).fetchone()

    def tick(self,stage,pct):
        if self.progress:self.progress(stage,pct)
        self.check_running()

    def check_running(self):
        with connect() as c:row=c.execute('SELECT status FROM job WHERE job_id=?',(self.job_id,)).fetchone()
        if not row or row[0]=='cancelled':raise TaskCancelled()
        if row[0]=='paused':raise TaskPaused()

    def _existing(self, name, signature):
        with connect() as connection:
            receipt = self._confirmed_batch(name, connection)
        checkpoint = self.state['files'].get(name)
        if receipt is None:
            if checkpoint is not None:
                raise ValueError('已确认批次缺少验收回执，请手动重试为新任务')
            return self._resume_prepared(name, signature)
        evidence = json.loads(receipt['diagnostic_json'])
        path = self.root / 'accepted' / name
        sha = receipt['content_sha256']
        if (evidence.get('request_signature') != signature
                or checkpoint and (checkpoint['signature'], checkpoint['sha256']) != (signature, sha)
                or not path.is_file() or hash_file(path) != sha):
            raise ValueError('已确认批次内容或请求依据变化，请手动重试为新任务；不复用损坏缓存')
        if checkpoint is None:
            fetched_at = receipt['fetched_at_ms']
            self._record_checkpoint(name, {
                'signature': signature, 'sha256': sha, 'rows': receipt['row_count'],
                'fetched_at_ms': fetched_at, 'observed_at': evidence.get('observed_at')
                or datetime.fromtimestamp(fetched_at / 1000, CHINA).isoformat(),
            })
        self._clear_prepared(name)
        return path

    def _resume_prepared(self, name, signature):
        payload, metadata = self._prepared_files(name)
        if not metadata.exists():
            return None
        record = json.loads(metadata.read_text())
        if (record['signature'] != signature or not payload.is_file()
                or hash_file(payload) != record['sha256']):
            raise ValueError('待验收批次内容或请求依据变化，请手动重试为新任务')
        return self._accept_prepared(name, payload, record)

    def _accept(self, name, path, signature, rows):
        payload, metadata = self._prepared_files(name)
        observed = now_china()
        record = {'signature': signature, 'sha256': hash_file(path), 'rows': rows,
                  'fetched_at_ms': int(observed.timestamp() * 1000), 'observed_at': observed.isoformat()}
        payload.parent.mkdir(parents=True, exist_ok=True)
        fsync_file(path)
        os.replace(path, payload)
        atomic_json(metadata, record)
        fsync_directory(self.root)
        return self._accept_prepared(name, payload, record)

    def _accept_prepared(self, name, payload, record):
        path = self.root / 'accepted' / name
        try:
            os.link(payload, path)
        except FileExistsError:
            if not path.is_file() or hash_file(path) != record['sha256']:
                raise ValueError('同任务批次已有不同内容，请手动重试为新任务')
        fsync_directory(path.parent)
        evidence = {'request_signature': record['signature'], 'bytes': payload.stat().st_size,
                    'observed_at': record['observed_at']}
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            receipt = self._confirmed_batch(name, connection)
            if receipt:
                if (receipt['content_sha256'] != record['sha256']
                        or json.loads(receipt['diagnostic_json']).get('request_signature') != record['signature']):
                    raise ValueError('同任务已验收批次hash冲突')
            else:
                attempt = connection.execute('''SELECT coalesce(max(attempt_no),0)+1 FROM sync_batch
                    WHERE job_id=? AND capability='sync' AND batch_key=?''', (self.job_id, name)).fetchone()[0]
                connection.execute('''INSERT INTO sync_batch(job_id,capability,batch_key,attempt_no,status,
                    fetched_at_ms,row_count,content_sha256,diagnostic_json) VALUES(?,?,?,?,?,?,?,?,?)''',
                    (self.job_id, 'sync', name, attempt, 'accepted', record['fetched_at_ms'], record['rows'],
                     record['sha256'], dumps(evidence)))
        self._record_checkpoint(name, record)
        self._clear_prepared(name)
        return path

    def request(self,name,path,params=None,pct=10,*,validate=None):
        self.tick('同步'+name,pct);signature=digest({'path':path,'params':params or {}})
        cached=self._existing(name,signature)
        if cached:return json.loads(cached.read_text())
        # Eligibility starts only after the current trading date and full
        # request plan are frozen. Auxiliary feeds have independent policies.
        market_batch = path in ('/api/meta/tickers/list', '/api/a-share-index/prices/historical',
                                '/api/a-share-index/prices/historical-batch')
        with increment_source_recovery.classify_request(name, self.retry_target if market_batch else None):
            payload=safe_payload(self.adapter.request(path,params or {}))
        if validate is not None:
            self.check_running()
            validate(payload)
        rows=len(payload.get('data',{}).get('item',[])) if isinstance(payload.get('data'),dict) else 0
        with TemporaryDirectory(dir=self.root, prefix='.batch-') as staging:
            target = Path(staging) / name
            atomic_json(target, payload)
            self._accept(name,target,signature,rows)
        return payload

    def download(self,kind,pct=20):
        name=kind+'.parquet';signature=digest({'kind':kind,'provider':'fuyao'})
        self.tick('下载'+kind,pct);cached=self._existing(name,signature)
        if cached:return cached
        last=-1
        def on_bytes(done,total):
            nonlocal last
            step=min(49,pct+int((25*done/total) if total else 0))
            if step!=last:self.tick('下载'+kind,step);last=step
        with TemporaryDirectory(dir=self.root, prefix='.batch-') as staging:
            target = Path(staging) / name
            with increment_source_recovery.classify_request(name, self.retry_target):
                self.adapter.download(kind,target,on_bytes)
            con=duckdb.connect(':memory:')
            try:rows=con.execute('SELECT count(*) FROM read_parquet(?)',[str(target)]).fetchone()[0]
            finally:con.close()
            if not rows:raise ValueError('下载数据包为空，未确认批次')
            return self._accept(name,target,signature,rows)

    def canonical_json(self,name,payload):atomic_json(self.root/'raw'/name,payload)


def paged(collector,name,path,params=None,pct=55,size=200):
    records=[];page=1;total=None
    while True:
        payload=collector.request(name+f'.page-{page}.json',path,{**(params or {}),'page':page,'size':size},pct)
        batch=response_items(payload);records.extend(batch)
        pagination=payload.get('data',{}).get('pagination',{})
        declared=pagination.get('total')
        if declared is not None:
            if isinstance(declared,bool) or not isinstance(declared,int) or declared<0:raise ValueError('分页总量格式无效')
            if total is not None and total!=declared:raise ValueError('分页期间总量变化，请稍后重试')
            total=declared
        if (total is not None and len(records)>=total) or (total is None and len(batch)<size):break
        if not batch or page>=100:raise ValueError('分页不完整或超出保护上限')
        page+=1
    if total is not None and len(records)!=total:raise ValueError('分页累计条数与来源总量不符')
    result={**payload,'data':{**payload['data'],'item':records,'pagination':{'total':len(records),'pages':page,'complete':True}}}
    collector.canonical_json(name,result)
    return result


def validate_raw(con,table):
    invalid=con.execute(f"SELECT count(*) FROM {table} WHERE thscode IS NULL OR date_ms IS NULL OR adjusted IS DISTINCT FROM 'none' OR interval IS DISTINCT FROM '1d' OR currency IS DISTINCT FROM 'CNY' OR open_price IS NULL OR close_price IS NULL OR high_price IS NULL OR low_price IS NULL OR volume IS NULL OR turnover IS NULL OR NOT isfinite(open_price) OR NOT isfinite(close_price) OR NOT isfinite(high_price) OR NOT isfinite(low_price) OR NOT isfinite(volume) OR NOT isfinite(turnover) OR least(open_price,high_price,low_price,close_price)<=0 OR volume<0 OR turnover<0 OR high_price<greatest(open_price,low_price,close_price) OR low_price>least(open_price,high_price,close_price)").fetchone()[0]
    duplicate=con.execute(f'SELECT count(*)-count(distinct(thscode,date_ms)) FROM {table}').fetchone()[0]
    if invalid or duplicate:raise ValueError(f'原始行情校验失败：无效OHLC/口径{invalid}行，重复键{duplicate}行')


class _MergeCoverage(dict):
    partition_reuse = None
    changed_dates = ()


def merge_daily(incoming,previous,output,start,end,calendar,master,*,unchanged_rows=None):
    previous_paths=previous if isinstance(previous,list) else [previous] if previous else []
    # Bind the proof before any scan, then rehash after the merge. A changing
    # immutable source must never authorize skipping canonical re-encoding.
    previous_sha=tuple(sorted((str(Path(path).resolve()),hash_file(Path(path))) for path in previous_paths))
    con=duckdb.connect(':memory:')
    try:
        con.execute("SET memory_limit='512MB'");con.execute('SET threads=2')
        con.execute('SET preserve_insertion_order=false')
        spill=output.parent/'.duckdb-spill';spill.mkdir(parents=True,exist_ok=True)
        con.execute("SET temp_directory='"+str(spill).replace("'","''")+"'")
        # Keep Parquet scans lazy. Materialising old + merged three-year wide
        # tables in an in-memory database exhausted the fixed memory budget.
        # Incoming keys are unique after validation, so an anti join preserves
        # latest-source priority without ranking the entire retained history.
        con.read_parquet(str(incoming)).filter(f'date_ms>={midnight_ms(start)} AND date_ms<={midnight_ms(end)+86400000-1}').project(RAW_COLUMNS).create_view('incoming')
        validate_raw(con,'incoming')
        if previous:
            con.read_parquet(previous if isinstance(previous,list) else str(previous)).project(RAW_COLUMNS).create_view('old')
            validate_raw(con,'old')
            different='i.open_price<>o.open_price OR i.high_price<>o.high_price OR i.low_price<>o.low_price OR i.close_price<>o.close_price OR i.volume<>o.volume OR i.turnover<>o.turnover'
            overlap,changed,changed_days=con.execute('SELECT count(o.thscode),count(*) FILTER(WHERE o.thscode IS NOT NULL AND ('+different+')),list(DISTINCT i.date_ms) FILTER(WHERE o.thscode IS NULL OR '+different+' OR signbit(i.volume) IS DISTINCT FROM signbit(o.volume) OR signbit(i.turnover) IS DISTINCT FROM signbit(o.turnover)) FROM incoming i LEFT JOIN old o USING(thscode,date_ms)').fetchone()
            con.execute('CREATE VIEW merged_all AS SELECT o.* FROM old o ANTI JOIN incoming i USING(thscode,date_ms) UNION ALL SELECT * FROM incoming')
        else:
            overlap=changed=0;con.execute('CREATE VIEW merged_all AS SELECT * FROM incoming')
        con.table('merged_all').filter(f'date_ms>={midnight_ms(start)} AND date_ms<={midnight_ms(end)+86400000-1}').create_view('merged')
        count,actual_start,actual_end=con.execute('SELECT count(*),min(date_ms),max(date_ms) FROM merged').fetchone()
        if not count or date_ms(actual_start)!=start or date_ms(actual_end)!=end:raise ValueError('行情包尚未覆盖所需起止日，保留旧发布数据')
        # Convert each distinct timestamp once, rather than formatting the same
        # market day for every security in the full-history coverage join.
        # Keep the original timezone expression: daily sources need not encode
        # local midnight, and rounding/range shortcuts would change day identity.
        con.execute("CREATE TEMP TABLE merged_dates AS SELECT date_ms,strftime(to_timestamp(date_ms/1000.0) AT TIME ZONE 'Asia/Shanghai','%Y-%m-%d') AS date FROM (SELECT DISTINCT date_ms FROM merged)")
        actual_dates={date_ms(r[0]) for r in con.execute('SELECT date_ms FROM merged_dates').fetchall()}
        if not set(calendar).issubset(actual_dates):raise ValueError('全市场行情缺少完整市场交易日，不能发布')
        con.register('master_rows',pd.DataFrame([{'thscode':r['thscode'],'list_date':r.get('list_date'),'end_date':r.get('end_date')} for r in master]))
        con.register('calendar_rows',pd.DataFrame({'date':calendar}))
        missing=con.execute("SELECT count(*) FROM master_rows m CROSS JOIN calendar_rows c LEFT JOIN (SELECT b.thscode,d.date FROM merged b JOIN merged_dates d USING(date_ms)) b ON b.thscode=m.thscode AND b.date=c.date WHERE m.list_date IS NOT NULL AND CAST(m.list_date AS VARCHAR)<=c.date AND (m.end_date IS NULL OR CAST(m.end_date AS VARCHAR)>=c.date) AND b.thscode IS NULL").fetchone()[0]
        output.parent.mkdir(parents=True,exist_ok=True)
        write_output = not (unchanged_rows is not None and previous and changed == 0 and count == unchanged_rows)
        if write_output:
            # Parallel Parquet row-group buffers can exhaust the sort budget.
            # Keep the same 512MB, SQL and encoding; serialize only this write.
            write_threads=con.execute("SELECT current_setting('threads')").fetchone()[0]
            con.execute('SET threads=1')
            copy_failed=False
            try:
                con.execute('COPY (SELECT * FROM merged ORDER BY thscode,date_ms) TO ? (FORMAT PARQUET,COMPRESSION ZSTD)',[str(output)])
            except BaseException:
                copy_failed=True
                raise
            finally:
                try:con.execute('SET threads='+str(write_threads))
                except Exception:
                    if not copy_failed:raise
        unknown_identity=[r['thscode'] for r in master if not r.get('list_date')]
        if any(hash_file(Path(path))!=checksum for path,checksum in previous_sha):
            raise ValueError('合并期间历史行情来源发生变化，拒绝发布')
        result=_MergeCoverage({'rows':count,'unexplained_missing':None if unknown_identity else missing,'confirmed_missing_lower_bound':missing,'identity_unknown_count':len(unknown_identity),'identity_unknown_symbols':unknown_identity,'expected_coverage_state':'unknown' if unknown_identity else 'partial','overlap_rows':overlap,'revised_overlap_rows':changed,'derived_file_written':write_output,'missing_classification':'上市日期未知时总缺口不可核验；已知身份中的缺口尚未区分停牌/数据缺失，不填0'})
        if previous:
            result.changed_dates = tuple(sorted({date_ms(value) for value in changed_days or []}))
        if previous and write_output:
            from app.analytics.market_storage import MergePartitionProof
            result.partition_reuse=MergePartitionProof(hash_file(output),previous_sha,tuple(sorted({day[:7] for day in result.changed_dates})))
        return result
    finally:con.close()



def _retained_index(symbol, retained, target):
    if not isinstance(retained,list) or not retained:
        raise ValueError(symbol+'旧指数原始日线缺失，不能用近期数据截短历史')
    rows=[]
    for row in retained:
        if not isinstance(row,dict) or row.get('source')!='fuyao' or row.get('price_basis')!='none':
            raise ValueError(symbol+'旧指数来源或原始价格口径不可核验')
        try:
            day=row['date']
            if day>target:raise ValueError('future')
            rows.append({'thscode':symbol,'date_ms':midnight_ms(day),
                         **{raw:row[field] for raw,field in (('open_price','open'),('high_price','high'),('low_price','low'),('close_price','close'),('volume','volume'),('turnover','amount'))}})
        except (KeyError,TypeError,ValueError):
            raise ValueError(symbol+'旧指数原始日期或OHLC缺失，拒绝合并') from None
    old={'data':{'thscode':symbol,'interval':'1d','item':rows}}
    old_target=max(row['date'] for row in retained)
    old_begin=min(row['date'] for row in retained)
    # Validation also rejects duplicate retained dates and corrupt finite/price values.
    dates = index_dates(old,symbol,old_begin,old_target)
    return old, dates


def _prior_index_reference(generation):
    from app.analytics.market_storage import load_reference, safe_object
    key = generation + '/reference.json'
    with connect() as connection:
        rows = connection.execute("""SELECT DISTINCT a.sha256,a.byte_count FROM snapshot_artifact a
            JOIN dataset_snapshot s ON s.snapshot_id=a.snapshot_id
            WHERE s.module='calendar' AND json_extract(s.lineage_json,'$.market_snapshot_id')=?
              AND a.object_key=?""", (generation, key)).fetchall()
    if len(rows) != 1:
        raise ValueError('缺少唯一已发布指数参考文件SHA，不能用于尾部增量')
    path = safe_object(data_dir(), 'published/' + key)
    body = path.read_bytes()
    checksum, size = rows[0]
    if len(body) != size or sha256(body).hexdigest() != checksum:
        raise ValueError('已发布指数参考文件SHA变化，保留旧代际并等待核验')
    return load_reference(path, document=json.loads(body)), checksum


def _index_retained_begin(symbol, begin, dates, provenance):
    supported = index_history_begin(symbol, begin)
    if symbol != '000688.SH' or supported == begin or dates[0] <= supported:
        return supported
    evidence = provenance.get('indices', {}).get(symbol, {})
    edge = evidence.get('prehistory_not_covered')
    latest = (date.fromisoformat(STAR_PUBLISHED) + timedelta(days=14)).isoformat()
    if (evidence.get('matches_bulk') is True and evidence.get('full_window') is False
            and evidence.get('start') == dates[0] and isinstance(edge, list)
            and len(edge) == 2 and edge[0] <= begin and edge[1] == dates[0] and dates[0] <= latest):
        return dates[0]
    return supported


def index_tail_windows(retained, begin, target, calendar, requested_on, *, provenance=None):
    """Bind each index's own contiguous prefix to a frozen market calendar."""
    earliest_supported = years_before(requested_on, 5)
    windows = {}
    for symbol in INDEX_NAMES:
        _, dates = _retained_index(symbol, retained.get(symbol), target)
        supported_begin = _index_retained_begin(symbol, begin, dates, provenance or {})
        last = dates[-1]
        expected = [day for day in calendar if supported_begin <= day <= last]
        if [day for day in dates if day >= supported_begin] != expected:
            raise ValueError(symbol+'已留存指数存在内部缺口或非交易日报价；先单独核验历史，不能重新请求已验收尾部之前的范围')
        missing = [day for day in calendar if last < day <= target and day >= supported_begin]
        first = missing[0] if missing else None
        if first and first < earliest_supported:
            raise ValueError(symbol+'未验收指数尾部超出来源近五年滚动边界，已发布数据保留')
        windows[symbol] = {'retained_begin': supported_begin, 'last_retained': last,
                           'start': first, 'end': target if first else None,
                           'expected_count': len(missing), 'dates_sha256': digest(missing)}
    return windows


def merge_retained_index(payload,symbol,retained,begin,target,calendar,request_begin,
                         *, plan_version=INDEX_REQUEST_PLAN, retained_generation=None, history_begin=None):
    """Verify merged raw OHLC and preserve the previously accepted prefix."""
    old, dates = _retained_index(symbol, retained, target)
    old_begin, old_target = dates[0], dates[-1]
    rows = response_items(old)
    incoming = []
    if request_begin is not None:
        incoming=response_items(payload)
        observed=index_dates(payload,symbol,request_begin,target)
        expected_suffix=[day for day in calendar if request_begin<=day<=target]
        if observed != expected_suffix:
            raise ValueError(symbol+'近期指数缺少市场交易日，拒绝用旧行掩盖来源缺口')
    else:
        payload = {'code': 0, **old}
    merged={row['date_ms']:row for row in rows if begin<=date_ms(row['date_ms'])<=target}
    merged.update({row['date_ms']:row for row in incoming})
    result={**payload,'data':{**payload['data'],'item':[merged[key] for key in sorted(merged)]},
            'lineage':{'source':'fuyao','price_basis':'none','index_request_plan':plan_version,
                       'retained_start':old_begin,'retained_end':old_target,'refresh_start':request_begin,
                       'refresh_end':target if request_begin is not None else None,
                       'merge':'incoming_daily_revision_wins' if request_begin is not None else 'verified_retained_rows'}}
    if retained_generation is not None:
        result['lineage']['retained_generation'] = retained_generation
    expected = ([day for day in calendar if day >= (history_begin or index_history_begin(symbol, begin))]
                if plan_version == INDEX_TAIL_PLAN else calendar)
    if index_dates(result,symbol,begin,target) != expected:
        raise ValueError(symbol+'合并指数与留存市场日历不一致，拒绝丢失历史')
    return result


def execute_sync(job_id,progress=None):
    with connect() as c:
        row=c.execute('SELECT * FROM job WHERE job_id=?',(job_id,)).fetchone()
        if not row:raise ValueError('同步任务不存在')
        params=json.loads(row['parameters_json']);kind=row['kind'];requested=row['target_date']
    if kind not in ('initialise','increment'):raise ValueError('不是手动初始化或增量任务')
    provider=params.get('source_id') or setting('active_source','fuyao')
    if provider!='fuyao':raise ValueError('当前全市场初始化/增量仅已适配扶摇批量数据；TickFlow可用于个别历史核验，不能冒充全市场快速同步')
    # Recover the frozen plan before credentials/network access. A new increment
    # submission starts only after 17:00. An accepted completion bound is safe
    # to consume later, even if the worker did not yet write its checkpoint.
    collector=Collector(job_id,None,progress)
    plan=collector.state.get('plan')
    has_accepted_bound=kind=='increment' and 'sync_completion_date' in params
    accepted_bound=params.get('sync_completion_date') if has_accepted_bound else None
    if params.get('index_tail_policy') not in (None, INDEX_TAIL_PLAN):
        raise ValueError('指数尾部请求版本无法核验')
    from . import index_tail_groups
    grouped_indices = 'index_tail_batch' in params
    if grouped_indices and (kind != 'increment' or params.get('index_tail_policy') != INDEX_TAIL_PLAN
            or params['index_tail_batch'] != index_tail_groups.INDEX_TAIL_BATCH_VERSION):
        raise ValueError('大盘指数批量增量版本或范围不符')
    if plan:
        if grouped_indices != ('index_groups' in plan):
            raise ValueError('大盘指数批量开关与冻结计划不一致')
        if plan.get('kind')!=kind:raise ValueError('恢复任务检查点类型与任务不符')
        validate_frozen_target(plan.get('target'),now_china())
        frozen_master_request_params(plan)
        if kind=='initialise' and plan.get('window') is not None:resolve_initial_window({'window':plan['window']})
    elif has_accepted_bound:
        validate_frozen_target(accepted_bound,now_china())
    elif kind=='increment':require_new_increment(now_china())
    else:resolve_initial_window(params,for_new_task=True)
    collector.adapter=source_service.client(provider)
    calendar_payload=collector.request('calendar.json','/api/a-share/calendar/trading-days',pct=2)
    source_calendar=sorted({date_ms(r['date_ms']) for r in response_items(calendar_payload)})
    current=get_market();old=current.status()
    verified_reference = None
    reference_sha = None
    if not plan:
        observed_at=now_china()
        safe=accepted_bound if has_accepted_bound else safe_completion_date(observed_at)
        completed=[d for d in source_calendar if d<=safe]
        if not completed:raise ValueError('来源未提供可验证的已收盘交易日')
        target=requested or completed[-1]
        if target not in completed:raise ValueError('请求日尚未到盘后安全时间或不在真实交易日历内')
        if old.get('ready') and target<old['data_end']:raise ValueError('不能用较早目标覆盖已发布业务日')
        if kind=='increment' and not old.get('ready'):raise ValueError('请先手动初始化行情')
        if kind=='increment' and old['data_end']<source_calendar[0]:raise ValueError('漏跑区间已超出来源当前交易日历覆盖；现有发布保留，缺失日期须先取得可核验的历史交易日历')
        window=resolve_initial_window(params)['window'] if kind=='initialise' else 'inherited'
        historical_window=window in ('near-three-years','near-five-years','near-ten-years')
        wanted=window_start(target,window) if historical_window else (date.fromisoformat(target)-timedelta(days=365)).isoformat()
        begin=old['data_begin'] if kind=='increment' else wanted if historical_window else next((d for d in completed if d>=wanted),completed[0])
        if kind=='initialise' and window=='near-one-year' and ((date.fromisoformat(target)-date.fromisoformat(begin)).days<330 or sum(begin<=d<=target for d in completed)<200):raise ValueError('来源交易日历不足近一年，不能冒充完成首次一年初始化')
        plan={'target':target,'begin':begin,'wanted':wanted,'window':window,'kind':kind,'previous_generation':old.get('snapshot_id') if kind=='increment' else None,'previous_end':old.get('data_end') if kind=='increment' else None,'provider':'fuyao','master_request_params':dict(MASTER_REQUEST_PARAMS)}
        if kind == 'increment' and params.get('index_tail_policy') == INDEX_TAIL_PLAN:
            plan['index_request_plan'] = INDEX_TAIL_PLAN
            plan['index_observed_on'] = observed_at.date().isoformat()
            verified_reference, reference_sha = _prior_index_reference(plan['previous_generation'])
            plan['index_reference_sha256'] = reference_sha
            index_calendar = sorted(set(day for day in verified_reference['calendar']+source_calendar if begin <= day <= target))
            plan['index_tail_windows'] = index_tail_windows(
                verified_reference.get('indices', {}), begin, target, index_calendar, plan['index_observed_on'],
                provenance=verified_reference.get('coverage', {}).get('calendar_provenance'))
        elif window=='near-five-years' or (kind=='increment' and current.reference().get('coverage',{}).get('index_request_plan') in (INDEX_REQUEST_PLAN, INDEX_TAIL_PLAN)):
            plan['index_request_plan']=INDEX_REQUEST_PLAN
            # Fuyao's five-year request limit rolls with the acquisition date.
            # Keep the target window intact for the calendar coverage check.
            plan['index_request_begin']=max(wanted,window_start(observed_at.date().isoformat(),window)) if kind=='initialise' else max(begin,source_calendar[0])
        plan['completion_cutoff']='17:00 Asia/Shanghai'
        if grouped_indices:
            plan['index_groups'] = index_tail_groups.groups(plan['index_tail_windows'])
        plan['storage_layout']='market-partitions-v1'
        collector.state['plan']=plan;atomic_json(collector.state_path,collector.state)
    target,begin=plan['target'],plan['begin']
    if increment_source_recovery.enabled(kind, params):
        collector.retry_target = target
    if old.get('ready') and old['data_end']>target:raise ValueError('恢复任务目标早于当前发布水位，请手动新建增量')
    prior=MarketData(data_dir(),plan['previous_generation']) if plan['previous_generation'] else None
    # A checkpoint predating window metadata is a frozen one-year plan. Never
    # reinterpret its accepted request signatures using the new default.
    historical_initial=kind=='initialise' and plan.get('window') in ('near-three-years','near-five-years','near-ten-years')
    tail_windows = {}
    if plan.get('index_request_plan') == INDEX_TAIL_PLAN:
        if kind != 'increment' or prior is None or prior.status().get('data_end') != plan['previous_end']:
            raise ValueError('指数尾部计划缺少匹配的已发布代际')
        if verified_reference is None:
            verified_reference, reference_sha = _prior_index_reference(plan['previous_generation'])
        if reference_sha != plan.get('index_reference_sha256'):
            raise ValueError('指数前缀来源SHA与冻结计划不一致')
    archived_calendar = (verified_reference['calendar'] if verified_reference is not None
                         else prior.calendar() if prior else [])
    cal=sorted(set(d for d in source_calendar+archived_calendar if begin<=d<=target))
    if plan.get('index_request_plan') == INDEX_TAIL_PLAN:
        tail_windows = index_tail_windows(verified_reference.get('indices', {}), begin, target, cal,
                                          plan['index_observed_on'],
                                          provenance=verified_reference.get('coverage', {}).get('calendar_provenance'))
        if plan.get('index_tail_windows') != tail_windows:
            raise ValueError('指数尾部冻结范围与已核验交易日历不一致')
        if grouped_indices and plan.get('index_groups') != index_tail_groups.groups(tail_windows):
            raise ValueError('大盘指数分组与冻结尾部不一致')
    elif grouped_indices:
        raise ValueError('大盘指数分组缺少已验收尾部')
    master_params=frozen_master_request_params(plan)
    master_payload=collector.request('master.json','/api/meta/tickers/list',master_params,5)
    master=response_items(master_payload)
    if not master or len(master)>=10000:raise ValueError('证券代码表为空或达到分页上限，不能当完整名单')
    symbols=[row.get('thscode') for row in master]
    if any(not isinstance(symbol,str) or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)',symbol) for symbol in symbols) or len(set(symbols))!=len(symbols):raise ValueError('证券目录有无效或重复代码，拒绝发布')
    from app.services.security_identity import recover_listing_dates
    prior_reference = (verified_reference if verified_reference is not None
                       else (prior or current).reference() if old.get('ready') else {})
    prior_master=prior_reference.get('master',{})
    master,inherited_dates=recover_listing_dates(master,prior_master,plan.get('previous_generation') or old.get('snapshot_id'))
    canonical_master={**master_payload,'data':{**master_payload['data'],'item':master},'identity_lineage':{'inherited_listing_dates':inherited_dates,'raw_evidence':'accepted/master.json','master_request_params':master_params}}
    if plan.get('storage_layout') != 'market-partitions-v1':collector.canonical_json('fuyao_stock_master.json',canonical_master)
    prior_symbols={symbol for symbol,row in prior_master.items() if row.get('kind')=='stock'}
    identity_changed=set(symbols)!=prior_symbols or any(any(row.get(key)!=prior_master.get(row['thscode'],{}).get(key) for key in ('name','list_date','end_date','exchange','asset_type')) for row in master)
    downloaded=collector.download('daily-k-10d' if prior else 'daily-k',12)
    if prior:
        con=duckdb.connect(':memory:')
        try:incoming_dates={date_ms(r[0]) for r in con.execute('SELECT DISTINCT date_ms FROM read_parquet(?)',[str(downloaded)]).fetchall()}
        finally:con.close()
        needed={d for d in cal if d>plan['previous_end']}
        if not needed.issubset(incoming_dates):downloaded=collector.download('daily-k',20)
    index_payloads={}
    index_receipts=[]
    def collect_indices(index_window_begin,pct):
        tail = prior is not None and plan.get('index_request_plan') == INDEX_TAIL_PLAN
        previous_indices = prior_reference.get('indices', {}) if prior else {}
        grouped = {}
        if tail and grouped_indices:
            grouped, receipts = index_tail_groups.collect(collector, plan['index_groups'], pct)
            index_receipts.extend(receipts)
        for i,symbol in enumerate(INDEX_NAMES):
            bounded=plan.get('index_request_plan')==INDEX_REQUEST_PLAN
            requested_start = (tail_windows[symbol]['start'] if tail else
                               plan['index_request_begin'] if bounded else index_window_begin)
            effective_begin = index_history_begin(symbol, requested_start) if requested_start else None
            payload = grouped.get(symbol)
            if effective_begin and payload is None:
                index_begin = (date.fromisoformat(effective_begin)-timedelta(days=140)).isoformat() if symbol=='000001.SH' and not (tail or bounded) else effective_begin
                payload=collector.request('index-'+symbol+'.json','/api/a-share-index/prices/historical',{'thscode':symbol,'interval':'1d','start':midnight_ms(index_begin),'end':midnight_ms(target)+86400000-1},pct+i)
            if (tail or bounded) and prior:
                payload=merge_retained_index(payload,symbol,previous_indices.get(symbol),begin,target,cal,effective_begin,
                                             plan_version=plan['index_request_plan'],
                                             retained_generation=plan['previous_generation'] if tail else None,
                                             history_begin=tail_windows[symbol]['retained_begin'] if tail else None)
            else:
                observed=index_dates(payload,symbol,effective_begin,target,index_begin)
                if bounded and observed != [day for day in cal if effective_begin<=day<=target] and not historical_initial:
                    raise ValueError(symbol+'指数来源与目标交易日期不一致')
            collector.canonical_json('fuyao_index_year_'+symbol.replace('.','_')+'.json',payload)
            index_payloads[symbol]=payload
    calendar_provenance=None
    if historical_initial:
        # Use frozen wanted rather than the later first market day for stable
        # request signatures when a paused task resumes after date validation.
        wanted=plan['wanted']
        collect_indices(wanted,44)
        years=resolve_initial_window({'window':plan['window']})['years']
        collector.tick(f'交叉核验近{years}年交易日期：全市场包、长历史指数、科创可用后缀、近期官方日历',49)
        bounded=plan.get('index_request_plan')==INDEX_REQUEST_PLAN
        cal,calendar_provenance=validate_history_calendar(
            downloaded,wanted,target,index_payloads,source_calendar,years=years,
            index_prewarm_days=0 if bounded else 140,
            index_request_begin=plan['index_request_begin'] if bounded else None,
        )
        begin=cal[0]
        if plan.get('calendar_verified') and (plan['begin']!=begin or plan.get('calendar_provenance')!=calendar_provenance):raise ValueError('已确认历史日历或来源依据变化，拒绝改变恢复任务窗口')
        plan.update(begin=begin,calendar_verified=True,calendar_provenance=calendar_provenance)
        collector.state['plan']=plan;atomic_json(collector.state_path,collector.state)
    elif prior:
        prior_provenance=prior.reference().get('coverage',{}).get('calendar_provenance')
        if prior_provenance:
            calendar_provenance={**prior_provenance,'recent_extension':{'previous_generation':plan['previous_generation'],'previous_end':plan['previous_end'],'end':target,'official_calendar_start':source_calendar[0],'official_calendar_end':source_calendar[-1],'appended_dates':[d for d in cal if d>plan['previous_end']]},'retained_calendar_count':len(cal),'retained_calendar_sha256':digest(cal)}
    lineage={'source':'fuyao','merged_verified_calendar':True,'previous_generation':plan['previous_generation']}
    if calendar_provenance:lineage.update(calendar_provenance=calendar_provenance,official_history=calendar_provenance.get('official_history',False))
    canonical_calendar={'code':0,'data':{'item':[{'date_ms':midnight_ms(d),'date':d.replace('-','')} for d in cal]},'lineage':lineage}
    if plan.get('storage_layout') != 'market-partitions-v1':collector.canonical_json('fuyao_calendar_year.json',canonical_calendar)
    previous=prior.parquet_input('raw-daily.parquet') if prior else None
    collector.tick('校验、合并历史行情与重叠修订',50)
    unchanged_rows = prior.status()['rows'] if prior and plan.get('storage_layout') == 'market-partitions-v1' and target == plan['previous_end'] and not identity_changed else None
    coverage=merge_daily(downloaded,previous,collector.root/'year.parquet',begin,target,cal,master,unchanged_rows=unchanged_rows)
    coverage['master_request_params']=master_params
    coverage['inherited_listing_dates']=len(inherited_dates)
    if prior and params.get('pool_history_version'):
        prior_status=prior.status()
        coverage['limit_pool_quote_delta']={
            'previous_snapshot':prior_status['snapshot_id'],
            'previous_begin':max(begin,prior_status['data_begin']),
            'previous_end':prior_status['data_end'],
            'same_stock_directory':set(symbols)==prior_symbols,
            'changed_dates':list(coverage.changed_dates),
        }
    if calendar_provenance:coverage['calendar_provenance']=calendar_provenance
    if plan.get('index_request_plan') in (INDEX_REQUEST_PLAN, INDEX_TAIL_PLAN):
        coverage['index_request_plan']=plan['index_request_plan']
    if plan.get('index_request_plan') == INDEX_TAIL_PLAN:
        coverage['index_tail_windows'] = tail_windows
        coverage['index_tail_reference_sha256'] = plan['index_reference_sha256']
        if grouped_indices:
            coverage['index_tail_batches'] = index_receipts
    coverage['initial_window']=prior.reference().get('coverage',{}).get('initial_window','inherited') if prior else plan.get('window','near-one-year')
    if kind=='increment':
        new_dates=[value for value in cal if plan['previous_end']<value<=target]
        coverage['increment_new_trade_dates']=new_dates
        coverage['event_supplement_target_dates']=[target]
        coverage['intermediate_event_gap_dates']=new_dates[:-1]
        coverage['event_supplement_scope']='每日增量自动补目标日封板与资金；若漏跑多个交易日，中间事件日仍未知，可手动补缺；不重复首次全年统计回补'
        if new_dates[:-1]:collector.tick(f'行情已补{len(new_dates)}个交易日；中间{len(new_dates)-1}日事件仍未知，随后仅自动补目标日',51)
    if (prior and target==plan['previous_end'] and coverage['revised_overlap_rows']==0
            and coverage['rows']==prior.status()['rows'] and not identity_changed
            and not any(window['start'] for window in tail_windows.values())):
        finish(job_id,'no_change','目标交易日行情已留存，重叠窗口无修订；本次未刷新题材成员和研究资料')
        return {'status':'no_change','quality':prior.status().get('quality','partial'),'message':'已有当日行情且重叠无修订；题材/研究资料需单独手动刷新','coverage':coverage,'data_status':prior.status()}
    if plan.get('storage_layout') == 'market-partitions-v1':
        collector.canonical_json('fuyao_stock_master.json',canonical_master)
        collector.canonical_json('fuyao_calendar_year.json',canonical_calendar)
    actions=collector.download('adjustment-factors',52)
    shutil.copyfile(actions,collector.root/'raw/fuyao_bulk_adjustments.parquet')
    if not index_payloads:collect_indices(begin,55)
    if index_receipts:
        codes = sum(len(r['codes']) for r in index_receipts)
        collector.tick(f'大盘指数已核对 {codes} 个代码，共用 {len(index_receipts)} 份批量原件',59)
    for name,tag in [('fuyao_concept_catalog.json','cn_concept'),('fuyao_industry_catalog.json','industry')]:
        payload=collector.request(name,'/api/a-share-index/catalog/ths-index-list',{'tag':tag},60)
        if not response_items(payload):raise ValueError('题材/行业目录为空')
        collector.canonical_json(name,payload)
    topic_specs=[]
    topic_base=prior or current
    prior_topics=topic_base.topics_data()
    if prior_topics:
        for topic in prior_topics:
            code=topic['topic_code'];file='members-'+code+'.json'
            collector.canonical_json(file,{'code':0,'data':{'item':[{'thscode':symbol} for symbol in topic['instrument_ids']]},'lineage':{'copied_from_snapshot':topic_base.status().get('snapshot_id'),'observed_date':topic.get('observed_date')}})
            topic_specs.append({'file':file,'topic_code':code,'name':topic['name'],'kind':topic.get('kind','industry' if code.startswith(('881','884')) else 'concept'),'observed_date':topic.get('observed_date'),'complete':topic.get('members_complete',False)})
    else:
        for suffix,(code,name) in MEMBERS.items():
            file='fuyao_members_'+suffix+'.json'
            payload=collector.request(file,'/api/a-share-index/constituents/ths-stock-list',{'thscode':code},65)
            if not response_items(payload):raise ValueError(name+'题材成员为空')
            collector.canonical_json(file,payload);topic_specs.append({'file':file,'topic_code':code,'name':name,'kind':'industry' if code.startswith(('881','884')) else 'concept','observed_date':collector.state['files'][file]['observed_at'][:10],'complete':True})
    for name,endpoint in [('fuyao_limitup_latest.json','limit-up-pool'),('fuyao_limitdown_latest.json','limit-down-pool'),('fuyao_breakpool_latest.json','limit-break-pool')]:
        paged(collector,name,'/api/a-share/special-data/'+endpoint,{'date_ms':midnight_ms(target)},68)
    ladder=collector.request('ladder.json','/api/a-share/special-data/limit-up-ladder',pct=72)
    if target not in [r.get('date') for r in response_items(ladder)]:raise ValueError('连板梯队不含目标交易日，不能把当前梯队冒充历史')
    collector.canonical_json('fuyao_ladder_30d.json',ladder)
    from .close_plan import PLAN as split_plan
    if params.get('close_plan') == split_plan:
        # Never date an absent supplier observation. Evening checks have their own receipts.
        abnormal_observed = None
    else:
        paged(collector,'fuyao_abnormal_current.json','/api/a-share/special-data/abnormal-monitor-list',{'state':'current'},73,size=30)
        abnormal_observed=collector.state['files']['fuyao_abnormal_current.json.page-1.json']['observed_at']
    sector_codes=list(dict.fromkeys(t['topic_code'] for t in topic_specs))
    sector_items=[]
    for offset in range(0,len(sector_codes),50):
        sectors=collector.request('sectors-'+str(offset)+'.json','/api/a-share-index/prices/snapshot',{'thscodes':','.join(sector_codes[offset:offset+50])},74)
        sector_items.extend(response_items(sectors))
    actual_sector_codes={r.get('thscode') for r in sector_items}
    coverage.update(sector_expected=len(sector_codes),sector_observed=len(actual_sector_codes),sector_missing_codes=sorted(set(sector_codes)-actual_sector_codes))
    collector.canonical_json('fuyao_sectors_snapshot_sample.json',{'code':0,'data':{'item':sector_items,'total':len(sector_items)},'coverage':{'requested':len(sector_codes),'observed':len(actual_sector_codes)}})
    # Pool envelopes only expose fetch time. Verify symbol prices against the requested day.
    con=duckdb.connect(':memory:')
    try:
        closes=dict(con.execute('SELECT thscode,close_price FROM read_parquet(?) WHERE date_ms=?',[str(collector.root/'year.parquet'),midnight_ms(target)]).fetchall())
        quarantine_counts={}
        for name in ('fuyao_limitup_latest.json','fuyao_limitdown_latest.json','fuyao_breakpool_latest.json'):
            body=json.loads((collector.root/'raw'/name).read_text());pool=response_items(body);verified=[];quarantine=[]
            for stock in pool:
                symbol=stock.get('thscode');price=stock.get('last_price')
                if not isinstance(symbol,str) or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)',symbol.upper()):quarantine.append({'record':stock,'reason':'缺少可核对的历史证券代码；禁止按当前名称猜测'});continue
                symbol=symbol.upper()
                if symbol not in closes:quarantine.append({'record':stock,'reason':'请求交易日缺少该证券报价，不能验证事件价格'});continue
                if isinstance(price,bool) or not isinstance(price,(int,float)) or not isfinite(price):quarantine.append({'record':stock,'reason':'事件价格无有效数值，不能核对请求日'});continue
                if abs(price-closes[symbol])>.011:raise ValueError('涨跌停/炸板池价格与请求交易日收盘不符，拒绝发布')
                verified.append({**stock,'thscode':symbol})
            if quarantine:
                body['data']['item']=verified;body['data']['quarantine']=quarantine
                body['data'].setdefault('pagination',{})['complete']=False
                collector.canonical_json(name,body)
            quarantine_counts[name]=len(quarantine)
        coverage['pool_quarantine_counts']=quarantine_counts
    finally:con.close()
    if 'collected_at' not in collector.state:
        collector.state['collected_at']=now_china().isoformat();atomic_json(collector.state_path,collector.state)
    # Preserve retained event days from the actual currently-published generation.
    # Unknown modules are omitted, never converted into proven empty pools.
    previous_reference=current.reference() if old.get('ready') else {}
    event_history=dict(previous_reference.get('pool_history',{}))
    old_pool_day=previous_reference.get('pool_trade_date')
    if old_pool_day:
        previous_pools={key:previous_reference[key] for key in ('limitup','limitdown','breakpool') if key in previous_reference}
        previous_pools.update(source='fuyao',fetched_at=previous_reference.get('pool_fetched_at'),coverage=previous_reference.get('pool_coverage',{}),quarantine=previous_reference.get('pool_quarantine',{}))
        event_history.setdefault(old_pool_day,previous_pools)
    event_history[target]={key:response_items(json.loads((collector.root/'raw'/file).read_text())) for key,file in [('limitup','fuyao_limitup_latest.json'),('limitdown','fuyao_limitdown_latest.json'),('breakpool','fuyao_breakpool_latest.json')]}
    event_history[target].update(source='fuyao',fetched_at=collector.state['collected_at'])
    event_history[target]['coverage']={key:pool_coverage(json.loads((collector.root/'raw'/file).read_text())) for key,file in [('limitup','fuyao_limitup_latest.json'),('limitdown','fuyao_limitdown_latest.json'),('breakpool','fuyao_breakpool_latest.json')]}
    event_history[target]['quarantine']={key:json.loads((collector.root/'raw'/file).read_text()).get('data',{}).get('quarantine',[]) for key,file in [('limitup','fuyao_limitup_latest.json'),('limitdown','fuyao_limitdown_latest.json'),('breakpool','fuyao_breakpool_latest.json')]}
    atomic_json(collector.root/'raw/fuyao_pool_history.json',event_history)
    missing_notice=(f"{coverage['identity_unknown_count']}只证券上市日期未知，总预期记录缺口待核验；已知身份中至少{coverage['confirmed_missing_lower_bound']}条缺口未分类。" if coverage['identity_unknown_count'] else f"{coverage['unexplained_missing']}条预期记录缺口未分类（可能包括停牌）；不填0、不判定全市场历史完整。")
    warnings=[missing_notice,'退市/历史ST身份、完整历史题材和换手率覆盖不足。','原始未复权价格；公司行动附近技术指标重启预热，未经验证不伪造完整复权。',f"当前留存{len(topic_specs)}组题材成员，各组观察日独立；板块快照{coverage['sector_observed']}/{coverage['sector_expected']}组，不冒称未采集板块的全市场排名。",'异动监控是本次抓取的current标签，非历史正式监管披露；监管原文与盘中资金时序未随本任务取得。']
    if not abnormal_observed:
        warnings[-1] = '供应商异动名单由晚间计划独立核验，交易所监管原文未接入。'
    if calendar_provenance and calendar_provenance.get('basis')=='source_derived_cross_checked':warnings.append('较早交易日期由全市场行情包与长历史指数交叉推导，科创50仅核验可用后缀，近期与官方日历一致；不冒称交易所官方完整历史日历。')
    if coverage['revised_overlap_rows']:warnings.append(f"重叠窗口{coverage['revised_overlap_rows']}条源修订已生成新版本，旧快照保留。")
    if sum(coverage.get('pool_quarantine_counts',{}).values()):warnings.append('事件池存在身份或价格缺失记录已隔离；未知不等于未涨停，详见pool_quarantine。')
    sector_observed=[collector.state['files'][f'sectors-{offset}.json']['observed_at'] for offset in range(0,len(sector_codes),50)]
    bundle={'source':'fuyao','price_basis':'none','daily_file':'year.parquet','collected_at':collector.state['collected_at'],'pool_trade_date':target,'pool_history_file':'fuyao_pool_history.json','abnormal_observed_date':str(abnormal_observed)[:10] if abnormal_observed else None,'abnormal_fetched_at':abnormal_observed,'sectors_snapshot_observed_at':max(sector_observed) if sector_observed else None,'sectors_snapshot_date_semantics':'current_unverified_trade_date','quality_warnings':warnings,'unexplained_missing':coverage['unexplained_missing'],'coverage':coverage,'topic_files':topic_specs,'topic_coverage':f'{len(topic_specs)}组已请求或复用的真实当前成员，各组采集日独立；不是全题材历史成员库'}
    if plan.get('storage_layout'):bundle['storage_layout']=plan['storage_layout']
    atomic_json(collector.root/'bundle.json',bundle)
    collector.tick('发布前核验数据包',76)
    validate_frozen_target(target,now_china())
    reuse=getattr(coverage,'partition_reuse',None)
    worker_timing.mark('before_import')
    status=MarketData(data_dir()).import_audit(collector.root,lambda stage,pct:collector.tick(stage,76+int(pct*.05)),**({'partition_reuse':reuse} if reuse is not None else {}))
    collector.tick('登记并原子切换全部模块',81)
    validate_frozen_target(target,now_china())
    worker_timing.mark('before_publish')
    registration=register_market(status,job_id,lambda stage,pct:collector.tick(stage,pct))
    worker_timing.mark('registered')
    from app.services.market_derived_cleanup import release_after_publication
    cleanup=release_after_publication(job_id,collector.root,status,collector.state,source_kind='sync')
    return {'status':'partial','quality':'partial','message':'真实同步已发布；缺口与功能覆盖见数据质量','data_status':status,'registration':registration,'coverage':coverage,'derived_cleanup':cleanup}
