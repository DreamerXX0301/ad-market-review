"""Measure workbench GET requests against a disposable offline installation."""
import argparse
from datetime import date, datetime, time
import hashlib
import json
import os
from pathlib import Path
from statistics import median
import sys
from time import perf_counter
from unittest.mock import patch
from zoneinfo import ZoneInfo


def read_paths(day, previous_day, symbols):
    paths = [f'/market/sectors?date={day}&limit=1000&sector_activity_sessions=10']
    for symbol in symbols:
        detail = f'/instruments/{symbol}'
        paths.extend([
            f'{detail}?as_of={day}',
            f'{detail}/summary?as_of={day}',
            f'{detail}/chart?period=D&as_of={day}&price_basis=none&indicator_continuity=quotes&encoding=columns-v1',
        ])
    paths.extend(f'/market/ladder?date={date}&limit=1000' for date in (day, previous_day))
    paths.extend([
        '/strategies?deleted=false',
        f'/intraday-monitor/events?date={day}&scope=day',
        '/tracking-rounds?view=browse&status=tracking',
        '/tracking-rounds?view=browse&status=history',
    ])
    return paths


def measure(client, paths, rounds):
    times = {path: [] for path in paths}
    digests = {}
    for run in range(rounds + 1):
        for path in paths:
            start = perf_counter()
            response = client.get('/api/v1' + path)
            elapsed = (perf_counter() - start) * 1000
            response.raise_for_status()
            payload = response.json()
            canonical = json.dumps(payload, ensure_ascii=False, separators=(',', ':'), sort_keys=True, allow_nan=False)
            digest = hashlib.sha256(canonical.encode()).hexdigest()
            if run:
                if digest != digests[path]:
                    raise RuntimeError(f'Response changed during measurement: {path}')
                times[path].append(elapsed)
            digests[path] = digest
            print(json.dumps({
                'run': run, 'path': path, 'ms': round(elapsed, 2), 'bytes': len(response.content),
                'items': len(payload.get('items', [])), 'bars': payload.get('bars_columnar', {}).get('count'),
                'sha256': digest,
            }), flush=True)
    for path, samples in times.items():
        print(json.dumps({'path': path, 'median_ms': round(median(samples), 2),
                          'n': len(samples), 'sha256': digests[path]}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--isolated-data', type=Path, required=True,
                        help='Disposable SQLite backup and copied published, raw and work inputs')
    parser.add_argument('--day', required=True, type=date.fromisoformat)
    parser.add_argument('--previous-day', required=True, type=date.fromisoformat)
    parser.add_argument('--symbols', nargs=2, required=True)
    parser.add_argument('--rounds', type=int, default=7)
    args = parser.parse_args()
    root = args.isolated_data.resolve()
    if args.rounds < 1 or not (root / 'business/app.sqlite3').is_file():
        parser.error('Supply a prepared database copy and a positive round count')
    os.environ.update(
        SHIXU_DATA_DIR=str(root), SHIXU_SQLITE_PATH=str(root / 'business/app.sqlite3'),
        SHIXU_PUBLISHED_DIR=str(root / 'published'), SHIXU_RAW_DIR=str(root / 'raw'),
        SHIXU_WORK_DIR=str(root / 'work'),
    )
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
    from fastapi.testclient import TestClient
    from app.core import get_market
    from app.main import app

    day = args.day.isoformat()
    previous = args.previous_day.isoformat()
    clock = datetime.combine(args.day, time(20), ZoneInfo('Asia/Shanghai'))
    paths = read_paths(day, previous, args.symbols)
    with TestClient(app, headers={'Accept-Encoding': 'gzip'}) as client:
        market = get_market()
        status = market.status()
        calendar = set(market.calendar())
        if (not status.get('ready') or not status['data_begin'] <= previous < day <= status['data_end']
                or not {day, previous} <= calendar):
            parser.error('Both dates must be retained trading days inside the published price window')
        print(json.dumps({key: status.get(key) for key in ('snapshot_id', 'rows', 'symbols', 'data_begin', 'data_end')}), flush=True)
        with patch('app.services.intraday_monitor.now_china', return_value=clock):
            measure(client, paths, args.rounds)


if __name__ == '__main__':
    main()
