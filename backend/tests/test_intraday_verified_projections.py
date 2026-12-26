"""Regression tests for isolated projection bytes and evidence invalidation."""
from contextlib import nullcontext
from copy import deepcopy
from hashlib import sha256
import json
import os
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.analytics.market_storage import OBJECT_ROOT
from app.infrastructure.database import _raw_connection
from app.services import intraday_mainline as mainline
from app.services import intraday_mainline_cache as cache
from app.services import intraday_read_views, intraday_service as live
from app.services.chart_read_cache import ChartReadCache
from app.services.intraday_saved_reference import archived_reference
from test_intraday_board_changes import frame, raw_row
from test_intraday_sector_metrics import _live, DAY, PRIOR, GENERATION, CODE


@pytest.fixture
def archive(tmp_path, monkeypatch):
    monkeypatch.setattr(cache, '_projections', ChartReadCache(entries=4, bytes_limit=65536))
    conn = _raw_connection(tmp_path / 'read.sqlite3')
    conn.executescript("""
        CREATE TABLE directions (k TEXT, compressed BLOB, available INTEGER, sha TEXT);
        INSERT INTO directions VALUES ('a', x'1234', 2, 'declared');
        CREATE TABLE observations (kind TEXT);
        CREATE TABLE dataset_snapshot (key TEXT);
    """)
    conn.execute('BEGIN')
    try:
        yield conn
    finally:
        conn.close()


def _reader(calls):
    def build(db):
        calls.append(1)
        rows = db.execute('SELECT * FROM directions WHERE k=?', ('a',)).fetchall()
        absent = db.execute('SELECT kind FROM observations').fetchone()
        return {'focus': {'state': 'available'}, 'items': [tuple(r) for r in rows], 'empty': absent is None}
    return build


@pytest.mark.parametrize('sql', [
    "UPDATE directions SET compressed=x'1235'",
    "UPDATE directions SET sha='new'",
    "UPDATE directions SET available=3",
    "INSERT INTO observations VALUES ('published')",
    "DELETE FROM directions",
])
def test_actual_selected_bytes_and_absent_rows_rechecked(archive, sql):
    calls = []
    build = _reader(calls)
    anchor = ('id', 'clock')
    first = cache.projection(archive, anchor, False, build)
    original = deepcopy(first)
    first['items'].clear()
    assert cache.projection(archive, anchor, False, build) == original
    assert len(calls) == 1
    archive.execute(sql)
    assert cache.projection(archive, anchor, False, build) != original
    assert len(calls) == 2


def test_clock_and_risk_scope_are_distinct(archive):
    calls = []
    for identifier, risk in [('a', False), ('b', False), ('a', True), ('a', False)]:
        cache.projection(archive, (identifier,), risk, _reader(calls))
    assert len(calls) == 3
    point = {'available_at': '2100-01-01T11:00:00+08:00'}
    assert not mainline._visible({'recorded_at_ms': 1}, point)


@pytest.fixture
def bound_frame(archive, tmp_path, monkeypatch):
    from app.services import pane_read_cache, intraday_mainline_queries as queries

    monkeypatch.setattr(pane_read_cache, '_root', lambda: tmp_path.resolve() / 'cache')
    archive.execute('CREATE TABLE intraday_mainline_frame(version TEXT, trade_date TEXT, slot TEXT, source_id TEXT)')
    archive.execute('INSERT INTO intraday_mainline_frame VALUES(?,?,?,?)', (mainline.VERSION, DAY, '1400', 'sample'))
    archive.execute('CREATE TABLE intraday_mainline_membership(content_sha256 TEXT, payload BLOB)')
    archive.execute('''CREATE TABLE market_intraday_capture(
        trade_date TEXT, slot TEXT, snapshot_id TEXT, content_sha256 TEXT, payload_json TEXT, job_id TEXT)''')
    archive.execute('''CREATE TABLE job(job_id TEXT, target_date TEXT, requested_by TEXT, status TEXT,
        parameters_hash TEXT, parameters_json TEXT, finished_at_ms INTEGER)''')
    archive.execute("INSERT INTO job VALUES ('task', ?, 'test', 'succeeded', 'frozen', '{}', 1)", (DAY,))
    archive.execute("INSERT INTO market_intraday_capture VALUES (?, '1400', 'sample', 'source', '{}', 'task')", (DAY,))
    frame = archive.execute(queries.FRAME, (mainline.VERSION, DAY, '1400')).fetchone()
    point = {'date': DAY, 'slot': '1400', 'snapshot_id': 'sample'}
    monkeypatch.setattr(mainline, '_frame_point', lambda _: ({}, point))
    monkeypatch.setattr(mainline, '_visible', lambda *_: True)
    return frame, point


