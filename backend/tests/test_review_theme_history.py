"""Synthetic receipts only. Project without ranking, then exercise the public read route."""
from contextlib import contextmanager
from copy import deepcopy
import sqlite3

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.routers.intraday import router
from app.services import review_theme_history as history
from app.services.review_theme_map import CONSUMER, Group
from test_review_themes import scene, A, B, C, D, E, F, G, H, I, J, K
from test_review_focus import point, DAYS
from test_review_height import market


KEY = 'test:sectors'
PATH = '/api/v1/market/intraday/mainline/theme-history'


def snap(index, left, right, *, live=False, missing=0):
    shot = scene({**left, **right}, index=index)
    shot.point = point(DAYS[index], '1030' if live else 'close')
    shot.groups = {KEY: Group('样本', '共同原因', {'旧支': set(left), '新支': set(right)}, missing=missing)}
    for k, q in shot.quotes.items():
        q['amount'] = 300 if index == 2 and k in right else 100
    return shot


def walk(*scenes, selected=None, key=KEY):
    return next(item for item in history.project(scenes, selected, [key]) if item['key'] == key)


def trail():
    return (snap(0, {A: 2, B: 1, C: 1}, {D: 1}),
            snap(1, {A: 3}, {D: 2, E: 1, F: 1}),
            snap(2, {}, {D: 3, E: 2, G: 1}))


def test_rotation_is_provisional_until_a_second_close_and_never_retroactive():
    first, second, now = trail()
    pair = walk(first, second)['days']
    days = walk(first, second, now)['days']
    assert days[:2] == pair
    assert [d['status'] for d in days] == ['窗口起点', '分支换位', '接力有支撑']
    assert days[-1]['recheck'] == dict(branch='新支', date=DAYS[1], state='held', promoted=2)
    assert days[-1]['promoted'] == 2 and days[-1]['first_promoted'] == 1
    assert [s['instrument_id'] for s in days[-1]['promotions']] == [D, E]
    assert days[-1]['example']['instrument_id'] == D
    assert days[-1]['sample'] == dict(basis='两档封板样本', members=5)
    rows = days[-1]['branches']
    assert [row['sealed'] for row in rows] == [3, 0] and sum(r['prior'] for r in rows) == 4
    assert rows[0]['prior_pct'] == pytest.approx(80)
    assert rows[0]['pct'] == pytest.approx(100 * 10/11)
    del now.quotes[A]['amount']
    assert walk(first, second, now)['days'][-1]['sample'] is None


@pytest.mark.parametrize(('right', 'left', 'status'), [
    ({D: 3}, {A: 4, B: 1}, '分支换位'),
    ({G: 1, H: 1, K: 1}, {A: 4}, '接力待证'),
    ({D: 3}, {}, '接力未稳'),
    ({D: 3, E: 2}, {A: 4, B: 1}, '接力未稳'),
    ({E: 2, F: 2, G: 1}, {}, '分支延续'),
    ({D: 3, E: 2}, {}, '分支延续'),
    ({}, {}, '未见延续'),
])
def test_no_automatic_handoff_after_a_rank_flip(right, left, status):
    day = walk(*trail()[:2], snap(2, left, right))['days'][-1]
    assert day['status'] == status


def test_intraday_cannot_complete_yesterdays_handoff_or_compare_turnover_to_close():
    first, second, now = trail()
    now.point = point(DAYS[2], '1030')
    result = walk(first, second, now)
    d = result['days'][-1]
    assert d['status'] == '盘中观察' and d['promoted'] == 2 and not d['sample']
    assert '收盘再核对' in d['detail']
    assert d['recheck']['state'] == 'pending'


def test_fresh_switch_preserves_result_of_previous_switch():
    d = walk(*trail()[:2], snap(2, {A: 4, B: 1}, {D: 3}))['days'][-1]
    assert d['status'] == '分支换位'
    assert d['recheck']['branch'] == '新支' and d['recheck']['state'] == 'lost'
    no_promotion = walk(*trail()[:2], snap(2, {A: 4}, {H: 1, G: 1}))['days'][-1]
    assert no_promotion['recheck']['state'] == 'no_promotion'


def test_partial_names_allow_positive_individual_facts_only():
    first, second, _ = trail()
    now = snap(2, {A: 4}, {D: 3, E: 2, H: 1}, missing=1)
    d = walk(first, second, now)['days'][-1]
    assert d['recheck']['state'] == 'unknown' and d['promotion_min'] == 3
    assert not d['sample'] and d['promoted'] is None and d['without_high'] is None
    assert '本档 1 只' in d['detail'] and len(d['promotions']) == 3
    now = snap(2, {}, {H: 1}, missing=1)
    assert walk(second, now)['days'][-1]['promotion_min'] is None


