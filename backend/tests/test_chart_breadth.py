"""Shanghai breadth annotations are dated evidence, not a low-bar heuristic."""
from copy import deepcopy

import pytest

from app.services.chart_breadth import attach_advancers
from app.services.market_outlook import _ice_history, _temperature

PRIOR = '2025-01-02'
DAY = '2025-01-03'
FUTURE = '2025-01-06'
CALENDAR = [PRIOR, DAY, FUTURE]
MASTER = {
    **{i: {'kind': 'stock', 'instrument_id': f'{i:06}.SZ'} for i in range(5000)},
    'index': {'kind': 'index', 'instrument_id': '000001.SH'},
    'bj': {'kind': 'stock', 'instrument_id': '800001.BJ'},
}


def reading(up=300, comparable=4000, *, day=DAY, unknown=100, **fields):
    return dict({'date': day, 'up': up, 'down': comparable - up - 10, 'flat': 10, 'unknown': unknown,
                 'observed': comparable + unknown, 'source': 'fuyao',
                 'scope': '沪深已留存可比标的；除权未知剔除'}, **fields)


def project(rows, *, master=MASTER, calendar=CALENDAR, same_snapshot=True, dates=(DAY,), **options):
    source = deepcopy(rows)
    bars = [{'date': day, 'close': 3000.5} for day in dates]
    attach_advancers(bars, rows, master, calendar, DAY, same_snapshot=same_snapshot, **options)
    assert rows == source
    assert all(b['close'] == 3000.5 for b in bars)
    return bars[-1]


@pytest.mark.parametrize('up, comparable, expected', [
    (0, 4000, True), (499, 4000, True), (500, 4000, False), (300, 3999, None),
    (600, 4200, False), (4500, 4800, False),
])
def test_upper_bound_and_exact_ice_thresholds_match_outlook(up, comparable, expected):
    row = reading(up, comparable)
    result = project([row])
    assert result['advancers'] == up
    assert result['breadth_ice'] is expected
    assert result['breadth_comparable'] == comparable
    assert result['breadth_denominator'] == 5000
    assert bool(result['breadth_reason']) == (expected is None)
    outlook = _temperature(DAY, CALENDAR, row, None, [row], 5000)
    assert result['breadth_coverage_pct'] == outlook['coverage_pct']
    assert result['breadth_temperature'] == outlook['value']
    later = _ice_history(FUTURE, CALENDAR, [row, reading(day=FUTURE)], 5000)
    assert later['observations'][-1]['is_ice'] is result['breadth_ice']


@pytest.mark.parametrize('up, expected', [(299, True), (300, True), (301, False)])
def test_temperature_uses_up_down_and_flat_with_unrounded_15_boundary(up, expected):
    result = project([reading(up, 2000)], master={i: MASTER[i] for i in range(2400)})
    assert result['breadth_ice'] is expected
    assert result['breadth_temperature'] == up / 2000 * 100


@pytest.mark.parametrize('rows, options', [
    ([], {}),
    ([reading(0), reading()], {}),
    ([reading(day=PRIOR), reading(day=PRIOR), reading()], {}),
    ([reading()], {'dates': [DAY, DAY]}),
    ([reading()], {'calendar': [DAY]}),
    ([reading()], {'calendar': [PRIOR, PRIOR, DAY]}),
    ([reading()], {'calendar': [DAY, PRIOR]}),
    ([reading()], {'calendar': [PRIOR, FUTURE]}),
    ([reading()], {'same_snapshot': False}),
    ([reading()], {'master': None}),
    ([reading()], {'master': {'bj': MASTER['bj'], 'sh': MASTER['index']}}),
    ([reading(day=FUTURE)], {}),
    ([reading(day=PRIOR)], {}),
    ([reading(scope='沪深京')], {}),
    ([reading(source='unverified')], {}),
    ([reading(up=True)], {}),
    ([reading(up=1.1)], {}),
    ([reading(unknown=-1)], {}),
    ([reading(observed=4101)], {}),
    ([reading(0, 0, flat=0, down=0)], {}),
])
def test_missing_inconsistent_or_unbound_readings_never_mark_ice(rows, options):
    result = project(rows, **options)
    assert result['breadth_ice'] is None
    assert result['breadth_reason']


def test_last_quote_only_no_sliding_across_dates_and_no_new_ai_fields():
    history = [reading(20, day=PRIOR), reading(2800), reading(20, day=FUTURE)]
    bar = project(history)
    assert bar['advancers'] == 2800
    assert bar['breadth_ice'] is False
    assert project([history[1]]) == bar
    assert project(history, ai_projection=True) == {'date': DAY, 'close': 3000.5, 'advancers': 2800}
