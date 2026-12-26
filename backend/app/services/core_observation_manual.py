"""Manual stock identities, grouping and independent collection authorization."""
from __future__ import annotations

from datetime import datetime
import json

from fastapi import HTTPException

from app.core import connect, dumps, get_market, new_id
from app.services import intraday_monitor as monitor
from app.services.increment_access import require_business_unlocked
from app.services.intraday_monitor_capture import BATCH_SIZE, STOCK_CODE
from app.services.noon_collection import CHINA

CAPACITY = BATCH_SIZE
GROUP_CAPACITY = 100
INTERVAL_MINUTES = 5
SAMPLE_VERSION = 'core-observation-manual-5m-v1'
MINUTE_VERSION = 'core-observation-manual-1m-v1'
SAMPLE_VERSIONS = (SAMPLE_VERSION, MINUTE_VERSION)
HOT_CAPACITY = 12
DAY_STOP = '来源认证、权限或限流拒绝，今日核心观察停止请求'
AUCTION_VERSION = 'core-observation-manual-auction-v1'


def now_china():
    return datetime.now(CHINA)


def timestamp(at=None):
    return int((at or now_china()).timestamp() * 1000)


def day_value(day=None):
    day = now_china().date().isoformat() if day is None else day
    if not monitor._day(day):
        raise HTTPException(422, '观察日期须为有效的 YYYY-MM-DD')
    return day


def _revision_row(connection, table, before_ms):
    if before_ms is None:
        return connection.execute(f'SELECT * FROM {table} ORDER BY revision DESC LIMIT 1').fetchone()
    return connection.execute(f'''SELECT * FROM {table} WHERE recorded_at_ms<?
        ORDER BY recorded_at_ms DESC,revision DESC LIMIT 1''', (before_ms,)).fetchone()


def pool(connection, *, before_ms=None):
    row = _revision_row(connection, 'core_manual_pool_revision', before_ms)
    return {'revision': row['revision'], **json.loads(row['payload_json'])} if row else {
        'revision': 0, 'items': [], 'groups': []}


def config(connection, *, before_ms=None):
    row = _revision_row(connection, 'core_manual_settings_revision', before_ms)
    return ({**dict(row), 'sampling_enabled': bool(row['sampling_enabled']), 'auction_enabled': bool(row['auction_enabled'])}
        if row else {'revision': 0, 'recorded_at_ms': 0, 'sampling_enabled': False, 'auction_enabled': False,
                     'sampling_revision': 0, 'auction_revision': 0})


def policy(connection, revision):
    # 首次安装、旧授权、停用及恢复副本没有新政策。不得沿用上次的一分钟或自动范围。
    row = connection.execute('''SELECT interval_minutes,include_hot FROM core_manual_sampling_policy
        WHERE sampling_revision=?''', (revision,)).fetchone()
    return {'interval_minutes': row[0], 'include_hot': bool(row[1])} if row else {
        'interval_minutes': INTERVAL_MINUTES, 'include_hot': False}


def stopped(connection, day):
    return connection.execute('''SELECT 1 FROM core_observation_sample_batch WHERE trade_date=?
        AND sampling_version IN (?,?) AND reason=? LIMIT 1''', (day, *SAMPLE_VERSIONS, DAY_STOP)).fetchone() is not None


def switch(connection, key):
    settings = config(connection)
    return {'enabled': settings[key + '_enabled'], 'revision': settings[key + '_revision']}


def calendar_config(connection):
    settings = config(connection)
    return {key: settings[key] for key in ('sampling_enabled', 'sampling_revision', 'auction_enabled', 'auction_revision')}


def _public_pool(value, *, today=None):
    return {**value, 'capacity': CAPACITY, 'group_capacity': GROUP_CAPACITY, 'today': day_value(today)}


