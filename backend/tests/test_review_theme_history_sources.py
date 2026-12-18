"""Synthetic immutable V2 archives. Only the publication and capture stores are substituted."""
from contextlib import nullcontext
import json

import pytest

from app.services import review_theme_history, review_theme_history_sources as history
from app.services import review_theme_map
from test_review_focus import SHA, archive, binding, conn, point, sources
from test_review_themes import A, B, C, market, roster
import test_review_theme_sources as captures


DAYS = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16', '2026-11-17']
NOW = sources.opening('2026-11-18')


def _link(day):
    return dict(previous_date=day, previous_close=binding(day) | {'published_at': point(day, 'close')['available_at']},
                previous_close_known_at=point(day, 'close')['available_at'],
                membership_generation=point(day, 'close')['snapshot_id'])


def _store(conn, at, proof, catalog_id, *, partial=False):
    body = dict(point=at, source=proof, close_signals={}, membership_catalog=catalog_id,
                state='partial' if partial else 'available', coverage=dict(amount_ok=not partial, market_ok=True))
    conn.execute('INSERT INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)',
                 (archive.VERSION, at['date'], sources.SLOTS.index(at['slot']), at['slot'], at['snapshot_id'],
                  proof.get('sql_sha256', proof['sha256']), at['available_at'],
                  int(sources.local_time(at['available_at']).timestamp() * 1000), *archive._pack(body, archive.MAX_FRAME)))


@pytest.fixture
def frames(conn, monkeypatch):
    raw, catalog_id = archive._pack(roster(), archive.MAX_MEMBERSHIP)
    conn.execute('INSERT INTO intraday_mainline_membership VALUES (?,?)', (catalog_id, raw))
    closes = {}
    reads = []
    for i, day in enumerate(DAYS):
        at = point(day, 'close')
        source = dict(close=_link(day)['previous_close'], sha256=SHA, sql_sha256=SHA)
        if i:
            source.update(_link(DAYS[i - 1]))
        _store(conn, at, source, catalog_id)
        value = market({A: i + 1, B: 1})
        for quote in value['quotes'].values():
            quote.update(volume=100., amount=1000.)
        for event in value['pools']['limit_up']['items']:
            event['limit_up_reason'] = '餐饮'
        closes[day] = dict(value, date=day, source_binding=source['close'], generation=at['snapshot_id'],
                           reference=dict(calendar=DAYS[:i + 1]))

    def locate(connection, day, *, generation):
        assert conn is connection and generation == point(day, 'close')['snapshot_id']
        return dict(day=day, manifest_sha256=SHA)

    def reopen(record, *, with_names, review_feedback):
        day = record['day']
        reads.append(day)
        return closes[day], sources.local_time(point(day, 'close')['available_at'])

    monkeypatch.setattr(sources, 'close_record', locate)
    monkeypatch.setattr(sources, 'read_close', reopen)
    return closes, reads, catalog_id


def _read(conn, *, at=None, now=NOW):
    at = at or point(DAYS[5], 'close')
    conn.execute('PRAGMA query_only=ON')
    conn.execute('BEGIN')
    result = history.load(conn, at['date'], at['slot'], at['snapshot_id'], now=now)
    assert conn.in_transaction
    return result


def _update(conn, day, edit):
    row = conn.execute("SELECT * FROM intraday_mainline_frame WHERE trade_date=? AND slot='close'", (day,)).fetchone()
    body, _ = archive._frame_point(row)
    edit(body)
    conn.execute("UPDATE intraday_mainline_frame SET payload_json=?,content_sha256=? WHERE trade_date=? AND slot='close'",
                 (*archive._pack(body, archive.MAX_FRAME), day))


