"""Worker-written, evidence-backed core reminders; HTTP is SQLite-only.

A notification is a dated observation or a sampling clue, never an order or a
confirmation that an old adjusted-price structure has repaired.
"""
from datetime import datetime
import json

from fastapi import HTTPException
from app.core import connect, digest, dumps, new_id, now_ms
from app.services import core_observation as domain
from app.services import core_observation_sampling as sampling
from app.services.increment_access import require_business_unlocked
from app.services.noon_collection import CHINA

VERSION = 'core-observation-alerts-v1'
RISK_STAGES = {'negative_feedback', 'ebb', 'archived'}
MAX_NEW_BATCHES = 8
MEMBERSHIP_FORMAT = 'core-observation-membership-v2'
RECONCILE_WINDOW_MS = 5 * 60 * 1000
MAX_RECONCILE_EVENTS = 4096


def now_china():
    return sampling.now_china()


def _load(c, key, default=None):
    row = c.execute('SELECT value_json FROM core_observation_alert_state WHERE key=?', (key,)).fetchone()
    return json.loads(row[0]) if row else default


def _save(c, key, value, stamp):
    encoded = dumps(value)
    if len(encoded.encode()) > 262144:
        raise ValueError('核心提醒工作状态超过有界容量')
    c.execute('''INSERT INTO core_observation_alert_state VALUES(?,?,?) ON CONFLICT(key) DO UPDATE
        SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms
        WHERE core_observation_alert_state.value_json<>excluded.value_json''', (key,encoded,stamp))


def _record(c, day, event, *, source_key, stamp, candidate=None):
    evidence = event.get('evidence') or {}
    watch = event.get('watch_next') or []
    if not isinstance(evidence, dict) or not isinstance(watch, list):
        raise ValueError('核心提醒证据或后续条件无效')
    if (len(dumps(evidence).encode()) > 32768 or len(dumps(watch).encode()) > 8192
            or not all(isinstance(s,str) and s.strip() for s in watch)):
        raise ValueError('核心提醒证据超过容量或条件不完整')
    candidate = candidate or {}
    c.execute('''INSERT INTO core_observation_alert_event(event_id,trade_date,candidate_id,instrument_id,
        name,type,severity,title,detail,watch_next_json,evidence_json,source_key,dedupe_key,observed_at_ms,created_at_ms)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING''',
        (new_id('core-alert'),day,candidate.get('candidate_id'),candidate.get('instrument_id'),candidate.get('name',''),
         event['type'],event['severity'],event['title'],event['detail'],dumps(watch),dumps(evidence),source_key,
         event['dedupe_key'],stamp,stamp))


def _item(row):
    value = dict(row)
    value['watch_next'] = json.loads(value.pop('watch_next_json'))
    value['evidence'] = json.loads(value.pop('evidence_json'))
    value['evidence_strength'] = value['evidence'].get('evidence_strength')
    value['read_at_ms'] = value['read_at_ms'] or 0
    value['unread'] = value['read_at_ms'] == 0
    return value


def _read(day, limit, *, summary=False):
    observed = now_china().astimezone(CHINA)
    current = observed.date().isoformat()
    selected = domain.valid_day(day) if day is not None else current
    with connect() as c:
        c.execute('BEGIN')
        meta = _load(c, 'meta')
        health = _health(c, observed)
        # A restored copy has no new delivery stream until its worker has
        # baselined retained records; GET must not create that authority.
        if summary and meta is None:
            counts = (0,0,0);rows = []
        else:
            counts = c.execute('''SELECT count(*),coalesce(sum(a.event_id IS NULL),0),coalesce(max(e.sequence),0)
                FROM core_observation_alert_event e LEFT JOIN core_observation_alert_read a USING(event_id)
                WHERE e.trade_date=?''', (selected,)).fetchone()
            rows = c.execute('''SELECT e.*,a.read_at_ms FROM core_observation_alert_event e
                LEFT JOIN core_observation_alert_read a USING(event_id) WHERE e.trade_date=?
                ORDER BY e.sequence DESC LIMIT ?''', (selected,limit)).fetchall()
        superseded = {}
        if rows:
            ids=[r['event_id'] for r in rows]
            corrections=c.execute('''SELECT e.event_id,e.title,e.detail,e.trade_date AS date,e.observed_at_ms,j.value AS superseded_id
                FROM core_observation_alert_event e,json_each(e.evidence_json,'$.supersedes_event_ids') j
                WHERE e.trade_date>=? AND e.trade_date<=? AND e.observed_at_ms<=? AND e.type='membership_reconciled'
                AND j.value IN ('''+','.join('?' for _ in ids)+''')
                ORDER BY e.sequence DESC''',(selected,current,int(observed.timestamp()*1000),*ids)).fetchall()
            for row in corrections:
                superseded.setdefault(row['superseded_id'],{k:row[k] for k in ('event_id','title','detail','date','observed_at_ms')})
    items=[_item(r) for r in rows]
    for item in items:
        if item['event_id'] in superseded:
            item['superseded_by']=superseded[item['event_id']]
    return {'date':selected,'today':current,'server_now_ms':int(observed.timestamp()*1000),
        'stream_id':meta.get('stream_id') if meta else None,'latest_sequence':counts[2],
        'total':counts[0],'unread_count':counts[1],'items':items, 'health':health}