def test_worker_checklist_uses_only_application_queries_and_current_rows(archive, bound_frame, monkeypatch):
    from app.services import pane_read_cache, intraday_mainline_queries as queries

    frame, point = bound_frame

    def project(conn, *_, **kwargs):
        rows = conn.execute(queries.MEMBERSHIP, ('a',)).fetchall()
        conn.execute(queries.CAPTURE, (DAY, '1400')).fetchone()
        return {'focus': {'state': 'available'}, 'point': point, 'members': len(rows)}

    monkeypatch.setattr(mainline, '_tracked_view', project)
    token, body = cache._prepare(archive, DAY, '1400')
    assert body['checks'][0][0] == 'membership'
    assert 'SELECT' not in json.dumps(body)
    pane_read_cache.save_pulse_block(DAY, '1400-tracking', token, body, [DAY])
    assert cache._prepare(archive, DAY, '1400') is None
    assert cache._read(archive, DAY, '1400', 'wrong-token') is None
    archive.execute("UPDATE market_intraday_capture SET payload_json='changed'")
    assert cache._read(archive, DAY, '1400', token) is None
    archive.execute("UPDATE market_intraday_capture SET payload_json='{}'")
    first = cache.projection(archive, frame, False, lambda _: pytest.fail('应使用已核验的结果'), day=DAY, slot='1400')
    assert first == body['view']
    first['members'] = -1
    archive.execute("INSERT INTO intraday_mainline_membership VALUES ('a',x'12')")
    assert cache._read(archive, DAY, '1400', token) is None
    second = cache.projection(archive, frame, False, project, day=DAY, slot='1400')
    assert second['members'] == 1
    _, changed = cache._prepare(archive, DAY, '1400')
    archive.execute("UPDATE intraday_mainline_membership SET payload=x'33'")
    pane_read_cache.save_pulse_block(DAY, '1400-tracking', token, changed, [DAY])
    assert cache._read(archive, DAY, '1400', token) is None
    for checks in ([], [('unknown', [], '01')], [('membership', [], '01')], changed['checks'] * 2):
        pane_read_cache.save_pulse_block(DAY, '1400-tracking', token, {**body, 'checks': checks}, [DAY])
        assert cache._read(archive, DAY, '1400', token) is None
    monkeypatch.setattr(mainline, '_visible', lambda *_: False)
    assert cache._prepare(archive, DAY, '1400') is None


def test_busy_slot_rechecks_even_the_final_empty_direction(archive, bound_frame, monkeypatch):
    from app.services import pane_read_cache, intraday_mainline_queries as queries

    frame, point = bound_frame
    archive.execute('''CREATE TABLE intraday_mainline_direction(
        version TEXT, trade_date TEXT, ordinal INTEGER, topic_key TEXT, payload BLOB)''')
    keys = [(mainline.VERSION, DAY, 7, f'archive:industry:direction-{k}') for k in range(689)]
    calls = []

    def project(conn, *_, **kwargs):
        calls.append(1)
        conn.execute(queries.CAPTURE, (DAY, '1400')).fetchone()
        found = sum(conn.execute(queries.DIRECTION, params).fetchone() is not None for params in keys)
        return {'focus': {'state': 'available'}, 'point': point, 'found': found}

    monkeypatch.setattr(mainline, '_tracked_view', project)
    token, body = cache._prepare(archive, DAY, '1400')
    assert len(body['checks']) == 690
    pane_read_cache.save_pulse_block(DAY, '1400-tracking', token, body, [DAY])

    def open_slot():
        return cache.projection(archive, frame, False, project, day=DAY, slot='1400')['found']

    assert open_slot() == open_slot() == 0
    assert len(calls) == 1
    archive.execute("INSERT INTO intraday_mainline_direction VALUES (?,?,?,?,x'01')", keys[-1])
    assert cache._read(archive, DAY, '1400', token) is None
    assert open_slot() == 1
    assert len(calls) == 2


