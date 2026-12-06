"""Regression coverage for the read-only prior roster and dated evidence projection."""
from copy import deepcopy
from datetime import datetime
from types import SimpleNamespace

import pytest

from app import core
from app.services import core_observation as domain, core_observation_overview as overview
from app.services import core_observation_intraday as minute, core_observation_setups as setups
from test_core_observation_auction import pure_plan, pure_payload
from test_workspace import ws

PREV, DAY, NEXT = '2026-12-04', '2026-12-07', '2026-12-08'
CALENDAR = ['2026-12-03', PREV, DAY, NEXT]


def clock(day=DAY, hour=10, minute=0):
    return datetime.fromtimestamp(overview._stamp(day, hour, minute) / 1000, domain.CHINA)


def receipt(day):
    return {'date': day, 'state': 'ready', 'source_id': 'fuyao', 'source_sha256': 'a' * 64, 'days': CALENDAR}


def candidate(n, day=PREV, recorded=None):
    return {'candidate_id': f'test-core-{n}', 'instrument_id': f'0000{n:02}.SZ', 'name': f'测试{n}',
            'basis_date': day, 'effective_date': day, 'knowledge_date': day, 'observed_date': day,
            'recorded_at_ms': overview._stamp(day, 15) if recorded is None else recorded,
            'scope': 'mainboard_core', 'system_observation_priority': 'focus', 'attention_order': [0, n],
            'revision': 1, 'lifecycle': 'focus',
            'quote': {'date': day, 'open': 18., 'close': 18.68, 'low': 17., 'high': 19., 'volume': 10000, 'change_pct': 6.38}}


def insert_daily(c, identity, date, at, candidates, *, calendar=None):
    market = 'primary-' + date
    source = {'kind': 'daily_close', 'head': {'business_date': date, 'market_snapshot_id': market,
              'primary_snapshot_id': market}, 'pool_sha256': 'b' * 64, 'next_session_calendar_receipt': calendar}
    value = {'version': domain.VERSION, 'date': date, 'basis_date': date, 'market_snapshot_id': market,
             'source': source, 'candidates': candidates, 'close_result': {'state': 'published_daily'}}
    encoded = core.dumps(value)
    files = core.dumps({'bytes': len(encoded.encode()), 'sha256': core.digest(value)})
    c.execute('INSERT INTO core_observation_snapshot VALUES (?,?,?,?,?,?,?,?,?,?,?)',
              (identity, date, domain.VERSION, market, market, 'b' * 64, core.digest(identity), 'c' * 64,
               files, encoded, int(at.timestamp() * 1000)))


def prepare(c):
    items = [candidate(n) for n in range(1, 7)]
    items.extend([candidate(0, recorded=0), candidate(9, DAY)])
    insert_daily(c, 'friday', PREV, clock(PREV, 18), items, calendar=receipt(PREV))
    insert_daily(c, 'late-friday', PREV, clock(DAY, 8), [candidate(9)], calendar=receipt(PREV))
    return items


def symbols(output):
    return [item['instrument_id'] for item in output['items']]


