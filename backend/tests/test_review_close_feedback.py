"""Synthetic original closes only. Never use a live head, current directory or real database."""
from copy import deepcopy
from hashlib import sha256
import json

import pytest

from app import core
from app.analytics.market_storage import write_reference
from app.services import intraday_close as closing, intraday_mainline_sources as sources
from app.services import review_close_feedback, review_height, review_stocks, review_themes
from app.services import review_theme_history as history, review_theme_payoff as payoff, review_theme_roles as roles
from test_review_rotation import A, B, C, D, DAY, DAYS, PRIOR, conn, point, publish
from test_review_theme_roles import session


def original(conn, *, columnar=True, variant=None, **options):
    """Keep a positive quote outside both pools, alongside a lower limit and an ordinary break."""
    at = point(DAY, 'close')
    root = core.published_dir()
    receipt = publish(conn, DAY, down=B, risk=True, **options)
    directory = root / at['snapshot_id']
    file = directory / 'reference.json'
    ref = json.loads(file.read_bytes())
    ref['master'] = {code: dict(instrument_id=code, kind='stock', list_date=DAYS[0], name='样本' + code)
                     for code in (A, B, C, D)}
    ref['breakpool'] = [dict(thscode=C, last_price=10.3, open_times=4)]
    if variant != 'sealed':
        row = ref['limitup'].pop()
        ref['pool_coverage']['limitup']['declared_total'] = 0
        if variant != 'outside':
            ref['breakpool'].append(dict(thscode=D, last_price=row['last_price'], open_times=3))
    ref['pool_coverage']['breakpool'] = dict(complete=True, declared_total=len(ref['breakpool']))
    if variant == 'young':
        ref['master'][D]['list_date'] = DAYS[-5]
    if variant == 'id':
        ref['master'][D]['instrument_id'] = C
    if variant == 'st':
        ref['master'][D].update(is_st=True, is_st_date=DAY)
    if columnar:
        write_reference(ref, root, directory, at['snapshot_id'])
        columns = json.loads(file.read_bytes())['master_columns']['columns']
        # Even a damaged unused name column cannot affect identity validation.
        field = 'list_date' if variant == 'damaged' else 'name'
        (root / columns[field]['reference']['object_key']).write_text('[]')
    else:
        file.write_text(json.dumps(ref))
    manifest = directory / 'manifest.json'
    document = json.loads(manifest.read_bytes())
    item = next(r for r in document['summary']['files'] if r['role'] == 'reference.json')
    item.update(bytes=file.stat().st_size, sha256=sha256(file.read_bytes()).hexdigest())
    manifest.write_text(json.dumps(document))
    (root / 'market-head.json').write_text('{"snapshot_id":"market-future"}')
    binding = closing.closing_data(DAY, at['snapshot_id'])['source_binding']
    frame = dict(trade_date=DAY, slot='close', source_id=at['snapshot_id'], available_at=at['available_at'],
                 source_sha256=receipt['sql_sha256'])
    source = dict(close=binding, sha256=binding['content_sha256'], sql_sha256=receipt['sql_sha256'])
    conn.execute('PRAGMA query_only=ON')
    return frame, at, source


@pytest.mark.parametrize('columnar', [False, True])
def test_same_generation_negative_only_once_per_close(conn, monkeypatch, columnar):
    frame, at, source = original(conn, columnar=columnar)
    raw = sources.read_frame_close(conn, frame, at, source)
    assert 'feedback_conflicts' not in raw
    calls = []
    for module, name in ((closing, '_prices'), (closing, '_action_days'), (review_close_feedback, '_identities')):
        def read(*args, method=getattr(module, name), **kwargs):
            calls.append(method.__name__)
            return method(*args, **kwargs)
        monkeypatch.setattr(module, name, read)
    checked = sources.read_frame_close(conn, frame, at, source, review_feedback=True)
    assert {k: v for k, v in checked.items() if k != 'feedback_conflicts'} == raw
    assert set(checked['feedback_conflicts']) == {D}
    assert review_height._seals(at, checked) == review_height._seals(at, raw)
    names = {k: k for k in [B, C, D]}
    before = deepcopy(checked)
    quotes = review_stocks._feedback(names, checked)
    assert quotes[B]['state'] == 'limit_down' and quotes[C]['state'] == 'normal'
    assert quotes[D]['state'] == 'unknown' and quotes[D]['board_count'] is None
    assert quotes[D]['change_pct'] == pytest.approx(10.)
    assert all(value in quotes[D]['reason'] for value in (PRIOR, DAY, '11.00', '12.10', '参考价'))
    items = [dict(dropped=[dict(instrument_id=k, name=k, prior_height=3) for k in names])]
    review_themes._dropped_states(items, checked, True)
    assert [row['state'] for row in items[0]['dropped']] == ['limit_down', 'normal', 'unknown']
    assert items[0]['dropped'][-1]['reason'] == quotes[D]['reason']
    assert checked == before and calls == ['_prices', '_action_days', '_identities']
    changed = deepcopy(source)
    changed['close']['price_sha256'][PRIOR] = 'f' * 64
    with pytest.raises(ValueError, match='原收盘代际'):
        sources.read_frame_close(conn, frame, at, changed, review_feedback=True)


