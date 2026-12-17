"""Synthetic closing evidence. Never open a published market, task or live settings."""
from copy import deepcopy

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.core import connect
from app.routers import platform
from app.services import ladder_topic_adjustment as editor, market_ladder as ladder
from app.services import market_node_replay as replay, market_node_topics as topics, review_themes as review
from app.services import market_mainline_synthesis as synthesis, task_service, market_service
from test_market_ladder import market as ladder_market, A, B, C, OTHER, TODAY, DAYS as MARKET_DAYS
from test_market_node_replay import market as node_market, NODE, PREVIOUS, FIRST, OLD_A, OLD_B
from test_market_mainline_synthesis import row, build, all_groups, assert_partition
from test_platform import isolated
from test_review_themes import scene, roster, DAYS
from test_review_theme_sources import close as closing_frame

TITLE = 'Nova概念'
KEY = 'exact:' + TITLE
SOURCE = 'Nova拟IPO+行业样本+智能硬件'
PREV, DAY, AFTER = DAYS
STAMP = 1_800_000_000_000


def ids(group):
    values = [member['instrument_id'] for member in group['members']]
    assert group['count'] == len(values) == len(set(values))
    return set(values)


def test_exact_ipo_concept_same_observation_with_secondary_tags_and_no_catalogue_inference():
    rows = [row(1, TITLE), row(2, SOURCE, 2), row(3, '行业样本+'+TITLE), row(4, 'Nova拟IPO＋'+TITLE)]
    source = deepcopy(rows)
    data = build(rows)
    group, = data['groups']
    assert group['key'] == KEY and group['grouping_rule'] == 'same-day-ipo-concept-v1'
    assert ids(group) == {rows[i]['instrument_id'] for i in (0, 1, 3)}
    related = next(g for g in data['related_groups'] if g['key'] == KEY)
    assert related['grouping_rule'] == group['grouping_rule']
    assert ids(related) == {r['instrument_id'] for r in rows}
    assert group['members'][0]['matched_tags'] == ['Nova拟IPO']
    assert group['members'][0]['source_reason'] == SOURCE
    assert_partition(data, [r['instrument_id'] for r in rows])
    assert rows == source and build(list(reversed(rows))) == data
    for invalidate in ('date', 'volume', 'confirmation'):
        bad = row(5, TITLE)
        if invalidate == 'date':
            bad['date'] = '2026-01-06'
        elif invalidate == 'volume':
            bad['volume'] = 0
        else:
            bad['limit_up_state'] = False
        lone = row(2, SOURCE, 2)
        lone['topics'] = [{'name': TITLE}]
        assert not all_groups(build([lone, bad]))
    assert synthesis.classify_source_reason(SOURCE)[0][1] == 'Nova拟IPO'


@pytest.mark.parametrize('reason', [
    'Nova2拟IPO', 'nova拟IPO', 'Nova拟IPO受益', '疑似Nova拟IPO', 'Nova拟IPO+不涉及Nova概念',
    'Nova拟IPO+否认Nova投资', 'Nova', 'Nova概念股', '非Nova拟IPO', 'Nova 拟IPO', 'NovaIPO',
])
def test_event_alias_never_substring_matches_or_uses_conflicting_context(reason):
    data = build([row(1, TITLE), row(2, TITLE), row(3, reason)])
    assert ids(next(g for g in all_groups(data) if g['key'] == KEY)) == {'000001.SH', '000002.SH'}
    assert not any(g['key'] == KEY for g in data['related_groups'])


def test_manual_deduplicates_confirmed_reason_while_distinguishing_kinds_and_provider_ids():
    rows = [row(1, TITLE), row(2, SOURCE), row(3, '样本+'+TITLE), row(4), row(5), row(6)]
    manual = topics.manual_topic(TITLE)
    overrides = {rows[1]['instrument_id']: manual, rows[3]['instrument_id']: topics.manual_topic(TITLE, 'industry'),
                 rows[4]['instrument_id']: dict(manual, topic_id='archive:concept:x'),
                 rows[5]['instrument_id']: dict(manual, topic_id='archive:concept:y')}
    data = build(rows, overrides=overrides)
    groups = {g['key']: g for g in all_groups(data)}
    assert set(groups) == {KEY, overrides[rows[3]['instrument_id']]['topic_id'], 'archive:concept:x', 'archive:concept:y'}
    assert ids(groups[KEY]) == {'000001.SH', '000002.SH'}
    related, = data['related_groups']
    assert ids(related) == {'000001.SH', '000002.SH', '000003.SH'}
    assert related['manual_count'] == 1 and related['labels'] == [TITLE]
    assert data['coverage']['manual_count'] == 4
    assert_partition(data, [r['instrument_id'] for r in rows])


