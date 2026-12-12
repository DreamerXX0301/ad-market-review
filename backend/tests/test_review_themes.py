"""All stocks, dates and cause tags here are synthetic."""
from copy import deepcopy

import pytest

from app.core import digest

from app.services import review_themes as ui, review_theme_map as mapping
from test_review_focus import point, conn, DAYS, store, archive, sources
from test_intraday_board_changes import A, B, C, D
from test_review_height import market

E, F, G, H, I, J, K = (f'{k:06d}.SZ' for k in range(5, 12))


def roster():
    rows = [('884168', [A]), ('881160', [A, B, C]), ('881158', [D, E]), ('881134', [F]),
            ('881133', [G]), ('881273', [H]), ('886069', [I, J]), ('885517', [I, K])]
    values = [dict(source='fuyao', topic_code=code+'.TI', name='样本'+code,
                   kind='concept' if code.startswith(('885', '886')) else 'industry',
                   observed_date=DAYS[0], instrument_ids=ids, members_complete=True) for code, ids in rows]
    return archive._member_catalog(sources.topic_index(values, DAYS[1]))


def scene(heights, tags=None, *, index=1, quotes=None, catalog=None):
    cat = catalog if catalog is not None else roster()
    at = point(DAYS[index], 'close')
    stocks = {k: dict(instrument_id=k, name='名称'+k, height=h, change_pct=10.,
                      reason=(tags or {}).get(k, '样本'+k)) for k, h in heights.items()}
    prices = {k: dict(change_pct=1.) for k in (A, B, C, D, E, F, G, H, I, J, K)}
    prices.update(quotes or {})
    groups, scope, missing = mapping.classify(cat, at, stocks, mapping._industry_names(cat, at))
    return ui.Snapshot(at, stocks, prices, groups, scope, missing)


def take(current, before=None, key=mapping.CONSUMER):
    return next(row for row in ui.project(current, before) if row['key'] == key)


def test_siblings_use_disjoint_rosters_without_borrowing_market_or_tech():
    prev = scene({A: 2, D: 2, E: 1, G: 2}, index=0)
    now = scene({A: 3, B: 1, C: 1, G: 3, J: 7}, {J: '消费电子'}, quotes={D: {'change_pct': -6.3}})
    row = take(now, prev)
    assert row['sealed'] == 4 and row['highest'] == 3 and row['status'] == '分支轮动'
    items = {b['name']: b for b in row['branches']}
    assert items['餐饮']['sealed'] == 1 and items['景区与酒店等']['added'] == 2
    assert items['食品饮料']['kept'] == 1 and items['零售']['lost'] == 2
    assert items['餐饮']['stocks'][0]['prior_height'] == 2
    assert row['dropped'][0]['instrument_id'] == D and '-6.30%' in row['caution']
    assert '还剩 1 只' in row['evidence'][1]
    assert not take(now)['dropped'] and take(now)['prior'] is None


def test_expansion_and_internal_shrink():
    yesterday = scene({A: 3, G: 3}, index=0)
    today = scene({A: 4, B: 1, F: 1, G: 4, E: 1})
    row = take(today, yesterday)
    assert row['status'] == '多支扩散' and '并列' in row['caution']
    assert '还剩 3 只' in row['evidence'][1]
    assert take(scene({A: 3, B: 1, C: 1}), scene({}, index=0))['status'] == '局部增加'
    assert take(scene({A: 4}), yesterday)['status'] == '封板收缩'
    exit_row = take(scene({}), today)
    assert exit_row['highest'] == 0 and exit_row['sealed'] == 0 and exit_row['status'] == '未见延续'


def test_severe_feedback_not_hidden_by_higher_boards_or_missing_quotes():
    old = scene({A: 6, B: 5, C: 4, D: 3, G: 2}, index=0)
    now = scene({F: 1}, quotes={A: {}, G: {'change_pct': -8}})
    row = take(now, old)
    assert row['dropped'][0]['instrument_id'] == G and '-8.00%' in row['caution']
    assert len(row['dropped']) == 3 and all(r['instrument_id'] != A for r in row['dropped'])


