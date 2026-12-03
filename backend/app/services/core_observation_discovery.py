"""Worker-only, offline discovery plus SQLite-only read/accept endpoints.

A suggestion is not a persistent member or a trade. Full retained closing-event
and T/T-30 price universes are screened before a visible, balanced <=30 shortlist.
Nothing here enables or writes the existing 1,000-stock intraday monitor pool.
"""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
from datetime import date
import math
import json
import re
from fastapi import HTTPException

from app.core import connect, digest, dumps, hash_file, now_ms
from app.services import core_observation as domain
from app.services.increment_access import require_business_unlocked

VERSION = 'core-observation-discovery-v1'
LIMIT = 30
PER_PATH = 15
MAX_BYTES = 512 * 1024


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _day(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except (TypeError, ValueError):
        return False


def _scope(symbol):
    try:
        return domain.symbol_scope(symbol)
    except HTTPException:
        return None


def _eligible(symbol, master, day):
    from app.domain.universe import identity_flags
    identity = master.get(symbol)
    if not _scope(symbol) or not isinstance(identity, dict):
        return False
    flags = identity_flags(identity, day)
    return (identity.get('kind', 'stock') in ('stock', 'equity', 'a_share', 'A') and flags['is_st'] is False
            and (not identity.get('list_date') or identity['list_date'] <= day)
            and (not identity.get('end_date') or identity['end_date'] >= day))


def _direction_map(ladder, day):
    system = ladder.get('system_mainlines', {})
    result = {}
    if system.get('date') != day or system.get('snapshot_id') != ladder.get('snapshot_id'):
        return result
    for group in [*system.get('groups', []), *system.get('other_groups', [])]:
        if group.get('state') != 'candidate' or not isinstance(group.get('name'), str):
            continue
        for member in group.get('members', []):
            symbol = member.get('instrument_id')
            if member.get('source_ref', {}).get('date') == day:
                result.setdefault(symbol, {'name': group['name'], 'count': group.get('count'),
                    'reason': member.get('source_reason'), 'grouping_rule': group.get('grouping_rule'),
                    'scope': '留存涨停原因的本地研究分组，不认证产业主线或上涨因果'})
    return result


def build_suggestions(day, snapshot_id, ladder, ranked, master, quotes, *, trend_coverage, source_fingerprint):
    """Pure bounded selection; input order and later records cannot choose ties."""
    directions = _direction_map(ladder, day)
    coverage = ladder.get('main_coverage', {})
    emotion_ready = (ladder.get('date') == day and ladder.get('snapshot_id') == snapshot_id
                     and coverage.get('source_pool_complete') is True and coverage.get('complete') is True)
    seen, conflicts = {}, set()
    for row in ladder.get('items', []):
        symbol = row.get('instrument_id')
        if symbol in seen and row != seen[symbol]:
            conflicts.add(symbol)
        seen.setdefault(symbol, row)
    emotion = []
    if emotion_ready:
        for symbol, row in seen.items():
            # Reuse the canonical source-close/positive-volume proof validator.
            from app.services.market_outlook import _stock
            verified = _stock(row, day)
            if not verified or row.get('snapshot_id') != snapshot_id or symbol in conflicts or not _eligible(symbol, master, day):
                continue
            direction = directions.get(symbol)
            height = verified.get('board_count')
            name = master[symbol].get('name') or row.get('name') or symbol
            reason = f"{day}来源收盘涨停、原价{row['close']:g}与正成交量已核验"
            if type(height) is int:
                reason += f"，来源高度{height}板"
            if direction:
                reason += f"；本地原因分组“{direction['name']}”有{direction.get('count') or '未知'}个已列样本"
            emotion.append({'instrument_id': symbol, 'name': name, 'scope': _scope(symbol),
                'direction': direction['name'] if direction else '情绪接力（题材归属待核验）',
                'paths': ['emotion'], 'selection_reason': reason+'；只列观察建议，不认证核心。',
                'evidence': [{'date': day, 'title': '同日完整留存涨停来源与原价核验', 'detail': reason}],
                'falsification': ['后续修复不能保持或同方向已核样本转弱，取消对应接力假设；缺分钟数据不认定弱转强。'],
                'source_date': day, 'source_fingerprint': source_fingerprint,
                'board_count': height, 'source_reason': row.get('reason'),
                '_order': (0 if _scope(symbol)=='mainboard_core' else 1, -(direction.get('count') or 0) if direction else 0, -(height or 0),
                           -row['amount'] if _number(row.get('amount')) else 0, symbol)})
    emotion.sort(key=lambda row: row['_order'])
    trend = []
    trend_ready = trend_coverage.get('state') == 'ready'
    ranked_counts = {}
    for row in ranked:
        symbol = row.get('instrument_id')
        ranked_counts[symbol] = ranked_counts.get(symbol, 0)+1
    if trend_ready:
        for row in ranked:
            symbol = row.get('instrument_id')
            quote = quotes.get(symbol, {})
            value = row.get('change_30d_pct', row.get('return_30d'))
            if (ranked_counts[symbol] != 1 or not _eligible(symbol, master, day) or not _number(value) or value <= 0
                    or row.get('return_30d_end') != day or not _day(row.get('return_30d_start'))
                    or row['return_30d_start'] >= day
                    or (trend_coverage.get('baseline_date') is not None and row['return_30d_start'] != trend_coverage['baseline_date'])
                    or quote.get('date') != day
                    or not _number(quote.get('close')) or quote['close'] <= 0
                    or not _number(quote.get('volume')) or quote['volume'] <= 0
                    or row.get('return_30d_reason') is not None):
                continue
            start = row['return_30d_start']
            direction = directions.get(symbol)
            reason = f"{start}—{day}严格30市场日端点的已核涨幅{value:+.2f}%，当日实际收{quote['close']:g}"
            trend.append({'instrument_id':symbol,'name':master[symbol].get('name') or symbol,'scope':_scope(symbol),
                'direction': direction['name'] if direction else '30日相对强度（题材归属待核验）',
                'paths':['trend'],'selection_reason':reason+'；用于发现趋势观察对象，延续结构尚须独立验证。',
                'evidence':[{'date':day,'title':'固定来源T/T-30价格相对强度','detail':reason}],
                'falsification':['后续无法保持同锚可比价格结构或相对强度转弱，取消趋势延续假设；历史涨幅不保证继续上涨。'],
                'source_date':day,'source_fingerprint':source_fingerprint,'return_30d_pct':value,
                'return_30d_start':start,'return_30d_price_basis':row.get('return_30d_price_basis'),
                '_order':(0 if _scope(symbol)=='mainboard_core' else 1,-value,symbol)})
    trend.sort(key=lambda row:row['_order'])
    # Reserve both paths before filling spare capacity. Never auto-join the pool.
    selected = {}
    for row in [*emotion[:PER_PATH], *trend[:PER_PATH], *emotion[PER_PATH:], *trend[PER_PATH:]]:
        symbol = row['instrument_id']
        if symbol in selected:
            old = selected[symbol]
            old['paths'] = sorted(set(old['paths']) | set(row['paths']))
            if row['selection_reason'] not in old['selection_reason']:
                old['selection_reason'] += '；'+row['selection_reason']
                old['evidence'] += row['evidence']
                old['falsification'] = list(dict.fromkeys(old['falsification']+row['falsification']))
            if 'return_30d_pct' in row:
                old['return_30d_pct'] = row['return_30d_pct']
            continue
        if len(selected) < LIMIT and (row['scope']=='mainboard_core' or sum(s['scope']=='growth_arbitrage' for s in selected.values())<5):
            selected[symbol] = deepcopy(row)
    suggestions = []
    for row in selected.values():
        row.pop('_order',None)
        row['suggestion_id'] = digest([VERSION,day,row['instrument_id'],source_fingerprint])[:24]
        for evidence in row['evidence']:
            evidence['detail'] += '；发现来源指纹 '+source_fingerprint
        suggestions.append(row)
    return {'version':VERSION,'date':day,'basis_date':day,'state':'ready' if emotion_ready or trend_ready else 'unknown',
        'suggestions':suggestions,'returned_count':len(suggestions),
        'eligible_unique_count':len({r['instrument_id'] for r in [*emotion,*trend]}),
        'truncated':len({r['instrument_id'] for r in [*emotion,*trend]})>len(suggestions),
        'coverage':{'emotion':{'state':'ready' if emotion_ready else 'unknown',
            'source_candidate_count':coverage.get('candidate_count'),'confirmed_source_count':len(seen),
            'eligible_count':len(emotion),'source_pool_complete':coverage.get('source_pool_complete') is True},
            'trend':{**trend_coverage,'eligible_count':len(trend)},
            'selection':'完整留存源内先筛选；情绪/趋势各预留15个名额，主板优先、创业套利最多5只，重复合并，余位补足至多30；已维护档案不会被改写。',
            'identity':'当前冻结证券目录的名称/ST代理；不是完整历史ST身份档，建议不代表可执行交易。'},
        'source_fingerprint':source_fingerprint,'research_only':True,
        'reason':None if suggestions else '留存来源完整性、身份或正向端点不足，没有有据发现建议。'}


def _override_sha(connection, day):
    return digest([list(row) for row in connection.execute('''SELECT instrument_id,topic_id,topic_name,topic_kind,revision
        FROM market_node_topic_override WHERE trade_date=? ORDER BY instrument_id''',(day,))])


def _head(connection):
    from app.services.intraday_monitor import _head as read
    return read(connection)


def _sql(connection, head):
    from app.services.intraday_monitor_metadata import _sql_inputs
    return _sql_inputs(connection,head)


def closing_market_events(background, closing, day, snapshot_id, *, proof):
    """Project market events from one named close and verified local pools."""
    if not closing or closing.get('date') != day or closing.get('generation') != snapshot_id:
        return background
    counts = background.get('event_counts') or {}
    complete = closing.get('all_pools_complete') is True and not closing.get('conflicts')
    same_day_counts = counts.get('date') == day and counts.get('complete') is True
    if not complete:
        if same_day_counts:
            return background
        from app.services.market_outlook import _verified_events
        conflicts = closing.get('conflicts') or ()
        quotes = [{**quote, 'instrument_id':code} for code, quote in closing['quotes'].items()
                  if code not in conflicts]
        verified = _verified_events(None, {}, quotes, day, proof=proof)
        if any(verified[kind]['complete'] or verified[kind]['confirmed_count'] for kind in ('up', 'down')):
            return {**background, 'event_counts':verified}
        return background

    boards = Counter(kind for code, (kind, _) in closing['boards'].items() if code.endswith(('.SH', '.SZ')))
    sealed, broken = boards['sealed'], boards['broken']
    if same_day_counts and (counts.get('up', {}).get('confirmed_count') != sealed
                            or counts.get('down', {}).get('confirmed_count') != boards['limit_down']):
        return background
    if not same_day_counts:
        def observed(count):
            return {'confirmed_count':count,'candidate_count':count,'unknown_count':0,'complete':True}
        counts = {'date':day,'complete':True,'up':observed(sealed),'down':observed(boards['limit_down']),
                  'scope':'原代际沪深正式收盘来源池与同日原价、正成交量核验'}
    return {**background, 'event_counts':counts, 'seal_rate':{
        'date':day,'sealed_count':sealed,'broken_count':broken,
        'value_pct':100 * sealed / (sealed + broken) if sealed + broken else None,
        'scope':'原代际沪深正式收盘涨停与炸板来源池'}}


def prepare_discovery(market,head,*,guard,context=None,allow_scan=True):
    """One immutable discovery per source+overrides revision, local worker only."""
    from pathlib import Path
    from app.services import intraday_monitor_metadata as metadata
    from app.services.market_service import market_page,_gainers_price_rank
    from app.services.market_rank_cache import read_rank_block
    from app.services.core_observation_worker import _file,_verified_projection_file
    if context is None:
        context=metadata._context(market,head,guard,with_supplement=True)
    selected,calendar,inputs,sql_sha,_,_=context
    if selected != head:
        raise ValueError('发现建议与冻结行情身份不符')
    day=head['business_date']
    with connect() as c:
        c.execute('BEGIN')
        if _head(c)!=head or _sql(c,head)!=sql_sha:
            raise ValueError('发现建议准备前来源已变化')
        overrides=_override_sha(c,day)
    algorithm_sha=hash_file(Path(__file__))
    prepared_source={'head':head,'sql_inputs_sha256':sql_sha,'overrides_sha256':overrides,
        'algorithm_sha256':algorithm_sha,'price_sources_sha256':inputs.get('price_sources_sha256'),
        'suspensions_sha256':inputs.get('suspensions_sha256'),'source_inputs':inputs}
    if not allow_scan:
        # Protected-time lookup never invokes emotion, ladder or price ranking.
        with connect() as c:
            rows=c.execute('''SELECT * FROM core_observation_discovery WHERE basis_date=? AND version=?
                AND market_snapshot_id=? AND primary_snapshot_id=? ORDER BY created_at_ms DESC,discovery_id DESC LIMIT 10''',
                (day,VERSION,head['market_snapshot_id'],head['primary_snapshot_id'])).fetchall()
        for row in rows:
            value=json.loads(row['payload_json'])
            if value.get('prepared_source') == prepared_source and _verified_projection_file(json.loads(row['file_json'])):
                return {'discovery_id':row['discovery_id'],'market':json.loads(row['market_json']),
                    'discovery':value,'input_sha256':row['input_sha256'],'source_fingerprint':row['source_fingerprint'],
                    'source_guard':{'basis_date':day,'overrides_sha256':overrides},'cache_mode':'materialized_only',
                    'source_inputs':value.get('prepared_source',{}).get('source_inputs')}
        pending={'version':VERSION,'date':day,'basis_date':day,'state':'pending','suggestions':[],
            'returned_count':0,'reason':'保护时段未做全市场发现预热；等待非保护空闲，本次不扫描排名或情绪。'}
        return {'discovery_id':None,'market':{'date':day,'basis_date':day,'state':'unknown',
                    'reason':'同源市场背景尚未预热，保护时段保持未知，不用研究池推断。'},
                'discovery':pending,'input_sha256':digest(prepared_source),
                'source_fingerprint':digest({'pending':prepared_source}),
                'source_guard':{'basis_date':day,'overrides_sha256':overrides},'cache_mode':'pending','source_inputs':None}
    seed=digest({'version':VERSION,'algorithm_sha256':algorithm_sha,'head':head,
                 'inputs':inputs,'sql':sql_sha,'overrides':overrides})
    with connect() as c:
        cached=c.execute('SELECT * FROM core_observation_discovery WHERE basis_date=? AND version=? AND input_sha256=?',(day,VERSION,seed)).fetchone()
    if cached and _verified_projection_file(json.loads(cached['file_json'])):
        return {'discovery_id':cached['discovery_id'],'market':json.loads(cached['market_json']),
                'discovery':json.loads(cached['payload_json']),'input_sha256':seed,'source_fingerprint':cached['source_fingerprint'],
                'source_guard':{'basis_date':day,'overrides_sha256':overrides},'source_inputs':inputs}
    guard()
    try:
        emotion=market_page('emotion',day,market=market,summary_only=True)
    except (ValueError,OSError,HTTPException):
        emotion={}
    raw=emotion.get('market_outlook') or {}
    if (raw.get('date')==day and raw.get('snapshot_id')==head['market_snapshot_id']
            and isinstance(raw.get('provenance',{}).get('input_fingerprint'),str)
            and re.fullmatch(r'[a-f0-9]{64}',raw['provenance']['input_fingerprint'])):
        background={**raw,'basis_date':day,'state':raw.get('stage',{}).get('status','unknown'),
            'scope':'retained_shsz_market','scope_notice':'沿用原沪深市场背景，包含原指数/广度口径；不是主板专属统计，不由研究池反推全市场。'}
    else:
        background={'date':day,'basis_date':day,'state':'unknown','scope':'retained_shsz_market',
                    'reason':'同日市场背景缺少一致代际与输入指纹'}
    guard()
    try:
        ladder=market_page('ladder',day,market=market)
    except (ValueError,OSError,HTTPException):
        ladder={}
    master=metadata._master(market,day)
    if len(master)>=10000:
        raise ValueError('发现建议证券目录触及上界，未把截断当完整来源')
    quoted=metadata._quotes(metadata._histories(market,sorted(master),day,day,guard),day)
    rows=list(quoted.values());unquoted=[r for symbol,r in master.items() if symbol not in quoted]
    baseline=calendar[-31] if len(calendar)>=31 else None
    ranked,known=read_rank_block('gainers-price-rank-v1',day,
        (inputs['price_sources_sha256'],inputs['suspensions_sha256']),market,
        lambda:_gainers_price_rank(market,day,rows,unquoted,calendar,baseline))
    trend_coverage={'state':'ready' if baseline else 'unknown','baseline_date':baseline,'retained_universe_count':len(master),
        'ranked_endpoint_count':known,'unknown_endpoint_count':len(ranked)-known,
        'scope':'完整留存证券目录的T/T-30价格块；只对已核端点排序，未知不填0；不是盘中监控名单。'}
    fingerprint=digest({'seed':seed,'outlook':background.get('provenance',{}).get('input_fingerprint'),
                        'ladder':ladder,'ranked':ranked})
    projection=build_suggestions(day,head['market_snapshot_id'],ladder,ranked,master,quoted,
                                 trend_coverage=trend_coverage,source_fingerprint=fingerprint)
    identity='core-discovery-'+seed[:32]
    projection['discovery_id']=identity
    projection['prepared_source']=prepared_source
    if max(len(dumps(projection).encode()),len(dumps(background).encode()))>MAX_BYTES:
        raise ValueError('发现建议或背景投影超过512KiB，未截断结果')
    file=_file({'date':day,'version':VERSION,'market':background,'discovery':projection})
    try:
        guard()
        with connect() as c:
            c.execute('BEGIN IMMEDIATE');require_business_unlocked(c)
            atomic_guard=getattr(guard,'check_connection',None)
            if callable(atomic_guard):
                atomic_guard(c)
            if _head(c)!=head or _sql(c,head)!=sql_sha or _override_sha(c,day)!=overrides:
                raise ValueError('发现建议准备期间来源或归类变更，未发布混合版本')
            c.execute('''INSERT INTO core_observation_discovery VALUES(?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(basis_date,version,input_sha256) DO NOTHING''',
                (identity,day,VERSION,head['market_snapshot_id'],head['primary_snapshot_id'],seed,fingerprint,
                 dumps(file),dumps(background),dumps(projection),now_ms()))
            from app.core import new_id
            c.execute('''INSERT INTO retention_pin(pin_id,snapshot_id,owner_kind,owner_id,created_at_ms)
                VALUES(?,?,'research',?,?) ON CONFLICT(snapshot_id,owner_kind,owner_id) DO NOTHING''',
                (new_id('pin'),head['primary_snapshot_id'],identity,now_ms()))
    except BaseException:
        from app.services.core_observation_worker import _discard_unreferenced
        _discard_unreferenced(file)
        raise
    return {'discovery_id':identity,'market':background,'discovery':projection,
            'input_sha256':seed,'source_fingerprint':fingerprint,
            'source_guard':{'basis_date':day,'overrides_sha256':overrides},'source_inputs':inputs}


def read_projection(connection,requested):
    row=connection.execute('''SELECT * FROM core_observation_discovery WHERE basis_date<=? AND version=?
        ORDER BY basis_date DESC,created_at_ms DESC,discovery_id DESC LIMIT 1''',(requested,VERSION)).fetchone()
    if row is None:
        return {'version':VERSION,'requested_date':requested,'basis_date':None,'state':'pending','suggestions':[],
                'reason':'唯一worker尚未准备该日或更早的真实来源发现建议；读取不取行情。'}
    value=json.loads(row['payload_json'])
    maintained={r['instrument_id']:r['candidate_id'] for r in connection.execute('SELECT candidate_id,instrument_id FROM core_observation_candidate')}
    return {**value,'requested_date':requested,'created_at_ms':row['created_at_ms'],
            'suggestions':[{**item,'maintained_candidate_id':maintained.get(item['instrument_id'])} for item in value['suggestions']],
            'known_time_notice':'按当前留存来源生成的发现建议；生成时间独立标明，不冒称当时已存在的计划。'}


def read_discovery(day=None):
    requested=domain.valid_day(day) if day is not None else domain.today()
    with connect() as c:
        c.execute('BEGIN');return read_projection(c,requested)


def accept(discovery_id,payload):
    if not isinstance(payload,dict) or set(payload)!={'instrument_id','source_fingerprint'}:
        domain.fail('接受建议需要明确instrument_id与已查看source_fingerprint')
    with connect() as c:
        c.execute('BEGIN')
        row=c.execute('SELECT * FROM core_observation_discovery WHERE discovery_id=?',(discovery_id,)).fetchone()
        if row is None:domain.fail('发现建议不存在',404)
        if row['source_fingerprint']!=payload['source_fingerprint']:domain.fail('发现来源指纹不符，请重新读取',409)
        item=next((v for v in json.loads(row['payload_json'])['suggestions'] if v['instrument_id']==payload['instrument_id']),None)
        if item is None:domain.fail('该股不在已查看发现建议内',404)
        existing=c.execute('SELECT candidate_id,revision FROM core_observation_candidate WHERE instrument_id=?',(item['instrument_id'],)).fetchone()
    if existing:return {'state':'already_maintained',**dict(existing),'reason':'已有持续档案，未改写生命周期或恢复已归档资格。'}
    request={'instrument_id':item['instrument_id'],'name':item['name'],'observed_date':domain.today(),
        'direction':item['direction'],'batch':f"发现依据{item['source_date']}",'paths':item['paths'],'lifecycle':'trial',
        'reason':item['selection_reason'],'evidence':item['evidence'],'falsification':item['falsification']}
    created=domain.create_candidate(request)
    return {'state':'accepted','discovery_id':discovery_id,**created}
