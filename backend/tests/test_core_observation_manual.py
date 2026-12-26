"""Use real isolated SQLite, HTTP and worker paths with synthetic sources."""
from datetime import datetime, timedelta
import json

import pytest

from app import core, worker
from app.routers.core_observation import router
from app.services import auction_automation as global_auction, core_observation_auction as core_auction
from app.services import core_observation_manual as manual, core_observation_sampling as sampling
from app.services import core_observation_manual_auction_reading as auction_reading
from app.services import core_observation_manual_session as session, intraday_mainline as mainline
from app.services import intraday_mainline_sources as sources, task_service as tasks
from test_auction_snapshots import DAY, PREVIOUS, NOW, isolated
from test_intraday_mainline import A, B, D, DAYS, pool_frame
from test_intraday_monitor import monitored, set_clock
from test_workspace import ws

BASE = '/api/v1/core-observation'
A_STOCK, B_STOCK, C_STOCK = '600001.SH', '000001.SZ', '920001.BJ'


def names(monkeypatch, symbols):
    class Catalog:
        def instruments(self, query, limit):
            return [{'instrument_id': key, 'name': '隔离合成' + key, 'kind': 'stock'}
                for key in symbols if query == key]
    monkeypatch.setattr(manual, 'get_market', Catalog)


@pytest.fixture
def manual_env(monitored, monkeypatch):
    env = monitored
    env.client.app.include_router(router)
    monkeypatch.setattr(manual, 'now_china', lambda: env.clock[0])
    monkeypatch.setattr(sampling, 'now_china', lambda: env.clock[0])
    monkeypatch.setattr(sampling, 'now_ms', lambda: manual.timestamp())
    monkeypatch.setattr(sampling, '_next_check', 0)
    names(monkeypatch, (A_STOCK, B_STOCK, C_STOCK))
    set_clock(env, '09:10:00')
    with core.connect() as connection:
        sampling.monitor._save(connection, sampling.CALENDAR_KEY, {'date': env.day, 'state': 'ready',
            'source_id': 'fuyao', 'days': list(env.market.days), 'source_sha256': 'a' * 64})
    return env


def call(env, method, path, *, expect=200, **kwargs):
    response = env.client.request(method, BASE + path, **kwargs)
    assert response.status_code == expect, response.text
    return response.json()


def add_group(env, name, revision):
    return call(env, 'POST', '/manual-groups', json={'name': name, 'revision': revision})


def add_stock(env, symbol, groups, revision):
    return call(env, 'POST', '/manual-pool', json={'instrument_id': symbol, 'group_ids': groups, 'revision': revision})


def settings(env, revision, **payload):
    return call(env, 'PUT', '/manual-settings', json={'revision': revision, **payload})


def sample(env, when, monkeypatch, prices):
    set_clock(env, when)
    default = env.source.request
    def request(*args, **kwargs):
        reply = default(*args, **kwargs)
        rows = reply['data']['item']
        reply['data']['item'] = [row for row in rows if row['thscode'] in prices]
        for row in reply['data']['item']:
            price = prices[row['thscode']]
            previous = row['prev_price']
            row.update(last_price=price, high_price=max(previous, price), low_price=min(previous, price),
                price_change_ratio_pct=(price / previous - 1) * 100, price_change=price - previous)
        return reply
    monkeypatch.setattr(env.source, 'request', request)
    env.monotonic += 10
    assert sampling.tick_automatic(at=env.clock[0], monotonic=env.monotonic, manual_mode=True)
    worker.dispatch(tasks.claim_next('synthetic-manual-worker'))
    monkeypatch.setattr(env.source, 'request', default)


def test_collect_is_additive_atomic_and_does_not_grant_sampling(manual_env, monkeypatch):
    env = manual_env
    path = '/manual-pool/collect'
    group = add_group(env, '原有观察', 0)['groups'][0]['id']
    before = add_stock(env, A_STOCK, [group], 1)
    request = {'instrument_ids': [A_STOCK, B_STOCK], 'group_id': None, 'new_group': '新方向', 'revision': 2}
    for extra, status in [
        ({'revision': 0}, 409), ({'revision': True}, 422), ({'instrument_ids': [A_STOCK, A_STOCK]}, 422),
        ({'instrument_ids': [B_STOCK, '999999.SH']}, 422), ({'instrument_ids': []}, 422),
        ({'new_group': '原有观察'}, 409), ({'new_group': ' '}, 422), ({'group_id': group}, 422),
        ({'new_group': None, 'group_id': 'missing'}, 422), ({'automatic': True}, 422),
    ]:
        call(env, 'POST', path, json={**request, **extra}, expect=status)
    with monkeypatch.context() as limits:
        limits.setattr(manual, 'CAPACITY', 2)
        call(env, 'POST', path, json={**request, 'instrument_ids': [B_STOCK, C_STOCK]}, expect=409)
    original = call(env, 'GET', '/manual-pool')
    assert all(original[key] == before[key] for key in ('revision', 'groups', 'items'))
    added = call(env, 'POST', path, json=request)
    new_group = added['groups'][-1]['id']
    assert added['revision'] == 3
    assert [i['instrument_id'] for i in added['items']] == [A_STOCK, B_STOCK]
    assert [i['group_ids'] for i in added['items']] == [[group, new_group], [new_group]]
    call(env, 'POST', path, json=request, expect=409)
    repeat = dict(request, revision=3, group_id=new_group, new_group=None)
    assert call(env, 'POST', path, json=repeat)['revision'] == 3
    more = call(env, 'POST', path, json=dict(repeat, group_id=None, instrument_ids=[A_STOCK, C_STOCK]))
    assert more['items'][0] == added['items'][0] and more['items'][2]['group_ids'] == []
    state = call(env, 'GET', '/manual-settings')
    assert not state['auction_enabled'] and not state['sampling_enabled']


