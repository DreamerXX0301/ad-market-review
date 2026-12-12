"""Use packed V2 rows and raw synthetic capture receipts. No later slot is eligible."""
from copy import deepcopy

import pytest

from app.services import review_theme_order as order
from test_review_focus import SHA, conn, point, sources
from test_review_theme_history_sources import _link, _store, NOW
from test_review_themes import A, B, C, D, scene
import test_review_theme_sources as captures


@pytest.mark.parametrize('noon', [False, True])
@pytest.mark.parametrize('fault', [None, 'missing', 'bad_id', 'digest', 'metadata', 'calendar', 'membership',
                                   'catalog', 'target_time', 'late', 'identity', 'damaged', 'future'])
def test_point_in_time_receipts_are_independent_and_bound(conn, monkeypatch, noon, fault):
    day, prior = captures.DAY, '2026-11-04'
    value = captures.noon() if noon else captures.opening()
    generation = _link(prior)['membership_generation']
    observed_day = '2026-11-03' if fault == 'calendar' else prior
    if noon:
        value['calendar']['previous_day'] = observed_day
        value['sector_memberships'] = dict(source_snapshot_id=generation)
    else:
        value['member_reference'] = dict(date=observed_day, generation=generation)
        value['relay_feedback'] = dict(prior_session=dict(date=observed_day))
    raw, _ = captures.capture(monkeypatch, value)
    if fault == 'late':
        raw['finished_at_ms'] = int(sources.closing(day).timestamp()*1000)
    _, at, proof = sources.capture_input(raw)
    src = proof | _link(prior)
    if fault == 'metadata':
        src['quote_page_sha256'] = ['a'*64]
    if fault == 'membership':
        src['membership_generation'] = 'other'
    if fault == 'digest':
        src['sha256'] = '3'*64
    if fault == 'bad_id':
        raw['snapshot_id'] = 'different'
    if fault == 'damaged':
        raw['payload_json'] = '{}'
    if fault != 'missing':
        _store(conn, at, src, 'other' if fault == 'catalog' else SHA, partial=True)
    shot = scene({A: 2, D: 4})
    shot.point = point(day, '1330')
    target = _link(prior) | dict(sha256=SHA, collection_started_at=day+'T13:30:00+08:00')
    if fault == 'target_time':
        target['collection_started_at'] = day+'T13:35:00+08:00'
    _store(conn, shot.point, target, SHA)
    _store(conn, point(day, '1400'), target, SHA)
    _store(conn, point(day, 'close'), target, SHA)
    if fault == 'identity':
        shot.point['snapshot_id'] = 'unbound'
    now = NOW if fault != 'future' else sources.opening(day)
    saved = deepcopy(shot)
    conn.execute('PRAGMA query_only=ON')
    conn.execute('BEGIN')
    seen = order.read(conn, shot, now)
    assert seen.expected == 7 and seen.slots[-1] == '1330'
    assert shot == saved and seen.first[D] == '1330'
    if fault is None:
        assert seen.slots == [at['slot'], '1330'] and seen.first[A] == at['slot']
    else:
        assert seen.slots == ['1330'] and seen.first[A] == '1330'
