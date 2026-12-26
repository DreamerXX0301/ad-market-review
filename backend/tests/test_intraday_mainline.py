"""Synthetic fixture proof for lifecycle gates, storage boundaries and source admission."""
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from pathlib import Path
import json
import sqlite3

import pytest

from app.core import digest
from app.routers.intraday import router
from app.services import intraday_mainline as mainline
from app.services import intraday_mainline_rules as rules
from app.services import intraday_mainline_sources as sources

DAYS = [(date(2026, 10, 1) + timedelta(days=i)).isoformat() for i in range(20)]
A, B, C, D, E, F = [f'000{i:03}.SZ' for i in range(1, 7)]
SYMBOLS = [A, B, C, D, E, F]


def frame(day, slot, ids=SYMBOLS, *, close=False, risk=None, quotes=None):
    hour = '15:00' if close else f'{slot[:2]}:{slot[2:]}'
    known = f'{day}T{hour}:25+08:00'
    return {
        'point': {'date': day, 'slot': slot, 'snapshot_id': f'fixture-{day}-{slot}',
                  'observed_at': known, 'available_at': known},
        'calendar': DAYS, 'quotes': quotes or {code: {'change_pct': 3, 'amount': 160} for code in ids},
        'ratios': {code: 1.6 for code in ids}, 'names': {}, 'amount_ok': True, 'pace': 1.1,
        'sealed': set(), 'broken': set(), 'ma10': risk or {},
    }


def scan(ids=SYMBOLS[:2], *, breadth=.10, median=1, up=.20, rising=None, strong=True, valid=True):
    return {'key': 'fuyao:concept:fixture', 'valid': valid, 'score': 3, 'coverage': [10, 10],
            'rising': len(ids) if rising is None else rising, 'breadth_excess': breadth, 'up_excess': up,
            'median_excess': median, 'support': list(ids), 'independent': list(ids), 'sealed_count': 0,
            'overlap_with': None, 'relative': {code: median for code in SYMBOLS}, 'strong': strong,
            'reason': None if valid else '归属或报价覆盖不足'}


def take(state, current, observed, prior=None, quotes=None, close=None):
    return rules.advance(state, current, observed, prior_signal=prior, prior_quotes=quotes, prior_close_signal=close)


def marker(row, point):
    return rules.signal(point, row) | {'strong': row['strong']}


def new_round():
    first = frame(DAYS[0], '0935')
    second = frame(DAYS[0], '0945')
    row = scan()
    state, _ = take(None, row, first)
    state, _ = take(state, row, second, marker(row, first))
    return state, marker(row, second)


def event_types(events):
    return [item['type'] for item in events]


def test_diffusion_acceleration_and_negative_feedback_with_replacement():
    state, prior = new_round()
    assert state['phase'] == 'tracking'
    assert state['diffused_at'] is None and state['accelerated_at'] is None
    assert state['core'] == [A, B]
    growth = scan([A, B, C, D], breadth=.17, median=1.3)
    third = frame(DAYS[0], '1000')
    state, events = take(state, growth, third, prior)
    assert state['phase'] == 'tracking' and 'diffusion' not in event_types(events)
    fourth = frame(DAYS[0], '1030')
    state, events = take(state, growth, fourth, marker(growth, third))
    assert state['phase'] == 'diffusion' and event_types(events) == ['diffusion']
    assert not any(item['role'] == 'late' for item in state['members'].values())
    extra = scan(SYMBOLS, breadth=.23, median=2)
    fifth = frame(DAYS[0], '1100')
    state, events = take(state, extra, fifth, marker(growth, fourth))
    assert state['phase'] == 'acceleration' and 'acceleration' in event_types(events)
    assert state['accelerated_at'] == fifth['point']
    weak_core = scan([B, C, D, E, F], breadth=.20, median=1)
    weak_core['relative'][A] = -2.0
    next_slot = frame(DAYS[0], 'noon')
    next_slot['quotes'][A]['change_pct'] = -2.0
    state, events = take(state, weak_core, next_slot, marker(extra, fifth),
                         {A: {'change_pct': 4, 'sealed': False}})
    assert state['phase'] == 'acceleration' and state['status'] == 'open'
    assert 'leader_risk' in event_types(events) and 'retreat' not in event_types(events)
    assert A not in state['core'] and 'core_change' in event_types(events)
    next_slot2 = frame(DAYS[0], '1330')
    state, events = take(state, weak_core, next_slot2, marker(weak_core, next_slot))
    assert A not in state['core'] and 'core_change' not in event_types(events)
    assert state['accelerated_at'] == fifth['point']


def test_late_role_uses_pre_start_position_persistence_and_survives_same_wave_repair():
    state, prior = new_round()
    growth = scan([A, B, C, D], breadth=.18)
    first = frame(DAYS[0], '1000')
    state, events = take(state, growth, first, prior, {
        C: {'excess': .1, 'group_excess': 1, 'change_pct': .2, 'sealed': False, 'at': prior['at']},
        D: {'excess': 3, 'group_excess': 1, 'change_pct': 3, 'sealed': False, 'at': prior['at']},
    })
    assert 'late_join' not in event_types(events)
    second = frame(DAYS[0], '1030')
    state, events = take(state, growth, second, marker(growth, first))
    assert state['phase'] == 'diffusion'
    assert state['members'][C]['role'] == 'late' and state['members'][D]['role'] != 'late'
    assert state['members'][C]['proofs'][-1]['before_start']['excess'] == .1
    decline = scan([], up=-.25, median=-1, strong=False)
    state, events = take(state, decline, frame(DAYS[0], '1100'))
    assert state['phase'] == 'diffusion' and state['review']
    assert 'divergence' in event_types(events)
    noon = frame(DAYS[0], 'noon')
    state, _ = take(state, growth, noon)
    state, events = take(state, growth, frame(DAYS[0], '1330'), marker(growth, noon))
    assert 'same_wave_repair' in event_types(events)
    assert state['phase'] == 'diffusion' and not state['second_wave']
    assert state['members'][C]['role'] == 'late'


def test_retreat_requires_consecutive_verified_closes_and_multi_stock_repair():
    state, _ = new_round()
    weak = scan([], up=-.25, median=-1, strong=False)
    close1 = frame(DAYS[1], 'close', close=True)
    close1['quotes'][A]['change_pct'] = -4.5
    state, events = take(state, weak, close1)
    assert state['status'] == 'open' and 'leader_risk' not in event_types(events)
    # Low price at noon never gets a formal MA10 event.
    ma = {A: {'price': 9, 'ma10': 10, 'previous_price': 12, 'previous_ma10': 10.1}}
    interim = frame(DAYS[2], '1100')
    state, events = take(state, scan(valid=False, strong=False), interim)
    assert state['exit_at'] is None
    close2 = frame(DAYS[2], 'close', close=True, risk=ma)
    state, events = take(state, weak, close2)
    assert 'retreat' in event_types(events) and state['phase'] == 'retreat'
    old_round = state['round_id']
    assert any(event.get('evidence', {}).get('reason') == 'ma10_break' for event in events)
    single = scan([E], strong=False)
    state, events = take(state, single, frame(DAYS[3], '0935'))
    assert not events and state['round_id'] == old_round
    repair = scan([C, D, E], breadth=.14)
    at = frame(DAYS[3], '0945')
    state, events = take(state, repair, at)
    assert event_types(events) == ['repair_watch'] and state['round_id'] == old_round
    missing_slot = frame(DAYS[3], '1030')
    state, events = take(state, repair, missing_slot)
    assert state['round_id'] == old_round and not state['second_wave']
    next_slot = frame(DAYS[3], '1100')
    state, events = take(state, repair, next_slot, marker(repair, missing_slot))
    assert state['round_id'] != old_round and state['previous_round_id'] == old_round
    assert state['first_candidate'] == missing_slot['point'] and state['confirmed_at'] == next_slot['point']
    assert state['second_wave'] and event_types(events) == ['second_wave']