def test_weekend_roster_stays_as_known_through_close_and_ignores_unmatched_samples(ws):
    with core.connect() as c:
        items = prepare(c)
        raw = {'latest_price': 19.0, 'previous_close': 18.68, 'slot_key': '09:39', 'sample_id': 'minute-1',
               'source_sha256': 'a' * 64, 'clock_quality': 'batch_time_only'}
        other = {**items[1], 'revision': 2, 'latest_sample': raw}
        matched = {**items[0], 'latest_sample': raw, 'state': 'waiting', 'window_end': '09:40',
                   'action_verification': 'company_action_coverage'}
        same = {'date': DAY, 'basis_date': PREV, 'market_snapshot_id': 'primary-' + PREV,
                'primary_snapshot_id': 'primary-' + PREV, 'session_plan_id': 'session', 'items': [other, matched]}
        morning = overview.build(c, DAY, DAY, clock(), same)
        assert morning['basis_snapshot_id'] == 'friday'
        assert len(symbols(morning)) == 5 and symbols(morning) == [x['instrument_id'] for x in items[:5]]
        first, second = morning['items'][:2]
        assert first['intraday']['price'] == 19 and first['intraday']['sample_id'] == 'minute-1'
        assert first['intraday']['change_pct'] == pytest.approx((19 / 18.68 - 1) * 100)
        assert second['intraday']['state'] == 'missing'
        assert first['next']['state'] == 'waiting_close' and first['next']['conditional']
        incomplete = {**matched, 'state': 'unverified', 'reason': '最近收口窗口无有效样本'}
        pending = overview.build(c, DAY, DAY, clock(), {**same, 'items': [incomplete]})
        assert pending['items'][0]['intraday']['label'] == '有留样 · 收口证据不足'
        for bad in ({'date': NEXT}, {'basis_date': DAY}, {'primary_snapshot_id': 'other'}):
            assert overview.build(c, DAY, DAY, clock(), {**same, **bad})['items'][0]['intraday']['state'] == 'missing'
        insert_daily(c, 'monday', DAY, clock(DAY, 18), [candidate(1, DAY), candidate(9, DAY)], calendar=receipt(DAY))
        closed = overview.build(c, DAY, NEXT, clock(NEXT, 9), same)
        assert symbols(closed) == symbols(morning)
        assert closed['items'][0]['next']['state'] == 'ready'
        assert closed['items'][0]['next']['date'] == NEXT and closed['items'][0]['next']['basis_date'] == DAY
        assert closed['items'][1]['next']['state'] == 'missing_quote'


def test_late_previous_close_without_contemporaneous_roster_is_a_gap(ws, monkeypatch):
    monkeypatch.setattr(overview, '_calendar', lambda *_: receipt(DAY))
    with core.connect() as c:
        insert_daily(c, 'late', PREV, clock(DAY, 8), [candidate(1)], calendar=receipt(PREV))
        actual = overview.build(c, DAY, DAY, clock(), {})
        assert actual['state'] == 'missing_basis' and actual['basis_date'] == PREV
        assert not actual['items'] and '发布时间' in actual['reason']


def test_dated_snapshot_must_have_its_own_publication_digest(ws):
    with core.connect() as c:
        prepare(c)
        row, _ = overview._daily(c, PREV, int(clock().timestamp() * 1000))
        assert overview._projection({**dict(row), 'file_json': '{}'}, PREV) is None
        assert overview._projection(row, DAY) is None


def test_auction_only_calls_positive_high_open_above_strictly_negative_reference(ws):
    with core.connect() as c:
        plan, _, _ = pure_plan()
        day, symbol = plan['target_date'], plan['instrument_id']
        plan['opening_reference'].update(state='historical_reference', lower_pct=-4, upper_pct=-1)
        row = {'snapshot_id': 'test-auction', 'content_sha256': 'd' * 64}
        terminal = pure_payload(plan, 2)
        terminal['universe'] = {'items': [{'instrument_id': symbol, 'plan_id': plan['plan_id']}]}
        stamp = overview._stamp(day, 10)
        def read(source=terminal, original=plan, enabled=True, meta=row):
            return overview._auction_view(c, day, stamp, day, original, meta, source, symbol, enabled)
        assert read()['label'] == '高于低开参考 · 承接待核'
        mixed = deepcopy(plan)
        mixed['opening_reference']['upper_pct'] = 0
        assert read(original=mixed)['label'] == '高于历史参考'
        wrong_plan = deepcopy(terminal)
        wrong_plan['universe']['items'][0]['plan_id'] = 'other'
        assert read(wrong_plan)['state'] == 'not_comparable'
        changed = deepcopy(terminal)
        changed['quotes']['items'][0]['pre_close_price'] += 1
        assert read(changed)['state'] == 'not_comparable'
        assert read(None, meta=None, enabled=False)['state'] == 'disabled'
        assert read(None, meta=None)['state'] == 'no_sample'
        assert read(None)['state'] == 'not_comparable'


def test_defense_evidence_needs_two_windows_in_same_session_without_gaps():
    windows = minute.rules.WINDOWS
    windows = [item for item in windows if item[0] in ('11:30', '13:05', '13:10')]
    samples = {slot: {'latest_price': 18.3, 'previous_close': 18.68}
               for slot in ('11:29', '13:04', '13:09')}
    state = {'state': 'invalidated_today', 'defense_level': {'price': 18.45},
             'action_verification': 'company_action_coverage'}
    assert minute._defense_evidence(state, windows[:2], samples, 18.68) is None
    assert [item['window_end'] for item in minute._defense_evidence(state, windows, samples, 18.68)] == ['13:05', '13:10']
    samples.pop('13:04')
    assert minute._defense_evidence(state, windows, samples, 18.68) is None


