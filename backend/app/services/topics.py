"""topics application workflows; persistence and side effects live here."""
from __future__ import annotations
import hashlib,json,sqlite3
from decimal import Decimal,ROUND_HALF_UP
from fastapi import HTTPException
from app.core import connect,get_market,now_ms,new_id
from app.domain.conditions import validate,evaluate,metrics_for,names,specs
from app.services.search_matching import list_identity_match, normalized
from app.services.workspace_common import *


def _provider_catalog(market=None):
    market=market if market is not None else get_market()
    for method in ('topics','topics_data','topic_catalog'):
        if hasattr(market,method):
            value=getattr(market,method)()
            if isinstance(value,dict):return value.get('items',value.get('topics',[]))
            return value or []
    return []

def _catalog_map(market=None):
    result={}
    for item in _provider_catalog(market):
        for key in ('topic_id','topic_code','code'):
            if item.get(key):result[str(item[key])]=item
    return result

def _provider_members(topic,catalog=None):
    if topic['origin']!='provider':return set()
    if catalog is not None:
        item=catalog.get(topic['provider_topic_key'],{})
        value=item.get('instrument_ids',item.get('members',[]))
        return {str(v.get('instrument_id') or v.get('thscode') or v.get('code')).upper() if isinstance(v,dict) else str(v).upper() for v in value}
    m=get_market();key=topic['provider_topic_key']
    if hasattr(m,'topic_members'):
        value=m.topic_members(key)
        if isinstance(value,dict):value=value.get('items',value.get('members',[]))
    else:
        item=next((x for x in _provider_catalog() if str(x.get('topic_id') or x.get('code') or x.get('topic_code'))==key),{})
        value=item.get('members',item.get('instrument_ids',[]))
    return {str(v.get('instrument_id') or v.get('thscode') or v.get('code')).upper() if isinstance(v,dict) else str(v).upper() for v in value or []}

def _topic(c,topic_id):
    return one(c,'''SELECT t.*,r.name,r.description,r.aliases_json,r.archived,r.revision,r.effective_business_date FROM topic t JOIN topic_revision r ON r.topic_id=t.topic_id WHERE t.topic_id=? ORDER BY r.revision DESC LIMIT 1''',(topic_id,),'题材不存在')

def _members(c,topic,day=None,catalog=None,overrides=None,*,provider=None):
    day=day or current(c)
    if provider is None:
        provider = _provider_members(topic, catalog)
    members=set(provider);origins={x:'provider' for x in members}
    if overrides is None:overrides=rows(c,'''SELECT *,rowid AS _order FROM topic_override WHERE topic_id=? AND effective_business_date<=? ORDER BY effective_business_date,recorded_at_ms,rowid''',(topic['topic_id'],day))
    else:overrides=sorted((r for r in overrides if r['topic_id']==topic['topic_id'] and r['effective_business_date']<=day),key=lambda r:(r['effective_business_date'],r['recorded_at_ms'],r.get('_order',0)))
    latest={r['instrument_id']:r for r in overrides}
    for ident,r in latest.items():
        if r['action']=='include':members.add(ident);origins[ident]='manual'
        elif r['action']=='exclude':members.discard(ident);origins.pop(ident,None)
        elif ident in provider:members.add(ident);origins[ident]='provider'
        else:members.discard(ident);origins.pop(ident,None)
    return members,origins


def _override_batch(c,selected,day):
    """One fresh, bounded topic batch; preserve every effective override tie.

    Callers consume one 128-topic block at a time, rather than retaining an
    entire page's override history. No business state survives this request.
    """
    grouped={topic['topic_id']:[] for topic in selected}
    if not grouped:return grouped
    ids=list(grouped)
    for row in rows(c,'SELECT *,rowid AS _order FROM topic_override WHERE topic_id IN ('+','.join('?' for _ in ids)+') AND effective_business_date<=? ORDER BY effective_business_date,recorded_at_ms,rowid',ids+[day]):
        grouped[row['topic_id']].append(row)
    return grouped


def _topic_kind(row, metadata):
    return 'manual' if row['origin'] == 'manual' else metadata.get('kind', 'concept')


def topic_view(c,r,with_members=False,catalog=None,known_master=None,day=None,overrides=None):
    day=day or current(c)
    catalog=_catalog_map() if catalog is None else catalog
    if overrides is None:overrides=_override_batch(c,[r],day)[r['topic_id']]
    meta=catalog.get(r.get('provider_topic_key'),{})
    result={k:v for k,v in r.items() if k!='aliases_json'};result['aliases']=obj(r.get('aliases_json'),[])
    result.update(kind=_topic_kind(r, meta),source_observed_date=meta.get('observed_date'),historical_membership=False,members_complete=True if r['origin']=='manual' else meta.get('members_complete',False))
    members,origin=_members(c,r,day=day,catalog=catalog,overrides=overrides)
    result['observed_member_count']=len(members)
    result['member_count']=len(members) if result['members_complete'] else None
    if with_members:
        master=known_master if known_master is not None else identities(day);provider=_provider_members(r,catalog)
        latest={v['instrument_id']:v for v in sorted((v for v in overrides if v['topic_id']==r['topic_id'] and v['effective_business_date']<=day),key=lambda v:(v['effective_business_date'],v['recorded_at_ms'],v.get('_order',0)))}
        def member(ident,action):
            override=latest.get(ident,{}).get('action')
            return {**code_info(ident,master),'origin':origin.get(ident,'manual'),'action':action,'provider_member':ident in provider,'manual_override':override if override in ('include','exclude') else None}
        result['members']=[member(i,'include') for i in sorted(members)]
        result['excluded_members']=[member(i,'exclude') for i,v in latest.items() if v['action']=='exclude']
    return result