def test_frozen_groups_order_ties_missing_and_official_close(manual_env, monkeypatch):
    env = manual_env
    config = call(env, 'GET', '/manual-settings')
    assert not config['sampling_enabled'] and not config['auction_enabled']
    group = add_group(env, ' 华为 ', 0)['groups'][0]
    other = add_group(env, '医药', 1)['groups'][1]
    call(env, 'POST', '/manual-groups', expect=409, json={'name': '华为', 'revision': 2})
    add_stock(env, A_STOCK, [group['id'], other['id'], group['id']], 2)
    add_stock(env, B_STOCK, [group['id']], 3)
    add_stock(env, C_STOCK, [group['id']], 4)
    call(env, 'POST', '/manual-pool', expect=422, json={'instrument_id': '000000.SZ', 'group_ids': [], 'revision': 5})
    call(env, 'PATCH', f'/manual-pool/{A_STOCK}', expect=422, json={'group_ids': None, 'revision': 5})
    seen = call(env, 'GET', '/manual-pool')
    assert seen['today'] == env.day and seen['capacity'] == 100
    assert seen['items'][0]['group_ids'] == [group['id'], other['id']]
    assert env.source.calls == []
    settings(env, 0, sampling_enabled=True)
    call(env, 'PUT', '/manual-settings', expect=409, json={'revision': 0, 'auction_enabled': True})
    assert not call(env, 'GET', '/manual-settings')['auction_enabled']
    with core.connect() as connection:
        connection.execute('''INSERT INTO chart_annotation(annotation_id,instrument_id,price,color,price_basis,
            created_at_ms,updated_at_ms,line_type) VALUES('support-fixture',?,16,'green','none',?,?,'support')''',
            (A_STOCK, manual.timestamp(), manual.timestamp()))
        connection.execute('''INSERT INTO chart_annotation(annotation_id,instrument_id,price,color,price_basis,
            created_at_ms,updated_at_ms,line_type) VALUES('resistance-fixture',?,17.5,'red','none',?,?,'resistance')''',
            (A_STOCK, manual.timestamp(), manual.timestamp()))
    sample(env, '09:30:05', monkeypatch, {A_STOCK: 17, B_STOCK: 15, C_STOCK: 17})
    assert env.source.calls[0]['params']['thscodes'].split(',') == [A_STOCK, B_STOCK, C_STOCK]
    sample(env, '09:35:05', monkeypatch, {A_STOCK: 18, B_STOCK: 17})
    call(env, 'PATCH', f'/manual-groups/{group["id"]}', json={'name': '华为与算力', 'revision': 5})
    call(env, 'DELETE', f'/manual-groups/{other["id"]}', params={'revision': 6})
    assert call(env, 'GET', '/manual-pool')['items'][0]['group_ids'] == [group['id']]
    set_clock(env, '09:45:21')
    original = call(env, 'GET', '/manual-session', params={'date': env.day})
    assert original['slots'][0]['groups'] == [group, other]
    assert original['slots'][2]['status'] == 'missed' and original['slots'][2]['coverage']['missing'] == 3
    main = original['summary']['groups'][0]
    assert main['leader_ids'] == [A_STOCK, C_STOCK] and main['follower_ids'] == [B_STOCK]
    assert main['coverage']['missing'] == 7
    assert main['comparison_slot'] == '09:35' and main['comparable_stocks'] == 2
    items = {item['instrument_id']: item for item in original['items']}
    assert items[A_STOCK]['first_positive_state'] == 'first_seen'
    assert items[B_STOCK]['first_positive_state'] == 'observed_after_nonpositive'
    assert items[B_STOCK]['clock_quality'] == 'batch_time_only'
    assert items[A_STOCK]['support']['annotation_id'] == 'support-fixture'
    first_quote = original['slots'][0]['items'][0]
    assert first_quote['observation']['within_levels']
    assert first_quote['observation']['direction'] == 'unknown'
    next_reading = original['slots'][1]['items'][0]['observation']
    assert next_reading['direction'] == 'rising'
    assert next_reading['tone'] == 'positive' and next_reading['label'] == '突破冻结压力'
    assert next_reading['resistance']['state'] == 'breakout'
    assert next_reading['resistance']['evidence_slot'] == '09:30'
    assert all(slot['slot'] not in ('11:30', '12:00', '15:00') for slot in original['slots'])
    set_clock(env, '15:02:00')
    pending = call(env, 'GET', '/manual-session', params={'date': env.day})
    assert pending['state'] == 'closed' and pending['summary']['state'] == 'pending_close'
    assert pending['items'][0]['close_observation']['last_sample_slot'] == '09:35'
    official = {
        'date': env.day, 'generation': 'market-test', 'published_at': env.day + 'T15:01:00+08:00',
        'quotes': {A_STOCK: {'latest_price': 15, 'change_pct': 0, 'open': 17, 'high': 18.5, 'low': 14,
                             'prev_close': first_quote['previous_close']},
                   B_STOCK: {'latest_price': 17, 'change_pct': 13.3}},
        'boards': {B_STOCK: ('broken', None)}, 'conflicts': set(), 'all_pools_complete': False}
    monkeypatch.setattr(session, 'read_monitor_close', lambda *_args, **_kwargs: official)
    closed = call(env, 'GET', '/manual-session', params={'date': env.day})
    assert closed['summary']['state'] == 'closed'
    assert closed['summary']['groups'][0]['max_gainer_ids'] == [B_STOCK]
    assert closed['summary']['groups'][0]['comparison_slot'] == '15:00'
    assert closed['summary']['groups'][0]['comparable_stocks'] == 2
    assert closed['summary']['groups'][0]['max_pullback_ids'] == [A_STOCK]
    assert closed['summary']['groups'][0]['max_pullback_pct'] == pytest.approx((15 / 18 - 1) * 100)
    assert closed['items'][0]['support']['state'] == 'below'
    reading = closed['items'][0]['close_observation']
    assert reading['state'] == 'official' and reading['open_to_close_pct'] == pytest.approx((15 / 17 - 1) * 100)
    assert reading['support']['state'] == 'broken'
    assert reading['resistance']['state'] == 'failed_breakout'
    assert reading['resistance']['evidence_basis'] == 'official_high'
    assert reading['resistance']['evidence_slot'] is None
    assert closed['items'][1]['close']['board_type'] == 'broken'
    assert closed['items'][2]['close']['change_pct'] is None
    official['quotes'][A_STOCK]['prev_close'] += 1
    changed_basis = call(env, 'GET', '/manual-session', params={'date': env.day})['items'][0]
    incomparable = changed_basis['close_observation']
    assert incomparable['state'] == 'official' and incomparable['high'] == 18.5
    assert incomparable['support']['state'] == incomparable['resistance']['state'] == 'unknown'
    assert changed_basis['pullback'] is None and changed_basis['support']['state'] == 'unknown'
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM core_observation_candidate').fetchone()[0] == 0