def test_missing_market_day_breaks_weakness_streak_but_verified_calendar_can_expire_round():
    state, _ = new_round()
    weak = scan([], up=-.25, median=-1, strong=False)
    for index in (1, 3):
        observed = frame(DAYS[index], 'close', close=True)
        observed['quotes'][A]['change_pct'] = -4
        weak['relative'][A] = -3
        state, events = take(state, weak, observed)
        assert 'retreat' not in event_types(events)
    no_data = frame(DAYS[5], 'close', close=True)
    state, events = take(state, scan(valid=False, strong=False), no_data)
    assert state['status'] == 'expired' and state['phase'] == 'tracking'
    assert state['exit_reason'] == 'idle_sessions' and event_types(events) == ['expired']
    state, _ = new_round()
    state['last_evidence'] = frame(DAYS[8], '1330')['point']
    state, events = take(state, scan(valid=False, strong=False), frame(DAYS[9], 'close', close=True))
    assert state['exit_reason'] == 'max_sessions'
    assert 'retreat' not in event_types(events)


def test_strict_quotes_market_breadth_overlaps_and_no_name_based_affiliation():
    market_codes = [f'000{i:03}.SZ' for i in range(1, 21)]
    quotes = {code: {'change_pct': 0, 'prev_close': 10, 'amount': 100} for code in market_codes}
    for code in (A, B, C):
        quotes[code].update(change_pct=4, amount=200)
    quotes[E].update(change_pct=20, amount=300, prev_close=9)  # corporate-action/reference mismatch
    quotes[F].update(amount=0)  # no traded amount, like a halted or invalid quote
    left = 'fuyao:concept:785.N'
    right = 'fuyao:industry:785.N'
    names = [{'source': 'fuyao', 'kind': 'concept', 'topic_code': '785.N', 'name': '马年线索',
              'observed_date': DAYS[0], 'instrument_ids': [A, B, C, D], 'members_complete': True},
             {'source': 'fuyao', 'kind': 'industry', 'topic_code': '785.N', 'name': '羊年线索',
              'observed_date': DAYS[0], 'instrument_ids': [A, B, C, F, D], 'members_complete': True}]
    topics = sources.topic_index(names, DAYS[0])
    assert set(topics) == {left, right} and E not in topics[right]['symbols']
    scans, metrics, returns, _ = rules.scan_topics(
        topics, quotes, dict.fromkeys(market_codes, 10), dict.fromkeys(market_codes, 100), set(), min_market=10)
    assert {E, F}.isdisjoint(returns)
    assert metrics['comparable_count'] == 18
    assert sum(row['strong'] for row in scans) == 1
    assert any(row['overlap_with'] and len(row['independent']) == 0 for row in scans)
    single = {code: dict(values, change_pct=5, amount=200) for code, values in quotes.items()}
    scans, _, _, _ = rules.scan_topics(
        topics, single, dict.fromkeys(market_codes, 10), dict.fromkeys(market_codes, 100), {A}, min_market=10)
    assert all(not row['strong'] for row in scans)  # broad market rise and one sealed stock
    assert sources.topic_index([dict(names[0], observed_date=DAYS[1])], DAYS[0]) == {}


def pool_frame(day, slot, cohorts, *, close=False, extra=None):
    codes = [f'000{i:03}.SZ' for i in range(1, 1201)]
    quotes = {code: {'change_pct': 0, 'prev_close': 10, 'amount': 100} for code in codes}
    for members, strong, change in cohorts.values():
        for code in strong:
            quotes[code].update(change_pct=change, amount=220)
    topics = sources.topic_index([
        {'source': 'fuyao', 'kind': kind, 'topic_code': f'{index + 800}.TI', 'name': name,
         'observed_date': DAYS[0], 'instrument_ids': members, 'members_complete': True}
        for index, ((kind, name), (members, _, _)) in enumerate(cohorts.items())
    ], day)
    return frame(day, slot, close=close, quotes=quotes) | {
        'topics': topics, 'proof': {'membership_generation': 'generation', 'previous_date': DAYS[0]},
        'prior_close': dict.fromkeys(codes, 10), 'same_slot': dict.fromkeys(codes, 100),
        'declared': len(codes), **(extra or {}),
    }


def test_projection_protects_same_slot_early_and_critical_events_and_dedupes_stock_evidence():
    old, _ = new_round()
    at = frame(DAYS[1], '1030')['point']
    past = frame(DAYS[0], 'close', close=True)['point']

    def item(name, support, score, *kinds):
        observed = scan(support) | {'score': score}
        evidence = rules.signal({'point': at}, observed) | {'strong': len(support) >= 2}
        members = {code: dict(old['members'][A], instrument_id=code, last_at=at) for code in support}
        direction = dict(old, signal=evidence, next_check=None, last_strong_support=support, members=members)
        events = [{'type': kind, 'at': at} for kind in kinds]
        return {'topic': {'key': name}, 'round': direction, 'observation': evidence, 'events': events,
                'last_change': events[-1] if events else {'type': 'leader_risk', 'at': past}}

    left = SYMBOLS + [f'001{i:03}.SZ' for i in range(10)]
    early = item('早期接力', left, 3, 'found', 'confirmed')
    second = item('二波', left + ['002001.SZ', '002002.SZ'], 7, 'second_wave')
    shown = mainline._shortlist([item('冰洗', left, 9), item('彩电', [A, B], 8),
                                 item('退潮', [], 1, 'retreat'), second, early])
    assert [row['topic']['key'] for row in shown] == ['早期接力', '二波', '退潮']
    assert shown[0]['early_event'] == 'confirmed'
    assert {stock['instrument_id'] for stock in shown[1]['representatives']} == {'002001.SZ', '002002.SZ'}
    carried = mainline._shortlist([item('通信服务', [C, D], 8), item('冰洗', [A, B], 7),
                                  item('彩电', [E, F], 6)])
    assert [row['topic']['key'] for row in carried] == ['通信服务', '冰洗', '彩电']
    assert carried[0]['last_change']['at'] == past
    assert all(not row['early_event'] for row in carried)


def test_wide_qualification_tags_cannot_claim_independent_evidence_and_single_stock_does_not_upgrade():
    cohorts = {
        ('concept', '融资融券'): ([A, B, C], [A, B, C], 5),
        ('concept', ' 深股通 '): ([A, B, C], [A, B, C], 5),
        ('concept', ' MsCi概念 '): ([A, B, C], [A, B, C], 5),
        ('industry', '半导体设备'): ([A, B, D, E, F], [A, B], 5),
        ('concept', '华为昇腾'): ([C, '000007.SZ', '000008.SZ'], [C, '000007.SZ'], 3),
        ('industry', '激光设备'): (['000009.SZ', '000010.SZ'], ['000009.SZ'], 13.483553),
    }
    observed = pool_frame(DAYS[1], '1000', cohorts)
    laser = next(topic for topic in observed['topics'].values() if topic['name'] == '激光设备')
    old, old_signal = new_round()
    previous = {'topic': mainline._topic_info(laser), 'round': old, 'observation': old_signal,
                'last_change': {'type': 'confirmed', 'at': old['confirmed_at']}}
    overview, tracked = mainline.project(observed, {laser['key']: previous}, {}, None, None)
    assert overview['coverage']['topics_scanned'] == 3
    assert overview['coverage']['comparable_count'] == 1200
    assert {row['topic']['name'] for row in overview['items']} == {'华为昇腾', '半导体设备'}
    assert tracked[laser['key']]['round']['round_id'] == old['round_id']
    assert not tracked[laser['key']]['events'] and not tracked[laser['key']]['observation']['strong']
    industry = next(row for row in overview['items'] if row['topic']['name'] == '半导体设备')
    assert industry['observation']['independent'] == [A, B] and industry['observation']['overlap_with'] is None
    catalog = mainline._member_catalog(observed['topics'])
    assert {topic['name'] for topic in mainline._affiliations(catalog, {A}, day=DAYS[1])[A]} == {
        '融资融券', ' 深股通 ', ' MsCi概念 ', '半导体设备'}