def test_activity_close_replays_nested_proofs_into_each_slot(archive, bound_frame, monkeypatch):
    from app.services import intraday_mainline_queries as queries, intraday_mainline_tracking as tracking

    frame, _ = bound_frame
    monkeypatch.setattr(cache, '_close_keys', ChartReadCache(entries=2, bytes_limit=4096))
    calls = []

    def summarize(reader, *_):
        calls.append(1)
        row = reader.execute(queries.MEMBERSHIP, ('saved',)).fetchone()
        items = [] if row is None else [{'topic': {'key': 'industry'}, 'round_id': row['payload']}]
        return {'items': items}

    monkeypatch.setattr(tracking, 'summarize', summarize)

    def read():
        outer = cache.TrackingReads(archive)
        keys = cache.activity_close_keys(outer, frame, {})
        assert outer.cacheable and len(outer.reads) == 1
        return keys, outer.reads

    assert read()[0] == set()
    empty, original = read()
    assert empty == set() and len(calls) == 1
    archive.execute("INSERT INTO intraday_mainline_membership VALUES('saved', x'01')")
    with pytest.raises(ValueError, match='留档发生变化'):
        cache._verify(archive, original)
    assert read()[0] == {('industry', b'\x01')}
    current, saved = read()
    assert current == {('industry', b'\x01')} and len(calls) == 2
    archive.execute("UPDATE intraday_mainline_membership SET payload=x'02'")
    with pytest.raises(ValueError, match='留档发生变化'):
        cache._verify(archive, saved)
    assert read()[0] == {('industry', b'\x02')}
    archive.execute('DELETE FROM intraday_mainline_membership')
    assert read()[0] == set() and len(calls) == 4
    # Outside the selected slot's recorder there is no cross-connection reuse.
    cache.activity_close_keys(archive, frame, {})
    assert len(calls) == 5


@pytest.mark.parametrize('limit', ['MAX_READS', 'MAX_QUERY_BYTES'])
def test_checklist_limits_apply_to_recording_and_replay(archive, bound_frame, monkeypatch, limit):
    from app.services import pane_read_cache, intraday_mainline_queries as queries

    _, point = bound_frame

    def project(conn, *_, **kwargs):
        conn.execute(queries.CAPTURE, (DAY, '1400')).fetchone()
        conn.execute(queries.MEMBERSHIP, ('a',)).fetchone()
        return {'focus': {'state': 'available'}, 'point': point}

    monkeypatch.setattr(mainline, '_tracked_view', project)
    token, body = cache._prepare(archive, DAY, '1400')
    pane_read_cache.save_pulse_block(DAY, '1400-tracking', token, body, [DAY])
    assert cache._read(archive, DAY, '1400', token) is not None
    monkeypatch.setattr(cache, limit, 1)
    assert cache._read(archive, DAY, '1400', token) is None
    assert cache._prepare(archive, DAY, '1400') is None


def test_file_dependent_overflow_and_no_transaction_do_not_reuse(archive, monkeypatch):
    calls = []

    def reads_files(db):
        db.execute('SELECT key FROM dataset_snapshot').fetchone()
        return _reader(calls)(db)

    for _ in range(2):
        cache.projection(archive, ('p',), False, reads_files)
    monkeypatch.setattr(cache, 'MAX_READS', 1)
    for _ in range(2):
        cache.projection(archive, ('p',), False, _reader(calls))
    archive.commit()
    for _ in range(2):
        cache.projection(archive, ('p',), False, _reader(calls))
    assert len(calls) == 6
    assert not cache._projections._entries