def test_dated_edit_over_weekend_override_rename_revoke_and_revalidate_reads(isolated, monkeypatch):
    clock = iter([STAMP, STAMP+1, STAMP+2, STAMP+3])
    monkeypatch.setattr(topics, 'now_ms', lambda: next(clock))

    def receipt():
        return task_service.task_activity(observation_date=DAY)['read_revisions']['dates'][DAY]

    def effective():
        return topics.effective_placements(topics.read_display_candidates(DAY, PREV), DAY, PREV, {A: 2}, {A: 1})
    assert receipt()['prior_node_topics'] is None
    origin = topics.save_override(PREV, A, topics.manual_topic('样本甲'), expected_revision=None)['override']
    proof = receipt()
    assert proof['prior_node_topics'] and proof['node_topics'] is None
    assert effective() == {A: {**origin, 'source_date': PREV, 'effective_date': DAY, 'inherited': True,
                               'recorded_at_ms': STAMP}}
    assert topics.read_overrides(DAY) == {} and topics.read_display_candidates(AFTER, DAY) == {}
    renamed = topics.save_override(PREV, A, topics.manual_topic('样本乙'), expected_revision=origin['revision'])['override']
    assert effective()[A]['name'] == '样本乙' and effective()[A]['recorded_at_ms'] == STAMP+1
    assert receipt()['prior_node_topics'] != proof['prior_node_topics']
    direct = topics.save_override(DAY, A, topics.manual_topic('样本丙'), expected_revision=None)['override']
    assert not effective()[A]['inherited'] and effective()[A]['name'] == '样本丙'
    topics.save_override(AFTER, A, topics.manual_topic('后日样本'), expected_revision=None)
    assert effective()[A]['name'] == '样本丙' and topics.read_overrides(PREV) == {A: renamed}
    topics.save_override(DAY, A, None, expected_revision=direct['revision'])
    assert effective()[A]['revision'] == renamed['revision']
    topics.save_override(PREV, A, None, expected_revision=renamed['revision'])
    assert effective() == {} and receipt()['prior_node_topics'] is None


@pytest.mark.parametrize(('prior', 'current'), [(1, 1), (1, 3), (None, 2), (1, None), (False, 1), (1, False), (0, 1)])
def test_inheritance_requires_positive_verified_board_heights(prior, current):
    candidate = {A: dict(source_date=PREV, effective_date=DAY)}
    assert not topics.effective_placements(candidate, DAY, PREV, {A: current}, {A: prior})
    assert not topics.effective_placements(candidate, DAY, None, {A: 2}, {A: 1})
    assert not topics.effective_placements(candidate, AFTER, DAY, {A: 2}, {A: 1})


def test_ladder_editor_only_current_day_has_a_writable_revision_and_no_member_changes(ladder_market, isolated, monkeypatch):
    m = ladder_market
    previous = MARKET_DAYS[-2]
    events = m.ref['_supplement']['annual_pools']
    today = events[TODAY]['items']
    next(r for r in today if r['thscode'] == OTHER).update(continue_day_cnt=2, limit_up_reason=SOURCE)
    today[0]['limit_up_reason'] = TITLE
    today[1]['limit_up_reason'] = '机械元件+' + TITLE
    before = deepcopy(m.local)
    def read():
        return ladder.read_ladder(m, m.status(), TODAY, m.ref, m.rows(), {}, display_placements=True)
    raw = read()
    saved = topics.save_override(previous, OTHER, topics.manual_topic(TITLE), expected_revision=None)['override']
    data = read()
    by_id = {r['instrument_id']: r for r in data['items']}
    assert by_id[OTHER]['manual_override']['inherited'] and by_id[OTHER]['reason'] == SOURCE
    assert not by_id[OTHER]['topics'] and m.local == before and data['theme_counts'] == raw['theme_counts']
    assert not any('manual_override' in r for r in (*data['failed_items'], *data['rebound_items']))
    assert not any('manual_override' in r for r in ladder.read_ladder(m, m.status(), TODAY, m.ref, m.rows(), {})['items'])
    node = dict(attribution_candidates=[], topic_ladders={'items': []})
    projection = lambda day: editor._projection(day, read(), node, topics.read_overrides(day))
    monkeypatch.setattr(editor, 'read_adjustments', projection)
    selected = next(r for r in projection(TODAY)['stocks'] if r['instrument_id'] == OTHER)
    assert selected['override'] is None and selected['effective_override']['revision'] == saved['revision']
    assert selected['automatic']['name'] == TITLE
    payload = dict(date=TODAY, instrument_id=OTHER, topic_id=None, name='同日新方向', kind='industry', expected_revision=None)
    direct = editor.write_adjustment(payload)['override']
    with pytest.raises(HTTPException) as stale:
        editor._projection(TODAY, data, node, topics.read_overrides(TODAY))
    assert stale.value.status_code == 409
    assert next(r for r in read()['items'] if r['instrument_id'] == OTHER)['manual_override']['name'] == '同日新方向'
    editor.write_adjustment(dict(payload, name=None, kind=None, expected_revision=direct['revision']))
    assert read() == data
    m.history[OTHER][-2]['volume'] = 0
    assert 'manual_override' not in next(r for r in read()['items'] if r['instrument_id'] == OTHER)
    m.history[OTHER][-2]['volume'] = 100
    topics.save_override(previous, OTHER, None, expected_revision=saved['revision'])
    assert read() == raw