@pytest.fixture
def isolated_mainline(monkeypatch, tmp_path):
    db = tmp_path / 'isolated.sqlite3'
    schema = Path(__file__).resolve().parents[1] / 'app/migrations'
    with sqlite3.connect(db) as conn:
        conn.executescript((schema / '053_intraday_mainline.sql').read_text())
        conn.executescript((schema / '055_intraday_mainline_activity.sql').read_text())

    @contextmanager
    def connection():
        with sqlite3.connect(db) as conn:
            conn.row_factory = sqlite3.Row
            conn.execute('PRAGMA foreign_keys=ON')
            conn.execute('PRAGMA recursive_triggers=ON')
            conn.execute('PRAGMA busy_timeout=10000')
            yield conn

    monkeypatch.setattr(mainline, 'connect', connection)
    monkeypatch.setattr(sources, 'read_frame_boards',
                        lambda conn, frame, point, *, source=None: ({}, (source or {}).get('fixture_seals', {})),
                        raising=False)
    return connection


def test_bound_reader_turns_replay_retries_into_one_record_and_never_writes(monkeypatch, isolated_mainline):
    point = frame(DAYS[0], '0935')['point']
    original = {'snapshot_id': point['snapshot_id'], 'content_sha256': 'a' * 64}
    monkeypatch.setattr(mainline, '_next', lambda conn, cursor, today: (DAYS[0], 0, '0935', original))
    monkeypatch.setattr(mainline, '_same_source', lambda *args: True)
    monkeypatch.setattr(sources, 'capture_frame', lambda row: {
        'point': point, 'topics': {}, 'proof': {'membership_generation': 'generation', 'previous_date': DAYS[0]}})
    state, observation = new_round()
    state['next_check'] = None
    key = 'fuyao:concept:fixture'
    topic = {'key': key, 'name': '证据主题'}
    direction = {'topic': topic, 'round': state, 'observation': observation, 'events': [], 'last_change': None}
    monkeypatch.setattr(mainline, 'project', lambda *args: (
        {'state': 'available', 'point': point, 'items': [], 'singles': []}, {key: direction}))
    assert mainline.step(today=DAYS[0])
    assert not mainline.step(today=DAYS[0])
    assert mainline.read(DAYS[0], '0935', point['snapshot_id'])['point'] == point
    assert mainline.read(DAYS[0], '0935')['state'] == 'empty'
    assert mainline.read(DAYS[0], '0945', 'fixture-future')['state'] == 'pending'
    with pytest.raises(Exception, match='所选盘口身份不同'):
        mainline.read(DAYS[0], '0935', 'mismatched')
    assert all(route.methods == {'GET'} for route in router.routes if '/mainline' in route.path)
    detail = mainline.read_direction(DAYS[0], '0935', point['snapshot_id'], key, None, 1, 1)
    assert detail['member_count'] == 2
    assert {item['instrument_id'] for item in detail['members']} == {A, B}
    with isolated_mainline() as conn:
        assert conn.execute('SELECT count(*) FROM intraday_mainline_frame').fetchone()[0] == 1
        assert conn.execute('SELECT count(*) FROM intraday_mainline_participants').fetchone()[0] == 1


