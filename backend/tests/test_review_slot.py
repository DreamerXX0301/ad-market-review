"""Synthetic slot fixtures. Read the same service as the tracking GET."""
import json

import pytest
from fastapi import HTTPException

from app.services import intraday_mainline as archive, intraday_mainline_sources as sources
from app.services import review_stocks
from test_intraday_board_changes import A, B, C, D, frame as pool_frame
from test_intraday_mainline import isolated_mainline
from test_review_focus import DAYS, SHA, point, store

DAY = DAYS[1]
SLOTS = ('0935', '0945', '1000', '1030', 'close')


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    monkeypatch.setattr(archive.intraday, 'now_china', lambda: sources.closing(DAYS[-1]))


def read(slot, *, tracking=True):
    return archive.read(DAY, slot, point(DAY, slot)['snapshot_id'], tracking=tracking)


def test_read_only_rank_dedup_and_no_later_evidence(isolated_mainline):
    with isolated_mainline() as conn:
        old = store(conn, 0, {'old': 'XY'})
        store(conn, 1, {'old': 'XY', 'first': 'ABCD', 'copy': 'ABC', 'third': 'BEF'}, old, slots=SLOTS)
    data = read('0945')
    focus = data['focus']
    assert focus['state'] == 'available'
    assert focus['previous'] is focus['previous_at'] is None
    primary, challenger = focus['primary'], focus['challenger']
    assert primary['topic']['key'] == data['items'][0]['topic']['key'] == 'first'
    assert primary['selection'] == 'first' and primary['rank'] == 1
    assert challenger['rank'] == 3 and challenger['topic']['key'] == 'third'
    assert challenger['net_count'] == 2 and focus['excluded'][0]['net_count'] == 0
    assert {r['instrument_id'] for r in primary['roles']} == set('AB')
    assert {r['instrument_id'] for r in challenger['roles']} == {'E'}  # B is claimed, F is a follower
    assert all(r['role_at']['slot'] == '0945' for r in primary['roles'])
    # The role quote itself is never a substitute for a lost original capture.
    assert all(s['state'] == 'unknown' and s['change_pct'] is None and s['reason']
               for s in data['slot_stocks'].values())
    assert 'close' not in json.dumps(focus)
    assert data['height']['market']['state'] == 'unknown'
    assert not {'focus', 'height'}.intersection(read('0945', tracking=False))
    assert not {'focus', 'height'}.intersection(read('close'))
    assert 'focus' not in archive.read(DAY, tracking=True)
    assert 'focus' not in archive.read(DAY, '0945', tracking=True)
    with pytest.raises(HTTPException) as failure:
        archive.read(DAY, '0945', 'different', tracking=True)
    assert failure.value.status_code == 409
    # Even corrupt, event-bearing later rows may not affect this observation.
    with isolated_mainline() as conn:
        conn.execute("""UPDATE intraday_mainline_direction SET event_count=1, payload_gzip=x'ff'
             WHERE trade_date=? AND ordinal>?""", (DAY, sources.SLOTS.index('0945')))
    assert read('0945') == data


def test_observation_not_yet_available_or_truncated(isolated_mainline, monkeypatch):
    with isolated_mainline() as conn:
        store(conn, 1, {'one': 'AB'}, slots=SLOTS)
    with monkeypatch.context() as patch:
        patch.setattr(archive.intraday, 'now_china', lambda: sources.opening(DAY))
        before = read('0945')
        assert before['focus']['state'] == 'pending' and not before['slot_stocks']
        assert before['height']['market']['state'] == 'unknown'
    with isolated_mainline() as conn:
        frame = archive._read_frame(conn, DAY, '0945', point(DAY, '0945')['snapshot_id'])
        data, _ = archive._frame_point(frame)
        data['coverage']['tracked'] = 2
        conn.execute("""UPDATE intraday_mainline_frame SET payload_json=?,content_sha256=?
            WHERE trade_date=? AND slot='0945'""", (*archive._pack(data, archive.MAX_FRAME), DAY))
    after = read('0945')
    assert after['focus']['state'] == 'unknown' and not after['slot_stocks']


def test_no_mainline_and_partial_are_different(isolated_mainline):
    with isolated_mainline() as conn:
        store(conn, 1, {'one': 'AB'}, slots=SLOTS)
    empty = read('0935')
    assert empty['focus']['state'] == 'empty' and empty['focus']['primary'] is None
    assert empty['slot_stocks'] == {}
    with isolated_mainline() as conn:
        frame = archive._read_frame(conn, DAY, '0945', point(DAY, '0945')['snapshot_id'])
        data, _ = archive._frame_point(frame)
        data.update(state='partial', reason='无可比成交额')
        conn.execute("""UPDATE intraday_mainline_frame SET payload_json=?,content_sha256=?
            WHERE trade_date=? AND slot='0945'""", (*archive._pack(data, archive.MAX_FRAME), DAY))
    gap = read('0945')
    assert gap['focus']['state'] == 'unknown' and gap['focus']['reason'] == '无可比成交额'
    assert gap['focus']['primary'] is None and not gap['slot_stocks']


def test_explicit_risk_sheet_keeps_every_bound_row_without_changing_the_summary(isolated_mainline):
    with isolated_mainline() as conn:
        store(conn, 1, {f'topic-{i:02}': ['AB', 'AB', '', '', 'CD'] for i in range(35)}, slots=SLOTS)
    at = point(DAY, '1000')
    summary = read('1000')
    full = archive.read(DAY, '1000', at['snapshot_id'], tracking=True, full_risks=True)
    assert full['risk_count'] == len(full['risks']) == summary['risk_count'] == 35
    assert summary['risks'] == full['risks'][:24]
    assert full['point'] == summary['point'] == at
    assert full['focus'] == summary['focus']
    assert all(not row['event'] or row['event']['at']['available_at'] <= at['available_at'] for row in full['risks'])
    assert read('0945')['risk_count'] == 0
    assert archive.read(DAY, '1000', at['snapshot_id'], full_risks=True) == read('1000', tracking=False)