def read_pool():
    from app.services.core_observation_manual_auction import read_session as read_auction
    from app.services.core_observation_manual_session import _saved_auction
    from app.services.observation_display_date import default_display_date

    at = now_china()
    today = at.date().isoformat()
    with connect() as connection:
        connection.execute('BEGIN')
        current = pool(connection)
        head = monitor._head(connection)
        sampled = connection.execute('''SELECT max(trade_date) FROM core_observation_sample_batch
            WHERE trade_date<=? AND sampling_version IN (?,?) AND status IN ('succeeded','partial')''',
            (today, *SAMPLE_VERSIONS)).fetchone()[0]
        auction = connection.execute('''SELECT scope.trade_date FROM core_manual_auction_scope scope
            JOIN market_auction_snapshot snapshot USING(trade_date,job_id)
            WHERE scope.trade_date<? ORDER BY scope.trade_date DESC LIMIT 1''', (today,)).fetchone()
        default = default_display_date(connection, at, sampled, auction[0] if auction else None,
            (head or {}).get('business_date'))
        terminal = read_auction(connection, today) if default != today and at.strftime('%H:%M:%S') >= '09:25:30' else None
    if terminal and terminal[1] and terminal[1]['recorded_at_ms'] <= timestamp(at):
        if _saved_auction(today, at, *terminal)['coverage']['observed'] > 0:
            default = today
    return {**_public_pool(current, today=today), 'default_date': default}


def _require_revision(payload, allowed):
    if (not isinstance(payload, dict) or set(payload) != set(allowed) | {'revision'}
            or type(payload.get('revision')) is not int or payload['revision'] < 0):
        raise HTTPException(422, '提交需要当前整数版本及完整操作字段')


def _compare_revision(current, expected):
    if current != expected:
        raise HTTPException(409, '核心观察设置或名单已变化，请刷新后再提交')


def _stock_name(symbol):
    if not isinstance(symbol, str) or not STOCK_CODE.fullmatch(symbol):
        raise HTTPException(422, '请选择本地证券搜索中已知的 A 股')
    market = get_market()
    identity = next((row for row in market.instruments(symbol, limit=100)
                     if row.get('instrument_id', row.get('thscode')) == symbol), None)
    if not identity or identity.get('kind', identity.get('asset_type', 'stock')) not in ('stock', 'equity', 'a_share', 'A'):
        raise HTTPException(422, '请选择本地证券搜索中已知的 A 股')
    return identity.get('name') or identity.get('display_name') or symbol


def _group_ids(value, groups):
    if (not isinstance(value, list) or len(value) > GROUP_CAPACITY
            or any(not isinstance(key, str) or len(key) > 128 for key in value)):
        raise HTTPException(422, '归属必须是有效的分组 ID 列表')
    known = {group['id'] for group in groups}
    if not set(value) <= known:
        raise HTTPException(422, '分组不存在，请重新读取股票池')
    return list(dict.fromkeys(value))


def _group_name(name, groups, *, exclude=None):
    if not isinstance(name, str) or len(name) > 512 or not (name := name.strip()) or len(name) > 80:
        raise HTTPException(422, '分组名称去掉首尾空白后须为 1 至 80 字')
    if any(group['name'].casefold() == name.casefold() and group['id'] != exclude for group in groups):
        raise HTTPException(409, '分组名称已经存在')
    return name


def _require_capacity(items, groups):
    if len(items) > CAPACITY:
        raise HTTPException(409, f'手动股票池最多 {CAPACITY} 只，请先移除股票')
    if len(groups) > GROUP_CAPACITY:
        raise HTTPException(409, f'分组最多 {GROUP_CAPACITY} 个，请先移除分组')


def update_pool(revision, mutation):
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        current = pool(connection)
        _compare_revision(current['revision'], revision)
        before = dumps({key: current[key] for key in ('items', 'groups')})
        mutation(current['items'], current['groups'])
        _require_capacity(current['items'], current['groups'])
        after = dumps({key: current[key] for key in ('items', 'groups')})
        if after != before:
            current['revision'] += 1
            connection.execute('INSERT INTO core_manual_pool_revision VALUES(?,?,?)',
                (current['revision'], timestamp(), after))
    return _public_pool(current)


def add_stock(payload):
    _require_revision(payload, ('instrument_id', 'group_ids'))
    symbol = payload['instrument_id']
    name = _stock_name(symbol)

    def add(items, groups):
        if any(item['instrument_id'] == symbol for item in items):
            raise HTTPException(409, '股票已在手动池中，请修改现有归属')
        items.append({'instrument_id': symbol, 'name': name, 'group_ids': _group_ids(payload['group_ids'], groups)})

    return update_pool(payload['revision'], add)