def list_topics(q='',include_archived=False,kind=None):
    if kind not in (None,'all','manual','concept','industry'):fail('不支持的题材类型')
    search = normalized(q) if q else ''
    with connect() as c:
        catalog=_catalog_map()
        data=rows(c,'''SELECT t.*,r.name,r.description,r.aliases_json,r.archived,r.revision,r.effective_business_date FROM topic t JOIN topic_revision r ON r.topic_id=t.topic_id AND r.revision=(SELECT max(revision) FROM topic_revision WHERE topic_id=t.topic_id) ORDER BY r.name''')
        selected, suggestions = [], []
        for row in data:
            metadata = catalog.get(row.get('provider_topic_key'), {})
            if (not include_archived and row['archived']) or (kind not in (None, 'all') and _topic_kind(row, metadata) != kind):
                continue
            if not search or search in normalized(row.get('description') or ''):
                selected.append((row, None))
                continue
            match = list_identity_match(search, row['name'], (row.get('provider_topic_key'), metadata.get('topic_code'), metadata.get('code')),
                                        obj(row['aliases_json'], []))
            if match:
                if match['is_suggestion']:
                    suggestions.append((row, match))
                else:
                    selected.append((row, None))
        selected = selected or suggestions
        output=[];day=current(c) if selected else None
        for offset in range(0,len(selected),128):
            batch = selected[offset:offset+128]
            overrides = _override_batch(c, [row for row, _ in batch], day)
            for row, suggestion in batch:
                item = topic_view(c, row, catalog=catalog, day=day, overrides=overrides[row['topic_id']])
                if suggestion:
                    item['search_match'] = suggestion
                output.append(item)
        return {'items':output,'total':len(output)}

def get_topic(topic_id):
    with connect() as c:return topic_view(c,_topic(c,topic_id),True)

def create_topic(payload):
    name=str(payload.get('name','')).strip()
    if not name or len(name)>100:fail('题材名称需要1至100字')
    symbols=payload.get('instrument_ids',[])
    if not isinstance(symbols,list) or len(symbols)>100 or any(not isinstance(symbol,str) for symbol in symbols):fail('instrument_ids需要最多100项的股票代码数组')
    # File-backed source/master reads precede the short SQLite mutation. The
    # date/head guard refuses a concurrent publication instead of mixing eras.
    from .topic_members import _head,_guard
    with connect() as c:day=current(c);head=_head(c)
    master=identities(day);catalog=_catalog_map()
    with connect() as c:
        c.execute("BEGIN IMMEDIATE")
        _guard(c,day,head)
        tid=new_id('topic');aliases=payload.get('aliases',[])
        if not isinstance(aliases,list) or any(not isinstance(x,str) for x in aliases):fail('aliases必须为字符串数组')
        insert(c,'topic',dict(topic_id=tid,origin='manual',created_at_ms=now_ms()))
        insert(c,'topic_revision',dict(topic_id=tid,revision=1,name=name,description=str(payload.get('description',''))[:2000],aliases_json=js(aliases),archived=0,effective_business_date=day,recorded_at_ms=now_ms()))
        for ident in dict.fromkeys(symbol.upper() for symbol in symbols):_add_member(c,tid,ident,'include','新建题材',day,known_ids=master)
        return topic_view(c,_topic(c,tid),True,catalog=catalog,known_master=master)

def update_topic(topic_id,payload):
    from .topic_members import _head,_guard
    with connect() as c:day=current(c);head=_head(c)
    master=identities(day);catalog=_catalog_map()
    with connect() as c:
        c.execute("BEGIN IMMEDIATE")
        _guard(c,day,head)
        old=_topic(c,topic_id)
        if 'expected_revision' in payload and payload['expected_revision']!=old['revision']:
            fail('分类定义已变化，请重新读取后再编辑',409)
        name=str(payload.get('name',old['name'])).strip()
        if not name or len(name)>100:fail('题材名称需要1至100字')
        aliases=payload.get('aliases',obj(old['aliases_json'],[]))
        if not isinstance(aliases,list) or any(not isinstance(x,str) for x in aliases):fail('aliases必须为字符串数组')
        insert(c,'topic_revision',dict(topic_id=topic_id,revision=old['revision']+1,name=name,description=str(payload.get('description',old['description']))[:2000],aliases_json=js(aliases),archived=int(bool(payload.get('archived',old['archived']))),effective_business_date=day,recorded_at_ms=now_ms()))
        return topic_view(c,_topic(c,topic_id),True,catalog=catalog,known_master=master,day=day)