def test_manual_reading_uses_only_prior_contiguous_quotes_and_keeps_each_original_slot(manual_env, monkeypatch):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    settings(env, 0, sampling_enabled=True)
    for hhmm, price in [('09:30', 16), ('09:35', 17), ('09:40', 18), ('09:45', 16.5)]:
        sample(env, hhmm + ':05', monkeypatch, {A_STOCK: price})
    result = call(env, 'GET', '/manual-session', params={'date': env.day})
    observations = [slot['items'][0]['observation'] for slot in result['slots'][:4]]
    above, inside = observations[2:]
    assert [item['tone'] for item in observations] == ['unknown', 'positive', 'positive', 'info']
    assert above['label'] == '越过前段采样高点'
    assert above['reference'] == {'low': 16, 'high': 17, 'basis': 'prior_samples',
        'state': 'above', 'from_slot': '09:30', 'to_slot': '09:35'}
    assert above['strength'] == '高于开盘和昨收' and above['step_pct'] == pytest.approx((18 / 17 - 1) * 100)
    assert inside['label'] == '区间内折返' and inside['reference']['high'] == 18
    assert '09:40' in inside['detail'] and inside['resistance'] is None
    initial = result['items'][0]['session_reading']
    assert initial['coverage'] == {'expected': 4, 'observed': 4, 'segments': 1}
    assert initial['sample_high'] == {'slot': '09:40', 'price': 18}
    assert initial['latest']['slot'] == '09:45'
    assert initial['latest']['tone'] == inside['tone']
    high_point = next(p for p in initial['points'] if p['slot'] == '09:40')
    assert (high_point['sample_roles'], high_point['verdict_label'], high_point['tone']) == (
        ['采样最高'], above['label'], above['tone'])
    for hhmm, price in [('10:00', 19), ('11:25', 17), ('13:00', 20)]:
        sample(env, hhmm + ':05', monkeypatch, {A_STOCK: price})
    result = call(env, 'GET', '/manual-session', params={'date': env.day})
    summary = result['items'][0]['session_reading']
    assert summary['coverage']['segments'] == 4
    assert summary['coverage']['expected'] > summary['coverage']['observed'] == 7
    assert summary['latest']['step_pct'] is None and summary['latest']['reference'] is None
    assert summary['latest']['tone'] == 'unknown'
    assert len(summary['points']) <= 6 and summary['points'] == sorted(summary['points'], key=lambda row: row['slot'])
    assert result['slots'][2]['items'][0]['observation'] == above
    assert len(env.source.calls) == 7


@pytest.mark.parametrize('price,history,expected', [
    (None, (), 'unknown'), (12, (), 'unknown'), (12, (12,), 'info'),
    (10.5, (11,), 'negative'), (9.5, (9,), 'positive'),
    (10.5, (12, 11), 'negative'), (11.5, (12, 11), 'info'),
])
def test_slot_conclusion_tone_is_independent_of_daily_change(price, history, expected):
    prior = [dict(price=p, slot='09:' + str(30 + 5 * i)) for i, p in enumerate(history)]
    observation = session.reading.describe_sample({'price': price, 'previous_close': 10,
        'change_pct': (price / 10 - 1) * 100 if price is not None else None}, {}, prior)
    assert observation['tone'] == expected


def test_path_summary_distinguishes_an_observed_recovery_from_a_gap_and_a_single_quote():
    def fact(slot, price, previous):
        return {'slot': slot, 'price': price, 'source_id': 'fuyao', 'previous_close': 10,
                'reading': {'previous_slot': previous, 'step_pct': 0 if previous else None,
                            'label': '留样', 'tone': 'unknown', 'detail': '留样'}}
    first = fact('09:30', 10, None)
    def checked_path(records):
        path = session.reading.describe_path(records)
        assert ''.join(part['text'] for part in path['path_parts']) == path['path_summary']
        return path
    assert '仅 09:30 一档' in checked_path([first])['path_summary']
    flat = checked_path([first, fact('09:35', 10, '09:30')])
    assert '均为 10.00' in flat['path_summary'] and flat['path_parts'][0]['tone'] == 'info'
    different_basis = dict(fact('09:35', 12, '09:30'), previous_close=11)
    for unassessed in ([], [first], [first, different_basis]):
        assert all('tone' not in part for part in checked_path(unassessed)['path_parts'])
    rows = [first, fact('09:35', 9, '09:30'), fact('09:40', 12, '09:35'), fact('09:45', 10, '09:40')]
    path = checked_path(rows)
    assert {'tone': 'positive', 'text': '随后回升至 09:40 的 12.00 元'} in path['path_parts']
    assert {'tone': 'info', 'text': '与首档持平'} in path['path_parts']
    assert '从高点退回采样区间中部' in path['path_summary'] and '与首档持平' in path['path_summary']
    later = fact('13:00', 12, None)
    down = checked_path(rows[:2])
    assert {'text': '随后回落至 09:35 的 9.00 元', 'tone': 'negative'} in down['path_parts']
    assert {'text': '比首档低 10.00%', 'tone': 'negative'} in down['path_parts']
    path = checked_path([*rows[:2], later])
    assert path['coverage']['segments'] == 2 and '13:00 又见采样高点' in path['path_summary']
    assert '随后回升' not in path['path_summary']
    assert {'text': '13:00 又见采样高点 12.00 元'} in path['path_parts']
    assert {'text': '比首档高 20.00%', 'tone': 'positive'} in path['path_parts']


def test_close_combines_official_board_raw_bar_and_comparable_samples():
    day = '2026-12-09'
    rows = [{'slot': slot, 'price': price, 'source_id': 'fuyao', 'previous_close': 10}
            for slot, price in [('09:35', 10.6), ('14:55', 9.9)]]
    close = {'price': 9.8, 'change_pct': -2, 'board_type': 'broken'}
    raw = {'open': 10.5, 'high': 11, 'low': 9.5, 'prev_close': 10}
    value = session._close_observation(day, rows, close, raw)
    assert '当日触及涨停、收盘未封住' in value['label'] and '高开低收' in value['label']
    assert ''.join(part['text'] for part in value['label_parts']) == value['label']
    assert [part['tone'] for part in value['label_parts']] == ['negative', 'positive', 'negative', 'negative']
    assert value['close_position_pct'] == pytest.approx(20)
    assert value['from_high_pct'] == pytest.approx((9.8 / 11 - 1) * 100)
    assert '收盘低于采样最低 9.90 元（14:55）' in value['detail']
    assert value['support'] is None and value['resistance'] is None
    other_basis = session._close_observation(day, rows, close, {**raw, 'prev_close': 9.95})
    assert '采样最低' not in other_basis['detail']
    invalid = session._close_observation(day, rows, close, {**raw, 'high': 9.4})
    assert invalid['close_position_pct'] is invalid['from_high_pct'] is None