def test_pullback_readout_preserves_the_session_boundary():
    item = candidate(1)
    sample = {'latest_price': 19.1, 'previous_close': 18.68, 'slot_key': '13:14', 'sample_id': 'minute-1',
              'source_sha256': 'a' * 64, 'clock_quality': 'security_time'}
    confirmation = {'kind': 'pullback', 'reference': {'price': 18.45},
                    'windows': [{'window_end': '13:05'}, {'window_end': '13:10'}],
                    'touch_sample': {'slot_key': '11:29'}}
    evidence = {**item, 'latest_sample': sample, 'state': 'triggered', 'window_end': '13:15', 'close_5m': 19.1,
                'action_verification': 'company_action_coverage', 'confirmation': confirmation}
    generation = {'market_snapshot_id': 'market', 'primary_snapshot_id': 'primary'}
    view = {**generation, 'date': DAY, 'basis_date': PREV, 'session_plan_id': 'session', 'items': [evidence]}
    assert overview._intraday_view(DAY, PREV, generation, view, item)['label'] == '有站回报价 · 回踩连续性待核'
    confirmation['touch_sample']['slot_key'] = '13:01'
    actual = overview._intraday_view(DAY, PREV, generation, view, item)
    assert actual['label'] == '曾回踩后两档站回 · 承接待核' and actual['confirmed_window'] == '13:10'


def test_board_divergence_uses_five_sessions_from_before_the_run(monkeypatch):
    calendar = [f'2026-11-{day:02}' for day in range(1, 13)]
    stock = candidate(1, calendar[-1])
    rows = [{'date': day, 'open': 9., 'high': 11., 'low': 8., 'close': 10., 'volume': 100.} for day in calendar]
    for row in rows[-3:-1]:
        row.update(open=10., high=10., low=10., volume=10.)
    stock.update(quote={**rows[-1], 'volume': 240.}, board_status={'state': 'broken'}, board_process={})
    proof = SimpleNamespace(_state=lambda _symbol, day, _: {'state': day in calendar[-3:-1]})
    monkeypatch.setattr(setups, 'down_state', lambda *_: {'state': False})
    monkeypatch.setattr(setups, 'source_height_events', lambda *_: [])
    monkeypatch.setattr(setups, '_height', lambda _events, _symbol, day, *_: {'value': 3 if day == calendar[-3] else 4})
    monkeypatch.setattr(setups, 'source_board_process', lambda *_: {'open_count': 0})
    result = setups.board_divergence(proof, stock, calendar, rows, [])
    assert result['normal_volume_ratio'] == 2.4 and result['baseline_dates'] == calendar[-10:-5]
    assert len(result['normal_days']) == 5 and result['board_state'] == 'broken'
    assert setups.board_divergence(proof, stock, calendar, rows, [{'date': calendar[-5]}]) is None
    monkeypatch.setattr(setups, 'source_board_process', lambda *_: {'open_count': None})
    assert setups.board_divergence(proof, stock, calendar, rows, []) is None


def test_missing_quote_and_verified_full_session_suspension_are_distinct(ws):
    with core.connect() as c:
        items = prepare(c)
        no_quote = {**candidate(1, DAY), 'quote': None}
        suspended = {**candidate(2, DAY), 'quote': None,
                     'facts': {'basis_date': DAY, 'suspension': {
                        'instrument_id': items[1]['instrument_id'], 'state': 'suspended',
                        'full_session': True, 'start_date': DAY, 'end_date': NEXT,
                        'source': 'exchange', 'source_url': 'https://www.szse.cn/test-fixture'}}}
        insert_daily(c, 'monday', DAY, clock(DAY, 18), [no_quote, suspended], calendar=receipt(DAY))
        output = overview.build(c, DAY, NEXT, clock(NEXT, 9), {})
    assert output['items'][0]['next']['state'] == 'missing_quote'
    assert output['items'][1]['next']['state'] == 'suspended'
    assert output['items'][1]['next']['close'] is None
