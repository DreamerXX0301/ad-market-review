"""Original, dated member inputs used by intraday observations."""
from datetime import datetime
from hashlib import sha256
import json
from sqlite3 import OperationalError

from fastapi import HTTPException

from app.analytics.market_storage import ReferencePartCache, load_reference, safe_object
from app.core import data_dir, digest
from app.services.chart_read_cache import ChartReadCache
from app.services.read_dependencies import Dependencies, unchanged

_archives = ChartReadCache(entries=2, bytes_limit=12 * 1024 * 1024)
_FIELDS = ('calendar', 'master', 'topics', 'industry_catalog', 'concept_catalog')


def _verify(files):
    if not unchanged(files):
        raise ValueError('原代际或参考资料已变化')


def archived_reference(root, source):
    """A fixed past generation does not require a new market reader per click."""
    generation, end = source
    root = root.resolve()
    key = (root, generation, end)
    cached = _archives.read(key, _verify)
    if cached is not None:
        return cached
    manifest = safe_object(root, generation + '/manifest.json')
    path = safe_object(root, generation + '/reference.json')
    deps = Dependencies(ReferencePartCache())
    deps.remember(manifest)
    head = json.loads(manifest.read_bytes()).get('summary', {})
    if (head.get('snapshot_id'), head.get('data_end')) != source:
        return {}
    deps.remember(path)
    value = load_reference(path, parts=deps)
    _verify(deps.files)
    result = {field: value[field] for field in _FIELDS if field in value}
    if 0 < len(deps.files) <= 512 and result:
        _archives.remember(key, result, deps.files)
    return result


def reference_for(source, market):
    generation, end = source
    status = market.status()
    if status.get('snapshot_id') != generation:
        return archived_reference(data_dir() / 'published', source)
    return market.reference() if status.get('data_end') == end else {}


def catalog_proof(reference):
    # Bind even roster order and incomplete member dates, not just a generation name.
    parts = [reference.get(k) for k in ('topics', 'industry_catalog', 'concept_catalog')]
    return sha256(json.dumps(parts, ensure_ascii=False, separators=(',', ':')).encode()).digest()


def _binding(snapshot, key):
    source, catalog, frame_sha = key
    return digest(('intraday-sectors-v1', snapshot['date'], snapshot['slot'], snapshot['id'],
                   source, catalog.hex(), frame_sha))


def prepared_sectors(snapshot, key):
    from app.services import pane_read_cache as pane

    try:
        path = pane.pulse_path(snapshot['date'], snapshot['slot'] + '-sectors')
        rows = pane.pulse_block(path, _binding(snapshot, key))
        if rows and isinstance(rows, list) and all(isinstance(r, dict) and r.get('instrument_id') for r in rows):
            return rows
    except (OSError, ValueError, KeyError, TypeError, RuntimeError):
        pass
    return None


def prepare_sectors(market, day, days):
    """Idle worker only. One verified frame per step, no live configuration or job state."""
    from app.services import intraday_service as live, pane_read_cache as pane
    from app.services.core_pulse import sources
    from app.services.intraday_rotation import live_rotation_sectors
    from app.services.noon_membership_context import GENERATION, _day

    now = datetime.now(sources.CHINA)
    prior = reference = members = None
    for slot in reversed(sources.available(day, now)):
        if slot in ('noon', 'close'):
            continue
        yield
        try:
            record = sources.capture_row(day, slot, now)
            if not record:
                continue
            row, _ = record
            snapshot = live.decode_snapshot(row)
            if not snapshot or snapshot['version'] not in live.MODERN_VERSIONS:
                continue
            identity = snapshot.get('member_reference') or {}
            generation, end = identity.get('generation'), identity.get('date')
            if not GENERATION.fullmatch(str(generation)) or not _day(end) or end >= day:
                continue
            source = generation, end
            if source != prior:
                candidate = reference_for(source, market)
                if not candidate.get('topics'):
                    continue
                proof = catalog_proof(candidate)
                reference, prior, members = candidate, source, {}
            key = source, proof, row['content_sha256']
            if prepared_sectors(snapshot, key) is not None:
                continue
            sectors = live_rotation_sectors(snapshot, reference=reference, identity=source,
                                            member_cache=members)
            if sectors:
                pane.save_pulse_block(day, slot + '-sectors', _binding(snapshot, key), sectors, days)
        except (OSError, ValueError, KeyError, TypeError, AttributeError, HTTPException, OperationalError):
            # Failure of an optional projection can never mark a capture failed.
            continue