def test_verified_headers_check_original_identity_and_bytes():
    original = raw_row(frame('1430'))
    live.decode_snapshot(original, read_context={})
    assert live._checked_other_slot(dict(original))
    for key, value in [('slot', '1400'), ('snapshot_id', 'changed'), ('trade_date', '2026-09-09'),
                       ('payload_json', original['payload_json'] + ' '), ('content_sha256', 'd' * 64)]:
        changed = {**original, key: value}
        assert not live._checked_other_slot(changed)
        with pytest.raises(HTTPException) as error:
            live.decode_snapshot(changed, read_context={})
        assert error.value.status_code == 409


def test_verified_roster_and_frame_do_not_share_mutable_responses(monkeypatch):
    snapshot, reference = _live()
    snapshot.update(id='fixed', version=live.VERSION, member_reference={'generation': GENERATION, 'date': PRIOR})
    reference.update(calendar=[PRIOR, DAY], master={},
                     industry_catalog=[{'thscode': CODE, 'name': '原时点板块'}], concept_catalog=[])
    market = SimpleNamespace(status=lambda: {'snapshot_id': GENERATION, 'data_end': PRIOR},
                             reference=lambda: reference)
    monkeypatch.setattr(live, 'get_market', lambda: market)
    monkeypatch.setattr(live, '_sector_projections', ChartReadCache(entries=2, bytes_limit=65536))

    def read():
        raw = deepcopy(snapshot)
        digest = sha256(json.dumps(raw).encode()).hexdigest()
        live._attach_saved_stock_references([raw], read_context={}, verified={id(raw): digest})
        return raw['rotation_sectors'][0]

    original = read()
    original['member_count'] = -1
    assert read()['member_count'] == 2
    reference['topics'][0]['instrument_ids'].pop()
    assert read()['member_count'] == 1
    snapshot['comparison_input']['stocks'][0]['change_pct'] = 90
    assert read()['rankable_members'] != 1


def test_idle_sectors_bind_actual_roster_frame_and_time(monkeypatch, tmp_path):
    from app.services import intraday_saved_reference as saved, pane_read_cache as cache_files
    from app.services.core_pulse import sources
    snapshot, reference = _live()
    snapshot.update(id="fixed", version=live.VERSION, member_reference={"generation": GENERATION, "date": PRIOR})
    source = GENERATION, PRIOR
    row = {"content_sha256": "e" * 64}
    key = source, saved.catalog_proof(reference), row["content_sha256"]
    monkeypatch.setattr(cache_files, "_root", lambda: tmp_path.resolve())
    monkeypatch.setattr(sources, "available", lambda *_: {"1030": "receipt", "noon": "other"})
    monkeypatch.setattr(sources, "capture_row", lambda *_: (row, ()))
    monkeypatch.setattr(live, "decode_snapshot", lambda _: snapshot)
    monkeypatch.setattr(saved, "reference_for", lambda *_: reference)
    assert list(saved.prepare_sectors(None, DAY, [DAY])) == [None]
    assert saved.prepared_sectors(snapshot, key)[0]["member_count"] == 2
    assert saved.prepared_sectors(snapshot, (*key[:2], "f" * 64)) is None
    reference["topics"][0]["instrument_ids"].pop()
    assert saved.prepared_sectors(snapshot, (source, saved.catalog_proof(reference), key[2])) is None
    assert saved.prepared_sectors({**snapshot, "id": "changed"}, key) is None
    assert saved.prepared_sectors({**snapshot, "slot": "1000"}, key) is None


