"""唯一 worker 在当档已知范围内选择临时热点，保留来源和原手动池边界。"""
from __future__ import annotations

import json

from fastapi import HTTPException

from app.core import digest, dumps
from app.services import core_observation_manual as manual
from app.services import core_observation_manual_suggestions as suggestions
from app.services import intraday_mainline as mainline
from app.services import intraday_mainline_sources as sources

VERSION = 'core-hot-v1'
LEADER_LIMIT = 6
TOPIC_LIMIT = 3
MATERIAL_ERRORS = (KeyError, ValueError, TypeError, AttributeError, OSError, HTTPException)


def _input(connection, day, at, head):
    prior = head['business_date']
    opening = sources.opening(day)
    close = sources.close_record(connection, prior, generation=head['market_snapshot_id'], before=opening)
    frames = connection.execute('''SELECT ordinal,source_id,source_sha256,content_sha256,recorded_at_ms
        FROM intraday_mainline_frame WHERE version=? AND trade_date=? AND slot!='close'
          AND recorded_at_ms<=? AND available_at<=? ORDER BY ordinal''',
        (mainline.VERSION, day, manual.timestamp(at), at.isoformat()))
    return close, digest([VERSION, mainline.VERSION, day, head, close and close['manifest_sha256'],
                          [list(row) for row in frames]])


def _leaders(record, day, head):
    value, known = sources.read_close(record, with_names=True)
    if (known > sources.opening(day) or value['date'] != head['business_date']
            or value['generation'] != head['market_snapshot_id']):
        raise ValueError('前日收盘代际或发布时间不符')
    pool = value['pools']['limit_up']
    members = []
    for row in pool['items']:
        symbol, height = row['instrument_id'], row.get('continue_day_cnt')
        if not manual.STOCK_CODE.fullmatch(symbol) or type(height) is not int or height < 2:
            continue
        members.append({'instrument_id': symbol, 'name': (row.get('name') or symbol)[:80],
                        'amount': value['quotes'][symbol].get('amount'), 'height': height,
                        'event': (row.get('limit_up_reason') or '')[:160]})
    members.sort(key=lambda item: (-item['height'], -(item['amount'] or 0), item['instrument_id']))
    if not members:
        return None, '前日没有可核的连板样本' if pool['state'] == 'observed' else '前日涨停池缺档或不完整'
    return {'id': 'hot-close-' + day, 'name': '前日连板', 'kind': 'close',
            'date': head['business_date'], 'source_id': head['market_snapshot_id'],
            'source_sha256': record['manifest_sha256'], 'available_at': known.isoformat(),
            'reason': '前日收盘已核验连板，按板高、成交额依次选取', 'members': members[:LEADER_LIMIT]}, (
            None if pool['state'] == 'observed' else '前日涨停池仅部分覆盖，未作全市场排名')


def _topics(connection, day, at, head):
    groups = suggestions._suggestions(connection, day, at, frozen_head=head)
    return [{**group, 'id': 'hot-topic-' + group['id'], 'kind': 'topic', 'date': day,
             'members': group['members'][:2]} for group in groups[:TOPIC_LIMIT]]


def _related(day, head, members, *, before=None):
    prior = head['business_date']
    rows, sha = sources.verified_topics(head['market_snapshot_id'], prior, before=before or sources.opening(day))
    catalog = sources.topic_index(rows, prior)
    tags = {symbol: [] for symbol in members}
    for topic in sorted(catalog.values(), key=lambda row: (row['kind'] != 'industry', row['key'])):
        for symbol in topic['symbols'] & members:
            tags[symbol].append({k: topic[k] for k in ('name', 'kind', 'code', 'source', 'membership_date')})
    return {key: {'topics': items[:10], 'total': len(items)} for key, items in tags.items()}, sha


def bind_related(day, batches, slots, items, auction, auction_basis):
    """按各自原代际绑定，竞价须在其冻结前已有目录，缺档不使用当日收盘或现有名单。"""
    plan = {}
    last = {}
    for slot, (_, frozen) in batches.items():
        for member in frozen['members']:
            last[member['instrument_id']] = frozen['head']
    for member in items:
        head = last.get(member['instrument_id'])
        if head:
            plan.setdefault((head['market_snapshot_id'], head['business_date'], None), []).append(member)
    for entry in slots:
        if entry.get('compact') or entry['slot'] not in batches:
            continue
        head = batches[entry['slot']][1]['head']
        plan.setdefault((head['market_snapshot_id'], head['business_date'], None), []).extend(entry['items'])
    if auction_basis and auction_basis[4]:
        prior, cutoff, _, _, generation = auction_basis
        plan.setdefault((generation, prior, sources.local_stamp(cutoff)), []).extend(auction['items'])
    for (generation, prior, before), members in plan.items():
        if not members or prior >= day or not sources.GENERATION.fullmatch(str(generation)):
            continue
        try:
            related, _ = _related(day, {'market_snapshot_id': generation, 'business_date': prior},
                                  {m['instrument_id'] for m in members}, before=before)
        except MATERIAL_ERRORS:
            continue
        for member in members:
            member['related'] = related.get(member['instrument_id'])