def test_reading_uses_each_frozen_line_without_borrowing_earlier_prices():
    day = '2026-12-03'
    stamp = lambda hhmm: manual.timestamp(session._at(day, hhmm))
    support = {'annotation_id': 'support', 'price': 10, 'revision': 2, 'price_basis': 'none',
               'updated_at_ms': stamp('09:33'), 'frozen_at_ms': stamp('09:35')}
    resistance = {**support, 'annotation_id': 'resistance', 'price': 12}
    early = {'slot': '09:30', 'price': 9, 'previous_close': 10, 'source_id': 'fuyao', 'levels': {}}
    middle = {'slot': '09:35', 'price': 11, 'previous_close': 10, 'source_id': 'fuyao',
              'levels': {'support': support, 'resistance': resistance}}
    odd_anchor = {**early, 'previous_close': 8}
    reading = session._sample_observation(middle, odd_anchor)
    assert reading['direction'] == 'unknown' and reading['support']['state'] == 'above'
    raw = {'open': 11, 'low': 9, 'high': 13, 'prev_close': 10}
    close = {'price': 11}
    reading = session._close_observation(day, [early, middle], close, raw)
    assert reading['support']['state'] == 'above' and reading['resistance']['state'] == 'below'
    touch = {**middle, 'slot': '09:40', 'price': 10}
    at_pressure = {**middle, 'slot': '09:45', 'price': 12}
    reading = session._close_observation(day, [early, middle, touch, at_pressure], close, raw)
    assert reading['support']['state'] == 'bounced' and reading['support']['evidence_slot'] == '09:40'
    assert reading['resistance']['state'] == 'rejected' and reading['resistance']['evidence_slot'] == '09:45'


def test_three_slot_range_requires_a_continuous_comparable_reversal():
    day = '2026-12-03'
    frozen_at = manual.timestamp(session._at(day, '09:30'))
    line = {'annotation_id': 'support', 'price': 10, 'revision': 1, 'price_basis': 'none',
            'updated_at_ms': frozen_at - 60_000, 'frozen_at_ms': frozen_at}
    levels = {'support': line, 'resistance': {**line, 'annotation_id': 'resistance', 'price': 12}}
    first = {'slot': '09:30', 'price': 10.5, 'previous_close': 10, 'source_id': 'fuyao', 'levels': levels}
    second = {**first, 'slot': '09:35', 'price': 11.5}
    third = {**first, 'slot': '09:40', 'price': 11}
    reading = session._sample_observation(third, second, first)
    assert reading['within_levels'] and reading['oscillation_start_slot'] == '09:30'
    assert reading['direction'] == 'falling'
    for invalid in ({**first, 'price': None}, {**first, 'previous_close': 9}, {**first, 'source_id': 'other'},
                    {**first, 'levels': {**levels, 'support': {**line, 'revision': 2}}}):
        reading = session._sample_observation(third, second, invalid)
        assert reading['within_levels'] and reading['oscillation_start_slot'] is None
    assert session._sample_observation({**third, 'price': 11.8}, second, first)['oscillation_start_slot'] is None
    assert session._sample_observation({**third, 'slot': '13:00'},
        {**second, 'slot': '11:25'}, {**first, 'slot': '11:20'})['oscillation_start_slot'] is None
    raw = {'open': 10.5, 'high': 12, 'low': 10, 'prev_close': 10}
    assert session._close_observation(day, [first, second, third], {'price': 11}, raw)['range_held']
    assert not session._close_observation(day, [first, second, third], {'price': 11}, {**raw, 'high': 12.1})['range_held']
    assert not session._close_observation(day, [first, second, third], {'price': 11}, {**raw, 'prev_close': 9})['range_held']


def test_empty_pool_and_revocation_or_expired_batch_never_request(manual_env):
    env = manual_env
    settings(env, 0, sampling_enabled=True)
    set_clock(env, '09:30:05')
    assert sampling.tick_automatic(at=env.clock[0], monotonic=10, manual_mode=True) is None
    add_stock(env, A_STOCK, [], 0)
    set_clock(env, '09:35:05')
    first = sampling.tick_automatic(at=env.clock[0], monotonic=20, manual_mode=True)
    assert first
    settings(env, 1, sampling_enabled=False)
    assert tasks.claim_next('synthetic-manual-worker') is None
    settings(env, 2, sampling_enabled=True)
    set_clock(env, '09:40:03')
    second = sampling.tick_automatic(at=env.clock[0], monotonic=30, manual_mode=True)
    assert second
    set_clock(env, '09:40:21')
    assert tasks.claim_next('synthetic-manual-worker') is None and env.source.calls == []
    view = call(env, 'GET', '/manual-session', params={'date': env.day})
    assert [slot['status'] for slot in view['slots'][1:3]] == ['skipped', 'skipped']
    assert view['slots'][2]['coverage']['missing'] == 1


def test_100_stock_batch_and_explicit_capacity_no_auto_candidates(manual_env, monkeypatch):
    env = manual_env
    codes = [f'{600000 + i:06d}.SH' for i in range(101)]
    names(monkeypatch, codes)
    for revision, symbol in enumerate(codes[:100]):
        manual.add_stock({'instrument_id': symbol, 'group_ids': [], 'revision': revision})
    call(env, 'POST', '/manual-pool', expect=409, json={'instrument_id': codes[-1], 'group_ids': [], 'revision': 100})
    settings(env, 0, sampling_enabled=True)
    sample(env, '09:30:05', monkeypatch, {symbol: 16 for symbol in codes[:100]})
    assert len(env.source.calls) == 1
    assert len(env.source.calls[0]['params']['thscodes'].split(',')) == 100
    assert call(env, 'GET', '/manual-session', params={'date': env.day})['slots'][0]['coverage'] == {
        'expected': 100, 'observed': 100, 'missing': 0}


@pytest.fixture
def bell(isolated, monkeypatch):
    env = isolated
    env.client.app.include_router(router)
    names(monkeypatch, (A_STOCK, B_STOCK))
    monkeypatch.setattr(manual, 'now_china', lambda: env.clock[0])
    monkeypatch.setattr(core_auction, 'now_china', lambda: env.clock[0])
    env.clock[0] = NOW.replace(hour=9, minute=10)
    with core.connect() as connection:
        sampling.monitor._save(connection, sampling.CALENDAR_KEY, {'date': DAY, 'state': 'ready',
            'source_id': 'fuyao', 'days': [PREVIOUS, DAY], 'source_sha256': 'e' * 64})
    return env