def test_direction_sorts_frozen_member_changes_before_paging(isolated_mainline, monkeypatch):
    original = frame(DAYS[0], '1400')['point']
    selected = frame(DAYS[1], '1430')['point']
    state, observation = new_round()
    key = 'fuyao:concept:fixture'
    round_id = state['round_id']
    fillers = [f'001{i:03}.SZ' for i in range(54)]
    members = {
        A: (original, -3.2), B: (selected, 7.99), C: (original, 7.99),
        D: (selected, 10.14), E: (original, 0), F: (original, 1.90),
        '002001.SZ': (original, -0.1), '002002.SZ': (original, None),
        '002003.SZ': (original, float('inf')),
        **{code: (selected, 2) for code in fillers},
    }
    participants = {
        code: {'instrument_id': code, 'name': code, 'first_at': first, 'last_at': first,
               'role': 'follower', 'same_slot_ratio': 1.6, 'change_pct': change,
               'proofs': [{'role': 'follower', 'at': first}]}
        for code, (first, change) in members.items()
    }
    participants['002004.SZ'] = {**participants[A], 'instrument_id': '002004.SZ',
                                 'name': '002004.SZ'}
    del participants['002004.SZ']['change_pct']
    participants[A].update(name='西安饮食', amount=101.5, same_slot_ratio=3.2, independent=True)
    participants[B].update(name='东方示例', amount=0, same_slot_ratio=4.0)
    state['core'] = [A]
    stored = json.loads(mainline.dumps(participants))
    blob, sha = mainline._pack_blob(participants)
    direction = {
        'topic': {'key': key, 'name': '合成方向'}, 'round': dict(state, next_check=None),
        'observation': observation,
        'events': [], 'last_change': None, 'participants_sha256': sha,
        'representatives': [state['members'][A]],
    }
    with isolated_mainline() as conn:
        conn.execute('INSERT INTO intraday_mainline_participants VALUES (?,?)', (sha, blob))
        for point in (original, selected):
            day, slot, snapshot_id = point['date'], point['slot'], point['snapshot_id']
            ordinal = sources.SLOTS.index(slot)
            scope = (mainline.VERSION, day, ordinal)
            conn.execute('INSERT INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)',
                         (*scope, slot, snapshot_id, 'a' * 64, point['available_at'], 1,
                          *mainline._pack({'point': point}, mainline.MAX_FRAME)))
            conn.execute('INSERT INTO intraday_mainline_direction VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                         (*scope, key, direction['topic']['name'], round_id, state['status'], 0, 0, sha,
                          *mainline._pack_blob(direction)))

    expected = [D, C, B, *fillers, F, E, '002001.SZ', A, '002002.SZ', '002003.SZ', '002004.SZ']
    for point in (original, selected):
        for page in (1, 2, 3, 4):
            detail = mainline.read_direction(point['date'], point['slot'], point['snapshot_id'], key,
                                             round_id if page > 1 else None, page, 1)
            assert detail['point'] == detail['evidence_point'] == point
            assert detail['round']['round_id'] == round_id
            assert detail['direction']['representatives'] == direction['representatives']
            assert detail['member_count'] == len(expected)
            assert detail['member_limit'] == 30 and detail['page'] == page
            assert detail['members'] == [
                {**stored[code], 'affiliations': []} for code in expected[(page - 1) * 30:page * 30]
            ]


    args = selected['date'], selected['slot'], selected['snapshot_id'], key, round_id, 1, 1

    def codes(**kwargs):
        result = mainline.read_direction(*args, **kwargs)
        assert result['member_total'] == len(expected)
        assert all(result[k] == v for k, v in kwargs.items())
        return [s['instrument_id'] for s in result['members']]

    assert codes(q='XAYS') == codes(q='xianyins') == codes(q='饮食') == codes(q=A.lower()) == [A]
    assert codes(q='示例', member_filter='core') == []
    assert codes(member_filter='core') == codes(member_filter='independent') == [A]
    assert codes(sort_by='amount')[:2] == [A, B]
    assert codes(sort_by='same_slot_ratio')[:2] == [B, A]
    assert codes(sort_by='name')[:3] == sorted(code for code in expected if code not in (A, B))[:3]
    assert codes(sort_by='change_pct') == expected[:30]
    assert codes(sort_by='change_pct', sort_direction='asc')[:3] == [A, '002001.SZ', E]
    assert codes(sort_by='amount', sort_direction='asc')[:2] == [B, A]
    assert codes(sort_by='same_slot_ratio', sort_direction='asc')[:2] == [C, E]
    assert codes(sort_by='name', sort_direction='desc')[0] == A
    assert codes(sort_by='role', sort_direction='desc')[0] == A
    assert A not in codes(sort_by='role', sort_direction='asc')
    assert codes(sort_by='independent', sort_direction='asc')[0] == A
    for field in ('first_at', 'last_at'):
        assert codes(sort_by=field, sort_direction='desc')[0] == B
        assert codes(sort_by=field, sort_direction='asc')[0] == A
    for order in ('asc', 'desc'):
        pages = [mainline.read_direction(*args[:5], page, 1, sort_by='change_pct', sort_direction=order)
                 for page in range(1, 4)]
        merged = [stock for page in pages for stock in page['members']]
        assert len(merged) == len(expected) == len({s['instrument_id'] for s in merged})
        assert [s['instrument_id'] for s in merged[-3:]] == expected[-3:]
        values = [s['change_pct'] for s in merged[:-3]]
        assert values == sorted(values, reverse=order == 'desc')
        assert all(page['sort_direction'] == order for page in pages)

    # A representative stays classified even if a search hides it from the current page.
    catalog = mainline._member_catalog(sources.topic_index([
        {'source': 'fuyao', 'kind': 'industry', 'name': '本轮行业', 'topic_code': '881001.TI',
         'observed_date': DAYS[0], 'instrument_ids': [A], 'members_complete': True}
    ], DAYS[1]))
    payload, catalog_sha = mainline._pack(catalog, mainline.MAX_MEMBERSHIP)
    with isolated_mainline() as conn:
        conn.execute('INSERT INTO intraday_mainline_membership VALUES (?,?)', (catalog_sha, payload))
        body = {'point': selected, 'membership_catalog': catalog_sha}
        conn.execute('UPDATE intraday_mainline_frame SET payload_json=?,content_sha256=? WHERE source_id=?',
                     (*mainline._pack(body, mainline.MAX_FRAME), selected['snapshot_id']))
    for order in ('native', 'affiliations'):
        detail = mainline.read_direction(*args, q='东方', sort_by=order)
        assert [m['instrument_id'] for m in detail['members']] == [B]
        assert detail['members'][0]['affiliations'] == []
        assert [t['name'] for t in detail['direction']['representatives'][0]['affiliations']] == ['本轮行业']

    def boards(conn, at, cutoff, cache):
        assert cutoff == selected
        if at == direction['representatives'][0]['last_at']:
            return {}, {}
        assert at in (original, selected)
        if at == original:
            return {A: {'change_pct': -3.2}}, {A: 2}
        return {B: {'change_pct': 0}}, {B: 1}

    monkeypatch.setattr(mainline, '_point_boards', boards)
    assert codes(member_filter='board') == [A]
    assert codes(sort_by='board', sort_direction='asc')[0] == A
    assert codes(sort_by='board', sort_direction='desc')[0] == A
    assert codes(q='示例', member_filter='board') == []
    selected_board = mainline.read_direction(*args, member_filter='board')
    assert selected_board['member_count'] == 1
    assert selected_board['members'][0]['board'] == {'state': 'sealed', 'count': 2}


def test_last_response_cannot_borrow_later_or_alternate_board_at_a_matching_clock():
    cutoff = frame(DAYS[1], '1000')['point']
    later = dict(cutoff, slot='1030', snapshot_id='later')
    alternate = dict(cutoff, snapshot_id='another')
    tomorrow = dict(cutoff, date=DAYS[2])
    # Even a bad archive clock must not make a later frame eligible.
    for point in (later, alternate, tomorrow):
        key = (point['date'], point['slot'], point['snapshot_id'])
        cached = {key: (point, ({A: {'change_pct': 10}}, {A: 4}))}
        assert mainline._point_boards(None, point, cutoff, cached) == ({}, {})


def test_round_sort_uses_frozen_industry_then_concept_and_nulls_last():
    entries = [{'instrument_id': code, 'first_at': {'available_at': '2026-10-10T10:00:00+08:00'}}
               for code in (A, B, C, D)]
    fields = [('concept', '甲方向', [A, B, C]), ('industry', '造纸', [C]), ('industry', '白酒', [B])]
    catalog = mainline._member_catalog(sources.topic_index([
        {'source': 'fuyao', 'kind': kind, 'name': name, 'topic_code': str(i),
         'observed_date': DAYS[0], 'instrument_ids': symbols, 'members_complete': True}
        for i, (kind, name, symbols) in enumerate(fields)], DAYS[1]))
    links = mainline._affiliations(catalog, {A, B, C, D}, day=DAYS[1])
    assert [t['name'] for t in links[B]] == ['白酒', '甲方向']
    assert all(not rows for rows in mainline._affiliations(catalog, {A, B, C}, day='2026-09-30').values())

    def order(field, direction):
        return [s['instrument_id'] for s in mainline._ordered_members(
            entries, field, direction, [], links, 'fuyao:concept:0')]

    assert order('affiliations', 'asc') == [B, A, C, D]
    assert order('affiliations', 'desc') == [C, A, B, D]
    assert order('other_count', 'desc') == [B, C, A, D]
    assert order('other_count', 'asc') == [A, B, C, D]
    for item, number in zip(entries, (None, 1, 5, None), strict=True):
        item['board'] = {'state': 'sealed', 'count': number}
    assert order('board', 'desc') == [C, B, A, D]
    assert order('board', 'asc') == [B, C, A, D]


def test_direction_event_filters_keep_whole_time_groups(monkeypatch):
    monkeypatch.setattr(mainline, '_unpack_direction', lambda row: row)
    rows = [{'events': [{'type': 'confirmed'}]}, *[
        {'events': [{'type': 'leader_risk', 'instrument_id': A, 'n': n},
                    {'type': 'late_join', 'instrument_id': B, 'n': n},
                    {'type': 'divergence', 'n': n}]} for n in range(8)]]
    risk, total = mainline._event_page(rows, 'risk', 0, 6)
    assert total == 8 and len(risk) == 12
    assert [r['n'] for r in risk] == [n for n in range(6) for _ in range(2)]
    names, total = mainline._event_page(rows, 'person', 6, 6)
    assert total == 8 and [r['n'] for r in names] == [6, 6, 7, 7]
    assert all(r['instrument_id'] in (A, B) for r in names)
    stages, total = mainline._event_page(rows, 'stage', 0, 6)
    assert total == 9 and stages[0]['type'] == 'confirmed'
    assert not any('instrument_id' in e for e in stages)


