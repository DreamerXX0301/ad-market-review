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
MEMBERSHIP_FORMAT = 'core-observation-membership-v3'
OPPORTUNITY_FILTER = """e.severity='watch'
    AND (e.type='core_5m_trigger' OR (e.type='auction_comparison'
      AND json_extract(e.evidence_json,'$.state') IN ('above_reference','positive_open')))"""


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


def _read(day, limit, *, summary=False, event_id=None, instrument_id=None):
    observed = now_china().astimezone(CHINA)
    current = observed.date().isoformat()
    selected = domain.valid_day(day) if day is not None else current
    conditions = ['e.trade_date=?']
    args = [selected]
    if summary:
        conditions.append(OPPORTUNITY_FILTER)
    if event_id is not None:
        conditions.append('e.event_id=?')
        args.append(event_id)
    if instrument_id is not None:
        conditions.append('e.instrument_id=?')
        args.append(instrument_id)
    where = ' AND '.join(conditions)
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
                WHERE '''+where, args).fetchone()
            rows = c.execute('''SELECT e.*,a.read_at_ms FROM core_observation_alert_event e
                LEFT JOIN core_observation_alert_read a USING(event_id) WHERE '''+where+
                ' ORDER BY e.sequence DESC LIMIT ?', (*args,limit)).fetchall()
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


def read_events(day=None, limit=100, *, event_id=None, instrument_id=None):
    if type(limit) is not int or not 1<=limit<=200:
        raise HTTPException(422,'核心提醒列表数量须为1至200')
    return _read(day,limit,event_id=event_id,instrument_id=instrument_id)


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


def _completed_slots(observed):
    position=sampling.SLOT_POSITIONS.get(observed.strftime('%H:%M'))
    if position is None:return None
    latest=position if observed.second>=sampling.CAPTURE_SECONDS else position-1
    if latest<1:return None
    slots=sampling.SLOTS[latest-1:latest+1]
    clocks=[datetime.fromisoformat(observed.date().isoformat()+'T'+s+':00').replace(tzinfo=CHINA) for s in slots]
    return slots if (clocks[1]-clocks[0]).total_seconds()==60 else None


def _daily_membership(c, day, stamp, membership):
    close = c.execute("""SELECT snapshot_id FROM core_observation_snapshot
        WHERE trade_date=? AND version=? ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1""",
        (day, domain.VERSION)).fetchone()
    if close and close['snapshot_id'] != membership.get('snapshot_id'):
        value = c.execute('SELECT projection_json FROM core_observation_snapshot WHERE snapshot_id=?',
                          (close['snapshot_id'],)).fetchone()
        candidates = json.loads(value['projection_json']).get('candidates', [])
        members = _membership(c, day, stamp, membership['items'], candidates)
        _save(c, 'membership', {'format': MEMBERSHIP_FORMAT, 'snapshot_id': close['snapshot_id'], 'items': members}, stamp)


def _intraday(c, day, observed, stamp, config, meta):
    from app.services import core_observation_intraday as intraday
    if not config['enabled'] or not _source_db_ready(c) or observed.strftime('%H:%M') < '09:30':
        return
    plan = c.execute("""SELECT snapshot_id,basis_date,market_snapshot_id,primary_snapshot_id,published_at_ms FROM core_observation_session_plan
        WHERE session_date=? AND version=? AND published_at_ms<=?
        ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1""", (day, domain.VERSION, stamp)).fetchone()
    head = sampling.monitor._head(c)
    if not plan or not head or (head['business_date'], head['market_snapshot_id'], head['primary_snapshot_id']) != (
            plan['basis_date'], plan['market_snapshot_id'], plan['primary_snapshot_id']):
        return
    windows = intraday.windows_at(c, day, observed)
    if not windows:
        return
    calendar = sampling._calendar(c, day)
    if not calendar:
        return
    last = c.execute("""SELECT batch_id FROM core_observation_sample_batch WHERE trade_date=?
        AND status IN ('succeeded','partial') AND completed_at_ms<=? AND slot_key<=?
        ORDER BY slot_key DESC LIMIT 1""", (day, stamp, windows[-1][1][-1])).fetchone()
    if not last:
        return
    source = sampling._source_signature(c)
    key = digest([day, plan['snapshot_id'], config, source, calendar['source_sha256'],
                  last['batch_id'], windows[-1][0]])
    if _load(c, 'evaluation-5m') == key:
        return
    selection = sampling._selection_projection(c, config, day)
    members = selection['selection_members']
    if members:
        frozen_members = [{k: v for k, v in member.items() if k != 'name'} for member in members]
        stored_plan = c.execute('SELECT * FROM core_observation_session_plan WHERE snapshot_id=?',
                                (plan['snapshot_id'],)).fetchone()
        projection = intraday.project(c, day, observed, stored_plan, members, windows=windows,
            active=(config, source, calendar['source_sha256'], frozen_members))
        for item in projection['items']:
            intraday.record_confirmation(c, day, projection, item, stamp, meta['initialized_at_ms'], _record)
    _save(c, 'evaluation-5m', key, stamp)


def worker_tick(*, at=None):
    """SQLite-only hook, called by the existing exclusively locked worker."""
    observed = at or now_china()
    if observed.tzinfo is None:
        raise ValueError('核心提醒检查需要带时区时刻')
    observed = observed.astimezone(CHINA)
    day, stamp = observed.date().isoformat(), int(observed.timestamp() * 1000)
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        require_business_unlocked(c)
        meta = _load(c, 'meta')
        membership = _load(c, 'membership')
        if meta is None or membership is None:
            pool = domain.attention_candidates(c, day)
            membership = {'format': MEMBERSHIP_FORMAT, 'items': _resolved_members({}, pool)}
            _save(c, 'membership', membership, stamp)
        if meta is None:
            _save(c, 'meta', {'stream_id': new_id('core-alert-stream'), 'initialized_at_ms': stamp,
                             'version': VERSION}, stamp)
            return {'state': 'baselined', 'date': day, 'members': len(membership['items']), 'events_created': 0}
        count_before = c.execute('SELECT coalesce(max(sequence),0) FROM core_observation_alert_event').fetchone()[0]
        _daily_membership(c, day, stamp, membership)
        _intraday(c, day, observed, stamp, sampling._config(c), meta)
        created = c.execute('SELECT count(*) FROM core_observation_alert_event WHERE sequence>?', (count_before,)).fetchone()[0]
    return {'state': 'ready', 'date': day, 'events_created': created}


def _source_db_ready(c):
    row=c.execute("SELECT enabled,credential_ref FROM provider_connection WHERE connection_id='fuyao'").fetchone()
    return bool(row and row['enabled'] and row['credential_ref'] and not row['credential_ref'].startswith('unconfigured:'))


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
    slots=_completed_slots(observed)
    if slots:
        meta=_load(c,'meta') or {};updated=c.execute('SELECT updated_at_ms FROM platform_setting WHERE key=?',(sampling.CONFIG_KEY,)).fetchone()
        start=max(meta.get('initialized_at_ms',stamp),updated[0] if updated else 0)
        first=int(datetime.fromisoformat(day+'T'+slots[0]+':00').replace(tzinfo=CHINA).timestamp()*1000)
        if first>=start:
            batches=c.execute('''SELECT b.*,j.parameters_json,j.parameters_hash FROM core_observation_sample_batch b
                JOIN job j USING(job_id) WHERE b.trade_date=? AND b.slot_key IN (?,?)''',(day,*slots)).fetchall()
            expected={m['instrument_id'] for m in members}
            valid=[b for b in batches if _batch_context(c,b,config,day,pool) and b['status'] in ('succeeded','partial') and
                {x[0] for x in c.execute("SELECT instrument_id FROM core_observation_sample WHERE batch_id=? AND json_extract(state_json,'$.valid')=true",(b['batch_id'],))}==expected]
            if not valid:return status('data_gap','连续两档尚无覆盖当前名单的完整有效采样；不沿用旧报价判断价格条件。',True)
    return status('waiting_sample','后台worker在线，按有效窗口等待或核验核心采样。')