def prepare(connection, day, at, head, revision):
    """交易日目录和归属只在首次或出现新主线帧时核验，不在写事务内读 Parquet。"""
    record, fingerprint = _input(connection, day, at, head)
    saved = connection.execute('''SELECT * FROM core_manual_hot_snapshot
        WHERE trade_date=? AND sampling_revision=? AND input_sha256=?''',
        (day, revision, fingerprint)).fetchone()
    if saved:
        return unpack(saved) if saved['recorded_at_ms'] <= manual.timestamp(at) else None
    groups, gaps = [], []
    try:
        leaders, note = _leaders(record, day, head)
        if leaders:
            groups.append(leaders)
        if note:
            gaps.append(note)
    except MATERIAL_ERRORS:
        gaps.append('前日收盘连板来源或发布时间待核')
    try:
        topics = _topics(connection, day, at, head)
    except MATERIAL_ERRORS:
        topics = []
    if not topics:
        gaps.append('尚无同代际、独立多股响应的盘中题材留档')
    groups.extend(topics)
    members = {member['instrument_id'] for group in groups for member in group['members']}
    related, sha = {}, None
    if members:
        try:
            related, sha = _related(day, head, members)
        except MATERIAL_ERRORS:
            gaps.append('缺少开盘前已发布的行业题材目录')
    payload = {'version': VERSION, 'date': day, 'head': head, 'revision': revision, 'input_sha256': fingerprint,
               'groups': groups, 'gaps': gaps, 'related': related, 'membership_sha256': sha}
    if len(dumps(payload).encode()) > 131072:
        payload.update(related={}, membership_sha256=None, gaps=[*gaps, '归属明细超过单次存档限制'])
    return payload | {'roster_id': digest(payload)}


def unpack(row):
    payload = json.loads(row['payload_json'])
    if (digest(payload) != row['roster_id'] or payload['date'] != row['trade_date']
            or payload['revision'] != row['sampling_revision'] or payload['input_sha256'] != row['input_sha256']):
        raise ValueError('自动热点原范围无法核验')
    return payload | {'roster_id': row['roster_id'], 'recorded_at_ms': row['recorded_at_ms']}


def freeze(connection, roster, *, at, observed):
    if roster.get('recorded_at_ms') is not None:
        return
    if _input(connection, roster['date'], observed, roster['head'])[1] != roster['input_sha256']:
        raise ValueError('原来源已变化，下档重新核验')
    body = {k: v for k, v in roster.items() if k != 'roster_id'}
    connection.execute('''INSERT INTO core_manual_hot_snapshot(
        roster_id,trade_date,sampling_revision,input_sha256,recorded_at_ms,payload_json)
        VALUES(?,?,?,?,?,?)''', (roster['roster_id'], roster['date'], roster['revision'],
                                 roster['input_sha256'], manual.timestamp(at), dumps(body)))


def merge(pool, roster):
    """手动股不挤出，重合股票仅追加所属组，整档最多一次请求。"""
    if not roster:
        return pool
    members = {m['instrument_id']: {**m, 'group_ids': list(m['group_ids'])} for m in pool['items']}
    groups = list(pool['groups'])
    for group in roster['groups']:
        selected = False
        for candidate in group['members']:
            code = candidate['instrument_id']
            if code not in members:
                if len(members) >= manual.CAPACITY:
                    continue
                members[code] = {'instrument_id': code, 'name': candidate['name'], 'group_ids': []}
            members[code]['group_ids'].append(group['id'])
            selected = True
        if selected:
            entry = {'id': group['id'], 'name': group['name'], 'automatic': True}
            if group['kind'] == 'topic':
                entry['origin'] = {k: group[k] for k in (
                    'id', 'topic_id', 'round_id', 'source_id', 'source_sha256', 'observed_at', 'stage', 'date')}
            groups.append(entry)
    return {**pool, 'groups': groups, 'items': list(members.values())}


def checked(connection, params):
    plan = manual.policy(connection, params['config']['revision'])
    if (plan['interval_minutes'] == 1) != (params['version'] == manual.MINUTE_VERSION):
        raise ValueError('授权的采样节奏不符')
    if plan['include_hot'] != bool(params.get('hot_roster_id')):
        raise ValueError('自动热点范围不符')
    if not plan['include_hot']:
        return None
    row = connection.execute('''SELECT * FROM core_manual_hot_snapshot WHERE roster_id=? AND trade_date=?
        AND sampling_revision=? AND recorded_at_ms<?''', (params['hot_roster_id'], params['date'],
        params['config']['revision'], params['deadline_at_ms'])).fetchone()
    if not row:
        raise ValueError('原热点范围缺失')
    roster = unpack(row)
    if roster['head'] != params['head'] or roster.get('version') != VERSION:
        raise ValueError('原热点范围代际不符')
    return roster
