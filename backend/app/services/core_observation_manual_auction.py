"""Authorize a new manual scope without creating a second auction day ledger."""
from datetime import datetime
import json

from app.core import digest, dumps
from app.services import core_observation_manual as manual


def cutoff(day):
    return manual.timestamp(datetime.fromisoformat(day + 'T09:25:00').replace(tzinfo=manual.CHINA))


def freeze(connection, day, *, shared=False):
    """Use only intent and membership committed before the close of the call."""
    from app.services.core_observation_sampling import _calendar
    from app.services.auction_automation import _eligibility

    settings = manual.config(connection, before_ms=cutoff(day))
    switch = manual.switch(connection, 'auction')
    if not (settings['auction_enabled'] and switch['enabled'] and switch['revision'] == settings['auction_revision']):
        return None
    frozen = manual.pool(connection, before_ms=cutoff(day))
    if not frozen['items'] or (not shared and not _calendar(connection, day)) or not _eligibility(connection)[0]:
        return None
    credential = connection.execute("SELECT value_json FROM platform_setting WHERE key='source-credential-revision:fuyao'").fetchone()
    return {'version': manual.AUCTION_VERSION, 'revision': switch['revision'], 'date': day,
            'pool_revision': frozen['revision'], 'members': frozen['items'], 'groups': frozen['groups'],
            'instrument_ids': [item['instrument_id'] for item in frozen['items']],
            'source_version': 'auction-snapshot-v1',
            'credential_revision': json.loads(credential[0]) if credential else 'legacy',
            'manual_takeover': False, 'shared': shared}


def bind(connection, day, job_id, proof):
    connection.execute('INSERT INTO core_manual_auction_scope VALUES(?,?,?)', (day, job_id, dumps(proof)))


def authorized(connection, proof, day, *, job_id=None):
    if not isinstance(proof, dict) or proof.get('version') != manual.AUCTION_VERSION or proof.get('date') != day:
        return False
    settings = manual.switch(connection, 'auction')
    if not settings['enabled'] or proof.get('revision') != settings['revision']:
        return False
    credential = connection.execute("SELECT value_json FROM platform_setting WHERE key='source-credential-revision:fuyao'").fetchone()
    if (proof.get('credential_revision') != (json.loads(credential[0]) if credential else 'legacy')
            or proof.get('source_version') != 'auction-snapshot-v1' or proof.get('manual_takeover') is not False):
        return False
    if job_id is not None:
        saved = connection.execute('SELECT scope_json FROM core_manual_auction_scope WHERE trade_date=? AND job_id=?', (day, job_id)).fetchone()
        return bool(saved and json.loads(saved[0]) == proof)
    return True


def scoped_members(connection, proof, day, job_id):
    return proof['members'] if authorized(connection, proof, day, job_id=job_id) else []


def read_session(connection, day):
    row = connection.execute('''SELECT s.*,j.status,j.error_summary,j.parameters_json,j.parameters_hash,
            coalesce(a.state,g.state) AS run_state,coalesce(a.reason,g.reason) AS run_reason
        FROM core_manual_auction_scope s JOIN job j ON s.job_id=j.job_id
        LEFT JOIN core_observation_auction_run a ON s.job_id=a.job_id
        LEFT JOIN market_auction_automation_run g ON s.job_id=g.job_id WHERE s.trade_date=?''', (day,)).fetchone()
    if row:
        snapshot = connection.execute('SELECT * FROM market_auction_snapshot WHERE job_id=?', (row['job_id'],)).fetchone()
        purged = connection.execute("SELECT 1 FROM market_auction_purge WHERE source_job_id=? AND status='purged'", (row['job_id'],)).fetchone()
        return dict(row), dict(snapshot) if snapshot else None, bool(purged)
    return None, None, bool(connection.execute('SELECT 1 FROM market_auction_capture WHERE trade_date=?', (day,)).fetchone())


def frozen_range(saved, proof, params):
    """Read the actual scope chosen by the original job, independent of quote coverage."""
    from app.services.auction_service import MAX_SYMBOLS

    shared = proof.get('shared')
    binding = ((params.get('automation') or {}).get('core_observation') if shared
               else params.get('core_auction_authorization'))
    if (proof.get('version') != manual.AUCTION_VERSION or proof.get('date') != saved['trade_date']
            or type(shared) is not bool or binding != proof or digest(params) != saved['parameters_hash']):
        return None
    frozen = params.get('frozen_inputs') or {}
    universe = frozen.get('universe') or {}
    core = universe.get('core_observation') or {}
    members = proof['instrument_ids']
    selected = [item['instrument_id'] for item in universe.get('items', ())]
    included = [symbol for symbol in members if symbol in selected]
    outside = [symbol for symbol in members if symbol not in selected]
    appended = frozen.get('manual_augmentation', [])
    if (len(selected) != universe.get('requested') or len(selected) > MAX_SYMBOLS
            or len(set(selected)) != len(selected) or len(set(appended)) != len(appended)
            or not set(appended) <= set(included) or core.get('included') != included or core.get('omitted') != outside):
        return None
    global_count = len(selected) - len(appended) if shared else None
    return {'date': saved['trade_date'], 'shared': shared, 'capacity': MAX_SYMBOLS,
            'global_count': global_count, 'spare_before_core': MAX_SYMBOLS - global_count if shared else None,
            'included_ids': included, 'outside_ids': outside}


def latest_range(connection, day):
    saved = connection.execute('''SELECT s.trade_date,s.scope_json,j.parameters_json,j.parameters_hash
        FROM core_manual_auction_scope s JOIN job j USING(job_id) WHERE s.trade_date<=?
            AND json_type(j.parameters_json, '$.frozen_inputs.universe.items')='array'
        ORDER BY s.trade_date DESC LIMIT 1''', (day,)).fetchone()
    return frozen_range(saved, json.loads(saved['scope_json']), json.loads(saved['parameters_json'])) if saved else None


def pause_scope(connection, job_id):
    """A stopped paid request must leave no resumable running lease."""
    from app.services import task_service as tasks

    reason = '手动竞价授权已改变，原冻结竞价任务停止'
    changed = connection.execute("""UPDATE job SET status='paused',phase='manual_auction_authorization_changed',
        lease_owner=NULL,lease_expires_at_ms=NULL,error_summary=? WHERE job_id=? AND status IN ('queued','running')""",
        (reason, job_id)).rowcount
    if changed:
        connection.execute("""UPDATE core_observation_auction_run SET state='paused',retry_after_at_ms=NULL,
            updated_at_ms=?,reason=? WHERE job_id=?""", (manual.timestamp(), reason, job_id))
        tasks.append_event(connection, job_id, 'manual_auction_stopped', reason)


def stop_pending(connection):
    rows = connection.execute('''SELECT scope.job_id FROM core_manual_auction_scope scope JOIN job j USING(job_id)
        WHERE j.status IN ('queued','running') AND (json_type(j.parameters_json,'$.core_auction_authorization')='object'
            OR json_array_length(j.parameters_json,'$.frozen_inputs.manual_augmentation')>0)''').fetchall()
    for row in rows:
        pause_scope(connection, row['job_id'])