def _add_member(c,topic_id,ident,action,reason,day,known_ids=None):
    if action not in ('include','exclude','reset_to_provider'):fail('不支持的题材成员操作')
    ident=str(ident).upper()
    if ident not in (known_ids if known_ids is not None else identities(day)):fail('股票代码不存在于当前已导入证券范围：'+ident)
    prev=c.execute('SELECT override_id FROM topic_override WHERE topic_id=? AND instrument_id=? ORDER BY effective_business_date DESC,recorded_at_ms DESC,rowid DESC LIMIT 1',(topic_id,ident)).fetchone()
    insert(c,'topic_override',dict(override_id=new_id('override'),topic_id=topic_id,instrument_id=ident,action=action,effective_business_date=day,recorded_at_ms=now_ms(),supersedes_override_id=prev[0] if prev else None,reason=str(reason or '用户手动修改')[:500]))

def add_member(topic_id,payload):
    from .topic_members import _head,_guard
    with connect() as c:day=current(c);head=_head(c)
    master=identities(day);catalog=_catalog_map()
    with connect() as c:
        c.execute("BEGIN IMMEDIATE")
        _guard(c,day,head)
        topic=_topic(c,topic_id)
        if topic['archived']:fail('题材已归档，请先恢复')
        _add_member(c,topic_id,payload.get('instrument_id',''),payload.get('action','include'),payload.get('reason'),day,known_ids=master)
        return topic_view(c,_topic(c,topic_id),True,catalog=catalog,known_master=master)

def topic_history(topic_id):
    with connect() as c:
        _topic(c,topic_id);data=[{**r,'kind':'revision'} for r in rows(c,'SELECT * FROM topic_revision WHERE topic_id=?',(topic_id,))]+[{**r,'kind':'override'} for r in rows(c,'SELECT * FROM topic_override WHERE topic_id=?',(topic_id,))]
        data.sort(key=lambda r:r['recorded_at_ms'],reverse=True);return {'items':data,'total':len(data)}

def topic_map(c,day):
    # This is a current business-day map. Historical backtests must use PIT, never this helper.
    result={};provider_catalog=_catalog_map()
    catalog=rows(c,'''SELECT t.*,r.name,r.archived FROM topic t JOIN topic_revision r ON r.topic_id=t.topic_id AND r.revision=(SELECT max(revision) FROM topic_revision WHERE topic_id=t.topic_id)''')
    selected=[topic for topic in catalog if not topic['archived']]
    day=(day or current(c)) if selected else day
    for offset in range(0,len(selected),128):
        batch=selected[offset:offset+128];overrides=_override_batch(c,batch,day)
        for topic in batch:
            members,_=_members(c,topic,day,catalog=provider_catalog,overrides=overrides[topic['topic_id']])
            for ident in members:result.setdefault(ident,[]).append({'topic_id':topic['topic_id'],'name':topic['name']})
    return result

def complete_topic_ids(c,requested):
    if not requested:return []
    catalog=_catalog_map();complete=[]
    for topic in rows(c,'''SELECT t.*,r.archived FROM topic t JOIN topic_revision r ON r.topic_id=t.topic_id AND r.revision=(SELECT max(revision) FROM topic_revision WHERE topic_id=t.topic_id)'''):
        if topic['topic_id'] not in requested or topic['archived']:continue
        if topic['origin']=='manual' or catalog.get(topic['provider_topic_key'],{}).get('members_complete') is True:complete.append(topic['topic_id'])
    return sorted(complete)


def seed_topics():
    """Import current, already-local provider topics; does not fetch remote data or fabricate PIT."""
    with connect() as c:day=current(c)
    imported=0
    for item in _provider_catalog():
        key=str(item.get('topic_id') or item.get('code') or item.get('topic_code') or '')
        name=item.get('name') or item.get('topic_name')
        if not key or not name:continue
        with connect() as c:
            if c.execute('SELECT 1 FROM topic WHERE connection_id=? AND provider_topic_key=?',('import-fuyao',key)).fetchone():continue
            c.execute("INSERT INTO provider_connection(connection_id,provider_code,label,access_mode,created_at_ms) VALUES('import-fuyao','fuyao','已导入题材档案','public',?) ON CONFLICT(connection_id) DO NOTHING",(now_ms(),))
            tid='provider-'+hashlib.sha256(key.encode()).hexdigest()[:20]
            insert(c,'topic',dict(topic_id=tid,origin='provider',connection_id='import-fuyao',provider_topic_key=key,created_at_ms=now_ms()))
            insert(c,'topic_revision',dict(topic_id=tid,revision=1,name=str(name),description='已导入供应商当前题材快照；不是历史PIT成员',aliases_json='[]',archived=0,effective_business_date=day,recorded_at_ms=now_ms()))
            imported+=1
    return {'business_date':day,'imported_topics':imported}