def read_events(day=None, limit=100):
    if type(limit) is not int or not 1<=limit<=200:
        raise HTTPException(422,'核心提醒列表数量须为1至200')
    return _read(day,limit)


def read_summary():
    return _read(None,5,summary=True)


def mark_read(payload):
    ids = payload.get('event_ids') if isinstance(payload,dict) and set(payload)=={'event_ids'} else None
    if (not isinstance(ids,list) or not 1<=len(ids)<=100
            or any(not isinstance(i,str) or not 1<=len(i)<=128 for i in ids)):
        raise HTTPException(422,'请明确指定1至100条核心提醒为已读')
    result = {'updated':0,'already_read':0,'missing':0}
    with connect() as c:
        c.execute('BEGIN IMMEDIATE');require_business_unlocked(c)
        for identifier in dict.fromkeys(ids):
            if not c.execute('SELECT 1 FROM core_observation_alert_event WHERE event_id=?',(identifier,)).fetchone():
                result['missing']+=1;continue
            changed = c.execute('INSERT INTO core_observation_alert_read SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM core_observation_alert_read WHERE event_id=?)',
                (identifier,now_ms(),identifier)).rowcount
            result['updated' if changed else 'already_read']+=1
    return result


def _focused(row):
    return row.get('system_observation_priority',row.get('observation_priority'))=='focus' and row['lifecycle'] not in RISK_STAGES


def _member(row):
    value = {k:row.get(k) for k in ('candidate_id','instrument_id','name','revision','lifecycle','observation_priority','system_observation_priority')}
    value['automation'] = {'basis_date':(row.get('attention_assessment') or row.get('automation') or {}).get('basis_date')}
    state=(row.get('attention_assessment') or {}).get('state') or 'insufficient'
    value.update(assessment_state=state,attention_state=state)
    return value


def _resolved_members(previous,pool):
    current={p['candidate_id']:_member(p) for p in pool}
    for identifier,new in current.items():
        old=previous.get(identifier)
        explicit_divergence=old and new['lifecycle']=='divergence' and old['lifecycle']!='divergence'
        if new['assessment_state']=='insufficient' and new['lifecycle'] not in RISK_STAGES and not explicit_divergence:
            # A rebuild/data gap is not negative price evidence. Hold only an
            # existing qualification; an unassessed new manual identity stays
            # outside focus until its own system assessment is ready.
            new['system_observation_priority']='focus' if old and _focused(old) else 'retained'
            new['priority_held']=bool(old and _focused(old))
            if old:
                new['automation']={'basis_date':(old.get('automation') or {}).get('basis_date')}
    return current