def test_exactly_four_adjacent_closes_across_weekend_no_direction_scan(conn, frames):
    closes, reads, _ = frames
    statements = []
    conn.set_trace_callback(statements.append)
    shots, selected, gap = _read(conn)
    assert selected is closes[DAYS[5]] and gap is None
    assert reads == DAYS[1:6][::-1]
    assert [s.point['date'] for s in shots] == DAYS[1:6]
    assert [s.stocks[A]['height'] for s in shots] == [2, 3, 4, 5, 6]
    assert all(s.groups[review_theme_map.CONSUMER].codes == {A, B} for s in shots)
    assert all(s.stocks[A]['reason'] == '餐饮' for s in shots)
    assert not any('intraday_mainline_direction' in sql for sql in statements)
    assert sum('intraday_mainline_membership' in sql for sql in statements) == 1


@pytest.mark.parametrize('end', [3, 4, 5, 6])
def test_lookback_keeps_the_conflict_on_its_own_close(conn, frames, monkeypatch, end):
    closes, reads, _ = frames
    target = closes[DAYS[3]]
    target['pools'] = market({B: 2, C: 1})['pools']
    for event in target['pools']['limit_up']['items']:
        event['limit_up_reason'] = '餐饮'
    target['quotes'][C] = dict(volume=100., amount=1000., change_pct=10.)
    for value in closes.values():
        value['pools']['limit_down'] = dict(state='observed', items=[])
    reopen = sources.read_close

    def read(record, *, with_names, review_feedback):
        value, at = reopen(record, with_names=with_names, review_feedback=review_feedback)
        if value is target and review_feedback:
            return dict(value, feedback_conflicts={A: '仅此原档冲突'}), at
        return value, at

    monkeypatch.setattr(sources, 'read_close', read)
    day = DAYS[end]
    result = review_theme_history.read(day, 'close', point(day, 'close')['snapshot_id'],
                                       [review_theme_map.CONSUMER], connection=lambda: nullcontext(conn), now=NOW)
    i = [p['date'] for p in result['points']].index(DAYS[3])
    rows = result['items'][0]['days']
    assert result['points'][i] == point(DAYS[3], 'close') and reads.count(DAYS[3]) == 1
    assert [j for j, row in enumerate(rows) if row['status'] == '前高晋级待核'] == [i]
    assert (rows[i]['sealed'], rows[i]['highest'], rows[i]['promoted']) == (2, 2, 1)


@pytest.mark.parametrize('fault', ['missing', 'later', 'binding', 'calendar', 'changed', 'damaged', 'incomplete'])
def test_stop_at_first_gap_without_skipping_or_discarding_newer_closes(conn, frames, fault):
    closes, reads, _ = frames
    day = DAYS[3]
    if fault == 'missing':
        conn.execute('DELETE FROM intraday_mainline_frame WHERE trade_date=?', (day,))
    elif fault == 'later':
        _update(conn, DAYS[4], lambda b: b['source'].update(previous_close_known_at=point(DAYS[4], 'close')['available_at']))
    elif fault == 'binding':
        _update(conn, DAYS[4], lambda b: b['source'].update(membership_generation='other'))
    elif fault == 'calendar':
        # Even a valid earlier generation must not jump over a trading session.
        _update(conn, DAYS[4], lambda b: b['source'].update(_link(DAYS[2])))
    elif fault == 'changed':
        _update(conn, day, lambda b: b.update(membership_catalog='e' * 64))
    elif fault == 'damaged':
        closes[day]['source_binding']['content_sha256'] = 'e' * 64
    elif fault == 'incomplete':
        closes[day]['pools']['limit_up']['state'] = 'partial'
    shots, selected, gap = _read(conn)
    assert [s.point['date'] for s in shots] == DAYS[4:6] and selected is closes[DAYS[5]]
    assert (DAYS[4] if fault == 'calendar' else day) in gap
    assert reads == (DAYS[3:6] if fault in ('damaged', 'incomplete') else DAYS[4:6])[::-1]