@pytest.mark.parametrize('shared', [False, True])
def test_auction_independent_or_shared_has_single_daily_request_and_exact_frozen_groups(bell, shared, monkeypatch):
    env = bell
    monkeypatch.setattr(manual.monitor, '_head', lambda _connection: {'business_date': PREVIOUS})
    generation = 'market-synthetic-auction-basis'
    closing = {'date': PREVIOUS, 'generation': generation, 'published_at': PREVIOUS + 'T17:00:00+08:00',
        'quotes': {A_STOCK: {'open': 10, 'high': 10, 'low': 10, 'close': 10},
                   B_STOCK: {'open': 9.5, 'high': 10, 'low': 9.1, 'close': 10}},
        'pools': {'limit_up': {'state': 'observed', 'items': [{'instrument_id': A_STOCK, 'open_times': 0},
                                                            {'instrument_id': B_STOCK, 'open_times': 2}]},
                  'limit_break': {'state': 'observed', 'items': []}, 'limit_down': {'state': 'observed', 'items': []}},
        'conflicts': set()}
    monkeypatch.setattr(auction_reading, 'monitor_close_generations', lambda *_args: (generation,))
    monkeypatch.setattr(auction_reading, 'closing_data', lambda *_args, **_kwargs: closing)
    group = add_group(env, '收盘前组', 0)['groups'][0]
    add_stock(env, A_STOCK, [group['id']], 1)
    add_stock(env, B_STOCK, [], 2)
    settings(env, 0, auction_enabled=True)
    assert not call(env, 'GET', '/manual-settings')['sampling_enabled']
    with core.connect() as connection:
        receipt = sampling.monitor._json(connection, sampling.CALENDAR_KEY, {})
        sampling.monitor._save(connection, sampling.CALENDAR_KEY, {**receipt, 'date': PREVIOUS})
    preview = call(env, 'GET', '/manual-session', params={'date': DAY})
    preview_auction = preview['auction']
    assert preview['items'] == [] and preview_auction['preview'] is True
    assert preview_auction['items'][0]['auction']['previous_session']['label'] == '一字涨停'
    assert preview_auction['items'][1]['auction']['previous_session']['label'] == '分歧回封涨停'
    assert preview_auction['items'][1]['auction']['expectation']['reference_pct'] == 0
    assert preview_auction['items'][1]['auction']['comparison']['state'] == 'unknown'
    assert env.source.calls == []
    with core.connect() as connection:
        sampling.monitor._save(connection, sampling.CALENDAR_KEY, receipt)
    if shared:
        global_auction.update_config({'mode': 'daily', 'expected_revision': 0})
    env.clock[0] = NOW
    call(env, 'PATCH', f'/manual-groups/{group["id"]}', json={'name': '盘中改名', 'revision': 3})
    assert call(env, 'GET', '/manual-pool')['default_date'] == PREVIOUS
    scheduler = global_auction.tick if shared else core_auction.tick_automatic
    def revision():
        return call(env, 'GET', '/manual-session-revision', params={'date': DAY})['version']
    before = revision()
    assert scheduler(**({'manual_core': True} if shared else {'manual_mode': True}))
    pending = revision()
    assert pending != before
    job = tasks.claim_next('synthetic-core-auction-worker')
    worker.dispatch(job)
    assert revision() != pending
    assert core_auction.tick_automatic(manual_mode=True) is None
    paths = [path for path, params in env.source.calls]
    assert paths.count('/api/a-share/auction/snapshot') == 1
    assert ('/api/a-share/auction/short-term-benchmark' in paths) == shared
    view = call(env, 'GET', '/manual-session', params={'date': DAY})['auction']
    assert view['state'] == 'available' and view['groups'] == [group]
    assert view['coverage'] == {'expected': 2, 'observed': 2, 'missing': 0}
    assert all(item['auction']['scope_state'] == 'included' for item in view['items'])
    frozen = call(env, 'GET', '/manual-settings')['auction_scope']['last_frozen']
    assert frozen['shared'] == shared and frozen['included_ids'] == [A_STOCK, B_STOCK]
    assert frozen['outside_ids'] == []
    assert view['items'][0]['auction']['auction_pct'] == 10
    assert view['items'][0]['auction']['comparison']['label'] == '符合高开条件'
    assert view['items'][0]['auction']['previous_session']['date'] == PREVIOUS
    validate = core_auction._validated_auction
    with monkeypatch.context() as patch:
        def source_without_first(row):
            value = validate(row)
            value['quotes']['items'] = [q for q in value['quotes']['items'] if q['instrument_id'] != A_STOCK]
            return value
        patch.setattr(core_auction, '_validated_auction', source_without_first)
        missing = call(env, 'GET', '/manual-session', params={'date': DAY})['auction']['items'][0]['auction']
        assert missing['scope_state'] == 'included' and missing['state'] == 'unknown'
        assert '终态报价' in missing['reason'] and missing['auction_price'] is None
    closing['published_at'] = DAY + 'T09:25:00+08:00'
    late = call(env, 'GET', '/manual-session', params={'date': DAY})['auction']['items'][0]['auction']
    assert late['auction_pct'] == 10 and late['comparison']['state'] == 'unknown'
    assert late['previous_session']['state'] == 'unknown'
    closing['published_at'] = PREVIOUS + 'T17:00:00+08:00'
    closing['conflicts'].add(A_STOCK)
    conflict = call(env, 'GET', '/manual-session', params={'date': DAY})['auction']['items'][0]['auction']
    assert conflict['previous_session']['state'] == 'unknown'
    assert conflict['expectation']['label'] == '昨收强弱分界'
    assert call(env, 'GET', '/manual-pool')['default_date'] == DAY
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM market_auction_capture').fetchone()[0] == 1

    # A retained terminal alone supplies an original group even if minute sampling was disabled.
    env.clock[0] = NOW.replace(hour=17)
    current = {'date': DAY, 'generation': 'market-test-close', 'published_at': DAY + 'T16:00:00+08:00',
               'boards': {}, 'conflicts': set(), 'all_pools_complete': False, 'quotes': {
                   A_STOCK: {'instrument_id': A_STOCK, 'date': DAY, 'source': 'fuyao', 'price_basis': 'none',
                             'currency': 'CNY', 'open': 11, 'high': 11, 'low': 10.2, 'prev_close': 10,
                             'close': 10.2, 'latest_price': 10.2, 'change_pct': 2}}}
    monkeypatch.setattr(session, 'monitor_close_generations', lambda *_args: ('market-test-close',))
    monkeypatch.setattr(session, 'read_monitor_close', lambda _day, generations, **_opts: current if generations else None)
    after = call(env, 'GET', '/manual-session', params={'date': DAY})
    pair = next(r for r in after['items'] if r['instrument_id'] == A_STOCK)['close_observation']['auction_to_close']
    assert pair['change_pp'] == -8 and pair['close_pct'] == 2
    assert pair['auction_snapshot_id'] == view['source_snapshot_id'] and pair['close_generation'] == current['generation']
    assert '竞价溢价回吐 8.00 个百分点' in pair['detail']
    assert all(r['coverage']['observed_slots'] == 0 for r in after['summary']['groups'])
    assert 'auction_to_close' not in next(r for r in after['items'] if r['instrument_id'] == B_STOCK)['close_observation']