def test_same_slot_feedback_and_cached_archival_badges(isolated_mainline, monkeypatch):
    with isolated_mainline() as conn:
        store(conn, 1, {'one': [[A, B]] * len(SLOTS), 'two': [[A, C]] * len(SLOTS),
                        'three': [[B, D]] * len(SLOTS)}, slots=SLOTS)
    raw = pool_frame('1000', up=(A, B, C))
    raw['date'] = DAY
    for key in ('collected_start_at', 'collected_end_at'):
        raw[key] = DAY + raw[key][10:]
    for check in raw['source_checks']:
        check['source_time'] = DAY + check['source_time'][10:]
    seals = raw['board_pool_evidence']['limit_up']['items']
    seals[0]['continue_day_cnt'] = 1
    seals[2]['continue_day_cnt'] = None
    at = point(DAY, '1000')
    record = {'snapshot_id': at['snapshot_id'], 'content_sha256': SHA}
    calls = []

    def capture(conn, day, slot):
        calls.append((day, slot))
        return record

    monkeypatch.setattr(sources, 'capture_record', capture)
    monkeypatch.setattr(sources, 'capture_input', lambda row: (raw, at, {'sha256': SHA}))
    data = read('1000')
    assert calls == [(DAY, '1000')]
    assert data['height']['point'] == at
    ladder = data['height']['market']
    assert ladder['state'] == 'partial' and ladder['sealed_count'] == 3 and ladder['unknown_count'] == 1
    assert [row['height'] for row in ladder['levels']] == [2, 1]
    stocks = data['slot_stocks']
    assert set(stocks) == {A, B, C, D}  # both excluded rows have representatives
    assert data['focus']['challenger'] is None
    assert stocks[A]['board_count'] == 1 and stocks[B]['board_count'] == 2
    assert stocks[C]['state'] == 'limit_up' and stocks[C]['board_count'] is None
    assert stocks[D]['state'] == 'normal' and stocks[D]['change_pct'] == 10
    assert all(s['change_pct'] == 3 for s in data['focus']['primary']['roles'])
    for fault in ({'content_sha256': '0' * 64}, {'snapshot_id': 'other'}):
        monkeypatch.setattr(sources, 'capture_record', lambda *args: {**record, **fault})
        failed = read('1000')
        assert failed['focus'] == data['focus']
        assert failed['height']['market']['sealed_count'] is None
        assert all(s['state'] == 'unknown' and s['change_pct'] is None
                   for s in failed['slot_stocks'].values())


def test_price_does_not_imply_limit_down_or_board_height():
    names = {A: '甲', B: '乙', C: '丙', D: '丁'}
    quotes = {key: {'latest_price': 9., 'change_pct': -10., 'amount': 1200} for key in names}
    quotes[D]['amount'] = 0
    pools = {'limit_up': ({}, True), 'limit_down': ({A: {'latest_price': 9.}, C: {'latest_price': 8.}}, False)}
    feedback = review_stocks._slot_feedback(names, quotes, {}, pools)
    assert feedback[A]['state'] == 'limit_down' and feedback[A]['board_count'] is None
    assert feedback[B]['state'] == 'unknown' and feedback[B]['change_pct'] == -10
    assert feedback[B]['reason'] == '当档跌停池覆盖不完整'
    assert feedback[C]['state'] == 'unknown' and '不符' in feedback[C]['reason']
    assert feedback[D]['change_pct'] is None


def test_an_off_list_risk_retains_the_event_clock_but_uses_the_selected_quote(isolated_mainline, monkeypatch):
    advance = archive.rules.advance

    def decline(state, scan, snapshot, **kwargs):
        if snapshot['point']['slot'] == '1000' and scan['key'] == 'old':
            snapshot['quotes'][A] = {'change_pct': -6, 'amount': 160}
            scan['relative'][A] = -6
            kwargs['prior_quotes'][A] = {'at': point(DAY, '0945'), 'change_pct': 3, 'sealed': False}
        return advance(state, scan, snapshot, **kwargs)

    monkeypatch.setattr(archive.rules, 'advance', decline)
    with isolated_mainline() as conn:
        store(conn, 1, {'old': [[A, B], [A, B], [B, C], [B, C], [B, C]],
                        'one': 'EFGH', 'two': 'IJKL', 'three': 'MNOP'}, slots=SLOTS)
    at = point(DAY, '1030')
    monkeypatch.setattr(sources, 'read_frame_slot', lambda conn, frame, point, **kwargs: (
        {A: {'latest_price': 9., 'amount': 1000, 'change_pct': -10.}}, {},
        {'limit_up': ({}, True), 'limit_down': ({A: {'latest_price': 9.}}, True)}))
    data = read(at['slot'])
    assert 'old' not in [r['topic']['key'] for r in data['items']]
    event = next(r['event'] for r in data['risks'] if r['topic']['key'] == 'old')
    assert event['instrument_id'] == A and event['at']['slot'] == '1000'
    assert event['evidence']['change_pct'] == -6
    assert data['slot_stocks'][A]['state'] == 'limit_down'
    assert data['slot_stocks'][A]['change_pct'] == -10
    assert A not in read('0945')['slot_stocks']
