"""Topic table headers use the complete filtered scope before selection or paging."""
import pytest

from app import core
from app.services import topic_members
from test_topic_members import A, B, C, D, E, memberships, query
from test_workspace import ws


def check_pages(client, ids, field, order, expected):
    selected = (ids['概念甲'], ids['概念乙'])
    params = {'sort_by': field, 'sort_order': order}
    full = query(client, *selected, **params)
    assert [row['instrument_id'] for row in full['items']] == expected
    for offset in (0, 2, 4):
        page = query(client, *selected, offset=offset, limit=2, **params)
        assert page['sort_by'] == field and page['sort_order'] == order
        assert page['ordered_ids'] == [r['instrument_id'] for r in page['selection_head']] == expected
        assert page['items'] == full['items'][offset:offset + 2]
        assert page['metric_coverage'] == full['metric_coverage']
        assert page['total'] == len(expected)


@pytest.mark.parametrize('field, ascending, descending', [
    ('matched_topics', [A, D, B, C, E], [C, E, B, A, D]),
    ('industries', [C, A, D, B, E], [C, A, D, B, E]),
    ('board_label', [E, C, D, B, A], [B, A, D, C, E]),
    ('topics', [D, C, E, B, A], [A, B, C, E, D]),
])
def test_displayed_labels_full_order_and_missing_last(memberships, field, ascending, descending):
    _, client, ids, _, _ = memberships
    check_pages(client, ids, field, 'asc', ascending)
    check_pages(client, ids, field, 'desc', descending)


def test_board_unknown_does_not_become_a_sortable_name(memberships, monkeypatch):
    market, client, ids, _, _ = memberships
    current = market.instruments()
    monkeypatch.setattr(market, 'instruments', lambda **_: [item for item in current if item['instrument_id'] != C])
    check_pages(client, ids, 'board_label', 'asc', [E, D, B, A, C])
    check_pages(client, ids, 'board_label', 'desc', [B, A, D, E, C])


def test_star_is_read_at_query_time_before_pagination(memberships):
    market, client, ids, _, _ = memberships
    with core.connect() as db:
        db.executemany("""INSERT INTO watchlist_item(instrument_id,source_kind,source_name,
                         added_business_date,event_basis_json,created_at_ms) VALUES(?,'stock','测试',?,'{}',?)""",
                       [(ident, market.entry, core.now_ms()) for ident in (D, A)])
    check_pages(client, ids, 'watchlist', 'desc', [A, D, B, C, E])
    check_pages(client, ids, 'watchlist', 'asc', [B, C, E, A, D])
    with core.connect() as db:
        db.execute('DELETE FROM watchlist_item WHERE instrument_id=?', (A,))
    check_pages(client, ids, 'watchlist', 'desc', [D, B, C, A, E])
    search = query(client, ids['概念甲'], ids['概念乙'], query='行业甲', sort_by='watchlist', limit=1)
    assert search['ordered_ids'] == [D, C, A]
    assert search['items'][0]['instrument_id'] == D


def test_event_sort_only_uses_confirmed_visible_types_for_matching_symbol_day_and_snapshot(memberships, monkeypatch):
    market, client, ids, _, _ = memberships
    monkeypatch.setattr(market, 'history_for_instruments', lambda *args, **kwargs: {}, raising=False)
    monkeypatch.setattr(market, 'reference', lambda: {}, raising=False)
    batches = []

    def decorate(market, status, day, reference, collections, *, master):
        batches.append([row['instrument_id'] for row in collections['members']])
        def fact(row):
            ident = row['instrument_id']
            key, label = {A: ('broken_board', '炸板'), B: ('rebound_board', '反包板候选'),
                          C: ('one_price_limit_up', '一字涨停')}[ident]
            types = [{'code': key, 'state': 'confirmed', 'source_date': day, 'label': label},
                     {'code': 'broken_board', 'state': 'confirmed', 'source_date': '2020-01-02', 'label': '炸板'},
                     {'code': 'earth_to_sky', 'state': 'unknown', 'source_date': day, 'label': '地天板'}]
            return {**row, 'board_presentation': {'instrument_id': ident, 'date': day, 'types': types,
                                                  'snapshot_id': status['snapshot_id'], 'version': topic_members.BOARD_VERSION}}
        return {'members': [fact(row) for row in collections['members']]}

    monkeypatch.setattr(topic_members, 'decorate_board_collections', decorate)
    check_pages(client, ids, 'events', 'asc', [B, A, C, D, E])
    check_pages(client, ids, 'events', 'desc', [A, B, C, D, E])
    assert len(batches) == 8 and all(set(batch) == {A, B, C} for batch in batches)
    row = query(client, ids['概念甲'], sort_by='code', sort_order='asc', limit=1)['items'][0]
    assert batches[-1] == [B]  # All other sorts still decorate just the visible page.
    view = row['board_presentation']
    for bad in ({'instrument_id': C}, {'date': '2020-01-02'}, {'snapshot_id': 'other'}, {'version': 'old'}):
        assert not topic_members._event_labels({**row, 'board_presentation': {**view, **bad}},
                                               market.entry, 'fixture-generation')


def test_first_hundred_come_from_the_same_order_as_navigation_and_late_pages(memberships, monkeypatch):
    _, client, ids, _, _ = memberships
    original = topic_members._read_state
    extra = [f'60{n:04}.SH' for n in range(101, 229)]

    def large(*args, **kwargs):
        state = original(*args, **kwargs)
        state[ids['概念甲']]['members'].update(extra)
        return state

    monkeypatch.setattr(topic_members, '_read_state', large)
    monkeypatch.setattr(topic_members, 'member_metrics', lambda *args: {})
    page = query(client, ids['概念甲'], ids['概念乙'], sort_by='matched_topics', sort_order='asc',
                 offset=100, limit=25)
    expected = [A, *extra, D, B, C, E]
    assert page['ordered_ids'] == expected and page['total'] == len(expected)
    assert [r['instrument_id'] for r in page['selection_head']] == expected[:100]
    assert [r['instrument_id'] for r in page['items']] == expected[100:125]