def test_full_frame_replay_uses_original_sources_and_keeps_previous_rule_frames(monkeypatch, isolated_mainline):
    day = DAYS[1]
    slots = ['1000', '1030', '1100']
    cohorts = {
        ('concept', '融资融券'): ([A, B, C], [A, B, C], 5),
        ('industry', '半导体设备'): ([A, B, D, E], [A, B], 5),
        ('concept', '华为昇腾'): ([C, F], [C, F], 3),
    }
    frames = {slot: pool_frame(day, slot, cohorts, extra={'planned': slots}) for slot in slots}
    input_rows = [(day, sources.SLOTS.index(slot), slot,
                   {'snapshot_id': entry['point']['snapshot_id'], 'content_sha256': 'a' * 64})
                  for slot, entry in frames.items()]
    legacy = [(mainline.PREVIOUS_VERSION, day, ordinal, slot, row['snapshot_id'], row['content_sha256'],
               frames[slot]['point']['available_at'], 1, *mainline._pack({
                   'state': 'available', 'point': frames[slot]['point'], 'items': ['旧排序'], 'singles': [],
               }, mainline.MAX_FRAME)) for _, ordinal, slot, row in input_rows]
    with isolated_mainline() as conn:
        conn.executemany('INSERT INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)', legacy)
    monkeypatch.setattr(mainline, '_next', lambda conn, cursor, today: next(
        (row for row in input_rows if cursor is None or row[1] > cursor['ordinal']), None))
    monkeypatch.setattr(mainline, '_same_source', lambda *args: True)
    monkeypatch.setattr(sources, 'capture_frame', lambda row: next(value.copy() for value in frames.values()
                        if value['point']['snapshot_id'] == row['snapshot_id']))
    monkeypatch.setattr(mainline, '_previous_quotes', lambda head, observed: {
        code: {'change_pct': row['change_pct'], 'sealed': False, 'at': frames[head['slot']]['point']}
        for code, row in frames[head['slot']]['quotes'].items()})
    first_id = frames['1000']['point']['snapshot_id']
    assert mainline.read(day, '1000', first_id)['state'] == 'pending'
    assert all(mainline.step(today=day) for _ in slots)
    assert not mainline.step(today=day)
    for slot, expected in zip(slots, ('found', 'confirmed', None)):
        snapshot_id = frames[slot]['point']['snapshot_id']
        overview = mainline.read(day, slot, snapshot_id)
        assert overview['point'] == frames[slot]['point']
        assert overview['items'][0]['early_event'] == expected
        early = mainline.read_directions(day, slot, snapshot_id, '', 1, early=True)
        assert {row['topic']['name'] for row in early['items']} == (
            {'半导体设备', '华为昇腾'} if expected else set())
        assert early['total'] == len(early['items'])
        assert not mainline.read_directions(day, slot, snapshot_id, '融资融券', 1)['items']
        tracking = mainline.read(day, slot, snapshot_id, tracking=True)
        assert tracking['point'] == overview['point']
        assert len(tracking['items']) == (0 if expected == 'found' else 2)
        comparison = tracking['comparison']
        if slot == slots[0]:
            assert comparison == {'state': 'unavailable', 'point': None, 'rows': []}
        else:
            assert comparison['point'] == frames[slots[slots.index(slot) - 1]]['point']
            assert [row['topic']['key'] for row in comparison['rows']] == [
                row['topic']['key'] for row in tracking['items']]
            assert all(row['change']['independent_count'] == {'previous': 2, 'current': 2}
                       and row['is_priority'] and row['was_priority'] == (slot == slots[-1])
                       for row in comparison['rows'])
        for direction in tracking['items']:
            assert [item['type'] for item in direction['tracking']['early_events']] == ['found', 'confirmed']
            assert direction['observation']['at'] == overview['point']
    assert mainline.read(day, '1330', tracking=True)['items'] == []
    assert mainline.read(day, '1330')['items'] == []
    assert mainline.read(day, '1330', 'fixture-pending')['state'] == 'pending'
    assert mainline.read_directions(day, '1000', first_id, '昇腾', 1, early=True)['total'] == 1
    end_id = frames['1100']['point']['snapshot_id']
    early_day = mainline.read_day_events(day, '1000', first_id)
    assert {row['type'] for row in early_day['items']} == {'found'}
    assert all(row['at']['snapshot_id'] == first_id for row in early_day['items'])
    missing = mainline.read_day_events(day, '0945', None)
    assert missing['coverage'] == 'none' and not missing['items']
    later_gap = mainline.read_day_events(day, '1330', None)
    assert later_gap['point'] is None and later_gap['cutoff_at'] == f'{day}T13:30:00+08:00'
    assert later_gap['coverage'] == 'partial' and '1330' in later_gap['missing_slots']
    daily = mainline.read_day_events(day, '1100', end_id)
    hw = [row for row in daily['items'] if row['topic']['name'] == '华为昇腾']
    assert [(row['type'], row['at']['slot'], row['independent_count']) for row in hw] == [
        ('found', '1000', 2), ('confirmed', '1030', 2),
    ]
    assert hw[0]['round_id'] == hw[1]['round_id']
    assert daily['point'] == frames['1100']['point']
    detail = mainline.read_direction(day, '1030', hw[1]['at']['snapshot_id'], hw[1]['topic']['key'],
                                     hw[1]['round_id'], 1, 1)
    assert detail['previous_stage']['phase'] == 'found'
    assert detail['previous_stage']['at']['snapshot_id'] == first_id
    with pytest.raises(Exception, match='所选盘口身份不同'):
        mainline.read_day_events(day, '1100', first_id)
    with pytest.raises(Exception, match='主线档位无效'):
        mainline.read_day_events(day, '0930', None)
    with isolated_mainline() as conn:
        rows = conn.execute('SELECT * FROM intraday_mainline_frame ORDER BY version, ordinal').fetchall()
        assert [tuple(row) for row in rows if row['version'] == mainline.PREVIOUS_VERSION] == legacy
        assert [(row['source_id'], row['source_sha256']) for row in rows if row['version'] == rules.VERSION] == [
            (row['snapshot_id'], row['content_sha256']) for _, _, _, row in input_rows]
        conn.execute('''UPDATE intraday_mainline_frame SET content_sha256=? WHERE
            version=? AND trade_date=? AND slot='1030' ''', ('0' * 64, rules.VERSION, day))
    bad = mainline.read_day_events(day, '1100', end_id)
    assert bad['unavailable_slots'] == ['1030'] and bad['coverage'] == 'partial'
    assert {row['type'] for row in bad['items']} == {'found'}


def test_manual_and_automatic_terminal_capture_freeze():
    day = DAYS[3]
    value = {'version': 'intraday-snapshot-v7', 'slot': '0935', 'id': 'stock-capture', 'date': day,
             'collected_start_at': f'{day}T09:35:01+08:00', 'collected_end_at': f'{day}T09:35:25+08:00',
             'comparison_input': {'stocks': [{'instrument_id': A}]},
             'source_checks': [{'domain': domain, 'response_sha256': 'f' * 64, 'state': 'accepted'}
                               for domain in ('calendar', 'stocks_page_1')]}
    raw = json.dumps(value, separators=(',', ':'))
    from hashlib import sha256
    from app.services.noon_collection import CHINA
    stamp = int(datetime.fromisoformat(f'{day}T09:35:26').replace(tzinfo=CHINA).timestamp() * 1000)
    for mode in ('manual', 'automatic'):
        params = {'operation': 'intraday_snapshot', 'source_id': 'fuyao',
                  'version': value['version'], 'slot': '0935', 'date': day}
        if mode == 'automatic':
            params['automation'] = {'revision': 1, 'calendar_sha256': 'f' * 64}
        row = dict(trade_date=day, slot='0935', snapshot_id=value['id'], finished_at_ms=stamp,
                   payload_json=raw, content_sha256=sha256(raw.encode()).hexdigest(),
                   requested_by=mode, parameters_json=json.dumps(params), parameters_hash=digest(params))
        _, point, proof = sources.capture_input(row)
        assert point['available_at'] == f'{day}T09:35:26+08:00'
        assert proof['requested_by'] == mode
        row['parameters_hash'] = 'b' * 64
        with pytest.raises(ValueError, match='冻结输入'):
            sources.capture_input(row)


