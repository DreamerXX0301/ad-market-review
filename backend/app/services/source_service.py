"""Source configuration and evidence-backed account capabilities."""
from __future__ import annotations
from app.services.supplement_access import supplement_reader
import datetime as dt
import json
import re
from uuid import uuid4
from fastapi import HTTPException
from app.core import connect, dumps, new_id, now_ms
from app.infrastructure.credentials import CredentialStore
from app.adapters.providers import ProviderClient, ProviderError, provider_connection_scope

CAPABILITIES = {"daily": "个股日K", "index": "指数日K", "adjustment": "复权与除权", "topics": "题材与行业", "realtime": "行情快照", "minutes": "分钟K", "level2": "五档盘口", "financial": "财务", "bulk": "全市场批量"}
CATALOG = {
    "fuyao": {"name": "扶摇", "tier": "注册免费", "billing_mode":"registered_free", "requires_key":True, "sync_supported":True, "configuration_note":"扶摇使用免费注册Key，没有付费套餐需要选择；每项能力仍以当前Key的真实探测结果为准。", "description": "免费注册Key；用于全市场盘后同步。日K、指数、题材等能力逐项验证。", "supported": {"daily", "index", "adjustment", "topics", "realtime", "financial", "bulk"}},
    "tickflow-public": {"name": "TickFlow 公共历史", "tier": "免Key免费", "billing_mode":"public_free", "requires_key":False, "sync_supported":False, "configuration_note":"公共免费服务无需Key，直接验证日K与指数查询；本项目未接入它的全市场批量同步。", "description": "无需Key的日周历史查询，适合指数、个股与交叉核验。", "supported": {"daily", "index"}},
    "tickflow": {"name": "TickFlow", "tier": "按账号实际权限", "billing_mode":"account", "requires_key":True, "sync_supported":False, "configuration_note":"免费与付费账号都只需填写自己的Key，不用在此选择套餐。界面逐项显示实际探测结果，不根据账号标签授予权限。", "description": "填写现有账号Key；免费或付费权限都以接口探测为准。", "supported": set(CAPABILITIES)},
}


def _credential_name(identifier, profile):
    reference = profile['credential_ref'] if profile else None
    legacy = (None, 'unconfigured:' + identifier, 'encrypted:' + identifier)
    if reference in legacy:
        return identifier
    if isinstance(reference, str) and reference.startswith('encrypted:'):
        name = reference.removeprefix('encrypted:')
        if re.fullmatch(re.escape(identifier) + r'-[0-9a-f]{32}', name):
            return name
    raise ValueError('数据源凭据引用无法核验，请重新配置该来源')


def _profile(connection, identifier):
    return connection.execute('SELECT enabled, credential_ref FROM provider_connection WHERE connection_id=?',
                              (identifier,)).fetchone()


def configured(connection, identifier):
    profile = _profile(connection, identifier)
    return bool(profile and profile['enabled'] and (identifier == 'tickflow-public'
                or CredentialStore().exists(_credential_name(identifier, profile))))


def stored_key(connection, identifier):
    """Read the exact stored credential without checking the source switch."""
    if identifier == 'tickflow-public':
        return None
    profile = _profile(connection, identifier) if connection is not None else None
    return CredentialStore().get(_credential_name(identifier, profile))


def _latest_probes(connection, revisions):
    """Select current-credential evidence in SQLite, then decode only winners."""
    expected = [(identifier, revisions.get(identifier, 'legacy')) for identifier in CATALOG]
    if any(not isinstance(revision, str) for _, revision in expected):
        # Older local settings could contain arbitrary JSON. Preserve their
        # Python equality semantics without treating JSON objects as strings.
        latest = {}
        for row in connection.execute('SELECT * FROM capability_probe ORDER BY probed_at_ms,rowid'):
            evidence = json.loads(row['evidence_json'])
            if evidence.get('credential_revision', 'legacy') == revisions.get(row['connection_id'], 'legacy'):
                latest[(row['connection_id'], row['capability'])] = {**dict(row), '_evidence': evidence}
        return latest
    placeholders = ','.join('(?,?)' for _ in expected)
    rows = connection.execute('''WITH expected(connection_id,revision) AS (VALUES '''+placeholders+'''),
        ranked AS (
            SELECT p.*,row_number() OVER (
                PARTITION BY p.connection_id,p.capability
                ORDER BY p.probed_at_ms DESC,p.rowid DESC) AS position
            FROM expected e JOIN capability_probe p ON p.connection_id=e.connection_id
            WHERE (json_type(p.evidence_json,'$.credential_revision') IS NULL AND e.revision='legacy')
               OR (json_type(p.evidence_json,'$.credential_revision')='text'
                   AND json_extract(p.evidence_json,'$.credential_revision')=e.revision)
        ) SELECT * FROM ranked WHERE position=1''',
        tuple(value for row in expected for value in row))
    return {(row['connection_id'], row['capability']): {**dict(row), '_evidence': json.loads(row['evidence_json'])}
            for row in rows}