def test_only_presentation_route_opts_into_derived_placements(ladder_market, isolated, monkeypatch):
    m = ladder_market
    events = m.ref['_supplement']['annual_pools'][TODAY]['items']
    next(r for r in events if r['thscode'] == OTHER).update(continue_day_cnt=2, limit_up_reason=SOURCE)
    monkeypatch.setattr(market_service, 'panel', lambda day, **_: (m, m.status(), day, m.ref, m.rows()))
    monkeypatch.setattr(market_service, 'prior_ladder_feedback', lambda *args, **kwargs: [])
    monkeypatch.setattr(market_service, 'data_coverage', lambda *args: {'notice': 'fixture'})
    app = FastAPI()
    app.include_router(platform.router)

    def subject(data):
        return next(r for r in data['items'] if r['instrument_id'] == OTHER)

    with TestClient(app) as client:
        def read():
            response = client.get('/api/v1/market/ladder', params={'date': TODAY})
            assert response.status_code == 200
            return response.json()
        before = read()
        saved = topics.save_override(MARKET_DAYS[-2], OTHER, topics.manual_topic(TITLE), expected_revision=None)
        local = read()
        assert local['topic_adjustments_enabled'] and subject(local)['manual_override']['inherited']
        assert 'manual_override' not in subject(market_service.market_page('ladder', TODAY))
        with monkeypatch.context() as public:
            public.setenv('SHIXU_TOPIC_ADJUSTMENTS_ENABLED', '0')
            reply = read()
            assert reply['topic_adjustments_enabled'] is False
            public_label = {**topics.manual_topic(TITLE), 'read_only': True, 'inherited': True,
                            'source_date': MARKET_DAYS[-2], 'effective_date': TODAY}
            assert subject(reply)['manual_override'] == public_label
            members = [member for g in all_groups(reply['system_mainlines']) for member in g['members']]
            assert next(r for r in members if r['instrument_id'] == OTHER)['manual_override'] == public_label
            assert saved['override']['revision'] not in str(reply) and 'recorded_at_ms' not in str(reply)
            path = '/api/v1/market/ladder/topic-adjustments'
            assert client.get(path, params={'date': TODAY}).status_code == 403
            assert client.post(path, json={'date': TODAY}).status_code == 403
        assert subject(read()) == subject(local)
        topics.save_override(MARKET_DAYS[-2], OTHER, None, expected_revision=saved['override']['revision'])
        assert subject(read()) == subject(before)


def test_verified_close_keeps_source_and_only_projects_manual_to_the_human_view(isolated, monkeypatch):
    _, frame, point, selected, seals = closing_frame()
    symbol, = seals
    date = point['date']
    body = dict(point=point, state='available', coverage={'amount_ok': True}, source={})
    original = deepcopy((frame, body, selected))
    with connect() as db:
        db.execute('PRAGMA query_only=ON')
        def read(**options):
            return review.build(db, frame, body, roster(), lambda: selected, **options)

        raw = read()
        assert raw['state'] != 'unavailable'
        saved = topics.save_override(date, symbol, topics.manual_topic('手工样本'), expected_revision=None)['override']
        human = read(display_placements=True)
        assert human['items'] == raw['items'] and read() == raw
        group = next(item for item in human['display_items'] if item['name'] == '手工样本')
        chosen, = group['branches'][0]['stocks']
        assert chosen['reason'] == '商业航天' and chosen['manual_override']['effective_date'] == date
        with monkeypatch.context() as public:
            public.setenv('SHIXU_TOPIC_ADJUSTMENTS_ENABLED', '0')
            reply = read(display_placements=True)
            assert saved['revision'] not in str(reply) and 'recorded_at_ms' not in str(reply)
            assert reply['items'] == raw['items']
            public_group = next(item for item in reply['display_items'] if item['name'] == '手工样本')
            assert public_group['branches'][0]['stocks'][0]['manual_override'] == {
                **topics.manual_topic('手工样本'), 'read_only': True, 'inherited': False,
                'source_date': date, 'effective_date': date}
        assert read(display_placements=True) == human
        topics.save_override(date, symbol, None, expected_revision=saved['revision'])
        assert read(display_placements=True) == raw
    assert (frame, body, selected) == original