def collect_stocks(payload):
    """Only explicit user selections enter the current pool. Never replace a prior membership."""
    _require_revision(payload, ('instrument_ids', 'group_id', 'new_group'))
    symbols = payload['instrument_ids']
    group_id, new_group = payload['group_id'], payload['new_group']
    if (not isinstance(symbols, list) or not 1 <= len(symbols) <= CAPACITY
            or any(not isinstance(x, str) or not STOCK_CODE.fullmatch(x) for x in symbols)
            or len(set(symbols)) != len(symbols)):
        raise HTTPException(422, '请选择有效且不重复的股票')
    if ((group_id is not None and not isinstance(group_id, str))
            or (new_group is not None and not isinstance(new_group, str))
            or (group_id is not None and new_group is not None)):
        raise HTTPException(422, '请选择已有分组或新建分组')
    # Resolve identities from the local catalog before taking the SQLite writer lock.
    names = {symbol: _stock_name(symbol) for symbol in symbols}

    def collect(items, groups):
        target = _new_group(new_group, groups)['id'] if new_group is not None else group_id
        membership = _group_ids([target] if target is not None else [], groups)
        existing = {item['instrument_id']: item for item in items}
        for symbol, name in names.items():
            if symbol not in existing:
                items.append({'instrument_id': symbol, 'name': name, 'group_ids': membership.copy()})
            elif target and target not in existing[symbol]['group_ids']:
                existing[symbol]['group_ids'].append(target)

    return update_pool(payload['revision'], collect)


def update_stock(symbol, revision, group_ids=None, *, delete=False):
    def mutate(items, groups):
        item = next((item for item in items if item['instrument_id'] == symbol), None)
        if item is None:
            raise HTTPException(404, '股票不在手动池中')
        if delete:
            items.remove(item)
        else:
            item['group_ids'] = _group_ids(group_ids, groups)

    return update_pool(revision, mutate)


def _new_group(name, groups):
    group = {'id': new_id('core-group'), 'name': _group_name(name, groups)}
    groups.append(group)
    return group


def edit_group(revision, *, operation, group_id=None, name=None):
    def mutate(items, groups):
        if operation == 'add':
            _new_group(name, groups)
            return
        group = next((group for group in groups if group['id'] == group_id), None)
        if group is None:
            raise HTTPException(404, '分组不存在')
        if operation == 'rename':
            group['name'] = _group_name(name, groups, exclude=group_id)
        else:
            groups.remove(group)
            for item in items:
                item['group_ids'] = [key for key in item['group_ids'] if key != group_id]

    return update_pool(revision, mutate)


def _settings_view(connection, settings, at):
    from app.services.core_observation_sampling import _calendar
    from app.services.auction_automation import _config as global_auction_config, _legacy_configuration
    from app.services.auction_service import MAX_SYMBOLS
    from app.services.core_observation_manual_auction import latest_range

    day = at.date().isoformat()
    receipt = _calendar(connection, day, include_closed=True)
    count = len(pool(connection)['items'])
    global_config = global_auction_config(connection)
    mode = 'independent'
    if global_config['mode'] == 'daily':
        mode = 'legacy' if _legacy_configuration(global_config) else 'shared'
    plan = policy(connection, settings['sampling_revision'])

    def readiness(feature):
        if not settings[feature + '_enabled']:
            return 'disabled', '此项采集尚未授权'
        if feature == 'sampling' and stopped(connection, day):
            return 'source_blocked', DAY_STOP
        if not count and not (feature == 'sampling' and plan['include_hot']):
            return 'empty_pool', '手动池为空，不请求股票'
        allowed, reason = monitor._preconditions(connection, at)
        if not allowed:
            return 'waiting_source', reason
        if at.weekday() >= 5 or receipt and day not in receipt['days']:
            return 'closed', '当日休市'
        if receipt is None:
            return 'waiting_calendar', '当日正式交易日历尚未核验'
        if feature == 'sampling':
            position = receipt['days'].index(day)
            head = monitor._head(connection)
            if at.strftime('%H:%M') < '15:00' and (not position or head['business_date'] != receipt['days'][position - 1]):
                return 'waiting_basis', '严格前一市场交易日的正式行情尚未就绪'
        if feature == 'auction':
            if mode == 'legacy':
                return 'waiting_config', '全局竞价保留了旧配置，请在自动采集计划中核对每日竞价设置'
            if mode == 'shared':
                return 'shared_scope', '全局竞价原范围优先，手动股只使用已覆盖和剩余名额'
        if feature == 'sampling' and plan['include_hot']:
            return 'ready', f'手动池 {count} 只优先，其余名额用于今日热点，有可核验样本后再请求'
        return 'ready', f'已授权在原有效窗口核验 {count} 只手动股'

    sampling_state, sampling_reason = readiness('sampling')
    auction_state, auction_reason = readiness('auction')
    selection_state, selection_reason = (sampling_state, sampling_reason) if settings['sampling_enabled'] else (auction_state, auction_reason)
    return {key: settings[key] for key in ('revision', 'sampling_enabled', 'auction_enabled')} | {
        **plan, 'capacity': CAPACITY, 'pool_count': count, 'hot_capacity': HOT_CAPACITY,
        'max_quote_requests_per_day': 240 // plan['interval_minutes'],
        'selection_state': selection_state, 'selection_reason': selection_reason,
        'sampling_state': sampling_state, 'sampling_reason': sampling_reason,
        'auction_state': auction_state, 'auction_reason': auction_reason,
        'auction_scope': {'mode': mode, 'capacity': MAX_SYMBOLS,
                          'last_frozen': latest_range(connection, day)}}


