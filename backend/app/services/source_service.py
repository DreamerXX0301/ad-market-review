"""Source configuration and evidence-backed account capabilities."""
from __future__ import annotations
from app.services.supplement_access import supplement_reader
import json
import re
from uuid import uuid4
from fastapi import HTTPException
from app.core import connect, dumps, new_id, now_ms
from app.infrastructure.credentials import CredentialStore
from app.adapters.providers import ProviderClient, ProviderError, provider_connection_scope
from app.adapters.source_catalog import CAPABILITIES, CATALOG, account_probes, free_source, probe_plan

_PROBE_AUTHORIZATION = 'market-probe-authorization-v1:'
_MISSING_AUTHORIZATION = object()
_MAX_REVISION = 2**53 - 1  # Reserved for a permanently closed grant, also in scripts/restore.py.


def _valid_revision(value):
    return type(value) is int and 0 <= value <= _MAX_REVISION


def _authorization(saved, credential_revision):
    # Only a missing row is a fresh installation. Treating a damaged or
    # overflowing counter as zero would make old consent requests valid again.
    if saved is _MISSING_AUTHORIZATION:
        return {'authorized': False, 'revision': 0}
    if (not isinstance(saved, dict) or set(saved) != {'revision', 'authorized', 'credential_revision'}
            or type(saved['authorized']) is not bool
            or (saved['authorized'] and not isinstance(saved['credential_revision'], str))
            or type(saved['revision']) is not int or not 0 < saved['revision'] < _MAX_REVISION):
        return {'authorized': False, 'revision': _MAX_REVISION}
    authorized = saved['authorized'] and saved['credential_revision'] == credential_revision
    return {'authorized': authorized, 'revision': saved['revision']}


def _read_authorization(connection, identifier, credential_revision):
    row = connection.execute('SELECT value_json FROM platform_setting WHERE key=?',
                             (_PROBE_AUTHORIZATION + identifier,)).fetchone()
    return _authorization(json.loads(row[0]) if row else _MISSING_AUTHORIZATION, credential_revision)


def _write_authorization(connection, identifier, authorized, expected_revision=None):
    credential_revision = _credential_revision(connection, identifier)
    if not isinstance(credential_revision, str):
        if authorized:
            raise HTTPException(409, '凭据版本无法核验，请重新配置来源')
        # A revocation needs no Key binding. Do not copy arbitrary legacy JSON.
        credential_revision = None
    current = _read_authorization(connection, identifier, credential_revision)
    if expected_revision is not None and current['revision'] != expected_revision:
        raise HTTPException(409, '账号验证授权已变化，请刷新后重试')
    # Every grant must leave a safe integer available for revocation.
    # Repeated revocations at the terminal revision can only keep it closed.
    if authorized and current['revision'] >= _MAX_REVISION - 1:
        raise HTTPException(409, '账号验证授权修订已用尽或无法核验，不能再次开启')
    revision = current['revision'] + 1 if current['revision'] < _MAX_REVISION else _MAX_REVISION
    updated = {'authorized': authorized, 'revision': revision}
    connection.execute('''INSERT INTO platform_setting(key,value_json,updated_at_ms) VALUES(?,?,?)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms''',
        (_PROBE_AUTHORIZATION + identifier, dumps({**updated, 'credential_revision': credential_revision}), now_ms()))
    return updated


def authorize_probe(identifier, payload):
    if identifier not in CATALOG:
        raise HTTPException(404, '数据源不存在')
    if not account_probes(identifier):
        raise HTTPException(422, '此来源没有可单独授权的账号验证，付费采集尚未接入')
    if (set(payload) != {'authorized', 'expected_revision'} or type(payload['authorized']) is not bool
            or not _valid_revision(payload['expected_revision'])):
        raise HTTPException(422, '请提供账号验证授权布尔值和当前修订号')
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        if payload['authorized'] and not configured(connection, identifier):
            raise HTTPException(422, '请先启用来源并保存 Key，再授权账号验证')
        return _write_authorization(connection, identifier, payload['authorized'], payload['expected_revision'])


def _require_authorization(connection, identifier, expected_revision):
    current = _read_authorization(connection, identifier, _credential_revision(connection, identifier))
    if not _valid_revision(expected_revision):
        raise HTTPException(403, '此账号验证可能计费，请先单独授权手动验证')
    if (current['revision'] == _MAX_REVISION or current['revision'] != expected_revision
            or not configured(connection, identifier)):
        raise HTTPException(409, '来源配置或账号验证授权已变化，请刷新后重试')
    if not current['authorized']:
        raise HTTPException(403, '此账号验证可能计费，请先单独授权手动验证')
    # If a sync started mid-probe, management is locked. Do not spend quota
    # while the user cannot reach the revocation control.
    from app.services.sync_progress import require_unlocked
    require_unlocked(connection)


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
    return bool(profile and profile['enabled'] and (not CATALOG[identifier]['requires_key']
                or CredentialStore().exists(_credential_name(identifier, profile))))


