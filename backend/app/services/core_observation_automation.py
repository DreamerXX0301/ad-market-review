"""Sole-worker automatic research ledger; no provider calls or HTTP mutations.

Selection is bounded while every past event remains immutable. Knowledge is
recorded on the actual service date even when the retained basis is older.
"""
from __future__ import annotations

from copy import deepcopy
import json

from app.core import connect, dumps, new_id, now_ms
from app.services import core_observation as domain
from app.services.increment_access import require_business_unlocked

from app.services.core_observation_policy import MAX_DISCOVERY_ADOPTIONS, assess

VERSION = 'core-observation-automation-v2'
SCOPES = ('mainboard_core', 'growth_arbitrage')


def _payload(row):
    return {k: deepcopy(row[k]) for k in domain.FIELDS}


def _append(connection, item, value, day):
    revision = item['revision'] + 1
    connection.execute('INSERT INTO core_observation_event VALUES(?,?,?,?,?,?,?)',
        (new_id('coreevent'), item['candidate_id'], revision, day, day, now_ms(), dumps(value)))
    connection.execute('UPDATE core_observation_candidate SET revision=? WHERE candidate_id=?',
                       (revision, item['candidate_id']))


def synchronize(head, *, guard, date=None, adopt=True):
    """Reconcile one frozen local discovery and projection in a short txn.

    Returns before/after pool revisions so the runtime can advance its guard
    only for the exact mutations committed here, without swallowing user edits.
    """
    day = date or domain.today()
    if day != domain.today() or head['business_date'] > day:
        return {'state': 'not_today', 'changed': False}
    from app.services import core_observation_worker as worker
    guard()
    with connect() as c:
        c.execute('BEGIN')
        discovery = c.execute('''SELECT * FROM core_observation_discovery WHERE basis_date=?
            AND market_snapshot_id=? AND primary_snapshot_id=? ORDER BY created_at_ms DESC,discovery_id DESC LIMIT 1''',
            (head['business_date'], head['market_snapshot_id'], head['primary_snapshot_id'])).fetchone()
        table, column = ('core_observation_snapshot', 'trade_date') if day == head['business_date'] else ('core_observation_session_plan', 'session_date')
        projection = c.execute(f'''SELECT * FROM {table} WHERE {column}=? AND version=?
            AND market_snapshot_id=? AND primary_snapshot_id=? ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',
            (day, domain.VERSION, head['market_snapshot_id'], head['primary_snapshot_id'])).fetchone()
        if projection is None and day != head['business_date']:
            projection = c.execute('''SELECT * FROM core_observation_snapshot WHERE trade_date=? AND version=?
                AND market_snapshot_id=? AND primary_snapshot_id=? ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',
                (head['business_date'], domain.VERSION, head['market_snapshot_id'], head['primary_snapshot_id'])).fetchone()
        pool = domain.pool_at(c, day)
        all_count = c.execute('SELECT count(*) FROM core_observation_candidate').fetchone()[0]
        sql_sha = worker._source_sql(c, head)
        background = domain._read_research_background(c, day, day, pool, head)
    if discovery is None:
        return {'state': 'discovery_pending', 'changed': False}
    from app.services.core_observation_discovery import VERSION as discovery_version
    if discovery['version'] != discovery_version or not worker._verified_projection_file(json.loads(discovery['file_json'])):
        return {'state': 'discovery_pending', 'changed': False}
    discovery_value = json.loads(discovery['payload_json'])
    # A materialization from another source/override/algorithm revision cannot
    # change the ledger even if it happens to share the published head.
    from app.services.core_observation_discovery import _override_sha
    from app.core import hash_file
    from pathlib import Path
    prepared = discovery_value.get('prepared_source') or {}
    with connect() as c:
        overrides = _override_sha(c, head['business_date'])
    if (prepared.get('sql_inputs_sha256') != sql_sha or prepared.get('overrides_sha256') != overrides
            or prepared.get('algorithm_sha256') != hash_file(Path(__file__).with_name('core_observation_discovery.py'))):
        return {'state': 'discovery_pending', 'changed': False}
    projected = {}
    if projection is None or not worker._verified_projection_file(json.loads(projection['file_json'])):
        return {'state': 'projection_pending', 'changed': False}
    payload = json.loads(projection['projection_json'])
    source = payload.get('source') or {}
    if (source.get('sql_inputs_sha256') != sql_sha
            or source.get('engine_source_sha256') != hash_file(Path(__file__).with_name('core_observation_engine.py'))
            or source.get('discovery_id') != discovery['discovery_id']
            or source.get('discovery_source_fingerprint') != discovery['source_fingerprint']):
        return {'state': 'projection_pending', 'changed': False,
                'reason': '同源事实投影尚未通过本次发现与算法核验，未自动采纳旧发现。'}
    if payload.get('date') == day and projection['pool_sha256'] == domain.pool_fingerprint(pool):
        projected = {p['instrument_id']: p for p in payload.get('candidates', [])}
    # A background is dated with today's knowledge but retains the real older
    # basis. Its validated basis_analysis may inform attention; current quote
    # and participation fields remain pending, never backfilled into history.
    if background:
        background_source = background.get('source') or {}
        if (background_source.get('sql_inputs_sha256') == sql_sha
                and background_source.get('engine_source_sha256') == hash_file(Path(__file__).with_name('core_observation_engine.py'))
                and background_source.get('discovery_id') == discovery['discovery_id']
                and background_source.get('discovery_source_fingerprint') == discovery['source_fingerprint']):
            projected = {p['instrument_id']: p for p in background.get('candidates', [])}
    by_symbol = {p['instrument_id']: p for p in pool}
    # Discovery already verified identities, source prices and dated reasons.
    # Admit the entire bounded materialization, not a 3/2 attention quota. The
    # permanent ledger cap protects history; missing new seats never delete it.
    admissions = []
    admitted = set()
    for suggestion in discovery_value.get('suggestions', []):
        symbol = suggestion.get('instrument_id')
        if suggestion.get('scope') not in SCOPES or symbol in admitted:
            continue
        admissions.append(suggestion); admitted.add(symbol)
        if len(admissions) >= MAX_DISCOVERY_ADOPTIONS:
            break
    counts = {scope: 0 for scope in SCOPES}
    changes, created, skipped_capacity = [], [], 0
    for item in pool:
        if item.get('management') != 'automatic' or item['lifecycle'] == 'archived':
            continue
        old = item.get('automation') or {}
        # A correction is honoured through this service day and until a truly
        # newer basis exists; repeated refreshes cannot undo it.
        override = item.get('manual_override_date')
        if override and head['business_date'] <= override:
            continue
        value = _payload(item)
        candidate = projected.get(item['instrument_id'])
        basis = head['business_date']
        if old.get('basis_date', basis) > basis:
            continue
        priority, assessment, stage = assess(item, candidate, basis)
        if stage is None:
            stage = {'code': 'unknown', 'state': 'pending',
                     'previous': old.get('previous') if old.get('basis_date') == basis else old.get('stage'),
                     'reasons': assessment['reasons'], 'evidence': [],
                     'failure': deepcopy(old.get('failure')),
                     'failure_reference': deepcopy(old.get('failure_reference'))}
        meta = {'version': VERSION, 'basis_date': basis, 'source_fingerprint': discovery['source_fingerprint'],
                'stage': stage['code'], 'state': stage['state'], 'previous': stage.get('previous'), 'reasons': stage.get('reasons', []),
                'evidence': stage.get('evidence', []), 'failure': stage.get('failure'),
                'failure_reference': stage.get('failure_reference'), 'priority': priority, 'assessment': assessment}
        if priority == 'focus':
            counts[item['scope']] += 1
        if old == meta:
            continue
        if stage['code'] in domain.LIFECYCLES:
            value['lifecycle'] = stage['code']
        value.update(management='automatic', automation=meta, observation_priority=priority, observed_date=day)
        changes.append((item, value))
    if adopt:
        for suggestion in admissions:
            symbol = suggestion['instrument_id']
            if symbol in by_symbol:
                continue
            if all_count >= domain.MAX_CANDIDATES:
                skipped_capacity += 1
                continue
            value = domain.validate_research({'name': suggestion['name'], 'observed_date': day,
                'direction': suggestion['direction'], 'batch': '自动观察依据'+head['business_date'],
                'paths': suggestion['paths'], 'lifecycle': 'trial', 'reason': suggestion['selection_reason'],
                'evidence': suggestion['evidence'], 'falsification': suggestion['falsification']})
            priority, assessment, _ = assess({'observation_priority': 'retained',
                'instrument_id': symbol, 'lifecycle': 'trial'}, None, head['business_date'])
            meta = {'version': VERSION, 'basis_date': head['business_date'], 'source_fingerprint': discovery['source_fingerprint'],
                    'stage': 'unknown', 'state': 'pending', 'priority': priority,
                    'previous': None, 'reasons': assessment['reasons'], 'evidence': [],
                    'failure': None, 'failure_reference': None, 'assessment': assessment}
            value.update(management='automatic', automation=meta, observation_priority=priority)
            created.append((symbol, suggestion['scope'], value))
            all_count += 1
    if not changes and not created:
        return {'state': 'capacity_blocked' if skipped_capacity else 'unchanged', 'changed': False, 'focus_count': counts, 'discovery_candidate_count': len(admissions),
                'skipped_capacity_count': skipped_capacity, 'capacity_state': 'blocked' if skipped_capacity else 'available',
                'reason': f'持续档案达到{domain.MAX_CANDIDATES}条；本轮候选未纳入，未删除历史以腾位。' if skipped_capacity else None}
    guard()
    with connect() as c:
        c.execute('BEGIN IMMEDIATE'); require_business_unlocked(c)
        atomic = getattr(guard, 'check_connection', None)
        if callable(atomic):
            atomic(c)
        if (worker._head(c) != head or worker._source_sql(c, head) != sql_sha
                or _override_sha(c, head['business_date']) != overrides
                or domain.pool_fingerprint(domain.pool_at(c, day)) != domain.pool_fingerprint(pool)):
            raise ValueError('自动观察同步期间来源或研究池已变化')
        before = {d: domain.pool_fingerprint(domain.pool_at(c, d)) for d in {day, head['business_date']}}
        for item, value in changes:
            if len(dumps(value).encode()) > 32768:
                raise ValueError('自动观察事件超过容量，未截断证据')
            _append(c, item, value, day)
        for symbol, scope, value in created:
            identifier, stamp = new_id('core'), now_ms()
            c.execute('INSERT INTO core_observation_candidate VALUES(?,?,?,?,?,1)', (identifier, symbol, scope, day, stamp))
            c.execute('INSERT INTO core_observation_event VALUES(?,?,?,?,?,?,?)',
                (new_id('coreevent'), identifier, 1, day, day, stamp, dumps(value)))
        after = {d: domain.pool_fingerprint(domain.pool_at(c, d)) for d in before}
    return {'state': 'synchronized', 'changed': True, 'created_count': len(created), 'revised_count': len(changes),
            'basis_date': head['business_date'], 'focus_count': counts, 'discovery_candidate_count': len(admissions), 'before': before, 'after': after,
            'skipped_capacity_count': skipped_capacity, 'capacity_state': 'blocked' if skipped_capacity else 'available',
            'reason': f'持续档案达到{domain.MAX_CANDIDATES}条；本轮候选未纳入，未删除历史以腾位。' if skipped_capacity else None}
