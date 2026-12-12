"""Synthetic V2 frames, SQLite and real immutable Parquet only under pytest's tmp_path."""
from copy import deepcopy
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
import sqlite3

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from app import core
from app.services import intraday_close as closing
from app.services import intraday_mainline as archive
from app.services import intraday_mainline_rules as rules
from app.services import intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking
from app.services import review_rotation as rotation
from app.services import review_stocks

DAYS = [date(2026, 7, d).isoformat() for d in range(1, 31) if date(2026, 7, d).weekday() < 5]
PRIOR, DAY = DAYS[-2:]
A, B, C, D, E, F, G = [f'{i:06}.SZ' for i in range(1, 8)]
LINE, NEXT = 'fuyao:concept:one', 'fuyao:concept:two'
SLOTS = ('0935', '0945', '1000', 'close')
SHA = 'd' * 64


@pytest.fixture
def conn(tmp_path, monkeypatch):
    root = tmp_path / 'published'
    root.mkdir()
    monkeypatch.setattr(core, 'published_dir', lambda: root)
    monkeypatch.setattr(sources, 'published_dir', lambda: root)
    db = sqlite3.connect(tmp_path / 'test.sqlite3', isolation_level=None)
    db.row_factory = sqlite3.Row
    db.executescript('''PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=5000;
        CREATE TABLE dataset_snapshot(snapshot_id, data_end, published_at_ms, manifest_path,
            manifest_sha256, job_id, lineage_json, module, state, price_basis);
        CREATE TABLE job(job_id,status);
        INSERT INTO job VALUES ('fixture','succeeded');''')
    db.executescript((Path(__file__).resolve().parents[1] / 'app/migrations/053_intraday_mainline.sql').read_text())
    try:
        yield db
    finally:
        db.close()


def point(day, slot):
    hour = '15:00' if slot == 'close' else slot[:2] + ':' + slot[2:]
    stamp = f'{day}T{hour}:00+08:00'
    return {'date': day, 'slot': slot, 'observed_at': stamp,
            'available_at': f'{day}T17:00:00+08:00' if slot == 'close' else stamp,
            'snapshot_id': 'market-' + day if slot == 'close' else day + '-' + slot}


def source(day):
    return {'close': {'slot': 'close', 'date': day, 'snapshot_id': point(day, 'close')['snapshot_id'],
                      'content_sha256': SHA}, 'sql_sha256': SHA, 'sha256': SHA}