def test_unknown_industry_is_not_a_branch_even_when_the_same_stock_is_sealed():
    first, second = trail()[:2]
    for s in (first, second):
        parts = s.groups[KEY].branches
        parts['行业待核'] = parts.pop('旧支')
    d = walk(first, second)['days'][-1]
    assert d['status'] == '分支待核' and d['promoted'] is None
    assert d['promotion_min'] == 1 and d['promotions'][0]['instrument_id'] == D


def test_name_sensitivity_gates_strong_conclusion_without_changing_the_original_count():
    first, second, now = trail()
    first.stocks[B]['name'] = '*ST甲'
    first.stocks[C]['name'] = 'ST乙'
    days = walk(first, second, now)['days']
    assert all('不再独自领先' in d['sensitivity'] for d in days)
    assert days[0]['sealed'] == 4 and days[1]['status'] == '分支换位'
    assert days[-1]['status'] == '接力待证'


def test_both_directions_growing_or_both_contracting_are_not_a_relay():
    first = snap(0, {A: 2, B: 2}, {D: 2})
    up = snap(1, {A: 3, B: 3, C: 1}, {D: 3, E: 1, F: 1, G: 1})
    assert walk(first, up)['days'][-1]['status'] == '两支同增'
    down = snap(2, {A: 4, B: 4}, {D: 4})
    assert walk(up, down)['days'][-1]['status'] == '两支同减'


@pytest.mark.parametrize('fault', ['missing', 'branch', 'tag_removed', 'same_height'])
def test_partial_or_reclassified_samples_are_not_real_board_exits(fault):
    first, second, _ = trail()
    if fault == 'missing':
        first.groups[KEY].missing = 1
    elif fault == 'same_height':
        second.stocks[A]['height'] = 2
    else:
        second.groups[KEY].branches['旧支'].remove(A)
        if fault == 'branch':
            second.groups[KEY].branches['新支'].add(A)
    d = walk(first, second)['days'][-1]
    assert d['status'] in ('归因不全', '归因变化', '板高待核')
    assert d['promoted'] is None and not d['sample'] and d['without_high'] is None
    assert all(row['prior'] is None and row['promoted'] is None for row in d['branches'])


def test_only_unresolved_highs_with_no_confirmed_success_prevent_a_definite_gap():
    first = snap(0, {A: 3, B: 3, C: 3, D: 3, E: 1}, {})
    now = snap(1, {E: 2, F: 1, G: 1, H: 1, I: 1}, {})
    original = walk(first, now)['days'][-1]
    assert original['status'] == '高位断档'
    now.feedback_conflicts[J] = '无关个股'
    assert walk(first, now)['days'][-1] == original
    # The fourth tied high is outside the three displayed names.
    now.feedback_conflicts[D] = '本日收盘冲突'
    disputed = walk(first, now)['days'][-1]
    assert disputed['status'] == '前高晋级待核' and disputed['tone'] == 'watch'
    assert '昨日最高 3 板晋级待核' in disputed['detail'] and '未晋级' not in disputed['detail']
    assert '封板 5 → 5 只' in disputed['detail'] and '已确认同支晋级 1 只' in disputed['detail']
    assert disputed == original | {k: disputed[k] for k in ('status', 'tone', 'detail')}
    later = snap(2, {D: 1, E: 3}, {})
    assert walk(first, now, later)['days'][1] == disputed
    confirmed = snap(1, {A: 4, E: 2, F: 1, G: 1, H: 1}, {})
    baseline = walk(first, confirmed)['days'][-1]
    confirmed.feedback_conflicts[D] = '另一只并列高标待核'
    assert walk(first, confirmed)['days'][-1] == baseline
    assert baseline['promoted'] == 2 and baseline['status'] == '封板持平'


def test_former_highs_keep_ties_and_distinguish_missing_quote_down_limit_and_promotion():
    first = snap(0, {A: 3, B: 3}, {D: 3})
    now = snap(1, {A: 4}, {})
    selected = market({A: 4})
    selected['pools']['limit_down'] = dict(state='observed', items=[{'instrument_id': D}])
    selected['quotes'][D] = dict(change_pct=-9.96)
    item = walk(first, now, selected=selected)
    assert item['anchor_count'] == 3 and item['days'][-1]['status'] == '高度升，封板减'
    assert [(s['instrument_id'], s['note']) for s in item['anchors']] == [(D, '跌停'), (A, '晋级'), (B, '待核')]
    assert item['anchors'][-1]['quote']['change_pct'] is None
    assert item['days'][-1]['without_high'] == dict(excluded=3, sealed=0, promoted=0, highest=0)
    now.groups[KEY].branches['旧支'].clear()
    assert walk(first, now, selected=selected)['anchors'][1]['note'] == '归因变化'