def _membership(c, day, stamp, previous, pool):
    current = _resolved_members(previous,pool)
    for identifier,new in current.items():
        old = previous.get(identifier)
        if old and old==new:
            continue
        kind = None
        if (old is None or not _focused(old)) and _focused(new):kind='core_joined'
        elif old and new['lifecycle']=='archived' and old['lifecycle']!='archived':kind='core_exited'
        elif old and ((_focused(old) and not _focused(new)) or
                (_focused(new) and new['lifecycle']=='divergence' and old['lifecycle']!='divergence')):kind='core_downgraded'
        if kind:
            label = {'core_joined':'纳入核心观察','core_downgraded':'观察优先级降低','core_exited':'退出重点，保留档案'}[kind]
            basis = (new.get('automation') or {}).get('basis_date')
            detail = f'{new["name"]}的当前研究档案已更新为“{label}”。'
            if basis:detail += f'研究依据日为{basis}，此为名单/阶段变化，不表示当日盘中行情已确认。'
            else:detail += '此为已知研究档案的变化，不表示价格条件或买点已成立。'
            event = {'type':kind,'severity':'info' if kind=='core_joined' else 'risk','title':f'{new["name"]} · {label}',
                'detail':detail,'watch_next':['查看系统给出的修复、风险和下一核验条件；退出或降级不删除原失败记录。'],
                'evidence':{'basis_date':basis,'observed_at_ms':stamp,'source_label':'核心观察档案修订',
                    'previous':{k:old.get(k) for k in ('revision','lifecycle','observation_priority','system_observation_priority','assessment_state')} if old else None,
                    'current':{k:new.get(k) for k in ('revision','lifecycle','observation_priority','system_observation_priority','assessment_state')}},
                'dedupe_key':f'membership:{identifier}:{digest(new)}:{kind}'}
            _record(c,day,event,source_key=f'candidate:{identifier}:{new["revision"]}',stamp=stamp,candidate=new)
    return current


def _reconcile_legacy_membership(c,day,stamp,meta):
    """Append a dated correction for provable old-format rebuild noise only.

    The old event/read ledgers remain immutable. A null basis plus exactly
    unchanged research fields cannot establish a price downgrade. A following
    automatic rejoin is redundant only if its predecessor matches that old
    decision and a prior focus join exists without intervening genuine risk.
    """
    rows=c.execute('''SELECT * FROM core_observation_alert_event WHERE trade_date<=?
        AND created_at_ms>=? ORDER BY sequence DESC LIMIT ?''',
        (day,meta['initialized_at_ms'],MAX_RECONCILE_EVENTS)).fetchall()
    events=[];already=set()
    for row in reversed(rows):
        item=dict(row)
        try:item['evidence']=json.loads(item['evidence_json'])
        except (TypeError,ValueError):continue
        if item['type']=='membership_reconciled':
            already.update(item['evidence'].get('supersedes_event_ids') or [])
        events.append(item)
    def unsupported_down(item):
        ev=item['evidence'];before=ev.get('previous');after=ev.get('current')
        return (item['type']=='core_downgraded' and 'basis_date' in ev and ev['basis_date'] is None
            and set(ev)<= {'basis_date','observed_at_ms','source_label','previous','current'}
            and isinstance(before,dict) and before==after
            and {'revision','lifecycle','observation_priority'}<=set(before)
            and type(before['revision']) is int and before['revision']>0
            and before['lifecycle'] not in RISK_STAGES
            and item.get('candidate_id') and item.get('instrument_id'))
    bad={item['event_id']:item for item in events if unsupported_down(item)}
    supersedes={identifier:'null_basis_unchanged_research' for identifier in bad}
    for index,item in enumerate(events):
        if item['type']!='core_joined':continue
        ev=item['evidence'];before=ev.get('previous');after=ev.get('current')
        if not isinstance(before,dict) or not isinstance(after,dict) or after.get('lifecycle') in RISK_STAGES:
            continue
        prior=events[:index]
        matching=[old for old in prior if old['event_id'] in bad
            and old['candidate_id']==item['candidate_id'] and old['instrument_id']==item['instrument_id']
            and old['trade_date']==item['trade_date']
            and old['evidence']['current']==before and before.get('observation_priority')=='focus'
            and 0<=item['observed_at_ms']-old['observed_at_ms']<=RECONCILE_WINDOW_MS]
        if not matching:continue
        down=matching[-1]
        previous_joins=[old for old in prior if old['type']=='core_joined'
            and old['candidate_id']==item['candidate_id'] and old['instrument_id']==item['instrument_id']
            and old['sequence']<down['sequence']
            and (old['evidence'].get('current') or {}).get('observation_priority')=='focus']
        if not previous_joins:continue
        previous_join=previous_joins[-1]
        if any(old['candidate_id']==item['candidate_id'] and previous_join['sequence']<old['sequence']<item['sequence']
               and old['event_id'] not in bad and (old['type']=='core_exited' or old['severity']=='risk') for old in prior):
            continue
        supersedes[item['event_id']]='rebuild_rejoin_matching_existing_focus'
    pairs=[(identifier,reason) for identifier,reason in supersedes.items() if identifier not in already]
    # At most 100 references per correction keeps evidence well inside 32KiB.
    for offset in range(0,len(pairs),100):
        group=pairs[offset:offset+100];ids=[identifier for identifier,_ in group]
        event={'type':'membership_reconciled','severity':'data','title':'名单提醒已重新核验',
            'detail':'旧版在系统资料重算期间记录了缺少依据日、研究修订未变的临时降级；相关重复纳入一并更正。原提醒与阅读记录继续保留，当前候选、分歧或风险仍按最新有据评估分别显示；此说明不把对象重新认证为重点。',
            'watch_next':['查看当前系统评估及其依据日；已更正的旧名单提示不作为行情转弱或新加入的证据。'],
            'evidence':{'stream_id':meta['stream_id'],'basis_date':None,'observed_at_ms':stamp,
                'supersedes_event_ids':ids,'correction_reasons':dict(group),
                'supersedes_event_dates':{item['event_id']:item['trade_date'] for item in events if item['event_id'] in ids},
                'source_label':'同一提醒流的旧格式名单证据复核','scanned_event_count':len(events)},
            'dedupe_key':'membership-reconciled:'+meta['stream_id']+':'+digest(ids)}
        _record(c,day,event,source_key='membership-format:'+MEMBERSHIP_FORMAT,stamp=stamp)


