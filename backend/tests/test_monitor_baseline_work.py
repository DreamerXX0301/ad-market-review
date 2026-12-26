"""The opening scan and the closing chart keep identical confirmation evidence."""
from copy import deepcopy
import math

import pytest
from app.analytics import chart_price_volume as price, support_resistance as pivots
from app.services import intraday_monitor_levels as monitor
from test_intraday_monitor_levels import freeze, history
from test_support_resistance import bars


@pytest.mark.parametrize('period', ['D', 'W', 'M'])
@pytest.mark.parametrize('stock,basis', [(True, 'none'), (False, 'none'), (True, 'forward_event_affine')])
def test_segment_pivots_match_general_scanner_across_breaks(period, stock, basis):
    original = [dict(b, corporate_action_coverage_known=True, price_basis=basis) for b in bars(24, period)]
    sessions = {row['date']: i for i, row in enumerate(original)}
    changes = [None, {'complete': False}, {'noon_provisional': True}, {'corporate_action': True},
               {'corporate_action_coverage_known': False}, {'open': math.nan}, {'low': 0},
               {'close': None}, {'high': 1}, {'price_basis': 'unexpected'}, {'volume': 0}]
    if period != 'D':
        key = 'week' if period == 'W' else 'month'
        changes.extend([{key + '_closed': False}, {key + 'ly_quote_coverage_complete': False}])
    for index in (0, 1, 4, 9, 18, 19, 20, 23):
        for change in changes:
            rows = original.copy()
            if change is None:
                rows.pop(index)
            else:
                rows[index] = {**rows[index], **change}
            segment, _ = price._segment(rows, period, sessions, stock=stock, basis=basis, strict_daily_complete=True)
            assert list(price._segment_pivots(segment)) == list(pivots.confirmed_pivots(segment, period, sessions))


def test_only_strict_extrema_with_both_wings_including_ties_and_two_sided_centers():
    rows = bars(7)
    sessions = {row['date']: i for i, row in enumerate(rows)}
    rows[2].update(high=120, low=80)
    assert list(price._segment_pivots(rows[:4])) == []
    assert list(price._segment_pivots(rows[:5])) == [
        {'date': rows[2]['date'], 'confirmed_on': rows[4]['date'], 'line_type': kind, 'price': value}
        for kind, value in [('support', 80), ('resistance', 120)]]
    rows[1]['high'] = 120
    rows[4]['low'] = 80
    assert list(price._segment_pivots(rows[:5])) == []
    assert list(price._segment_pivots(rows)) == list(pivots.confirmed_pivots(rows, 'D', sessions))


def test_opening_only_scans_until_five_verified_volumes_and_keeps_inputs_private(monkeypatch):
    rows, days = history()
    rows[-2]['volume'] = 0
    rows[-4]['noon_provisional'] = True
    rows[-7]['volume'] = 4000
    rows[-1]['metadata'] = {'nested': [1]}
    source = deepcopy(rows)
    visited = []
    original = monitor._quote

    def quote(row):
        visited.append(row['date'])
        return original(row)

    monkeypatch.setattr(monitor, '_quote', quote)
    result = freeze(rows, days)
    assert result['prev_5d_avg_volume'] == 1600
    assert visited == [*reversed(days[-7:]), days[-1]]
    assert rows == source
    before = deepcopy(result)
    rows[-1]['metadata']['nested'].append(2)
    rows[-1]['close'] = 99
    assert result == before


def test_opening_keeps_full_proof_and_never_rechecks_overlapping_windows(monkeypatch):
    rows, days = history()
    reference = freeze(rows, days)
    counts = []
    valid = pivots._valid_bar

    def counted(row, period):
        counts.append(row['date'])
        return valid(row, period)

    monkeypatch.setattr(pivots, '_valid_bar', counted)
    monkeypatch.setattr(price, '_valid_bar', counted)
    assert freeze(rows, days) == reference
    # Each of the independent windows (zones and closing risk) checks every row once.
    assert counts == days + days