@pytest.mark.parametrize(('opening', 'close', 'wording'), (
    (9.50, 9.07, '竞价溢价回吐 4.82 个百分点'), (8.00, 8.50, '低开后跌幅收窄'),
    (8.00, 9.00, '低开后收涨'), (8, 7.5, '低开后跌幅扩大'), (9.5, 8.93, '高开后收平'),
    (9.50, 8.50, '高开后收跌'), (8.93, 9.5, '平开后收涨'), (9, 9, '收盘与竞价终态持平')))
def test_auction_to_close_uses_validated_raw_prices_and_common_previous_close(opening, close, wording):
    auction = {'state': 'observed', 'scope_state': 'included', 'auction_price': opening, 'pre_close_price': 8.93}
    raw = {'date': DAY, 'instrument_id': A_STOCK, 'source': 'fuyao', 'price_basis': 'none',
           'currency': 'CNY', 'open': opening, 'close': close, 'prev_close': 8.93}
    def compare(daily=raw, actual=auction):
        bundle = {'date': DAY, 'generation': 'market-close', 'quotes': {A_STOCK: daily}}
        return auction_reading.close_comparison(DAY, A_STOCK, actual, 'auction-test', bundle)
    link = compare()
    assert wording in link['verdict']
    assert wording in link['detail'] and link['change_pp'] == pytest.approx((close-opening) * 100 / 8.93)
    for mismatch in ({'date': PREVIOUS}, {'instrument_id': B_STOCK}, {'source': 'other'}, {'price_basis': 'forward'},
                     {'currency': 'USD'}, {'open': opening+.01}, {'prev_close': 9.01}, {'prev_close': None},
                     {'close': close+.001}):
        assert compare({**raw, **mismatch}) is None
    assert compare(actual={**auction, 'scope_state': 'outside'}) is None
    assert compare(actual={**auction, 'state': 'unknown'}) is None


@pytest.mark.parametrize(('change', 'price', 'state'), (
    (0.9, 10.09, 'below'), (1, 10.1, 'within'), (3, 10.3, 'within'), (3.1, 10.31, 'above'),
    (0.99, 10.1, 'unknown'), (3.01, 10.3, 'unknown'), (2.99, 10.31, 'unknown'),
))
def test_manual_auction_compares_existing_frozen_range_with_price_basis(change, price, state):
    shape = {'state': 'one_price', 'close': 10, 'source_id': 'market-test'}
    plan = {'plan_id': 'fixture-plan', 'basis_close': 10, 'action_coverage_verified': True,
            'source': {'market_snapshot_id': 'market-test'}, 'opening_reference': {
                'state': 'historical_reference', 'lower_pct': 1, 'upper_pct': 3, 'sample_count': 5}}
    quote = {'state': 'observed', 'auction_pct': change, 'auction_price': price, 'pre_close_price': 10}
    expected, comparison = auction_reading._compare(shape, plan, quote, 'market-test')
    assert expected['kind'] == 'range' and comparison['state'] == state
    if state == 'unknown':
        assert '跨越参考区间边界' in comparison['reason']
    assert auction_reading._compare(shape, plan, {**quote, 'pre_close_price': 9.95}, 'market-test')[1]['state'] == 'unknown'
    assert auction_reading._compare(shape, plan, quote, 'market-different')[1]['state'] == 'unknown'


@pytest.mark.parametrize(('price', 'change', 'state'), (
    (10, 0.01, 'flat'), (10, -0.01, 'flat'), (10.01, 0.05, 'within'),
    (9.99, -0.05, 'below'), (10.20, -2, 'unknown'), (9.80, 2, 'unknown'),
    (0, 0.01, 'unknown'), (10.001, 0.01, 'unknown'),
))
def test_manual_auction_uses_cents_for_direction(price, change, state):
    shape = {'state': 'one_price', 'close': 10, 'source_id': 'market-test'}
    quote = {'state': 'observed', 'auction_pct': change, 'auction_price': price, 'pre_close_price': 10}
    _, comparison = auction_reading._compare(shape, None, quote, None)
    assert comparison['state'] == state


@pytest.mark.parametrize(('opening', 'close'), ((10.01, 10), (9.99, 10.01), (8.99, 10), (9.99, 8.99)))
def test_manual_auction_inconsistent_ohlc_keeps_only_verified_seal(opening, close):
    closing = {'generation': 'market-test', 'published_at': PREVIOUS + 'T17:00:00+08:00'}
    quote = {'open': opening, 'high': 10, 'low': 9, 'close': close}
    shape = auction_reading._shape(PREVIOUS, closing, quote, {'open_times': 3}, 'sealed')
    assert shape['state'] == 'sealed' and shape['label'] == '收盘涨停'
    assert shape['ohlc_verified'] is False and all(shape[key] is None for key in ('open', 'high', 'low'))