def _sample_cursor(c, day):
    row = c.execute("SELECT coalesce(max(scheduled_at_ms),0) FROM core_observation_sample_batch WHERE trade_date=? AND status IN ('succeeded','partial','skipped','failed')", (day,)).fetchone()
    return {'date':day,'scheduled_at_ms':row[0]}


def _batch_context(c,batch,config,day,pool):
    if batch['trade_date']!=day or batch['config_revision']!=config['revision'] or not config['enabled'] or not _source_db_ready(c):
        return None
    try:
        params=json.loads(batch['parameters_json'])
        if (params.get('operation')!=sampling.OPERATION or params.get('version')!=sampling.VERSION
                or digest(params)!=batch['parameters_hash'] or params.get('date')!=day
                or params.get('source_signature')!=sampling._source_signature(c)
                or params['config']!=config or params['head']!=sampling.monitor._head(c)
                or params['members']!=sampling._members(c,config,day,pool={p['instrument_id']:p for p in pool})):
            return None
        calendar=sampling._calendar(c,day)
        if not calendar or params['calendar_sha256']!=calendar['source_sha256']:
            return None
    except (KeyError,TypeError,ValueError):return None
    return params


def _eligible_batch(c,batch,config,day,stamp,pool):
    if not batch['scheduled_at_ms']<=stamp<batch['scheduled_at_ms']+60_000:return None
    return _batch_context(c,batch,config,day,pool)


def _completed_slots(observed):
    position=sampling.SLOT_POSITIONS.get(observed.strftime('%H:%M'))
    if position is None:return None
    latest=position if observed.second>=sampling.CAPTURE_SECONDS else position-1
    if latest<1:return None
    slots=sampling.SLOTS[latest-1:latest+1]
    clocks=[datetime.fromisoformat(observed.date().isoformat()+'T'+s+':00').replace(tzinfo=CHINA) for s in slots]
    return slots if (clocks[1]-clocks[0]).total_seconds()==60 else None


def _consume(c, day, stamp, config, pool, cursor):
    rows=c.execute('''SELECT b.*,j.parameters_json,j.parameters_hash FROM core_observation_sample_batch b JOIN job j USING(job_id)
        WHERE b.trade_date=? AND b.scheduled_at_ms>? AND b.status IN ('succeeded','partial','failed','skipped')
        ORDER BY b.scheduled_at_ms LIMIT ?''', (day,cursor['scheduled_at_ms'],MAX_NEW_BATCHES)).fetchall()
    by_symbol={p['instrument_id']:p for p in pool}
    from app.services.core_observation_alert_rules import evaluate_alert_sample
    for batch in rows:
        params=_eligible_batch(c,batch,config,day,stamp,pool)
        if params and batch['status'] in ('succeeded','partial'):
            for sample in c.execute('SELECT * FROM core_observation_sample WHERE batch_id=? ORDER BY instrument_id',(batch['batch_id'],)):
                symbol=sample['instrument_id'];candidate=by_symbol.get(symbol)
                if not candidate:continue
                quote,state=json.loads(sample['quote_json']),json.loads(sample['state_json'])
                key='price:'+day+':'+symbol
                capture_context=digest({'head':params['head'],'source_signature':params['source_signature'],
                    'calendar_sha256':params['calendar_sha256']})
                result=evaluate_alert_sample(quote,state,_load(c,key),context={'observed_at_ms':stamp,
                    'name':candidate['name'],'capture_context':capture_context})
                _save(c,key,result['state'],stamp)
                for event in result['events']:
                    _record(c,day,event,source_key=sample['sample_id'],stamp=stamp,candidate=candidate)
        cursor={'date':day,'scheduled_at_ms':batch['scheduled_at_ms']}
    return cursor