@pytest.mark.parametrize('missing', ['overlap', 'bad_hash', 'missing'])
def test_no_ad_hoc_widening_when_catalog_broken(missing):
    cat = roster()
    k = 'fuyao:industry:881158.TI'
    if missing == 'missing':
        del cat[k]
    elif missing == 'bad_hash':
        cat[k]['topic']['membership_sha256'] = '1'*64
    else:
        obj = cat[k]
        obj['members'] = [A, D, E]
        obj['topic']['membership_sha256'] = digest([['fuyao', 'industry', '881158.TI'], DAYS[0], obj['members']])
    s = scene({A: 4, D: 2, E: 1}, catalog=cat)
    assert mapping.CONSUMER not in s.groups


def test_reasons_and_membership_do_not_lend_heights_to_robots():
    s = scene({I: 2, J: 5, K: 3, C: 6},
              {I: '人形机器人', J: '光刻机+未涉及机器人', K: '机器人丝杠', C: '具身智能'})
    robot = take(s, key=mapping.ROBOT)
    assert robot['highest'] == 3 and robot['sealed'] == 2
    assert {b['name']: b['sealed'] for b in robot['branches']} == {'人形机器人': 1, '其他机器人': 1}
    assert '另有 1 只' in robot['evidence'][0]
    assert not any(i['key'] == mapping.ROBOT for i in ui.project(scene({I: 5}, {I: '机器人+不涉及机器人'}), None))


def test_discovery_requires_explicit_evidence_and_preserves_reason_gaps():
    tags = {A: '新材料甲+国企改革', J: '新材料甲+股份回购', I: '新材料甲', K: None}
    now = scene({A: 1, J: 2, I: 1, K: 4}, tags)
    items = ui.project(now, scene({A: 1}, {A: '新材料甲'}))
    row = next(i for i in items if i['name'] == '新材料甲')
    assert row['sealed'] == 3 and row['prior'] is None and row['status'] == '本档观察'
    assert '缺失' in row['caution'] and all(b['lost'] is None for b in row['branches'])
    assert not any(i['name'] in ('国企改革', '股份回购') for i in items)


def test_reason_change_is_not_an_unseal_or_rotation():
    heights = {I: 3, J: 2, K: 1}
    old = scene(heights, {I: '芯片', J: '芯片', K: '存储芯片'}, index=0)
    now = scene(heights, {I: '芯片', J: '存储芯片', K: '存储芯片'})
    row = take(now, old, 'chain:chip')
    assert row['status'] == '归因变化' and not row['dropped']
    now = scene(heights, {k: '量子科技' for k in heights})
    items = ui.project(now, old)
    assert len(items) == 2 and all(r['status'] == '归因变化' and not r['dropped'] for r in items)


def test_consistent_industry_buckets_and_bounded_samples():
    ids = [A, B, C, D, E, F, G, H, I, J, K]
    old, now = scene({}), scene({})
    old.groups['new'] = mapping.Group('样本', '共同原因', {k: {k} for k in ids})
    now.groups['new'] = deepcopy(old.groups['new'])
    old.stocks = now.stocks = scene({k: 1 for k in ids}).stocks
    row = take(now, old, 'new')
    assert len(row['branches']) == 5 and sum(r['sealed'] for r in row['branches']) == 11
    assert sum(r['kept'] for r in row['branches']) == 11 and max(len(r['stocks']) for r in row['branches']) <= 3


def test_partial_pools_and_incomplete_board_numbers_never_fill_a_theme():
    p = point(DAYS[1], 'close')
    b = dict(state='available', coverage={'amount_ok': True}, point=p)
    for portfolio in (market({A: 3}, 'partial'), market({A: None})):
        result = ui.build(None, None, b, roster(), lambda: portfolio)
        assert result['state'] == 'unknown' and not result['items']