def list_sources(*, include_supplement=True):
    vault = CredentialStore()
    with connect() as connection:
        connection.execute('BEGIN')
        profiles = {r["connection_id"]: dict(r) for r in connection.execute("SELECT * FROM provider_connection")}
        settings={row['key']:json.loads(row['value_json']) for row in connection.execute(
            "SELECT key,value_json FROM platform_setting WHERE key='active_source' OR key LIKE 'source-credential-revision:%'")}
        revisions={key.removeprefix('source-credential-revision:'):value for key,value in settings.items()
                   if key.startswith('source-credential-revision:')}
        latest = _latest_probes(connection, revisions)
        active_source = settings.get('active_source', 'fuyao')
    result = []
    for identifier, meta in CATALOG.items():
        profile = profiles.get(identifier, {})
        verified = [r for (source, _), r in latest.items() if source == identifier]
        capabilities = []
        for key, name in CAPABILITIES.items():
            probe = latest.get((identifier, key))
            document = key in meta["supported"]
            state = "available" if probe and probe["account_access"] == "allowed" else "locked" if probe and probe["account_access"] == "denied" else "unsupported" if not document else "unverified"
            evidence=probe['_evidence'] if probe else {}
            reason = evidence.get("reason") if probe else "适配器支持，等待此账号单项核验" if document else "本项目尚未适配此能力，不能由此判断供应商全部权限"
            capabilities.append({"key": key, "name": name, "status": state, "reason": reason, "checked_at":probe['probed_at_ms'] if probe else None, "account_access":probe['account_access'] if probe else None, "sample":evidence.get('sample')})
        configured = identifier == "tickflow-public" or vault.exists(_credential_name(identifier, profile))
        # Pricing labels describe the source, never user-declared permissions.
        # Legacy source-tier settings are preserved but no longer presented as
        # account facts, including incorrectly saved paid labels for Fuyao.
        result.append({"source_id": identifier, "name": meta["name"], "tier": meta["tier"], "billing_mode":meta['billing_mode'], "requires_key":meta['requires_key'], "sync_supported":meta['sync_supported'], "configuration_note":meta['configuration_note'], "configured": configured, "enabled": bool(profile.get("enabled", True)), "status": "verified" if any(r["account_access"] == "allowed" for r in verified) else "unverified" if configured else "needs_key", "description": meta["description"], "capabilities": capabilities, "last_verified_at": max((r["probed_at_ms"] for r in verified), default=None), "active": active_source == identifier})
    response = {"items": result, "total": len(result)}
    if include_supplement:
        response['public_supplement'] = supplement_status()
    return response