def test_cross_day_confirmation_requires_published_cohort_and_lunch_bridge():
    previous = scan([A, B, C], breadth=.18, median=.6)
    original_close = frame(DAYS[0], 'close', close=True)
    now = frame(DAYS[1], '0935')
    state, events = take(None, scan([A, B]), now, close=marker(previous, original_close))
    assert event_types(events) == ['found', 'confirmed']
    assert state['confirmed_at'] == now['point']
    assert events[-1]['earlier'] == original_close['point']
    start = f'{DAYS[1]}T13:30:01+08:00'
    afternoon = frame(DAYS[1], '1330') | {'proof': {'collection_started_at': start}}
    frozen_noon = {'trade_date': DAYS[1], 'slot': 'noon', 'available_at': f'{DAYS[1]}T11:37:00+08:00'}
    assert mainline._adjacent(afternoon, frozen_noon, {'point': 'fixture'})
    assert not mainline._adjacent(afternoon, {**frozen_noon, 'slot': '1100'}, {'point': 'fixture'})
    assert not mainline._adjacent(afternoon, {**frozen_noon, 'available_at': f'{DAYS[1]}T13:31:00+08:00'}, {})


def test_formal_ma10_refuses_actions_and_incomplete_sessions(monkeypatch):
    from app.services import intraday_close
    day = DAYS[10]
    prices = [9.] * 9 + [12., 8.]
    all_quotes = {(at, stock): {'close': price} for at, price in zip(DAYS[:11], prices)
                  for stock in (A, B, C) if not (stock == C and at == DAYS[2])}

    class Manifest:
        def read_bytes(self):
            return b'{"summary":{}}'

    monkeypatch.setattr(sources, 'safe_object', lambda *args: Manifest())
    monkeypatch.setattr(sources, '_prices', lambda *args, **kwargs: (
        all_quotes, 'price-manifest-sha', {day: 'price-sha'}))
    monkeypatch.setattr(intraday_close, '_action_days', lambda *args: ({B: {DAYS[3]}}, 'action-sha'))
    basis = {'date': day, 'generation': 'market-fixture', 'reference': {'calendar': DAYS[:11]}}
    observed = sources.ma10_crossings(basis, {A, B, C})
    assert set(observed) == {A}
    assert observed[A]['dates'] == DAYS[:11]
    assert observed[A]['ma10'] == 9.2 and observed[A]['previous_ma10'] == 9.3
    assert observed[A]['company_actions_sha256'] == 'action-sha'


def test_tracking_cross_day_uses_bound_formal_day_and_never_jumps_a_gap(isolated_mainline):
    day = DAYS[2]
    state, original = new_round()
    confirmed = original['at']
    key = 'fuyao:concept:fixture'
    topic = {'key': key, 'name': '多股方向', 'membership_sha256': 'fixed'}
    actual_prior = frame(DAYS[1], 'close', close=True)['point']
    selected = frame(day, '0935')['point']
    binding = {'date': actual_prior['date'], 'snapshot_id': actual_prior['snapshot_id']}

    def store(point, source, *, confirmed_here=False, partial=False):
        packed_state = {k: v for k, v in state.items() if k != 'members'}
        observation = marker(scan([A, B]), {'point': point})
        direction = {
            'topic': topic, 'round': {**packed_state, 'next_check': None},
            'observation': observation, 'participants_sha256': None, 'representatives': [],
            'last_change': None, 'events': (
                [{'at': point, 'type': 'confirmed', 'evidence': observation}] if confirmed_here else []),
        }
        value = {
            'point': point, 'source': source, 'state': 'partial' if partial else 'available',
            'coverage': {'amount_ok': not partial}, 'items': [], 'singles': [],
            'close_signals': {key: {'topic': topic, 'observation': observation}},
        }
        scope = (mainline.VERSION, point['date'], sources.SLOTS.index(point['slot']))
        with isolated_mainline() as conn:
            conn.execute('INSERT OR REPLACE INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)',
                         (*scope, point['slot'], point['snapshot_id'], 'a' * 64, point['available_at'], 1,
                          *mainline._pack(value, mainline.MAX_FRAME)))
            conn.execute('INSERT INTO intraday_mainline_direction VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                         (*scope, key, topic['name'], state['round_id'], state['status'], 0, len(direction['events']),
                          None, *mainline._pack_blob(direction)))

    store(confirmed, {}, confirmed_here=True)
    store(frame(DAYS[0], 'close', close=True)['point'], {})
    proof = {'previous_date': DAYS[1], 'membership_generation': actual_prior['snapshot_id'],
             'previous_close': binding, 'previous_close_known_at': actual_prior['available_at'],
             'collection_started_at': f'{day}T09:35:00+08:00'}
    store(selected, proof)
    args = (day, '0935', selected['snapshot_id'])
    assert mainline.read(*args, tracking=True)['items'] == []
    store(actual_prior, {'close': binding, 'sql_sha256': 'a' * 64}, partial=True)
    assert mainline.read(*args, tracking=True)['items'] == []
    store(actual_prior, {'close': binding, 'sql_sha256': 'a' * 64})
    view = mainline.read(*args, tracking=True)
    expected = {'at': actual_prior, 'independent_count': 2}
    assert [row['tracking']['continuation'] for row in view['items']] == [expected]
    assert view['comparison'] == {'state': 'opening', 'point': None, 'rows': []}
    assert mainline.read_direction(*args, key, state['round_id'], 1, 1)['continuation'] == expected


def test_slot_comparison_requires_same_round_membership_and_known_common_sample():
    from app.services.intraday_mainline_tracking import _observed_comparison

    before, now = (frame(DAYS[1], slot)['point'] for slot in ('0935', '0945'))
    old = {'topic': {'membership_sha256': 'original'}, 'round': {'round_id': 'same'},
           'observation': {'at': before, 'coverage': [99, 100],
                           'independent': [A, B], 'median_excess': 1.25}}
    current = {**old, 'observation': {'at': now, 'coverage': [99, 100],
                                    'independent': [A, B, C], 'median_excess': 1.07}}
    assert _observed_comparison(old, current, before, now) == {
        'independent_count': {'previous': 2, 'current': 3},
        'median_excess': {'previous': 1.25, 'current': 1.07},
    }
    for variant in (
            {**current, 'round': {'round_id': 'next'}},
            {**current, 'topic': {'membership_sha256': 'different'}},
            {**current, 'observation': {**current['observation'], 'coverage': [96, 100]}},
            {**current, 'observation': {**current['observation'], 'at': before}},
    ):
        assert _observed_comparison(old, variant, before, now) is None


def test_tracking_groups_only_frozen_and_substantially_overlapping_sources(isolated_mainline):
    from app.services.intraday_mainline_tracking import _related_sources

    point = frame(DAYS[0], '0935')['point']
    current, catalog = {}, {}
    G, H = '000007.SZ', '000008.SZ'
    for key, symbols, support, independent in (
            ('primary', [A, B, C, D], [A, B, C], [A, B, C]),
            ('related', [A, B, C, D, E], [A, B, C, E], []),
            ('own_support', [A, B, C, D, E, F], [A, B, C, E, F], [E, F]),
            ('name_only', [A, B, G, H], [A, B, G, H], [])):
        topic = {'key': key, 'name': '同名', 'membership_sha256': key}
        catalog[key] = {'topic': topic, 'members': symbols}
        current[key] = {'topic': topic, 'round': {'round_id': key, 'confirmed_at': point},
                        'observation': {'at': point, 'support': support, 'independent': independent}}
    payload, sha = mainline._pack(catalog, mainline.MAX_MEMBERSHIP)
    with isolated_mainline() as conn:
        conn.execute('INSERT INTO intraday_mainline_membership VALUES (?,?)', (sha, payload))
        related = _related_sources(conn, {'membership_catalog': sha}, current, point)
    assert [(item['primary']['round_id'], item['secondary']['round_id'], item['shared_count'],
             item['secondary_remainder']) for item in related] == [('primary', 'related', 3, 1)]