@pytest.mark.parametrize('fault', ['ok', 'later', 'roster_changed', 'skipped', 'amount_only'])
def test_adjacent_source_is_strict_and_amount_is_not_a_seal(conn, monkeypatch, fault):
    store(conn, 1, {}, slots=('0935', '0945', '1000'))
    for row in conn.execute('select * from intraday_mainline_frame').fetchall():
        body, at = archive._frame_point(row)
        body.update(membership_catalog='old' if fault == 'roster_changed' and at['slot']=='0935' else 'same',
                    prior_slot='1000' if fault == 'skipped' else '0935')
        if fault == 'later':
            body['source']['collection_started_at'] = DAYS[1]+'T09:34:00+08:00'
        if fault == 'amount_only':
            body.update(state='partial', coverage=dict(market_ok=True, amount_ok=False))
        conn.execute('update intraday_mainline_frame set payload_json=?,content_sha256=? where ordinal=?',
                     (*archive._pack(body, archive.MAX_FRAME), row['ordinal']))
    row = conn.execute("select * from intraday_mainline_frame where slot='0945'").fetchone()
    body, at = archive._frame_point(row)
    def slot(ids):
        return ({k: {'change_pct': 10, 'amount': 2} for k in ids}, ids, {'limit_up': ({k: {} for k in ids}, True)})
    def earlier(conn, frame, at, **kw):
        assert at['slot'] == '0935'
        return slot({A: 3})
    monkeypatch.setattr(sources, 'read_frame_slot', earlier)
    monkeypatch.setattr(ui.review_theme_sources, 'facts', lambda *args: {})
    result = ui.build(conn, row, body, roster(), lambda: slot({A: 3, B: 1}))
    assert result['state'] == 'available' and result['items'][0]['sealed'] == 2
    assert bool(result['previous']) == (fault in ('ok', 'amount_only'))
    if result['previous']:
        assert result['previous']['slot'] == '0935' and result['items'][0]['prior'] == 1
    else:
        assert result['items'][0]['prior'] is None


@pytest.mark.parametrize('name', ui.UNSPECIFIED)
def test_unverified_or_pooled_branches_cannot_prove_switch_or_expansion(name):
    a = dict(name=name, prior=1, sealed=3)
    b = dict(name='零售', prior=2, sealed=1)
    assert ui._movement([a, b], 3, 4, 3)[0] != '分支轮动'
    b['prior'] = 0
    assert ui._movement([a, b], 3, 4, 1)[0] != '多支扩散'


def test_turnover_is_same_roster_not_just_the_winners_and_gaps_are_unknown():
    old = scene({A: 3, G: 3, B: 1}, index=0)
    new = scene({A: 4, G: 4, B: 2, D: 1})
    for x in (old, new):
        for quote in x.quotes.values():
            quote['amount'] = 10
    new.quotes[E]['amount'] = 30  # not sealed either day, but still retail turnover
    row = take(new, old)
    assert row['turnover'] == dict(basis='冻结成员', members=8, prior_amount=80, amount=100)
    retail = next(b for b in row['branches'] if b['name'] == '零售')
    assert retail['turnover'] == dict(prior_amount=20, amount=40, prior_pct=25, pct=40)
    new.point['slot'] = '0935'
    assert take(new, old)['turnover'] is None  # opening vs full day
    old.point['date'] = new.point['date']
    new.quotes[E]['amount'] = 8
    assert take(new, old)['turnover'] is None  # reversed cumulative amount
    new.quotes[E]['amount'] = None
    assert all('turnover' not in b for b in take(new, old)['branches'])


def test_attributed_sample_turnover_keeps_both_entry_and_exit():
    old = scene({I: 2, K: 1}, {I: '人形机器人', K: '机器人丝杠'}, index=0)
    now = scene({K: 2, J: 1}, {K: '机器人丝杠', J: '具身智能'})
    for x in (old, now):
        for quote in x.quotes.values():
            quote['amount'] = 10
    result = take(now, old, mapping.ROBOT)
    assert result['turnover'] == dict(basis='两档封板样本', members=3, prior_amount=30, amount=30)
    assert sum(b['turnover']['pct'] for b in result['branches']) == pytest.approx(100)


def test_previous_front_row_reports_confirmed_lower_limit_without_guessing_by_pct():
    items = [dict(dropped=[dict(instrument_id=k, name=k) for k in (A, B)])]
    q = {k: dict(change_pct=-7, amount=1) for k in (A, B)}
    selected = dict(quotes=q, conflicts=[], pools={
        'limit_up': dict(state='observed', items=[]),
        'limit_down': dict(state='observed', items=[dict(instrument_id=A)])})
    ui._dropped_states(items, selected, True)
    assert [x['state'] for x in items[0]['dropped']] == ['limit_down', 'normal']
    ui._dropped_states(items, (q, {}, dict(limit_up=({}, True), limit_down=({B: {}}, False))), False)
    assert [x['state'] for x in items[0]['dropped']] == ['unknown', 'limit_down']
    ui._dropped_states(items, {}, True)
    assert all(x['state'] == 'unknown' for x in items[0]['dropped'])