def _quality(c, day, observed, stamp, config, pool):
    key='quality';prior=_load(c,key,{})
    active = (config['enabled'] and observed.weekday()<5 and observed.strftime('%H:%M') in sampling.SLOT_POSITIONS and sampling._calendar(c,day))
    if not active or not _source_db_ready(c):
        return
    try:members=sampling._members(c,config,day,pool={p['instrument_id']:p for p in pool})
    except ValueError:return
    if not members:return
    context=_quality_context(c,day,config,members)
    if prior.get('context')!=context:
        _save(c,key,{'context':context,'bad':False,'episode':0,'started_at_ms':stamp},stamp)
        return
    slots=_completed_slots(observed)
    if slots is None:return
    batches=c.execute('''SELECT b.*,j.parameters_json,j.parameters_hash FROM core_observation_sample_batch b
        JOIN job j USING(job_id) WHERE b.trade_date=? AND b.slot_key IN (?,?) ORDER BY b.slot_key''',(day,*slots)).fetchall()
    expected={m['instrument_id'] for m in members}
    good={b['slot_key'] for b in batches if _batch_context(c,b,config,day,pool) and b['status'] in ('succeeded','partial') and
        {row[0] for row in c.execute("SELECT instrument_id FROM core_observation_sample WHERE batch_id=? AND json_extract(state_json,'$.valid')=true",(b['batch_id'],))}==expected}
    missing=[s for s in slots if s not in good]
    # Do not diagnose minutes that predate enabling or the stream baseline.
    meta=_load(c,'meta');enabled_after=meta['initialized_at_ms']
    config_row=c.execute('SELECT updated_at_ms FROM platform_setting WHERE key=?',(sampling.CONFIG_KEY,)).fetchone()
    enabled_after=max(enabled_after,prior.get('started_at_ms',stamp),config_row[0] if config_row else enabled_after)
    first=datetime.fromisoformat(day+'T'+slots[0]+':00').replace(tzinfo=CHINA)
    if int(first.timestamp()*1000)<enabled_after:return
    current_bad=len(missing)==2
    same=prior.get('context')==context
    if current_bad and not (same and prior.get('bad')):
        episode=(prior.get('episode',0)+1) if same else 1
        event={'type':'data_gap','severity':'data','title':'核心观察采样出现缺档',
            'detail':f'{slots[0]}和{slots[1]}两档未取得覆盖当前名单的完整有效报价。可能有任务占用、来源失败或个股报价无效；当前价格条件不可据此判断。',
            'watch_next':['查看采样状态和来源时间；等待新的有效报价，不沿用旧价判断修复或风险。'],
            'evidence':{'basis_date':day,'observed_at_ms':stamp,'source_label':'核心分钟采样台账','missing_slots':missing,'requested_count':len(members)},
            'dedupe_key':f'quality:{context}:{episode}:gap'}
        _record(c,day,event,source_key='slots:'+day+':'+','.join(slots),stamp=stamp)
        _save(c,key,{'context':context,'bad':True,'episode':episode,'started_at_ms':prior.get('started_at_ms',stamp)},stamp)
    elif not current_bad and not missing and same and prior.get('bad'):
        episode=prior['episode'];event={'type':'data_recovered','severity':'info','title':'核心观察采样已恢复',
            'detail':'新的两档核心采样已留存有效报价；此前缺档仍保留，不据此补成连续交易或确认修复。',
            'watch_next':['按新的有效样本重新核验观察条件，缺失区间不补造。'],
            'evidence':{'basis_date':day,'observed_at_ms':stamp,'source_label':'核心分钟采样台账','valid_slots':list(slots)},
            'dedupe_key':f'quality:{context}:{episode}:recovered'}
        _record(c,day,event,source_key='slots:'+day+':'+','.join(slots),stamp=stamp)
        _save(c,key,{'context':context,'bad':False,'episode':episode,'started_at_ms':prior.get('started_at_ms',stamp)},stamp)