def store_activity_frame(connect, prior_state, day, slot, keys, *, prior_slot=None, partial=False,
                         review=False, coverage=None, late=False, shifted=False, milestone=None,
                         scans=None, unsealed=()):
    point = frame(day, slot)['point']
    hour = point['available_at'].split('T')[1][:5]
    start = f'{day}T{hour}:00+08:00'
    if late:
        point['available_at'] = f'{day}T12:00:00+08:00'
    if shifted:
        point['observed_at'] = '2026-11-21T09:35:25+08:00'
    recorded = int(sources.local_time(point['available_at']).timestamp() * 1000) + 5
    scope = (mainline.VERSION, day, sources.SLOTS.index(slot))
    seal_symbol = {key: f'2{index:05}.SZ' for index, key in enumerate(sorted(keys))}
    topics = {key: {'key': key, 'name': key.rsplit(':', 1)[-1], 'membership_sha256': 'same'} for key in keys}
    catalog = {key: {'topic': topics[key], 'members': [*SYMBOLS, seal_symbol[key]]} for key in keys}
    catalog_payload, catalog_sha = mainline._pack(catalog, mainline.MAX_MEMBERSHIP)
    body = {'point': point, 'source': {'collection_started_at': start,
                                     'fixture_seals': {seal_symbol[key]: None for key in keys if key not in unsealed}},
            'membership_catalog': catalog_sha,
            'state': 'partial' if partial else 'available', 'coverage': {'amount_ok': not partial},
            'prior_slot': prior_slot, 'items': [], 'singles': []}
    with connect() as conn:
        conn.execute('INSERT OR IGNORE INTO intraday_mainline_membership VALUES (?,?)',
                     (catalog_sha, catalog_payload))
        conn.execute('INSERT INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)',
                     (*scope, slot, point['snapshot_id'], 'a' * 64, point['available_at'], recorded,
                      *mainline._pack(body, mainline.MAX_FRAME)))
        for key in keys:
            obs = marker(scans[key] if scans else scan(), {'point': point})
            if coverage:
                obs['coverage'] = coverage
            earlier = frame(day, prior_slot)['point'] if prior_slot else prior_state['first_candidate']
            events = ([{'type': milestone, 'at': point, 'earlier': earlier,
                        'evidence': obs}] if milestone else [])
            state = {**prior_state, 'review': review, 'next_check': None}
            topic = topics[key]
            item = {'topic': topic, 'round': state, 'observation': obs, 'events': events,
                    'last_change': events[0] if events else None, 'representatives': [],
                    'participants_sha256': None}
            conn.execute('INSERT INTO intraday_mainline_direction VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                         (*scope, key, topic['name'], state['round_id'], 'open', 0, len(events), None,
                          *mainline._pack_blob(item)))
    return point, recorded


def test_activity_uses_distinct_days_and_freezes_the_first_repeat(monkeypatch, isolated_mainline):
    from app.services import intraday_mainline_activity as activity

    monkeypatch.setattr(activity, 'connect', isolated_mainline)
    first_day = '2026-11-13'  # Friday. Both boundaries count calendar days.
    monday, seventh, eighth = '2026-11-16', '2026-11-20', '2026-11-21'
    # Use the second day after the boundary, a verified trading day, for the reset.
    new_day = '2026-11-23'
    until_seventh = 'fixture:concept:boundary'
    weekend = 'fixture:industry:weekend'
    next_day = 'fixture:concept:next'
    after_eighth = 'fixture:concept:eighth'
    prior_state, _ = new_round()

    def store(day, slot, keys, **options):
        return store_activity_frame(isolated_mainline, prior_state, day, slot, keys, **options)

    def bound(point):
        with isolated_mainline() as conn:
            row = mainline._read_frame(conn, point['date'], point['slot'], point['snapshot_id'])
            return activity.read_bound(conn, row, point)

    store(first_day, '0935', [until_seventh, weekend])
    baseline, _ = store(first_day, '0945', [until_seventh, weekend], prior_slot='0935')
    same_day, _ = store(first_day, '1000', [until_seventh, weekend], prior_slot='0945')
    stale, _ = store(monday, '0935', [until_seventh], shifted=True)
    partial, _ = store(monday, '0945', [until_seventh], prior_slot='0935', partial=True)
    store(monday, '1000', [weekend, until_seventh], prior_slot='0945', review=True)
    repeat, repeat_recorded = store(monday, '1030', [weekend], prior_slot='1000', milestone='same_wave_repair')
    store(monday, '1400', [next_day, after_eighth])
    store(monday, '1430', [next_day, after_eighth], prior_slot='1400')
    store('2026-11-17', '1030', [next_day])
    direct, _ = store('2026-11-17', '1100', [next_day], prior_slot='1030')
    for day in ('2026-11-17', seventh):
        store(day, '0935', [until_seventh, weekend])
        last, _ = store(day, '0945', [until_seventh, weekend], prior_slot='0935',
                        coverage=[8, 10] if day == '2026-11-17' else [10, 10])
    store(new_day, '0935', [weekend, until_seventh], late=True)
    unavailable, _ = store(new_day, '0945', [weekend, until_seventh], prior_slot='0935')
    store(new_day, '1000', [weekend, until_seventh], prior_slot=None)
    new, _ = store(new_day, '1030', [weekend, until_seventh], prior_slot='1000')
    store('2026-11-24', '0935', [after_eighth])
    eighth_day, _ = store('2026-11-24', '0945', [after_eighth], prior_slot='0935')

    assert bound(baseline)['state'] == 'pending'
    monkeypatch.setattr(activity, 'now_ms', lambda: repeat_recorded + 500)
    while activity.step():
        pass
    assert bound(baseline)['active_count'] == bound(same_day)['active_count'] == 2
    assert all(not bound(point)['items'] for point in (baseline, same_day, stale, partial, unavailable, new))
    one, = bound(repeat)['items']
    assert one['id'] and one['first_repeat'] and one['first']['at'] == baseline
    assert one['latest']['at'] == repeat
    assert one['latest']['method'] == 'same_wave_repair'
    assert one['recorded_at_ms'] == repeat_recorded < one['published_at_ms']
    final = {row['latest']['topic']['key']: row for row in bound(last)['items']}
    assert final[weekend]['id'] == one['id'] and not final[weekend]['first_repeat']
    assert final[until_seventh]['first_repeat']
    assert bound(unavailable)['active_count'] == 0 and bound(new)['active_count'] == 2
    adjacent_day, = bound(direct)['items']
    assert adjacent_day['first']['at']['date'] == monday and adjacent_day['first_repeat']
    assert bound(eighth_day)['active_count'] == 1 and not bound(eighth_day)['items']
    assert activity.live(first_day)['items'] == []
    assert not activity.live(monday)['items']  # Two responding stocks qualify for the archive.
    monkeypatch.setattr(activity, 'now_ms', lambda: repeat_recorded + activity.LIVE_DELAY_MS + 10)
    assert not activity.live(monday)['items']

    with isolated_mainline() as conn:
        rows = conn.execute('SELECT trade_date,topic_key,anchor_date,repeat_date FROM intraday_mainline_activity_day')
        assert sorted(map(tuple, rows)) == sorted([
            (first_day, weekend, first_day, None),
            (first_day, until_seventh, first_day, None),
            (monday, weekend, first_day, monday),
            (monday, next_day, monday, None),
            (monday, after_eighth, monday, None),
            ('2026-11-17', next_day, monday, '2026-11-17'),
            (seventh, weekend, first_day, monday),
            (seventh, until_seventh, first_day, seventh),
            (new_day, weekend, new_day, None),
            (new_day, until_seventh, new_day, None),
            ('2026-11-24', after_eighth, '2026-11-24', None),
        ])