def test_next_auction_research_reads_official_close_without_terminal_or_next_calendar(bell, monkeypatch):
    env = bell
    generation = 'market-synthetic-next-session'
    monkeypatch.setattr(manual.monitor, '_head', lambda _connection: {'business_date': PREVIOUS})
    monkeypatch.setattr(auction_reading, 'monitor_close_generations', lambda _c, day, _head: (generation,) if day == PREVIOUS else ())
    closing = {'date': PREVIOUS, 'generation': generation, 'published_at': PREVIOUS + 'T17:00:00+08:00',
               'quotes': {A_STOCK: {'open': 10.05, 'high': 10.6, 'low': 10, 'close': 10.5,
                                    'prev_close': 10, 'change_pct': 5}}, 'conflicts': set(),
               'pools': {kind: {'state': 'observed', 'items': []} for kind in ('limit_up', 'limit_break', 'limit_down')}}
    monkeypatch.setattr(auction_reading, 'closing_data', lambda *_args, **_kwargs: closing)
    add_stock(env, A_STOCK, [], 0)
    settings(env, 0, auction_enabled=True)
    with core.connect() as connection:
        receipt = sampling.monitor._json(connection, sampling.CALENDAR_KEY, {})
        sampling.monitor._save(connection, sampling.CALENDAR_KEY, {**receipt, 'date': PREVIOUS, 'days': [PREVIOUS]})
    for selected, state in ((PREVIOUS, 'disabled'), (DAY, 'waiting')):
        view = call(env, 'GET', '/manual-session', params={'date': selected})['auction']
        assert view['state'] == state and not view['items']
        research = view['next_reference']
        assert research['state'] == 'ready' and research['basis_date'] == PREVIOUS and research['target_date'] is None
        row = research['items'][0]['auction']
        assert row['previous_session']['label'] == '大涨'
        assert row['expectation']['reference_price'] == 10.5
        assert row['expectation']['strength_reference_price'] == 10.6
        assert row['comparison']['state'] == 'unknown' and 'auction_pct' not in row
    with core.connect() as connection:
        sampling.monitor._save(connection, sampling.CALENDAR_KEY, receipt)
    after = call(env, 'GET', '/manual-session', params={'date': PREVIOUS})['auction']
    assert after['next_reference']['target_date'] == DAY and not after['items']
    assert env.source.calls == []


@pytest.mark.parametrize(('state', 'price', 'outcome'), (
    ('large_gain', 10, 'flat'), ('large_gain', 10.03, 'within'), ('large_gain', 10.51, 'above'),
    ('broken', 9.75, 'within'), ('broken', 9.49, 'below'), ('broken', 10.01, 'above'),
))
def test_manual_auction_directional_tiers_use_distinct_verified_raw_extremes(state, price, outcome):
    shape = {'state': state, 'ohlc_verified': True, 'close': 10, 'low': 9.5, 'high': 10.5, 'source_id': 'market-test'}
    quote = {'state': 'observed', 'auction_pct': (price / 10 - 1) * 100, 'auction_price': price, 'pre_close_price': 10}
    reference, comparison = auction_reading._compare(shape, None, quote, None)
    assert reference['reference_operator'] == ('<' if state == 'broken' else '>')
    assert reference['strength_reference_price'] == (9.5 if state == 'broken' else 10.5)
    assert comparison['state'] == outcome


def test_manual_auction_no_direction_is_price_context_and_volume_shape_retains_its_condition():
    shape = {'state': 'none', 'close': 10, 'source_id': 'market-test'}
    quote = {'state': 'observed', 'auction_pct': 2, 'auction_price': 10.2, 'pre_close_price': 10}
    reference, comparison = auction_reading._compare(shape, None, quote, None)
    assert reference['reference_operator'] is None and comparison['state'] == 'unknown'
    assert '仅可对照昨收' == comparison['label'] and '10.20 元高于前收 10.00 元' in comparison['reason']
    reference, comparison = auction_reading._compare(
        {**shape, 'state': 'sealed', 'board_state': 'sealed', 'volume_ratio_previous': 1.6},
        None, quote, None)
    assert '放量封板' in reference['reason'] and comparison['state'] == 'within'


def test_manual_auction_uses_verified_volume_and_exact_opening_path_for_board_labels():
    closing = {'generation': 'market-test', 'published_at': PREVIOUS + 'T17:00:00+08:00'}
    quote = {'open': 9.5, 'high': 10, 'low': 9.4, 'close': 10, 'volume_ratio_previous': 1.5}
    event = {'open_times': 3, 'first_limit_time': '10:30:02', 'last_limit_time': '14:39:09'}
    shape = auction_reading._shape(PREVIOUS, closing, quote, event, 'sealed')
    assert shape['label'] == '反复开板后回封（烂板观察） · 放量板'
    assert shape['first_limit_time'] == '10:30:02' and shape['last_limit_time'] == '14:39:09'
    shape = auction_reading._shape(PREVIOUS, closing, {**quote, 'volume_ratio_previous': None},
                                   {**event, 'last_seal_time': '14:40:09'}, 'sealed')
    assert shape['label'] == '分歧回封涨停'
    shape = auction_reading._shape(PREVIOUS, closing, {**quote, 'prev_close': 9.8, 'change_pct': 2.04}, {}, 'unknown')
    assert shape['label'] == '上涨收盘 · 板况待核' and shape['board_state'] == 'unknown'


def test_manual_pool_keeps_prior_samples_until_next_verified_market_open(manual_env, monkeypatch):
    env = manual_env
    add_stock(env, A_STOCK, [], 0)
    settings(env, 0, sampling_enabled=True)
    sample(env, '09:30:05', monkeypatch, {A_STOCK: 17})
    today = env.market.days[env.market.days.index(env.day) + 1]
    env.clock[0] = datetime.fromisoformat(today + 'T00:00:00').replace(tzinfo=manual.CHINA)
    pool = call(env, 'GET', '/manual-pool')
    assert pool['today'] == today and pool['default_date'] == env.day
    env.clock[0] = env.clock[0].replace(hour=9, minute=30)
    assert call(env, 'GET', '/manual-pool')['default_date'] == today
    old = call(env, 'GET', '/manual-session', params={'date': env.day})
    assert old['items'][0]['price'] == 17
    assert len(env.source.calls) == 1


def test_auction_revoked_before_worker_no_replay(bell):
    env = bell
    add_stock(env, A_STOCK, [], 0)
    settings(env, 0, auction_enabled=True)
    env.clock[0] = NOW
    assert core_auction.tick_automatic(manual_mode=True)
    settings(env, 1, auction_enabled=False)
    assert tasks.claim_next('synthetic-core-auction-worker') is None
    assert not env.source.calls
    assert core_auction.tick_automatic(manual_mode=True) is None


