"""Exact SQLite-referenced core-observation CAS closure for backup/restore.

Pure standard-library helper: no application import, credential access,
DuckDB, network request, or recursive scan of the published archive.
"""
import json
import re


TABLES = {'core_observation_snapshot': ('snapshot_id', 'trade_date'),
          'core_observation_session_plan': ('snapshot_id', 'session_date'),
          'core_observation_discovery': ('discovery_id', 'basis_date')}
MAX_BYTES = 8 * 1024 * 1024


def inventory(connection, published, *, safe_path, sha):
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    required = {}
    for table, (id_field, day_field) in TABLES.items():
        if table not in tables:
            continue
        payload = 'market_json,payload_json,version' if table == 'core_observation_discovery' else 'projection_json'
        for row in connection.execute(f'SELECT {id_field},{day_field},primary_snapshot_id,file_json,{payload} FROM {table}'):
            if table == 'core_observation_discovery':
                identity, day, primary, encoded, market, suggestions, version = row
                projection = json.dumps({'date': day, 'version': version, 'market': json.loads(market),
                    'discovery': json.loads(suggestions)}, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
                row = identity, day, primary, encoded, projection
            identity, day, primary, encoded, projection = row
            try:
                file = json.loads(encoded)
            except (TypeError, ValueError) as error:
                raise ValueError('Invalid core observation file record') from error
            if (not isinstance(file, dict) or set(file) != {'root', 'path', 'sha256', 'bytes'}
                    or file['root'] != 'published' or type(file['bytes']) is not int or not 0 < file['bytes'] <= MAX_BYTES
                    or not isinstance(file['path'], str) or not re.fullmatch(r'core-observation/\d{4}-\d{2}-\d{2}/[a-f0-9]{64}\.json', file['path'])
                    or file['path'].split('/')[1] != day or file['path'].split('/')[-1] != str(file['sha256']) + '.json'):
                raise ValueError('Invalid core observation CAS path, date, hash or byte count')
            path = safe_path(published, file['path'])
            if not path.is_file() or path.stat().st_size != file['bytes'] or sha(path) != file['sha256']:
                raise ValueError('Core observation dependency is missing or checksum differs: ' + file['path'])
            if not isinstance(projection, str) or path.read_bytes() != projection.encode('utf-8'):
                raise ValueError('Core observation file differs from its frozen SQLite projection')
            source = connection.execute("SELECT state FROM dataset_snapshot WHERE snapshot_id=?", (primary,)).fetchone()
            pin = connection.execute("SELECT 1 FROM retention_pin WHERE snapshot_id=? AND owner_kind='research' AND owner_id=?", (primary, identity)).fetchone()
            if not source or source[0] != 'published' or not pin:
                raise ValueError('Core observation source generation or research retention pin is missing')
            if 'snapshot_gc' in tables:
                gc = connection.execute('SELECT state FROM snapshot_gc WHERE snapshot_id=?', (primary,)).fetchone()
                if gc and gc[0] != 'available':
                    raise ValueError('Core observation source generation is unavailable')
            prior = required.get(file['path'])
            if prior and prior != file['sha256']:
                raise ValueError('Conflicting core observation file hashes')
            required[file['path']] = file['sha256']
    return required