def test_activity_notices_batch_opening_and_spend_each_half_day_once(monkeypatch, isolated_mainline):
    from app.services import intraday_mainline_activity as activity

    first, repeat, empty = '2026-11-23', '2026-11-24', '2026-11-25'
    prior_state, _ = new_round()
    scans = {'weak': scan(), 'early': scan(SYMBOLS[:5]), 'overlap': scan(SYMBOLS[:5], median=.75),
             'opening': scan([f'002{i:03}.SZ' for i in range(1, 7)], median=1.5),
             'later': scan(SYMBOLS), 'afternoon': scan(SYMBOLS), 'late_pm': scan(SYMBOLS)}
    monkeypatch.setattr(activity, 'connect', isolated_mainline)

    def store(day, slot, keys, *, prior_slot=None):
        point, recorded = store_activity_frame(
            isolated_mainline, prior_state, day, slot, keys, prior_slot=prior_slot,
            milestone=None if day == first else 'diffusion', scans=scans)
        monkeypatch.setattr(activity, 'now_ms', lambda: recorded + 500)
        assert activity.step()
        return point, recorded

    store(first, '0935', scans)
    store(first, '0945', scans, prior_slot='0935')
    assert not activity.live(first)['items']
    store(repeat, '0935', ['weak', 'early', 'overlap'])
    assert not activity.live(repeat)['items']
    opening, recorded = store(repeat, '0945', ['opening'], prior_slot='0935')
    batch, = activity.live(repeat)['items']
    assert batch['session'] == 'am' and batch['slot'] == '0945'
    assert batch['source_at_ms'] < batch['published_at_ms']
    assert batch['qualified_count'] == 3
    assert batch['representatives'] == [
        {'name': 'opening', 'slot': '0945', 'first_count': 6, 'latest_count': 6},
        {'name': 'early', 'slot': '0935', 'first_count': 5, 'latest_count': 5},
    ]
    assert activity.live(repeat)['items'] == [batch]
    with isolated_mainline() as conn:
        row = mainline._read_frame(conn, repeat, '0945', opening['snapshot_id'])
        summary = activity.read_bound(conn, row, opening)
    assert {item['latest']['topic']['name'] for item in summary['items']} == {'weak', 'early', 'overlap', 'opening'}
    assert summary['representative_ids'] == [
        next(item['id'] for item in summary['items'] if item['latest']['topic']['name'] == name)
        for name in ('opening', 'early')
    ]
    store(repeat, '1000', ['later'], prior_slot='0945')
    assert not activity.live(repeat)['items']
    monkeypatch.setattr(activity, 'now_ms', lambda: recorded + activity.LIVE_DELAY_MS)
    assert not activity.live(repeat)['items']
    store(repeat, '1330', ['afternoon'], prior_slot='1000')
    afternoon, = activity.live(repeat)['items']
    assert afternoon['id'] != batch['id'] and afternoon['session'] == 'pm'
    store(repeat, '1400', ['late_pm'], prior_slot='1330')
    assert not activity.live(repeat)['items']
    assert not activity.live(first)['items']
    monkeypatch.setattr(activity, 'now_ms', lambda: int(sources.opening(empty).timestamp() * 1000))
    assert not activity.live(empty)['items']


def test_activity_recurrence_needs_a_verified_seal_on_both_original_days(monkeypatch, isolated_mainline):
    from app.services import intraday_mainline_activity as activity

    monday, tuesday, wednesday = '2026-11-23', '2026-11-24', '2026-11-25'
    missing_first, missing_repeat = 'first_unsealed', 'repeat_unsealed'
    groups = [missing_first, missing_repeat]
    prior_state, _ = new_round()
    scans = {key: scan(SYMBOLS) for key in groups}
    monkeypatch.setattr(activity, 'connect', isolated_mainline)

    def produce(day, groups, unsealed=()):
        point, recorded = store_activity_frame(
            isolated_mainline, prior_state, day, '0945', groups, milestone='diffusion',
            scans=scans, unsealed=unsealed)
        monkeypatch.setattr(activity, 'now_ms', lambda: recorded + 500)
        assert activity.step()
        with isolated_mainline() as conn:
            row = mainline._read_frame(conn, day, '0945', point['snapshot_id'])
            return activity.read_bound(conn, row, point)

    assert produce(monday, groups, [missing_first])['active_count'] == 1
    on_tuesday = produce(tuesday, groups, [missing_repeat])
    assert on_tuesday['active_count'] == 1 and not on_tuesday['items']
    assert not activity.live(tuesday)['items']

    both = produce(wednesday, [missing_first])
    item, = both['items']
    assert item['first_repeat'] and item['first']['at']['date'] == tuesday
    assert item['first']['sealed_count'] == item['latest']['sealed_count'] == 1
    assert item['first']['independent_count'] == len(SYMBOLS)
    notice, = activity.live(wednesday)['items']
    assert [x['name'] for x in notice['representatives']] == [missing_first]

    migration = Path(__file__).resolve().parents[1] / 'app/migrations/056_intraday_mainline_sealed_activity.sql'
    with isolated_mainline() as conn:
        original = conn.execute('SELECT content_sha256 FROM intraday_mainline_frame ORDER BY trade_date').fetchall()
        conn.executescript(migration.read_text())
        assert not conn.execute('SELECT 1 FROM intraday_mainline_activity_frame').fetchall()
        assert not conn.execute('SELECT 1 FROM intraday_mainline_activity_day').fetchall()
        assert conn.execute('SELECT content_sha256 FROM intraday_mainline_frame ORDER BY trade_date').fetchall() == original


def test_direction_decode_rechecks_current_bytes_and_identity_and_returns_fresh_results(monkeypatch):
    data = {'topic': {'key': 'test-topic'}, 'round': {'round_id': 'test-round'},
            'participants_sha256': 'p', 'signal': {'score': 10}}
    blob, sha = mainline._pack_blob(data)
    row = {'content_sha256': sha, 'payload_gzip': blob, 'topic_key': 'test-topic',
           'round_id': 'test-round', 'participants_sha256': 'p'}
    first = mainline._unpack_direction(row)
    first['signal']['score'] = 0
    with monkeypatch.context() as patch:
        patch.setattr(mainline, '_unpack_blob', lambda *_: pytest.fail('repeated decode'))
        assert mainline._unpack_direction(row) == data
        for field in ('topic_key', 'round_id', 'participants_sha256'):
            with pytest.raises(ValueError, match='身份'):
                mainline._unpack_direction({**row, field: 'changed'})
    with pytest.raises(ValueError, match='SHA'):
        mainline._unpack_direction({**row, 'content_sha256': '0' * 64})
    changed, _ = mainline._pack_blob({**data, 'signal': {'score': 11}})
    with pytest.raises(ValueError, match='SHA'):
        mainline._unpack_direction({**row, 'payload_gzip': changed})