def worker_tick(*, at=None):
    """SQLite-only hook, called by the existing exclusively locked worker."""
    observed=at or now_china()
    if observed.tzinfo is None:raise ValueError('核心提醒检查需要带时区时刻')
    observed=observed.astimezone(CHINA);day=observed.date().isoformat();stamp=int(observed.timestamp()*1000)
    with connect() as c:
        c.execute('BEGIN IMMEDIATE');require_business_unlocked(c)
        meta=_load(c,'meta');config=sampling._config(c)
        pool=domain.attention_candidates(c,day)
        membership=_load(c,'membership')
        members=_resolved_members((membership or {}).get('items',{}),pool)
        version=digest(list(members.values()))
        if meta is None:
            c.execute("DELETE FROM core_observation_alert_state WHERE key LIKE 'price:%'")
            _save(c,'meta',{'stream_id':new_id('core-alert-stream'),'initialized_at_ms':stamp,'version':VERSION,'sampling_enabled':config['enabled'],'sampling_revision':config['revision']},stamp)
            _save(c,'membership',{'format':MEMBERSHIP_FORMAT,'version':version,'items':members},stamp)
            _save(c,'samples',_sample_cursor(c,day),stamp)
            return {'state':'baselined','date':day,'members':len(pool),'events_created':0}
        count_before=c.execute('SELECT coalesce(max(sequence),0) FROM core_observation_alert_event').fetchone()[0]
        if membership and membership.get('format')!=MEMBERSHIP_FORMAT:
            _reconcile_legacy_membership(c,day,stamp,meta)
        if not membership or membership.get('version')!=version:
            members=_membership(c,day,stamp,(membership or {}).get('items',{}),pool)
        if not membership or membership.get('version')!=version or membership.get('format')!=MEMBERSHIP_FORMAT:
            _save(c,'membership',{'format':MEMBERSHIP_FORMAT,'version':version,'items':members},stamp)
        _configuration_event(c,day,stamp,meta,config,pool)
        cursor=_load(c,'samples')
        if cursor is None or cursor.get('date')!=day:
            c.execute("DELETE FROM core_observation_alert_state WHERE key LIKE 'price:%' AND key NOT LIKE ?",('price:'+day+':%',))
            _save(c,'samples',_sample_cursor(c,day),stamp)
        elif config['enabled']:
            pool=pool if pool is not None else domain.pool_at(c,day)
            cursor=_consume(c,day,stamp,config,pool,cursor)
            _save(c,'samples',cursor,stamp)
            _quality(c,day,observed,stamp,config,pool)
        created=c.execute('SELECT count(*) FROM core_observation_alert_event WHERE sequence>?',(count_before,)).fetchone()[0]
    return {'state':'ready','date':day,'events_created':created}


def _configuration_event(c,day,stamp,meta,config,pool):
    if meta.get('sampling_enabled')==config['enabled'] and meta.get('sampling_revision')==config['revision']:
        return
    if meta.get('sampling_enabled')!=config['enabled']:
        enabled=config['enabled'];members=[]
        if enabled:
            try:members=sampling._members(c,config,day,pool={p['instrument_id']:p for p in pool} if pool is not None else None)
            except ValueError:pass
        event={'type':'watch_enabled' if enabled else 'watch_disabled','severity':'info',
            'title':'核心自动观察已开启' if enabled else '核心自动观察已关闭',
            'detail':(f'当前跟随{len(members)}只主板重点；仅在已核交易日与有效采样窗口尝试采集。开启不表示当前已有实时样本或价格条件成立。' if enabled else
                '已停止后续核心分钟采样；此前研究档案与提醒保留，名单维护和盘后总结仍独立运行。'),
            'watch_next':['查看当前跟随名单与采样状态；无需逐只设置。'] if enabled else ['需要盘中采样时再明确开启；旧样本不作为当前报价。'],
            'evidence':{'basis_date':day,'observed_at_ms':stamp,'source_label':'核心观察采样设置',
                'enabled':enabled,'config_revision':config['revision'],'member_count':len(members)},
            'dedupe_key':f'config:{meta["stream_id"]}:{config["revision"]}:{enabled}'}
        _record(c,day,event,source_key='sampling-config:'+str(config['revision']),stamp=stamp)
    _save(c,'meta',{**meta,'sampling_enabled':config['enabled'],'sampling_revision':config['revision']},stamp)