def read_settings():
    with connect() as connection:
        connection.execute('BEGIN')
        return _settings_view(connection, config(connection), now_china())


def save_settings(payload):
    keys = set(payload) - {'revision'}
    switches = {'sampling_enabled', 'auction_enabled'}
    options = {'interval_minutes', 'include_hot'}
    if (not keys & switches or keys - switches - options
            or any(type(payload[key]) is not bool for key in keys - {'interval_minutes'})):
        raise HTTPException(422, '至少显式提交一个布尔采集开关')
    if keys & options and (payload.get('sampling_enabled') is not True or not options <= keys
            or type(payload['interval_minutes']) is not int or payload['interval_minutes'] not in (1, 5)):
        raise HTTPException(422, '设置采样范围须同时确认开启、1 或 5 分钟间隔及是否纳入当日热点')
    _require_revision(payload, keys)
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        require_business_unlocked(connection)
        old = config(connection)
        _compare_revision(old['revision'], payload['revision'])
        changed = {key: payload[key] for key in keys & switches if old[key] != payload[key]}
        custom = {key: payload[key] for key in keys & options}
        plan_changed = bool(custom and policy(connection, old['sampling_revision']) != custom)
        if changed or plan_changed:
            revision = old['revision'] + 1
            settings = {**old, **changed, 'recorded_at_ms': timestamp(), 'revision': revision}
            for key in changed:
                settings[key.replace('_enabled', '_revision')] = revision
            if plan_changed:
                settings['sampling_revision'] = revision
            connection.execute('''INSERT INTO core_manual_settings_revision(revision,recorded_at_ms,sampling_enabled,
                auction_enabled,sampling_revision,auction_revision) VALUES(:revision,:recorded_at_ms,:sampling_enabled,
                :auction_enabled,:sampling_revision,:auction_revision)''', settings)
            if custom and settings['sampling_revision'] == revision:
                connection.execute('''INSERT INTO core_manual_sampling_policy(sampling_revision,interval_minutes,include_hot)
                    VALUES(?,?,?)''', (revision, custom['interval_minutes'], custom['include_hot']))
            if changed.get('auction_enabled') is False:
                from app.services.core_observation_manual_auction import stop_pending
                stop_pending(connection)
        else:
            settings = old
        return _settings_view(connection, settings, now_china())


def freeze_support(connection, members, *, timestamp):
    """Choose the most recently edited explicit comparable line per stock and type."""
    rows = connection.execute('''SELECT instrument_id,line_type,annotation_id,price,updated_at_ms,revision
        FROM chart_annotation JOIN json_each(?) ids ON ids.value=instrument_id
        WHERE instrument_kind='stock' AND price_basis='none' AND line_type IN ('support','resistance')
          AND origin_json='{}' AND updated_at_ms BETWEEN ? AND ?
        ORDER BY updated_at_ms DESC,annotation_id''', (dumps([item['instrument_id'] for item in members]),
            int(datetime.fromtimestamp(timestamp / 1000, CHINA).replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000), timestamp))
    result = {}
    for row in rows:
        levels = result.setdefault(row['instrument_id'], {})
        levels.setdefault(row['line_type'], {key: row[key] for key in ('annotation_id', 'price', 'updated_at_ms', 'revision')}
            | {'frozen_at_ms': timestamp, 'price_basis': 'none'})
    return result