def test_only_verified_v2_suggestion_and_one_transaction_to_adopt(manual_env, monkeypatch):
    env = manual_env
    point = pool_frame(DAYS[1], '1000', {('concept', '华为合成测试'): ([A, B, D], [A, B], 5)})
    day = DAYS[1]
    source_row = {'snapshot_id': point['point']['snapshot_id'], 'content_sha256': 'a' * 64}
    hit = [False]
    def next_frame(*_args):
        if not hit[0]:
            hit[0] = True
            return day, sources.SLOTS.index('1000'), '1000', source_row
        return None
    monkeypatch.setattr(mainline, '_next', next_frame)
    monkeypatch.setattr(mainline, '_same_source', lambda *_: True)
    monkeypatch.setattr(sources, 'capture_frame', lambda *_: point)
    assert mainline.step(today=day)
    env.clock[0] = datetime.fromisoformat(point['point']['available_at']) + timedelta(seconds=1)
    collected = call(env, 'GET', '/manual-suggestions', params={'date': day})['items']
    assert len(collected) == 1 and collected[0]['name'] == '华为合成测试'
    assert not call(env, 'GET', '/manual-suggestions', params={'date': day, 'cutoff': '10:00'})['items']
    later = call(env, 'GET', '/manual-suggestions', params={'date': day, 'cutoff': '10:45'})
    assert later['cutoff'] == '10:45' and later['items'] == collected
    call(env, 'GET', '/manual-suggestions', expect=422, params={'date': day, 'cutoff': '10:70'})
    suggestion = collected[0]
    adopt = {'date': day, 'suggestion_id': suggestion['id'], 'name': '初期观察组',
             'instrument_ids': [suggestion['members'][0]['instrument_id']], 'revision': 0}
    call(env, 'POST', '/manual-suggestions/adopt', expect=409, json={**adopt, 'cutoff': '10:00'})
    call(env, 'POST', '/manual-suggestions/adopt', expect=422, json={**adopt, 'instrument_ids': ['600000.SH']})
    assert call(env, 'GET', '/manual-pool')['revision'] == 0
    pool = call(env, 'POST', '/manual-suggestions/adopt', json={**adopt, 'cutoff': '10:45'})
    assert pool['revision'] == 1 and len(pool['items']) == len(pool['groups']) == 1
    assert pool['items'][0]['group_ids'] == [pool['groups'][0]['id']]
    assert pool['groups'][0]['origin']['source_id'] == source_row['snapshot_id']
    call(env, 'POST', '/manual-suggestions/adopt', expect=409, json=adopt)
    assert call(env, 'GET', '/manual-suggestions', params={'date': day})['items'] == []
    config = call(env, 'GET', '/manual-settings')
    assert not config['sampling_enabled'] and not config['auction_enabled']
    assert not env.source.calls


def test_legacy_mutations_closed_but_reads_preserved(manual_env):
    env = manual_env
    for path in ('/pool', '/sampling/settings', '/auction/settings', '/discovery'):
        call(env, 'GET', path)
    for method, path in (('POST', '/pool'), ('POST', '/discovery/old/accept'),
                         ('PUT', '/auction/settings'), ('PUT', '/sampling/settings'), ('POST', '/sampling/prepare')):
        call(env, method, path, expect=410, json={})
    assert not env.source.calls


def test_shared_auction_reports_full_global_scope_without_second_source_request(bell, monkeypatch):
    env = bell
    names(monkeypatch, (C_STOCK,))
    add_stock(env, C_STOCK, [], 0)
    settings(env, 0, auction_enabled=True)
    with core.connect() as connection:
        connection.executemany('''INSERT INTO watchlist_item(instrument_id,source_kind,source_name,
            added_business_date,event_basis_json,created_at_ms) VALUES(?,'stock','合成自选',?,'{}',?)''',
            [(f'{600100 + i:06d}.SH', PREVIOUS, manual.timestamp()) for i in range(100)])
    global_auction.update_config({'mode': 'daily', 'expected_revision': 0})
    env.clock[0] = NOW
    assert global_auction.tick(manual_core=True)
    worker.dispatch(tasks.claim_next('synthetic-global-auction-worker'))
    view = call(env, 'GET', '/manual-session', params={'date': DAY})['auction']
    assert view['state'] == 'partial'
    assert view['coverage'] == {'expected': 1, 'observed': 0, 'missing': 1}
    assert '原冻结范围优先' in view['items'][0]['auction']['reason']
    assert view['items'][0]['auction']['scope_state'] == 'outside'
    # The following day's setup still exposes the last actual scope, dated and independent of current mode.
    env.clock[0] += timedelta(days=1)
    scope = call(env, 'GET', '/manual-settings')['auction_scope']
    assert scope == {'mode': 'shared', 'capacity': 100, 'last_frozen': {
        'date': DAY, 'shared': True, 'capacity': 100, 'global_count': 100, 'spare_before_core': 0,
        'included_ids': [], 'outside_ids': [C_STOCK]}}
    assert view['items'][0]['auction']['auction_price'] is None
    quote_requests = [params for path, params in env.source.calls if path.endswith('/auction/snapshot')]
    assert len(quote_requests) == 1 and C_STOCK not in quote_requests[0]['thscodes']


def test_upgrade_preserves_populated_legacy_archive_and_its_constraint():
    from pathlib import Path
    import sqlite3

    root = Path(__file__).resolve().parents[1] / 'app' / 'migrations'
    with sqlite3.connect(':memory:') as connection:
        connection.execute('PRAGMA foreign_keys=ON')
        connection.execute('PRAGMA recursive_triggers=ON')
        connection.execute('PRAGMA busy_timeout=10000')
        for migration in sorted(root.glob('0[0-5][0-9]_*.sql')):
            if migration.name >= '054':
                continue
            body = '\n'.join(line for line in migration.read_text().splitlines()
                if not line.strip().upper().startswith('PRAGMA ') and line.strip().upper() not in ('BEGIN;', 'BEGIN IMMEDIATE;', 'COMMIT;'))
            connection.executescript('BEGIN IMMEDIATE;\n' + body + '\nCOMMIT;')
        connection.execute("""INSERT INTO job(job_id,request_key,logical_key,kind,parameters_json,parameters_hash,status,created_at_ms)
            VALUES('j','req','logical','source_check','{}',?,'succeeded',1)""", ('a' * 64,))
        connection.execute("""INSERT INTO core_observation_sample_batch VALUES('b','j',?,'09:30',1000,21000,1,5,'succeeded','{}',2000,NULL)""",
            (DAY,))
        connection.execute("INSERT INTO core_observation_sample VALUES('sample','b',?,1000,1500,NULL,'{}','{}',2000)", (A_STOCK,))
        original = connection.execute('SELECT * FROM core_observation_sample_batch').fetchone()
        connection.executescript('BEGIN IMMEDIATE;\n' + (root / '054_core_observation_manual.sql').read_text() + '\nCOMMIT;')
        upgraded = connection.execute('SELECT * FROM core_observation_sample_batch').fetchone()
        assert upgraded == (*original, sampling.VERSION)
        assert not connection.execute('PRAGMA foreign_key_check').fetchall()
        assert connection.execute('SELECT instrument_id FROM core_observation_sample').fetchone()[0] == A_STOCK
        assert manual.config(connection)['sampling_enabled'] is False and manual.pool(connection)['items'] == []
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute("UPDATE core_observation_sample SET quote_json='[]'")
        assert connection.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