def _source_db_ready(c):
    row=c.execute("SELECT enabled,credential_ref FROM provider_connection WHERE connection_id='fuyao'").fetchone()
    return bool(row and row['enabled'] and row['credential_ref'] and not row['credential_ref'].startswith('unconfigured:'))


def _quality_context(c,day,config,members):
    calendar=sampling._calendar(c,day)
    return digest({'date':day,'config':config['revision'],'members':members,'head':sampling.monitor._head(c),
        'source':sampling._source_signature(c),'calendar':calendar.get('source_sha256') if calendar else None})


def _health(c, observed):
    """Current health is a read-only status, never a synthesized ledger event."""
    config=sampling._config(c);day=observed.date().isoformat();stamp=int(observed.timestamp()*1000)
    beat=c.execute("SELECT json_extract(value_json,'$.at_ms') FROM platform_setting WHERE key='worker_heartbeat' AND json_valid(value_json)").fetchone()
    alive=bool(beat and type(beat[0]) in (int,float) and 0<=stamp-beat[0]<=90_000)
    def status(state,label,attention=False):
        return {'state':state,'label':label,'attention':attention,'worker_alive':alive,'enabled':config['enabled']}
    if not config['enabled']:return status('disabled','盘中自动观察未开启；名单与系统总结仍独立维护。')
    if not _source_db_ready(c):return status('waiting_source','扶摇来源开关或凭据引用未就绪，等待重新核验来源。')
    if observed.weekday()>=5 or observed.strftime('%H:%M') not in sampling.SLOT_POSITIONS:
        return status('standby','已开启待命；当前不在采样时段。'+('' if alive else '后台worker当前未在线。'))
    calendar=sampling._calendar(c,day,include_closed=True)
    if not calendar:return status('waiting_calendar','等待当日正式交易日历核验；尚不判断价格提醒条件。')
    if day not in calendar['days']:return status('closed','正式日历已确认今天不是交易日，保持待命。')
    if not alive:return status('worker_offline','后台worker心跳已过期，核心采样和主动提醒可能中断。',True)
    position=calendar['days'].index(day);head=sampling.monitor._head(c)
    if not position or not head or head['business_date']!=calendar['days'][position-1]:
        return status('waiting_basis','严格前一交易日行情未就绪，等待新的可核来源。')
    pool=domain.pool_at(c,day)
    try:members=sampling._members(c,config,day,pool={p['instrument_id']:p for p in pool})
    except ValueError:return status('waiting_pool','当前有效观察名单尚未就绪。')
    if not members:return status('waiting_pool','当前没有符合条件的重点，保持待命。')
    context=_quality_context(c,day,config,members)
    quality=_load(c,'quality') or {}
    if quality.get('context')!=context:
        return status('waiting_context','当前名单或研究修订已变化，等待新范围的采样核验。')
    slots=_completed_slots(observed)
    if slots:
        meta=_load(c,'meta') or {};updated=c.execute('SELECT updated_at_ms FROM platform_setting WHERE key=?',(sampling.CONFIG_KEY,)).fetchone()
        start=max(meta.get('initialized_at_ms',stamp),quality.get('started_at_ms',stamp),updated[0] if updated else 0)
        first=int(datetime.fromisoformat(day+'T'+slots[0]+':00').replace(tzinfo=CHINA).timestamp()*1000)
        if first>=start:
            batches=c.execute('''SELECT b.*,j.parameters_json,j.parameters_hash FROM core_observation_sample_batch b
                JOIN job j USING(job_id) WHERE b.trade_date=? AND b.slot_key IN (?,?)''',(day,*slots)).fetchall()
            expected={m['instrument_id'] for m in members}
            valid=[b for b in batches if _batch_context(c,b,config,day,pool) and b['status'] in ('succeeded','partial') and
                {x[0] for x in c.execute("SELECT instrument_id FROM core_observation_sample WHERE batch_id=? AND json_extract(state_json,'$.valid')=true",(b['batch_id'],))}==expected]
            if not valid:return status('data_gap','连续两档尚无覆盖当前名单的完整有效采样；不沿用旧报价判断价格条件。',True)
    return status('waiting_sample','后台worker在线，按有效窗口等待或核验核心采样。')