def store(conn, day, lines, states=None, *, prior=None, proof=None, edit=None, weak=(), sealed=()):
    """Create original V2 participant and event proofs using the actual lifecycle."""
    states = states or {}
    earlier = {}
    proof = deepcopy(proof or source(day))
    if prior:
        prev = prior['close']
        proof.update(previous_close=prev, membership_generation=prev['snapshot_id'], previous_date=prev['date'],
                     previous_close_known_at=point(prev['date'], 'close')['available_at'])
    for i, slot in enumerate(SLOTS):
        at = point(day, slot)
        scope = archive.VERSION, day, sources.SLOTS.index(slot)
        body = {'point': at, 'source': proof, 'state': 'available',
                'coverage': {'amount_ok': True, 'market_median_pct': .1}, 'close_signals': {}, 'items': []}
        rows = []
        for key, line in lines.items():
            ids = line[i] if isinstance(line, list) else line
            falling = weak if slot == 'close' else ()
            scan = {'key': key, 'strong': len(ids) >= 2, 'valid': True, 'score': 2.,
                    'support': list(ids), 'independent': list(ids), 'coverage': [10, 10],
                    'median_excess': 1 if ids else -.8, 'up_excess': .3 if ids else -.2,
                    'rising': len(ids), 'breadth_excess': len(ids) * .07,
                    'sealed_count': len(set(ids) & set(sealed)), 'overlap_with': None,
                    'relative': {**dict.fromkeys(ids, 3), **dict.fromkeys(falling, -6.1)}}
            sample = {'point': at, 'calendar': DAYS, 'names': {c: '股' + c[5] for c in ids},
                      'amount_ok': True, 'broken': set(), 'pace': 1, 'ratios': dict.fromkeys(ids, 2),
                      'quotes': {c: {'change_pct': -6 if c in falling else 3., 'amount': 100}
                                 for c in (*ids, *falling)}}
            before = {code: {'at': point(day, SLOTS[i - 1]), 'change_pct': .1, 'excess': 0.,
                             'group_excess': 1., 'sealed': False} for code in ids} if i else {}
            state, events = rules.advance(states.get(key), scan, sample, prior_signal=earlier.get(key),
                                          prior_quotes=before)
            signal = rules.signal(sample, scan) | {'strong': scan['strong']}
            earlier[key] = signal if scan['strong'] else None
            if not state:
                continue
            state['next_check'] = None
            states[key] = state
            topic = {'key': key, 'name': '原方向' if key == LINE else '新方向', 'membership_sha256': key}
            if slot == 'close' and scan['strong']:
                body['close_signals'][key] = {'topic': topic, 'observation': signal}
            if edit:
                edit(body, state, topic, events)
            blob, digest = archive._pack_blob(state['members'])
            conn.execute('INSERT OR IGNORE INTO intraday_mainline_participants VALUES (?,?)', (digest, blob))
            item = {'topic': topic, 'round': {k: v for k, v in state.items() if k != 'members'},
                    'participants_sha256': digest, 'events': events, 'last_change': None, 'observation': signal}
            rows.append((*scope, key, topic['name'], state['round_id'], state['status'], 0, len(events),
                         digest, *archive._pack_blob(item)))
        conn.execute('INSERT INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)',
                     (*scope, slot, at['snapshot_id'], proof['sql_sha256'], at['available_at'], 1,
                      *archive._pack(body, archive.MAX_FRAME)))
        conn.executemany('INSERT INTO intraday_mainline_direction VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    return states


def read(conn, slot='close'):
    conn.execute('PRAGMA query_only=ON')
    conn.execute('BEGIN')
    try:
        frame = archive._read_frame(conn, DAY, slot, point(DAY, slot)['snapshot_id'])
        body, _ = archive._frame_point(frame)
        summary = tracking.summarize(conn, frame, body)
        unchanged = deepcopy((body, summary))
        result = rotation.build(conn, frame, body, summary)
        assert unchanged == (body, summary) and conn.in_transaction
        assert len(json.dumps(result, allow_nan=False, ensure_ascii=False).encode()) < 16000
        return result
    finally:
        conn.rollback()
        conn.execute('PRAGMA query_only=OFF')


def examples(result):
    return {item['kind']: item for item in result['items']}


@pytest.mark.parametrize(('line', 'kind'), [
    ([(A, B), (A, B, C), (A, B, C), (A, B, C)], 'late'),
    ([(A, B), (A, B), (A, B, C), (A, B, C)], 'assist'),
    ((A, B, C), 'together'),
])
def test_timing_without_history_and_no_intraday_leak(conn, line, kind):
    store(conn, DAY, {LINE: line})
    result = read(conn)
    assert result['state'] == 'partial' and '前一交易日' in result['reason']
    assert set(examples(result)) == {kind}
    item = result['items'][0]
    assert item['original']['instrument_id'] == A and item['stock']['instrument_id'] == C
    assert item['metrics']['independent_count'] == 3
    if kind == 'late':
        assert item['metrics']['before_excess'] == 0 and item['metrics']['group_excess'] == 1
    assert read(conn, '1000')['state'] == 'unknown'


def test_real_same_wave_repair_requires_two_retained_responses(conn):
    states = store(conn, PRIOR, {LINE: (A, B, C)})
    store(conn, DAY, {LINE: [(), (A, B), (A, B), (A, B, C)]}, states, prior=source(PRIOR))
    item = examples(read(conn))['return']
    assert item['at']['slot'] == '1000' and item['metrics']['retained'] == 2


@pytest.mark.parametrize(('ids', 'switch'), [((C, D, E), True), ((A, B, E), False)])
def test_off_list_alone_does_not_imply_switch_and_shared_support_is_removed(conn, ids, switch):
    states = store(conn, PRIOR, {LINE: (A, B, C)})
    store(conn, DAY, {LINE: (), NEXT: ids}, states, prior=source(PRIOR))
    result = examples(read(conn))
    assert ('switch_watch' in result) is switch
    if switch:
        assert result['switch_watch']['previous_topic']['topic_key'] == LINE
        assert result['switch_watch']['metrics'] == {'previous_count': 3, 'current_count': 0, 'exclusive': 2}


@pytest.mark.parametrize(('weak', 'kind'), [((B,), 'lag_down'), ((), 'lag_watch')])
def test_leader_risk_then_next_session_fall_or_lost_response(conn, weak, kind):
    states = store(conn, PRIOR, {LINE: [(A, B, C)] * 3 + [(B, C)]}, weak=(A,))
    store(conn, DAY, {LINE: ()}, states, prior=source(PRIOR), weak=weak)
    item = examples(read(conn))[kind]
    assert item['original']['instrument_id'] == A and item['stock']['instrument_id'] == B
    assert item['metrics']['lag_sessions'] == 1 and item['metrics']['stock_day'] == (-6 if weak else None)


@pytest.mark.parametrize('bad', ['membership', 'round', 'previous_sha', 'known', 'identity', 'coverage'])
def test_no_crossing_changed_roster_round_or_missing_original(conn, bad):
    states = store(conn, PRIOR, {LINE: (A, B, C)})

    def edit(body, state, topic, _):
        if body['point']['slot'] != 'close':
            return
        if bad == 'membership':
            topic['membership_sha256'] = 'another'
        elif bad == 'round':
            state['round_id'] = 'different'
        elif bad == 'previous_sha':
            body['source']['previous_close']['content_sha256'] = 'e' * 64
        elif bad == 'known':
            body['source']['previous_close_known_at'] = body['point']['available_at']
        elif bad == 'coverage':
            body['coverage']['amount_ok'] = False
        else:
            body['source']['sha256'] = 'a' * 64

    store(conn, DAY, {LINE: (), NEXT: (E, F)}, states, prior=source(PRIOR), edit=edit)
    result = read(conn)
    assert result['reason']
    if bad in ('previous_sha', 'known'):
        assert result['previous_date'] is None and set(examples(result)) == {'together'}
    else:
        assert result['items'] == []


def publish(conn, day, *, prior_gain=10., ahead=25., height=3, incomplete=False,
            action=None, missing=None, risk=False, down=None):
    root = core.published_dir()
    generation = point(day, 'close')['snapshot_id']
    directory = root / generation
    directory.mkdir()
    days = DAYS[:DAYS.index(day) + 1]
    equities = (A, B, C, D)
    prices = {}
    for at in days:
        prices[at] = dict.fromkeys(equities, 10.)
        if at == DAYS[0]:
            prices[at][D] = 8.
        if at >= PRIOR:
            prices[at].update({A: 10 + ahead / 10, B: 10.5, C: 10.3, D: 10 + prior_gain / 10})
    if day == DAY:
        prices[day][D] *= 1.10
        prices[day][A] *= .94
    if risk:
        prices[PRIOR][A] = 9.4
        if day == DAY:
            prices[DAY][B] = 9.45
    rows = [{'instrument_id': code, 'date': at, 'open': price, 'high': price, 'low': price,
             'close': price, 'volume': 1000., 'amount': 10000., 'source': 'fuyao', 'price_basis': 'none'}
            for at in days for code, price in prices[at].items() if not (code == D and at == missing)]
    tmp = root / 'prices.parquet'
    pq.write_table(pa.Table.from_pylist(rows), tmp)
    digest = sha256(tmp.read_bytes()).hexdigest()
    path = root / f'market-objects/daily/{digest[:2]}/{digest}.parquet'
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp.rename(path)
    descriptor = {'version': 'market-partitions-v1', 'role': 'daily.parquet', 'partitions': [
        {'month': day[:7], 'data_begin': days[0], 'data_end': day, 'sha256': digest,
         'bytes': path.stat().st_size, 'object_key': str(path.relative_to(root))}]}
    (directory / 'daily.manifest.json').write_text(json.dumps(descriptor))
    actions = [{'thscode': D, 'ex_date_ms': int(sources.closing(action).timestamp() * 1000)}] if action else []
    pq.write_table(pa.Table.from_pylist(actions, schema=pa.schema([('thscode', pa.string()), ('ex_date_ms', pa.int64())])),
                   directory / 'corporate-actions.parquet')
    sealed = A if day == PRIOR else D
    reference = {'calendar': days, 'pool_trade_date': day,
                 'pool_coverage': {'limitup': {'complete': not incomplete, 'declared_total': 1}},
                 'limitup': [{'thscode': sealed, 'last_price': prices[day][sealed], 'name': sealed,
                              'continue_day_cnt': height if day == PRIOR else 1}]}
    if down is not None and day == DAY:
        reference['limitdown'] = [{'thscode': down, 'last_price': prices[day][down]}]
        reference['pool_coverage']['limitdown'] = {'complete': True, 'declared_total': 1}
    (directory / 'reference.json').write_text(json.dumps(reference))
    files = [{'role': role, 'path': f'published/{generation}/{name}',
              'sha256': sha256((directory / name).read_bytes()).hexdigest(), 'bytes': (directory / name).stat().st_size}
             for role, name in (('reference.json', 'reference.json'), ('daily.parquet', 'daily.manifest.json'),
                                ('corporate-actions.parquet', 'corporate-actions.parquet'))]
    document = {'summary': {'snapshot_id': generation, 'data_end': day, 'source': 'fuyao',
                            'price_basis': 'none', 'files': files}, 'published_at': point(day, 'close')['available_at']}
    (directory / 'manifest.json').write_text(json.dumps(document))
    sql_id = 'daily-' + day
    manifest = {'snapshot_id': sql_id, 'module': 'daily_raw', 'lineage': {'market_snapshot_id': generation}}
    receipt = directory / 'receipt.json'
    receipt.write_text(json.dumps(manifest))
    sha = sha256(receipt.read_bytes()).hexdigest()
    conn.execute("INSERT INTO dataset_snapshot VALUES (?,?,?,?,?,?,?,'daily_raw','published','none')",
                 (sql_id, day, int(sources.local_time(document['published_at']).timestamp() * 1000),
                  str(receipt.relative_to(root)), sha, 'fixture', json.dumps(manifest['lineage'] | {'source': 'fuyao'})))
    original = closing.closing_data(day, generation)
    return {'sql_sha256': sha, 'sha256': original['source_binding']['content_sha256'],
            'close': original['source_binding']}


def pair(conn, **kwargs):
    prior, current = (publish(conn, day, **kwargs) for day in (PRIOR, DAY))
    states = store(conn, PRIOR, {LINE: (A, B, C)}, proof=prior, sealed=(A,))
    store(conn, DAY, {LINE: [(A, B, C)] + [(A, B, C, D)] * 3}, states, prior=prior, proof=current, sealed=(D,))


def test_stock_feedback_uses_dated_pools_and_revalidates_each_read(conn):
    pair(conn, risk=True, down=B)
    frame = archive._read_frame(conn, DAY, 'close', point(DAY, 'close')['snapshot_id'])
    body, at = archive._frame_point(frame)
    panels = {'focus': {}, 'rotation': read(conn), 'ledger': {'items': [
        {'cores': [{'code': B, 'name': B}, {'code': C, 'name': C}]}]}}

    def selected_close():
        return sources.read_frame_close(conn, frame, at, body['source'])

    stocks = review_stocks.build(conn, panels, selected_close)
    assert stocks[D]['board_count'] == 1 and stocks[D]['state'] == 'limit_up'
    assert stocks[B]['state'] == 'limit_down' and stocks[B]['change_pct'] == pytest.approx(-10.)
    assert stocks[C]['state'] == 'normal' and stocks[C]['change_pct'] == 0
    path = core.published_dir() / at['snapshot_id'] / 'reference.json'
    path.write_bytes(path.read_bytes() + b' ')
    unreadable = review_stocks.build(conn, panels, selected_close)
    assert all(s['state'] == 'unknown' and s['change_pct'] is None for s in unreadable.values())


def test_exact_thresholds_prior_window_end_twenty_day_warning_and_no_later_head(conn):
    pair(conn)
    (core.published_dir() / 'market-head.json').write_text('{"snapshot_id":"market-future"}')
    result = read(conn)
    assert result['state'] == 'available'
    example = examples(result)['catch_up']
    assert example['metrics'] == {'height': 3, 'original_5d': 25, 'stock_5d': 10, 'gap_pp': 15,
                                  'stock_20d': 37.5, 'original_day': -6}
    assert example['window'] == {'start_5d': DAYS[-7], 'start_20d': DAYS[0], 'end': PRIOR}
    assert '近期已有大涨' in example['counter'] and '前排已有明显回撤' in example['counter']
    assert example['original']['at']['date'] == PRIOR and example['stock']['at']['date'] == DAY
    store(conn, '2026-07-31', {LINE: (A, D, E)})
    assert read(conn) == result


@pytest.mark.parametrize('options', [
    {'prior_gain': 10.01, 'ahead': 26}, {'ahead': 24.99}, {'height': 2},
    {'incomplete': True}, {'action': DAYS[-4]}, {'missing': DAYS[-4]},
])
def test_no_low_position_from_height_price_or_window_gaps(conn, options):
    pair(conn, **options)
    result = read(conn)
    if 'prior_gain' in options or 'ahead' in options:
        assert set(examples(result)) == {'board_support'} and '不列低位' in result['items'][0]['counter']
    else:
        assert set(examples(result)) == {'late'}
    if options.get('action') or options.get('missing') or options.get('incomplete'):
        assert result['state'] == 'partial' and result['reason']


def test_twenty_day_gap_does_not_invalidate_known_five(conn):
    pair(conn, missing=DAYS[2])
    result = read(conn)
    assert result['state'] == 'partial'
    example = examples(result)['catch_up']
    assert example['metrics']['stock_20d'] is None and example['metrics']['stock_5d'] == 10


@pytest.mark.parametrize('damage', ['receipt.json', 'reference.json', 'manifest.json', 'prices'])
def test_warm_cache_revalidates_named_original(conn, damage):
    pair(conn)
    assert 'catch_up' in examples(read(conn))
    folder = core.published_dir() / ('market-' + PRIOR)
    if damage == 'prices':
        part = json.loads((folder / 'daily.manifest.json').read_text())['partitions'][0]
        path = core.published_dir() / part['object_key']
    else:
        path = folder / damage
    path.write_bytes(path.read_bytes() + b' ')
    damaged = read(conn)
    assert set(examples(damaged)) == {'late'} and '无法核验' in damaged['reason']


def test_followers_formal_decline_without_a_second_core_risk_event(conn):
    prior, current = (publish(conn, day, risk=True) for day in (PRIOR, DAY))
    states = store(conn, PRIOR, {LINE: [(A, B, C)] * 3 + [(B, C)]}, weak=(A,), proof=prior)
    store(conn, DAY, {LINE: ()}, states, prior=prior, proof=current)
    item = examples(read(conn))['lag_down']
    assert item['stock']['instrument_id'] == B
    assert item['metrics']['stock_day'] == -10 and item['metrics']['stock_excess'] == -10.1


def test_two_cores_in_first_frame_are_only_synchronous(conn):
    store(conn, DAY, {LINE: (A, B)})
    example = examples(read(conn))['together']
    assert example['stock']['at'] == example['original']['at']
    assert example['metrics']['independent_count'] == 2


def test_future_role_proof_cannot_be_promoted_to_late(conn):
    def edit(body, state, *_):
        if body['point']['slot'] == 'close':
            state['members'][C]['proofs'][-1]['at'] = point('2026-07-31', '1000')

    store(conn, DAY, {LINE: [(A, B), (A, B, C), (A, B, C), (A, B, C)]}, edit=edit)
    result = read(conn)
    assert set(examples(result)) == {'assist'} and '2026-07-31' not in json.dumps(result)


def test_unlisted_but_still_active_direction_is_not_rotation(conn):
    states = store(conn, PRIOR, {LINE: (A, B)})
    store(conn, DAY, {LINE: (A, B), NEXT: (C, D, E), 'new2': (D, E, F),
                      'new3': (E, F, G)}, states, prior=source(PRIOR))
    frame = archive._read_frame(conn, DAY, 'close', point(DAY, 'close')['snapshot_id'])
    ranked = tracking.summarize(conn, frame, archive._frame_point(frame)[0])
    assert LINE not in {s['topic']['key'] for s in ranked['items']}
    assert 'switch_watch' not in examples(read(conn))