@pytest.mark.parametrize('options,state', [
    ({'variant': 'sealed'}, 'limit_up'), ({'variant': 'outside'}, 'unknown'),
    ({'variant': 'id'}, 'normal'), ({'variant': 'young'}, 'normal'),
    ({'variant': 'st'}, 'normal'), ({'variant': 'damaged'}, 'normal'),
    ({'action': DAY}, 'normal'), ({'missing': PRIOR}, 'normal'), ({'incomplete': True}, 'unknown'),
])
def test_price_reference_cannot_certify_a_seal_or_replace_missing_proof(conn, options, state):
    selected = sources.read_frame_close(conn, *original(conn, **options), review_feedback=True)
    quotes = review_stocks._feedback({D: D, B: B}, selected)
    assert quotes[D]['state'] == state and quotes[B]['state'] == 'limit_down'
    assert ('参考价' in (quotes[D]['reason'] or '')) == (options.get('variant') == 'outside')
    assert (quotes[D]['board_count'] == 1) == (state == 'limit_up')
    if 'action' in options or 'missing' in options:
        assert quotes[D]['change_pct'] is None


def test_individual_history_feedback_does_not_recalculate_risk_or_payoff(conn):
    checked = sources.read_frame_close(conn, *original(conn), review_feedback=True)
    prev, now = session(0, {D: 3, B: 2, C: 1}), session(1, {})
    now.snapshot.quotes = checked['quotes']
    now.snapshot.feedback_conflicts = checked['feedback_conflicts']
    assert history._anchors(prev, now, checked)[0]['note'] == '待核'
    assert roles._cell(now, D) is None and roles._cell(now, C) == 0
    assert roles._advance(prev, now, D) is None
    assert roles._advance(prev, now, B) is False  # confirmed limit down
    assert roles._advance(prev, now, C) is False  # ordinary absence
    _, raw = roles.evidence(conn, [[prev, now]], checked, None)
    assert raw[D]['state'] == 'normal'
    assert roles._risk(prev, raw) == dict(total=1, negative=0, unknown=0, examples=[])
    assert payoff._score(prev, now, prev.ids, raw)['board_unknown'] == 0
    example = payoff._quote(prev, now, D, raw)['quote']
    assert example['state'] == 'unknown' and example['change_pct'] == pytest.approx(10.)


def test_high_alone_close_alone_or_rounded_percentage_never_replace_exact_ticks(conn):
    frame, at, source = original(conn)
    market = sources.read_frame_close(conn, frame, at, source)
    root = core.published_dir()
    _, summary, _, _ = closing._closing_manifest(root, at['snapshot_id'], DAY)
    raw, _, _ = closing._prices(root, at['snapshot_id'], summary, [PRIOR, DAY])
    # Work on copies, never on the cached Parquet projection. Round a half-cent upwards.
    prices = deepcopy(raw)
    prices[PRIOR, D].update(open=10., low=10., high=10.05, close=10.05)
    market['quotes'][D]['prev_close'] = 10.05
    for high, close, expected in ((11.06, 11.06, True), (11.06, 11.05, False),
                                  (11.07, 11.06, False), (11.05, 11.05, False)):
        prices[DAY, D].update(open=10., low=10., high=high, close=close)
        market['quotes'][D].update(prices[DAY, D])
        result = review_close_feedback.price_conflicts(root, summary, market, PRIOR, prices, {})
        assert (D in result) is expected


def test_intraday_feedback_never_reopens_the_close(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail('intraday cannot read the later close')

    monkeypatch.setattr(sources, 'read_frame_close', forbidden)
    monkeypatch.setattr(review_stocks, '_feedback', forbidden)
    quotes = {D: dict(amount=200, change_pct=10., latest_price=11.)}
    for complete, expected in ((True, 'normal'), (False, 'unknown')):
        items = [dict(dropped=[dict(instrument_id=D, name=D)])]
        pools = dict(limit_up=({}, complete), limit_down=({}, True))
        review_themes._dropped_states(items, (quotes, {}, pools), False)
        row = items[0]['dropped'][0]
        assert row['state'] == expected and '参考价' not in (row.get('reason') or '')