@pytest.mark.parametrize('live', [True, False])
def test_breadth_excludes_every_previous_high_not_only_displayed_names(live):
    first = snap(0, {A: 3, B: 3, C: 3}, {D: 3, E: 1})
    now = snap(1, {A: 4, B: 4}, {D: 4, E: 2, F: 1}, live=live)
    result = walk(first, now)
    assert result['anchor_count'] == 4 and len(result['anchors']) == 3
    assert result['days'][-1]['without_high'] == dict(excluded=4, sealed=2, promoted=1, highest=2)
    assert result['days'][0]['without_high'] is None
    one = snap(0, {A: 1, B: 1}, {})
    assert walk(one, snap(1, {A: 2}, {}))['days'][-1]['without_high'] is None


def test_consumer_relay_requires_wider_market_support_and_same_denominator():
    # Retail leads first, food expands but retail vanishes at the last close.
    first = scene({D: 1, E: 1, F: 1}, index=0)
    second = scene({D: 2, F: 2, G: 1, H: 1})
    now = scene({F: 3, G: 2, H: 2}, index=2)
    for s in (first, second, now):
        for v in s.quotes.values():
            v['amount'] = 100
    d = walk(first, second, now, key=CONSUMER)['days'][-1]
    assert d['status'] == '分支延续' and '食饮' in d['detail']
    assert d['sample'] == dict(basis='冻结成员', members=8)
    assert d['branches'][0]['pct'] == 37.5
    now = scene({D: 3, F: 3, G: 2, H: 2}, index=2)
    assert walk(first, second, now, key=CONSUMER)['days'][-1]['status'] == '接力有支撑'


def test_yesterday_remains_visible_even_when_a_dynamic_label_drops_out():
    prev, now = trail()[:2]
    now.groups = {}
    now.stocks = {}
    result = history.project([prev, now], None, [])
    assert result[0]['key'] == KEY and result[0]['yesterday']
    assert result[0]['days'][-1]['status'] == '未见延续'
    now.missing = 2
    assert history.project([prev, now], None, [KEY, KEY])[0]['days'][-1]['partial']



def test_limit_rows_preserves_totals_and_large_mixed_buckets_do_not_invent_shares():
    prev, now = trail()[:2]
    extra = scene({G: 1, H: 1, I: 1, J: 1, K: 1})
    for shot in (prev, now):
        shot.stocks.update(deepcopy(extra.stocks))
        for k in extra.stocks:
            shot.groups[KEY].branches[k] = {k}
    for k in extra.stocks:
        now.stocks[k]['height'] = 2
    day = walk(prev, now)['days'][-1]
    assert len(day['branches']) == 5 and day['branches'][-1]['name'] == '其余行业'
    assert sum(b['sealed'] for b in day['branches']) == day['sealed'] == 9
    assert sum(b['promoted'] for b in day['branches']) == day['promoted'] == 7
    assert day['sample'] is None


def test_public_api_bounded_readonly_identity_no_fallback(monkeypatch):
    app = FastAPI()
    app.include_router(router)
    chain = trail()
    saved = deepcopy(chain)
    at = chain[-1].point
    params = dict(date=at['date'], slot='close', snapshot_id=at['snapshot_id'], key=[KEY])
    calls = []

    @contextmanager
    def connection():
        db = sqlite3.connect(':memory:', isolation_level=None)
        try:
            db.executescript('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=5000;')
            yield db
        finally:
            db.close()

    def load(db, day, slot, snapshot_id, *, now, review_feedback):
        assert review_feedback
        assert db.in_transaction
        with pytest.raises(sqlite3.OperationalError, match='readonly'):
            db.execute('CREATE TABLE test(id INT)')
        calls.append((day, slot, snapshot_id))
        if snapshot_id != at['snapshot_id']:
            return [], None, '所选时点无法核实'
        return chain, None, '首日以前待核'

    monkeypatch.setattr(history.archive, 'connect', connection)
    monkeypatch.setattr(history.review_theme_history_sources, 'load', load)
    with TestClient(app) as client:
        for patch in ({'date': '2025-02-30'}, {'slot': 'invalid'}, {'key': ['x']*7},
                      {'key': ['x'*129]}, {'key': ['']}, {'snapshot_id': ''}):
            assert client.get(PATH, params={**params, **patch}).status_code == 422
        assert not calls
        result = client.get(PATH, params=params).json()
        assert result['state'] == 'partial' and result['version'] == 'theme-history-v1'
        assert result['items'][0]['days'][-1]['status'] == '接力有支撑'
        assert result['points'][-1] == at and chain == saved
        bad = client.get(PATH, params={**params, 'snapshot_id': 'wrong'}).json()
        assert bad['state'] == 'unknown' and not bad['points'] and not bad['items']