def test_node_carry_is_display_only_even_with_feedback_and_guarded_cached_reads(node_market, isolated, monkeypatch, tmp_path):
    from app.services import pane_read_cache
    monkeypatch.setattr(pane_read_cache, '_root', lambda: tmp_path)
    monkeypatch.setattr(replay, 'snapshot_evidence', lambda *_args: ('proof',))
    for code in (OLD_A, OLD_B, FIRST):
        topics.save_override(PREVIOUS, code, topics.manual_topic('前日方向'), expected_revision=None)
    monkeypatch.setattr(replay, 'read_display_candidates', topics.read_display_candidates)
    candidate = topics.read_display_candidates(NODE, PREVIOUS)[OLD_B]
    read = replay.read_nodes.__wrapped__
    projected = read(NODE, market=node_market)
    stock, = projected['topic_ladders']['stocks']
    assert stock['instrument_id'] == OLD_B and stock['manual_override'] == candidate
    assert read(NODE, '2026-11-05', market=node_market)['topic_ladders'] == projected['topic_ladders']
    with monkeypatch.context() as public:
        public.setenv('SHIXU_TOPIC_ADJUSTMENTS_ENABLED', '0')
        public.setattr(replay, 'read_nodes', lambda day, cutoff: read(day, cutoff, market=node_market))
        app = FastAPI()
        app.include_router(platform.router)
        with TestClient(app) as client:
            response = client.get('/api/v1/market/ladder/nodes', params={'date': NODE})
            assert response.status_code == 200
            reply = response.json()
        assert reply['topic_adjustments_enabled'] is False
        assert 'recorded_at_ms' not in response.text and candidate['revision'] not in response.text
        assert reply['topic_ladders']['stocks'][0]['manual_override']['read_only'] is True
    assert read(NODE, market=node_market)['topic_ladders'] == projected['topic_ladders']
    guarded = read(NODE, market=node_market, source_guard=lambda data: None)
    assert not guarded['topic_ladders']['stocks']
    assert projected['groups'][0]['anchors'] == guarded['groups'][0]['anchors']


def test_review_add_rename_restore_keep_frozen_source_and_full_lists(isolated):
    old = scene({A: 1, C: 2}, {A: SOURCE, C: TITLE}, index=0)
    now = scene({A: 2, B: 1, C: 3, OTHER: 1}, {A: SOURCE, B: TITLE, C: TITLE, OTHER: '机械+' + TITLE})
    items = review.project(now, old)
    row = next(x for x in items if x['key'] == KEY)
    assert row['sealed'] == 4 and row['prior'] == 2
    frozen = deepcopy((now, old, items))
    with connect() as db:
        def display(before=old):
            placed = review._close_placements(db, now, before)
            return review._display_items(now, items, placed, {}) if placed else items
        origin = topics.save_override(PREV, A, topics.manual_topic(TITLE), expected_revision=None)['override']
        assert display(None) == items
        projected = next(x for x in display() if x['key'] == KEY)
        assert projected['manual_count'] == 1 and projected['sealed'] == 4
        assert projected['prior'] is None and not projected['dropped'] and projected['turnover'] is None
        stocks = [s for b in projected['branches'] for s in b['stocks'] + b['more_stocks']]
        assert len(stocks) == len({s['instrument_id'] for s in stocks}) == 4
        chosen = next(r for r in stocks if r['instrument_id'] == A)
        assert chosen['reason'] == SOURCE and chosen['manual_override']['inherited']
        renamed = topics.save_override(DAY, A, topics.manual_topic('自定义分支'), expected_revision=None)['override']
        by_name = {r['name']: r for r in display()}
        assert by_name[TITLE]['sealed'] == 3 and by_name['自定义分支']['sealed'] == 1
        assert by_name['自定义分支']['branches'][0]['stocks'][0]['reason'] == SOURCE
        topics.save_override(DAY, A, None, expected_revision=renamed['revision'])
        assert next(r for r in display() if r['key'] == KEY) == projected
        topics.save_override(PREV, A, None, expected_revision=origin['revision'])
        assert display() == items
    assert (now, old, items) == frozen