def stored_key(connection, identifier):
    """Read the exact stored credential without checking the source switch."""
    if not free_source(identifier):
        raise ProviderError('此来源不支持在账号验证以外读取凭据', 403)
    if not CATALOG[identifier]['requires_key']:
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
            "SELECT key,value_json FROM platform_setting WHERE key='active_source' OR key LIKE 'source-credential-revision:%' OR key LIKE ?",
            (_PROBE_AUTHORIZATION + '%',))}
        revisions={key.removeprefix('source-credential-revision:'):value for key,value in settings.items()
                   if key.startswith('source-credential-revision:')}
        latest = _latest_probes(connection, revisions)
        active_source = settings.get('active_source', 'fuyao')
    result = []
    for identifier, meta in CATALOG.items():
        profile = profiles.get(identifier, {})
        verified = [r for (source, _), r in latest.items() if source == identifier and r["capability"] in meta["supported"]]
        capabilities = []
        for key, name in CAPABILITIES.items():
            probe = latest.get((identifier, key))
            document = key in meta["supported"]
            state = ("unsupported" if not document else "available" if probe and probe["account_access"] == "allowed"
                     else "locked" if probe and probe["account_access"] == "denied" else "unverified")
            evidence=probe['_evidence'] if probe else {}
            reason = ("本项目尚未适配此能力，不能由此判断供应商全部权限" if not document
                      else evidence.get("reason") if probe else "适配器支持，等待此账号单项核验")
            capabilities.append({"key": key, "name": name, "status": state, "reason": reason, "checked_at":probe['probed_at_ms'] if probe else None, "account_access":probe['account_access'] if probe else None, "sample":evidence.get('sample')})
        configured = not meta['requires_key'] or vault.exists(_credential_name(identifier, profile))
        authorization = (_authorization(settings.get(_PROBE_AUTHORIZATION + identifier, _MISSING_AUTHORIZATION),
                                        revisions.get(identifier, 'legacy')) if account_probes(identifier) else None)
        # Pricing labels describe the source, never user-declared permissions.
        # Legacy source-tier settings are preserved but no longer presented as
        # account facts, including incorrectly saved paid labels for Fuyao.
        result.append({
            'source_id': identifier, 'name': meta['name'], 'tier': meta['tier'],
            'billing_mode': meta['billing_mode'], 'probe_authorization': authorization,
            'requires_key': meta['requires_key'], 'sync_supported': meta['sync_supported'],
            'configuration_note': meta['configuration_note'], 'configured': configured,
            'enabled': bool(profile.get('enabled', True)), 'active': active_source == identifier,
            'status': ('verified' if any(r['account_access'] == 'allowed' for r in verified)
                       else 'unverified' if configured else 'needs_key'),
            'description': meta['description'], 'capabilities': capabilities,
            'last_verified_at': max((r['probed_at_ms'] for r in verified), default=None),
        })
    response = {"items": result, "total": len(result), "paid_collection_supported": False}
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
    if set(payload) - {'enabled', 'active', 'api_key', 'tier'}:
        raise HTTPException(422, '来源设置只接受启用、当前来源和 Key，不能在这里授权或切换付费采集')
    for field in ('enabled', 'active'):
        if field in payload and type(payload[field]) is not bool:
            raise HTTPException(422, f'{field} 须为布尔值')
    key = payload.get("api_key")
    if key is not None and not isinstance(key, str):
        raise HTTPException(422, 'Key格式无效')
    if 'tier' in payload and not isinstance(payload['tier'], str):
        raise HTTPException(422, '旧版来源标签须为文本')
    store = CredentialStore()
    with store.source_write_lock(identifier):
        settings = {}
        credential_ref = None
        if key and CATALOG[identifier]['requires_key']:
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
            if account_probes(identifier) and (credential_ref or payload.get('enabled') is False):
                _write_authorization(connection, identifier, False)
        # Legacy tier is accepted but cannot grant or label account capabilities.
        return next(r for r in list_sources(include_supplement=False)["items"] if r["source_id"] == identifier)


def client(identifier=None):
    adapter, _ = _session(identifier)
    return adapter


def _credential_revision(connection, identifier):
    row = connection.execute('SELECT value_json FROM platform_setting WHERE key=?',
                             ('source-credential-revision:' + identifier,)).fetchone()
    return json.loads(row[0]) if row else 'legacy'


def fuyao_limit_day(connection, revision):
    row = connection.execute("SELECT value_json FROM platform_setting WHERE key='fuyao-daily-limit-v1'").fetchone()
    limit = json.loads(row[0]) if row else {}
    return limit.get('date') if isinstance(limit, dict) and limit.get('revision') == revision else None