@pytest.mark.parametrize('fault', ['wrong', 'missing', 'future', 'clock', 'catalog', 'hash', 'height'])
def test_reject_unbound_or_unavailable_selected_point(conn, frames, fault):
    closes, reads, _ = frames
    day = DAYS[5]
    at, now = point(day, 'close'), NOW
    if fault == 'wrong':
        at['snapshot_id'] = 'different'
    elif fault == 'missing':
        at.update(slot=None, snapshot_id=None)
    elif fault == 'future':
        now = sources.closing(day)
    elif fault == 'clock':
        conn.execute('UPDATE intraday_mainline_frame SET recorded_at_ms=0 WHERE trade_date=?', (day,))
    elif fault == 'catalog':
        conn.execute("UPDATE intraday_mainline_membership SET payload_json='{}'")
    elif fault == 'hash':
        conn.execute("UPDATE intraday_mainline_frame SET payload_json='{}' WHERE trade_date=?", (day,))
    elif fault == 'height':
        closes[day]['pools']['limit_up']['items'][0]['continue_day_cnt'] = None
    shots, selected, gap = _read(conn, at=at, now=now)
    assert not shots and selected is None and day in gap
    assert reads == ([day] if fault == 'height' else [])


@pytest.mark.parametrize('slot', ['1030', 'noon'])
@pytest.mark.parametrize('conflict', [False, True])
def test_intraday_uses_original_capture_and_never_same_day_close(conn, frames, monkeypatch, slot, conflict):
    _, reads, catalog_id = frames
    day = DAYS[5]
    value = captures.noon() if slot == 'noon' else captures.opening()
    value = json.loads(json.dumps(value).replace(captures.DAY, day))
    monkeypatch.setattr(captures, 'DAY', day)
    prior = DAYS[4]
    generation = _link(prior)['membership_generation']
    if slot == 'noon':
        value['calendar']['previous_day'] = prior
        value['sector_memberships'] = dict(source_snapshot_id=generation)
    else:
        value['member_reference'] = dict(date=prior, generation=generation)
        value['relay_feedback'] = dict(prior_session=dict(date=prior))
    row, _ = captures.capture(monkeypatch, value)
    _, at, proof = sources.capture_input(row)
    _store(conn, at, proof | _link(DAYS[3] if conflict else prior), catalog_id, partial=True)
    shots, selected, gap = _read(conn, at=at)
    assert shots[-1].point == at and selected[1][A] == 2
    if conflict:
        assert len(shots) == 1 and day in gap and not reads
    else:
        assert reads == DAYS[1:5][::-1] and gap is None
        assert [s.point['slot'] for s in shots] == ['close'] * 4 + [slot]


@pytest.mark.parametrize('fault', ('none', 'identity', 'future', 'missing-day'))
def test_window_menu_uses_only_eligible_selected_day(conn, frames, fault):
    from app.services import review_theme_windows as windows

    selected = DAYS[5]
    if fault == 'identity':
        _update(conn, selected, lambda body: body['point'].update(snapshot_id='unexpected'))
    if fault == 'future':
        conn.execute('UPDATE intraday_mainline_frame SET recorded_at_ms=? WHERE trade_date=?',
                     (int(NOW.timestamp() * 1000) + 1, selected))
    if fault == 'missing-day':
        selected = '2026-11-15'
    statements = []
    conn.set_trace_callback(statements.append)
    result = windows.read(selected, connection=lambda: nullcontext(conn), now=NOW)
    assert result['date'] == selected and result['version'] == 'theme-windows-v1'
    assert result['dates'][0]['date'] == DAYS[-1]
    if fault in ('future', 'missing-day'):
        assert result['items'] == []
        assert selected not in {v['date'] for v in result['dates']}
    else:
        item, = result['items']
        assert item['date'] == selected and item['slot'] == 'close'
        assert item['mode'] == ('unknown' if fault == 'identity' else 'current')
        assert (item['count'] is not None) == (fault == 'none')
    assert DAYS[-1] not in frames[1]
    assert not any('INSERT ' in q or 'UPDATE ' in q or 'DELETE ' in q for q in statements)