def test_archive_rechecks_manifest_and_actual_cas_even_when_mtime_restored(tmp_path):
    base = tmp_path.resolve()
    root = base / GENERATION
    root.mkdir()
    head = root / 'manifest.json'
    head.write_text(json.dumps({'summary': {'snapshot_id': GENERATION, 'data_end': PRIOR}}))
    raw = b'[{"name":"a"}]'
    digest = sha256(raw).hexdigest()
    key = f'{OBJECT_ROOT}/reference/{digest[:2]}/{digest}.json'
    obj = base / key
    obj.parent.mkdir(parents=True)
    obj.write_bytes(raw)
    ref = {'storage_version': 'market-reference-parts-v1', 'indices': {},
           'fields': {'topics': {'sha256': digest, 'object_key': key, 'bytes': len(raw)}}}
    (root / 'reference.json').write_text(json.dumps(ref))
    source = (GENERATION, PRIOR)
    value = archived_reference(base, source)
    value['topics'][0]['name'] = 'edited'
    assert archived_reference(base, source)['topics'][0]['name'] == 'a'
    before = obj.stat()
    obj.write_bytes(raw.replace(b'a', b'b'))
    os.utime(obj, ns=(before.st_atime_ns, before.st_mtime_ns))
    with pytest.raises(ValueError):
        archived_reference(base, source)
    obj.write_bytes(raw)
    assert archived_reference(base, source)['topics'][0]['name'] == 'a'
    head.write_text(json.dumps({'summary': {'snapshot_id': GENERATION, 'data_end': DAY}}))
    assert archived_reference(base, source) == {}


def test_new_brief_between_reads_forces_complete_prefix(monkeypatch):
    from app.services import intraday_brief

    calls = []

    def read(day, *, read_context, requested_slot=None):
        calls.append(requested_slot)
        if requested_slot:
            read_context['limited_slot'] = requested_slot
        return {'date': day, 'snapshots': [{}] if requested_slot else [{}, {}]}

    monkeypatch.setattr(live, 'read_view', read)
    monkeypatch.setattr(intraday_brief, 'read_brief_view',
                        lambda *a, **k: {'briefs': [{'slot': '1430'}], 'anchors': []})
    value, context = intraday_read_views._read_components(DAY, include_sections=False, requested_slot='1430')
    assert len(value['snapshots']) == 2 and 'limited_slot' not in context
    assert calls == ['1430', None]


def test_bound_brief_keeps_the_prefix_and_avoids_later_anchor_restoration(archive, monkeypatch):
    from app.services import intraday_brief as brief

    observed = []
    rows = [{'slot': key} for key in ('0935', '0945', '1000', '1030', '1330', '1430')]
    archive.execute('CREATE TABLE market_intraday_brief(trade_date TEXT, slot TEXT, body_json TEXT)')
    for key in brief.ORDER:
        stored = {'brief': {'slot': key}}
        if key in ('auction', 'noon', 'close'):
            stored['anchor'] = {'id': key, 'slot': key}
        archive.execute('INSERT INTO market_intraday_brief VALUES(?,?,?)', (DAY, key, json.dumps(stored)))
    monkeypatch.setattr(brief, 'connect', lambda: nullcontext(archive))
    monkeypatch.setattr(brief, '_restore_noon_details', lambda *a, **k: observed.append('noon'))
    monkeypatch.setattr(brief, '_restore_close_details', lambda *a, **k: observed.append('close'))
    monkeypatch.setattr('app.services.intraday_rotation.close_rotation_sectors', lambda *a, **k: [])

    def through(slot, records=rows):
        context = {'date': DAY, 'brief_slots': live._brief_slots(records, slot)}
        data = brief.read_brief_view(DAY, include_sections=False, read_context=context)
        return [x['slot'] for x in data['briefs']]

    assert through('1030') == ['auction', '0935', '0945', '1000', '1030']
    assert not observed
    assert through('1330') == ['auction', '0935', '0945', '1000', '1030', '1100', 'noon', '1330']
    assert observed == ['noon']
    assert through('1030', rows + [{'slot': 'opening'}]) == list(brief.ORDER)
    assert observed == ['noon', 'noon', 'close']