@supplement_reader
def supplement_status():
    """Read accepted evidence only; visiting settings never starts remote requests."""
    from app.core import get_market
    from app.services.market_supplement import load_supplement_status
    from app.services.sector_history import sector_prices_for_date
    from app.services.supplement_policy import FUND_FLOW_RETIRED
    market=get_market();status=market.status();doc=load_supplement_status(status.get('snapshot_id'))
    day=doc.get('target_date');pool=doc.get('public_pools',{}).get(day,{})
    flow=doc.get('fund_flows',{}).get(day,{})
    coverage=doc.get('annual_coverage',{}); down=doc.get('annual_down_coverage',{})
    sectors=sector_prices_for_date(doc,day) if day else {}
    rolling = _rolling_pool_coverage(doc, market.calendar(), day) if day and callable(getattr(market, 'calendar', None)) else None
    def retained_rows(record):
        items = record.get('items')
        return len(items) if isinstance(items, list) else None

    return {'source_id': 'akshare-public', 'name': 'AKShare同源公开补充', 'mode': 'supplement', 'tier': '免Key免费',
            'target_date': day, 'quality': doc.get('quality', 'not_synced'),
            'seal_rows': retained_rows(pool), 'seal_complete': pool.get('complete', False),
            'fund_flow_rows': retained_rows(flow), 'fund_flow_complete': flow.get('complete', False),
            'fund_flow_retired': doc.get('fund_flow_policy') == FUND_FLOW_RETIRED,
            'sector_index_rows': retained_rows(sectors) if not sectors.get('unavailable_reason') else None,
            'sector_index_catalog_count': sectors.get('coverage', {}).get('catalog_count'),
            'sector_index_complete': sectors.get('complete') is True,
            'annual_observed_days': coverage.get('observed_days'),
            'annual_covered_days': coverage.get('covered_days'), 'annual_expected_days': coverage.get('expected_days'),
            'annual_start_known': coverage.get('year_start_in_calendar'),
            'annual_complete': coverage.get('complete', False),
            'annual_down_observed_days': down.get('observed_days'),
            'annual_down_covered_days': down.get('covered_days'), 'annual_down_expected_days': down.get('expected_days'),
            'annual_down_start_known': down.get('year_start_in_calendar'),
            'annual_down_complete': down.get('complete', False),
            'rolling_year': rolling,
            'failures': doc.get('failures', [])[-5:], 'failure_reason': doc.get('failure_reason'),
            'description': 'AKShare 同源公开接口补充封板明细，扶摇提供涨跌停来源池和板块日行情。板块日行情与历史成员分别核验。',
            'seal_sequence_available': False}


def _pool_days(doc, field):
    states = doc.get('limit_pool_days', {}).get(field)
    if states is not None:
        return states
    return {value: 'complete' if record.get('complete') is True else 'partial'
            for value, record in doc.get(field, {}).items()
            if isinstance(record, dict) and isinstance(record.get('items'), list)}


def _rolling_pool_coverage(doc, calendar, day):
    from .limit_pool_scope import rolling_start

    start = rolling_start(day)
    # Without a calendar covering the full window, the expected total is unknown.
    if not calendar or min(calendar) > start or day not in calendar:
        return None
    expected = {value for value in calendar if start <= value <= day}
    result = {'start': start, 'end': day}
    for key, field in (('up', 'annual_pools'), ('down', 'annual_down_pools')):
        states = _pool_days(doc, field)
        observed = expected.intersection(states)
        result[key] = {'expected_days': len(expected), 'observed_days': len(observed),
                       'covered_days': sum(states[value] == 'complete' for value in observed)}
    return result


def configure(identifier, payload):
    if identifier not in CATALOG:
        raise HTTPException(404, "数据源不存在")
    for field in ('enabled', 'active'):
        if field in payload and type(payload[field]) is not bool:
            raise HTTPException(422, f'{field} 须为布尔值')
    key = payload.get("api_key")
    if identifier != "tickflow-public" and key is not None and not isinstance(key, str):
        raise HTTPException(422, 'Key格式无效')
    store = CredentialStore()
    with store.source_write_lock(identifier):
        settings = {}
        credential_ref = None
        if key and identifier != 'tickflow-public':
            revision = identifier + '-' + uuid4().hex
            try:
                credential_ref = store.save(revision, key, replace=False)
            except ValueError as error:
                raise HTTPException(422, str(error)) from None
            settings['source-credential-revision:' + identifier] = revision
        if payload.get('active', True):
            settings['active_source'] = identifier
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            if credential_ref:
                connection.execute('UPDATE provider_connection SET credential_ref=? WHERE connection_id=?',
                                   (credential_ref, identifier))
            if 'enabled' in payload:
                connection.execute('UPDATE provider_connection SET enabled=? WHERE connection_id=?',
                                   (int(payload['enabled']), identifier))
            connection.executemany('''INSERT INTO platform_setting(key,value_json,updated_at_ms) VALUES(?,?,?)
                ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms''',
                [(key, dumps(value), now_ms()) for key, value in settings.items()])
        # Legacy tier is accepted but cannot grant or label account capabilities.
        return next(r for r in list_sources(include_supplement=False)["items"] if r["source_id"] == identifier)