def _record_fuyao_limit(revision, day):
    # An old client's late response may not disable its replacement.
    with connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        if _credential_revision(connection, 'fuyao') == revision:
            connection.execute("""INSERT INTO platform_setting(key,value_json,updated_at_ms)
                VALUES ('fuyao-daily-limit-v1',?,?) ON CONFLICT(key) DO UPDATE
                SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms""",
                (dumps({'date': day, 'revision': revision}), now_ms()))


class _AccountProbeClient(ProviderClient):
    """Only this client can make metered probes, never a general job client."""
    def __init__(self, identifier, key, expected_revision):
        super().__init__(identifier, key)
        self._expected_revision = expected_revision

    def _probe_guard(self):
        with connect() as connection:
            connection.execute('BEGIN')
            _require_authorization(connection, self.source_id, self._expected_revision)


def _session(identifier, *, verifying=False, expected_revision=None):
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
        restricted = not free_source(identifier)
        if restricted:
            if not verifying or not account_probes(identifier):
                raise ProviderError('此来源仅支持授权后手动验证，未接入付费采集。全市场同步请切换到免费同步来源', 403)
            if not configured(connection, identifier):
                raise HTTPException(422, '请先保存此数据源的Key，再验证实际权限')
            _require_authorization(connection, identifier, expected_revision)
        revision = _credential_revision(connection, identifier)
        name = _credential_name(identifier, profile)
        exhausted = fuyao_limit_day(connection, revision) if identifier == 'fuyao' else None
    key = CredentialStore().get(name) if CATALOG[identifier]['requires_key'] else None
    if restricted:
        return _AccountProbeClient(identifier, key, expected_revision), revision
    adapter = ProviderClient(identifier, key)
    if identifier == 'fuyao':
        adapter.exhausted_on = exhausted
        adapter.record_daily_limit = lambda day: _record_fuyao_limit(revision, day)
    return adapter, revision


@provider_connection_scope()
def verify(identifier, payload=None):
    if identifier not in CATALOG:
        raise HTTPException(404, '数据源不存在')
    payload = {} if payload is None else payload
    expected_revision = payload.get('expected_revision')
    if payload and (set(payload) != {'expected_revision'} or not account_probes(identifier)
                    or not _valid_revision(expected_revision)):
        raise HTTPException(422, '验证只接受账号验证授权修订号，不能指定接口或付费能力')
    adapter, revision = _session(identifier, verifying=True, expected_revision=expected_revision)
    if CATALOG[identifier]['requires_key'] and not adapter.key:
        raise HTTPException(422,'请先保存此数据源的Key，再验证实际权限')
    restricted = not free_source(identifier)
    for capability, path, params in probe_plan(identifier):
        allowed, reason, state = "allowed", "本次小样请求成功；不代表全市场历史完整", "partial"
        try:
            response = adapter.request(path, params)
            data = response["data"]
            values = data.get("item", data.get("timestamp", data.get('presigned_url',[]))) if isinstance(data, dict) else data
            if not values or (restricted and not _valid_account_sample(data, values)):
                raise ProviderError("请求成功但样本为空，覆盖尚未确认")
        except ProviderError as error:
            allowed = "denied" if error.status in (401, 403) or error.code in (2001, 2003) else "temporary_error"
            reason, state = str(error), "unknown"
            if restricted:
                reason = '账号拒绝访问此接口' if allowed == 'denied' else '未取得有效小样，权限与覆盖待核验'
        with connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            profile = _profile(connection, identifier)
            if not profile or not profile['enabled'] or _credential_revision(connection, identifier) != revision:
                raise HTTPException(409, '数据源配置已变化，请重新验证')
            if restricted:
                _require_authorization(connection, identifier, expected_revision)
            sample='下载授权已验证，文件字段与完整性须经同步另验' if capability in ('adjustment','bulk') else '单一标的或成员样本，不代表全市场完整'
            connection.execute("INSERT INTO capability_probe(probe_id,connection_id,capability,document_support,account_access,coverage_state,probed_at_ms,schema_version,evidence_json) VALUES(?,?,?,?,?,?,?,?,?)", (new_id("probe"), identifier, capability, "supported", allowed, state, now_ms(), "provider-v1", dumps({"reason": reason, "endpoint": path, "sample": sample,'credential_revision':revision})))
    return next(r for r in list_sources(include_supplement=False)["items"] if r["source_id"] == identifier)


def _valid_account_sample(data, values):
    if not isinstance(values, list):
        return False
    if isinstance(data, dict) and 'timestamp' in data and 'item' not in data:
        return all(type(value) is int and value > 0 for value in values)
    return all(isinstance(row, dict) and row for row in values)
