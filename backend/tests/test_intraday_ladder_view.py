"""Read-time reconstruction never changes the immutable intraday samples."""
from copy import deepcopy

import pytest

from app.services import intraday_ladder_view as view, intraday_service

DAY, PRIOR = '2026-04-08', '2026-04-07'
A, B, C, D = (f'60000{i}.SH' for i in range(1, 5))


def _archive():
    receipt = {'generation': 'market-test', 'reference_sha256': 'a' * 64, 'price_sha256': 'b' * 64}
    raw = {'date': DAY, 'slot': '0935', 'id': '1', 'collected_end_at': DAY+'T09:36:00+08:00',
           'member_reference': {'generation': 'market-test', 'date': PRIOR},
           'source_checks': [{'domain': 'prior_session', 'state': 'accepted', **receipt}],
           'relay_feedback': {'prior_session': {'date': PRIOR, 'state': 'observed', 'total': 1},
                              'prior_broken_session': {}},
           'sealed_stocks': [{'instrument_id': C, 'continue_day_cnt': 1,
                              'latest_price': 11, 'source_reason': '低空经济'}]}
    source = {'source': receipt, 'date': PRIOR, 'complete': True,
              'items': [{'instrument_id': A, 'previous_board_count': 1}],
              'broken': {'items': [{'instrument_id': B}]}}
    group = dict(board_count=1, count=3, items=[dict(instrument_id=B, name='乙', board_count=1,
                                                      change_pct=10, state='sealed')])
    frame = {**raw, 'ladder': {'groups': [dict(board_count=2, count=1, items=[]), group]}}
    reference = {'calendar': [PRIOR, DAY], 'master': {C: {'name': '丙'}}}
    context = {'snapshots': {'1': raw}, 'references': {('market-test', PRIOR): reference}}
    return frame, context, source


def _install(monkeypatch, source):
    def read(generation, day, *, include_broken):
        assert (generation, day, include_broken) == ('market-test', PRIOR, True)
        return source
    quotes = {key: dict(change_pct=10, latest_price=11, amount=100 if key != C else float('nan'))
              for key in (A, B, C, D)}
    monkeypatch.setattr(intraday_service, 'read_prior_cohort', read)
    monkeypatch.setattr(view, 'frame_quotes', lambda *_: quotes)
    monkeypatch.setattr(view, 'sealed_heights', lambda *_: {A: 2, B: 1, C: 1, D: 1})
    monkeypatch.setattr(view, '_themes', lambda *_: {C: [{'name': '行业丙'}]})


def test_reconstruct_complete_groups_with_same_capture_and_bound_prior(monkeypatch):
    frame, context, source = _archive()
    old = deepcopy(frame)
    _install(monkeypatch, source)
    result = view.expanded_ladder(frame, context)
    multi, first = result['ladder']['groups']
    assert frame == old
    assert multi['items'][0]['previous_board_count'] == 1
    assert [r['prior_state'] for r in first['items']] == ['broken', 'outside', 'outside']
    assert first['items'][0]['name'] == '乙'
    extra = first['items'][1]
    assert extra['name'] == '丙' and extra['latest_price'] == 11 and extra['amount'] is None
    assert extra['themes'] == [{'name': '行业丙'}] and extra['source_reason'] == '低空经济'
    assert 'previous_board_count' not in extra
    # A partial cohort proves positives only.
    source['complete'] = False
    second = view.expanded_ladder(frame, context)['ladder']['groups'][1]['items']
    assert second[0]['prior_state'] == 'broken' and 'prior_state' not in second[1]


@pytest.mark.parametrize('field', ['generation', 'reference_sha256', 'price_sha256', 'calendar', 'duplicate'])
def test_prior_generation_and_exact_day_are_mandatory(monkeypatch, field):
    frame, context, source = _archive()
    _install(monkeypatch, source)
    if field == 'calendar':
        context['references'][('market-test', PRIOR)]['calendar'] = ['2026-04-06', DAY]
    elif field == 'duplicate':
        frame['source_checks'] *= 2
    else:
        source['source'] = {**source['source'], field: 'other'}
    later = view.expanded_ladder(frame, context)
    for group in later['ladder']['groups']:
        assert all('prior_state' not in r and 'previous_board_count' not in r for r in group['items'])


def test_incomplete_or_conflicting_capture_keeps_original_examples(monkeypatch):
    frame, context, source = _archive()
    _install(monkeypatch, source)
    assert view.expanded_ladder(frame, {}) is frame
    for key in ('id', 'slot', 'date', 'collected_end_at'):
        changed = {**frame, key: 'different'}
        assert view.expanded_ladder(changed, context) is changed
    group = frame['ladder']['groups'][1]
    example = group['items'][0]
    for wrong in [dict(count=4), dict(items=[example, example]),
                  dict(items=[{**example, 'change_pct': 9.1}]), dict(items=[{**example, 'instrument_id': A}])]:
        bad = {**group, **wrong}
        result = view.expanded_ladder({**frame, 'ladder': {'groups': [bad]}}, context)
        assert result['ladder']['groups'] == [bad]
    example['previous_board_count'] = 3
    context['snapshots']['1']['sealed_stocks'][0]['latest_price'] = 10
    b, c, _ = view.expanded_ladder(frame, context)['ladder']['groups'][1]['items']
    assert b['prior_conflict'] and b['previous_board_count'] is None
    assert 'source_reason' not in c