def client(identifier=None):
    adapter, _ = _session(identifier)
    return adapter


def _credential_revision(connection, identifier):
    row = connection.execute('SELECT value_json FROM platform_setting WHERE key=?',
                             ('source-credential-revision:' + identifier,)).fetchone()
    return json.loads(row[0]) if row else 'legacy'


def _session(identifier):
    with connect() as connection:
        connection.execute('BEGIN')
        if not identifier:
            row = connection.execute("SELECT value_json FROM platform_setting WHERE key='active_source'").fetchone()
            identifier = json.loads(row[0]) if row else 'fuyao'
        if identifier not in CATALOG:
            raise ProviderError('没有可用数据源')
        profile = _profile(connection, identifier)
        if profile and not profile['enabled']:
            raise ProviderError('此数据源已停用，请先在配置中启用')
        revision = _credential_revision(connection, identifier)
        name = _credential_name(identifier, profile)
    key = None if identifier == 'tickflow-public' else CredentialStore().get(name)
    return ProviderClient(identifier, key), revision


@provider_connection_scope()
def verify(identifier):
    adapter, revision = _session(identifier)
    if CATALOG[identifier]['requires_key'] and not adapter.key:
        raise HTTPException(422,'请先保存此数据源的Key，再验证实际权限')
    end = int(dt.datetime.now(dt.timezone.utc).timestamp() * 1000)
    tests = [
        ("daily", "/api/a-share/prices/historical", {"thscode": "600519.SH", "interval": "1d", "start": end - 14 * 86400000, "end": end, "adjust": "none"}),
        ("index", "/api/a-share-index/prices/historical", {"thscode": "000001.SH", "interval": "1d", "start": end - 14 * 86400000, "end": end}),
        ('topics','/api/a-share-index/constituents/ths-stock-list',{'thscode':'881155.TI'}),
        ('realtime','/api/a-share/prices/snapshot',{'thscodes':'600519.SH'}),
        ('financial','/api/a-share/financials/income-statements',{'thscode':'600519.SH','period':'quarterly','limit':1}),
        ('adjustment','/api/dump/market-dumps/adjustment-factors/download-url',{}),
        ('bulk','/api/dump/market-dumps/daily-k-10d/download-url',{}),
    ] if identifier == "fuyao" else [("daily", "/v1/klines", {"symbol": "600519.SH", "period": "1d", "count": 2, "adjust": "none"}), ("index", "/v1/klines", {"symbol": "000001.SH", "period": "1d", "count": 2, "adjust": "none"})]
    for capability, path, params in tests:
        allowed, reason, state = "allowed", "本次小样请求成功；不代表全市场历史完整", "partial"
        try:
            payload = adapter.request(path, params)
            data = payload["data"]
            values = data.get("item", data.get("timestamp", data.get('presigned_url',[]))) if isinstance(data, dict) else data
            if not values:
                raise ProviderError("请求成功但样本为空，覆盖尚未确认")
        except ProviderError as error:
            allowed = "denied" if error.status in (401, 403) or error.code in (2001, 2003) else "temporary_error"
            reason, state = str(error), "unknown"
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            profile = _profile(connection, identifier)
            if not profile or not profile['enabled'] or _credential_revision(connection, identifier) != revision:
                raise HTTPException(409, '数据源配置已变化，请重新验证')
            sample='下载授权已验证，文件字段与完整性须经同步另验' if capability in ('adjustment','bulk') else '单一标的或成员样本，不代表全市场完整'
            connection.execute("INSERT INTO capability_probe(probe_id,connection_id,capability,document_support,account_access,coverage_state,probed_at_ms,schema_version,evidence_json) VALUES(?,?,?,?,?,?,?,?,?)", (new_id("probe"), identifier, capability, "supported", allowed, state, now_ms(), "provider-v1", dumps({"reason": reason, "endpoint": path, "sample": sample,'credential_revision':revision})))
    return next(r for r in list_sources(include_supplement=False)["items"] if r["source_id"] == identifier)
