"""Read-only desk summaries use the same dates, units, ranks and close identities."""
from contextlib import contextmanager
from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.analytics.market import INDEX_NAMES, MarketData
from app.routers import platform
from app.services import market_desk, market_service


@pytest.fixture
def quotes(tmp_path, monkeypatch):
    market = MarketData(tmp_path)
    calendar = [(date(2024, 8, 1) + timedelta(days=i)).isoformat()
                for i in range(507) if (date(2024, 8, 1) + timedelta(days=i)).weekday() < 5]
    prices = [{'date': day, 'open': 3100. + i, 'high': 3104. + i, 'low': 3098. + i,
               'close': 3101. + i, 'volume': 1000., 'amount': 100000. + i,
               'source': 'fixture', 'price_basis': 'none', 'corporate_action': False}
              for i, day in enumerate(calendar)]
    meta = {'calendar': calendar, 'indices': {key: [r.copy() for r in prices] for key in INDEX_NAMES},
            'master': {key: {'instrument_id': key, 'name': name, 'kind': 'index'}
                       for key, name in INDEX_NAMES.items()}}
    status = {'ready': True, 'snapshot_id': 'head', 'data_begin': calendar[0], 'data_end': calendar[-1]}
    monkeypatch.setattr(market, '_reference', lambda: meta)
    monkeypatch.setattr(market, 'status', lambda: status.copy())
    monkeypatch.setattr(market, '_daily_frame', lambda: pytest.fail('full history loaded'))
    monkeypatch.setattr(market, 'breadth_history', lambda *_: pytest.fail('unexpected breadth'))
    monkeypatch.setattr(market_service, 'get_market', lambda: market)
    monkeypatch.setattr(market_desk, '_close_id', lambda day: 'frozen-' + day)
    return market, calendar


@pytest.mark.parametrize('period', ['D', 'W', 'M'])
def test_index_tail_has_same_ohlc_warmup_and_preview_as_full_chart(quotes, period):
    market, days = quotes
    day = days[-3]
    selected = '399001.SZ'
    data = market_desk.read(day, selected, period)
    expected = market.chart(selected, period, day, indicator_continuity='quotes')
    assert data['date'] == data['as_of'] == day and data['snapshot_id'] == 'head'
    assert data['review_snapshot_id'] == 'frozen-' + day
    assert data['price_basis'] == 'none' and data['amount_unit'] == 'CNY'
    assert data['indicator_continuity'] == expected['indicator_continuity']
    assert data['trading_day_distance'] == expected['trading_day_distance']
    assert data['volume_unit'] == expected['volume_unit']
    assert data['provisional_indicators'] == expected['provisional_indicators']
    assert len(data['bars']) == min(250, len(expected['bars']))
    for bar, other in zip(data['bars'], expected['bars'][-250:]):
        assert bar['date'] <= day
        assert bar == {k: other[k] for k in market_desk.BAR_FIELDS if k in other}
    if period == 'D':
        assert len(data['bars']) == 250
        assert data['bars'][-1]['ma250'] is not None
        for field in ('ma5', 'ma10', 'ma20', 'ma60', 'macd_dif', 'macd_dea', 'macd_hist'):
            assert data['bars'][-1][field] is not None
            assert data['bars'][-1][field] == expected['bars'][-1][field]
    for card in data['indices']:
        assert len(card['trend']) == 24
        assert card['trend'][-1] == {'date': day, 'close': card['close']}
        assert card['amount_previous_date'] == days[-4]


@pytest.mark.parametrize('mode', ['missing', 'duplicate', 'empty'])
def test_exact_quote_without_nearest_day_or_duplicate_fallback(quotes, mode):
    market, days = quotes
    symbol = '000001.SH'
    rows = market.reference()['indices'][symbol]
    if mode == 'missing':
        rows.pop()
    elif mode == 'duplicate':
        rows.append(rows[-1].copy())
    else:
        rows.clear()
    reply = market_desk.read(days[-1], symbol, 'D')
    card = reply['indices'][0]
    assert card['reason'] and reply['reason']
    assert card['close'] is card['change_pct'] is card['amount'] is None
    assert card['trend'][-1]['close'] is None
    assert reply['indices'][1]['close'] is not None
    if mode == 'missing':
        assert reply['bars'][-1]['date'] == days[-2]
    else:
        assert reply['bars'] == []


def test_desk_routes_demand_published_day_and_explicit_index(quotes):
    _, days = quotes
    app = FastAPI()
    app.include_router(platform.router)
    with TestClient(app) as client:
        root = '/api/v1/market/desk'
        for route in (root, root+'/sectors', root+'/summary', root+'/coverage'):
            for day in ['', '?date=2099-01-01', '?date=']:
                assert client.get(route+day).status_code == 422
        for params in [{'instrument_id': '600000.SH'}, {'period': 'Q'}]:
            assert client.get(root, params={'date': days[-1], **params}).status_code == 422
        response = client.get(root, params={'date': days[-1]})
        assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
        assert response.json()['instrument_id'] == '000001.SH'


def test_closed_frame_locator_respects_available_time_and_date(monkeypatch):
    row = {'source_id': 'older-head', 'recorded_at_ms': 1, 'available_at': '2026-01-06T15:34:00+08:00'}

    @contextmanager
    def connection():
        def execute(sql, params):
            assert "slot='close'" in sql and params[-1] == '2026-01-06'
            return SimpleNamespace(fetchone=lambda: row)
        yield SimpleNamespace(execute=execute)

    monkeypatch.setattr(market_desk, 'connect', connection)
    monkeypatch.setattr(market_desk, 'now_ms', lambda: 1800000000000)
    assert market_desk._close_id('2026-01-06') == 'older-head'
    row['recorded_at_ms'] = 1800000000001
    assert market_desk._close_id('2026-01-06') is None
    row['recorded_at_ms'] = 1
    for value in (None, '2026-01-06T15:34:00', '2026-01-07T15:34:00+08:00'):
        row['available_at'] = value
        assert market_desk._close_id('2026-01-06') is None


def test_summary_only_selects_one_pool_day_and_preserves_unknown_amounts_and_limits(quotes, monkeypatch):
    market, days = quotes
    date = days[-3]
    seen = []
    monkeypatch.setattr(market_service, 'load_supplement',
                        lambda *a, **kw: seen.append((a, kw)) or {})
    records = [{'instrument_id': f'{i:06}.SZ', 'date': date, 'amount': i if i else None,
                'change_pct': None if i == 1 else i - 3} for i in range(12)]
    monkeypatch.setattr(market, 'session_quotes', lambda _: (records, []))
    data = market_desk.summary(date)
    assert seen == [(('head',), {'fields': market_service._POOL_SUPPLEMENT_FIELDS, 'dates': (date,)})]
    assert data['limit_up_count'] is data['limit_down_count'] is data['broken_count'] is None
    assert data['amount_unknown'] == 1 and data['total_amount'] == 66 and data['amount_change'] is None
    assert data['breadth']['unknown'] == 1 and data['breadth']['flat'] == 1
    assert data['top_gainers'] == data['top_amount'] == records[::-1][:10]
    monkeypatch.setattr(market, 'session_quotes', lambda _: ([], []))
    with pytest.raises(HTTPException) as exc:
        market_desk.summary(date)
    assert exc.value.status_code == 409


def test_board_projection_is_price_only_and_keeps_equal_rank_order(quotes, monkeypatch):
    _, days = quotes
    date = days[-4]
    requests = []
    monkeypatch.setattr(market_service, 'load_supplement',
                        lambda *a, **kw: requests.append((a, kw)) or {})
    rows = [{'topic_id': 'fuyao-' + str(i), 'topic_code': str(i), 'name': str(i), 'kind': kind,
             'change_pct': i//2, 'quote_date': date, 'source': 'fuyao', 'amount': None,
             'extra': 'not part of the projection'} for kind in ('industry', 'concept') for i in range(11)]
    rows.append({**rows[0], 'quote_date': days[-1], 'change_pct': 5000})
    monkeypatch.setattr(market_service, 'sector_prices_for_date', lambda *_: {'items': rows})
    data = market_desk.sectors(date)
    assert requests == [(('head',), {'fields': ('sector_index_history',), 'dates': (date,)})]
    assert len(data['items']) == 20
    for kind in ('industry', 'concept'):
        selected = [row for row in data['items'] if row['kind'] == kind]
        assert [int(row['topic_code']) for row in selected] == [10, 8, 9, 6, 7, 4, 5, 2, 3, 0]
        assert all(row['quote_date'] == date and row['amount'] is None and 'extra' not in row for row in selected)

@pytest.mark.parametrize('window,period', [(20, 'D'), (250, 'D'), (250, 'W'), (250, 'M')])
def test_sector_desk_projection_is_post_warmup_and_bound_to_market(quotes, monkeypatch, window, period):
    from app.services import sector_charts

    market, days = quotes
    code = '885001.TI'
    day = days[-1]
    rows = [dict(row, ma250=900.5) for row in market.reference()['indices']['000001.SH']]
    payload = {'bars': rows, 'instrument': {'instrument_id': code}, 'snapshot_id': 'head',
               'price_unit': '点', 'price_basis': 'none', 'amount_unit': 'CNY', 'available': True,
               'period': period, 'as_of': day, 'provisional_indicators': {'date': day}}
    seen = []

    def lookup(m, symbol, target, cycle):
        seen.append((m, symbol, target, cycle))
        return payload

    monkeypatch.setattr(sector_charts, 'read_sector_chart', lookup)
    result = market_desk.sector_window(day, code, period, window)
    assert seen == [(market, code, day, period)]
    assert len(result['bars']) == window and result['bars'][0]['date'] == days[-window]
    assert result['bars'][-1]['close'] == rows[-1]['close']
    if window == 20:
        assert set(result['bars'][0]) == {'date', 'close'}
        assert result['provisional_indicators'] is None
        payload['bars'] = rows[:-7] + rows[-6:]
        gap = market_desk.sector_window(day, code, period, window)
        assert not gap['bars'] and gap['reason']
    else:
        assert result['bars'][0]['ma250'] == 900.5 and result['provisional_indicators'] == {'date': day}
    for wrong in [{'as_of': days[0]}, {'snapshot_id': 'other'}, {'instrument': {'instrument_id': 'other'}},
                  {'bars': rows + rows[-1:]}, {'price_basis': 'adjusted'}, {'amount_unit': 'wrong'}]:
        prior = payload
        payload = {**prior, **wrong}
        with pytest.raises(HTTPException) as err:
            market_desk.sector_window(day, code, period, window)
        assert err.value.status_code == 409
        payload = prior


def test_sector_desk_rejects_arbitrary_windows_and_unverified_packets(quotes, monkeypatch):
    from app.services import sector_charts

    _, days = quotes
    app = FastAPI()
    app.include_router(platform.router)
    monkeypatch.setattr(sector_charts, 'read_sector_chart', lambda *_: pytest.fail('unexpected chart lookup'))
    with TestClient(app) as client:
        url = '/api/v1/market/desk/sector-chart'
        params = {'date': days[-1], 'topic_code': '885001.TI'}
        for change in [{'date': ''}, {'topic_code': 'BK1234'}, {'window': 512}, {'window': 20, 'period': 'W'}]:
            assert client.get(url, params={**params, **change}).status_code == 422



@pytest.mark.parametrize('scope', ['current', 'missing', 'future', 'duplicate', 'unknown_event', 'other_id', 'no_quote'])
def test_board_members_only_enrich_verified_prices_at_their_own_date(quotes, monkeypatch, scope):
    market, days = quotes
    day = days[-3]
    price = dict(name='行业甲', topic_id='id-1', topic_code='885001.TI', quote_date=day, source='fuyao',
                 kind='industry', change_pct=1.75, close=2432.10, amount=78123)
    topic = {**price, 'instrument_ids': ['600001.SH', '600002.SH', '600001.SH'], 'members_complete': True,
             'observed_date': days[-1] if scope == 'future' else days[-4]}
    if scope == 'other_id':
        topic['topic_id'] = 'wrong'
    if scope == 'no_quote':
        def fail(*a, **kw):
            raise ValueError('报价未核验')
        monkeypatch.setattr(market, 'session_quotes', fail)
    else:
        def read(selected, *, event_flags):
            assert event_flags and selected == day and scope not in ('missing', 'duplicate')
            return [dict(instrument_id='600001.SH', date=day, change_pct=7, amount=100, limit_up=False),
                    dict(instrument_id='600002.SH', date=day, change_pct=-5, amount=300,
                         limit_up=None if scope == 'unknown_event' else False)], []
        monkeypatch.setattr(market, 'session_quotes', read)
    seen = []
    def supplement(head, *, dates, fields):
        seen.append((head, dates, fields))
        return {'annual_pools': {day: {'items': [{'thscode': '600001.SH'}]}}}
    monkeypatch.setattr(market_service, 'load_supplement', supplement)
    monkeypatch.setattr(market_service, 'sector_prices_for_date', lambda *_: {'items': [price]})
    monkeypatch.setattr(market_service, 'resolve_reference', lambda *_: (
        {'topics': [topic, dict(topic)] if scope == 'duplicate' else [topic]},
        {'selected_date_available': scope != 'missing', 'source_snapshot_day': day,
         'source_snapshot_id': 'catalog-1', 'notice': 'fixture'}))
    result = market_desk.sectors(day, members=True)
    assert seen == [('head', (day,), market_service._SECTOR_SUPPLEMENT_FIELDS)]
    row, = result['items']
    assert row['amount'] == 78123 and row['change_pct'] == 1.75 and row['close'] == 2432.10
    if scope in ('current', 'unknown_event'):
        assert row['observed_count'] == 2 and row['up_count'] == 1
        assert row['membership_snapshot_day'] == day and row['membership_observed_date'] == days[-4]
        assert row['limit_up_count'] == (1 if scope == 'current' else None)
    else:
        assert all(row.get(field) is None for field in ('observed_count', 'up_count', 'limit_up_count'))



@pytest.mark.parametrize('period', ['D', 'W', 'M'])
def test_research_price_window_preserves_exact_daily_quote_and_period_history(quotes, period):
    market, days = quotes
    day = days[-4]
    symbol = '399001.SZ'
    result = market_desk.instrument_window(day, symbol, period)
    full = market.chart(symbol, period, day, indicator_continuity='quotes')
    assert result['as_of'] == day and result['price_unit'] == '点'
    assert result['trading_day_distance'] == full['trading_day_distance']
    assert result['volume_unit'] == full['volume_unit']
    assert result['bars'] == [{key: r[key] for key in market_desk.BAR_FIELDS
                               if key in r} for r in full['bars'][-250:]]
    assert result['provisional_indicators'] == full['provisional_indicators']
    assert result['quote']['amount'] == market.bars(symbol, day)[-1]['amount']
    assert result['quote']['date'] == day


def test_missing_exact_day_in_research_never_relabels_previous_close(quotes, monkeypatch):
    market, days = quotes
    item = {'kind': 'stock', 'name': '测试标的', 'instrument_id': '600001.SH'}
    market._reference()['master'][item['instrument_id']] = item
    rows = market.bars('000001.SH', days[-2])
    monkeypatch.setattr(market, 'bars', lambda symbol, day: rows)
    result = market_desk.instrument_window(days[-1], item['instrument_id'], 'D')
    assert result['quote'] is None and result['reason']
    assert result['bars'][-1]['date'] == days[-2] and result['price_unit'] == '元'
    for bad in [rows + rows[-1:], rows[::-1]]:
        monkeypatch.setattr(market, 'bars', lambda *_: bad)
        with pytest.raises(HTTPException) as e:
            market_desk.instrument_window(days[-1], item['instrument_id'], 'D')
        assert e.value.status_code == 409


def test_research_choices_include_only_instruments_and_dated_comparisons(quotes, monkeypatch):
    market, days = quotes
    day = days[-1]
    stocks = [dict(name='标的'+str(i), instrument_id=f'60000{i}.SH', kind='stock',
                   amount=i*10000, date=day, change_pct=-i) for i in range(1, 7)]
    monkeypatch.setattr(market, 'session_quotes', lambda dt: (stocks, []))
    monkeypatch.setattr(market, 'instruments', lambda *a, **kw: [*stocks, {
        'kind':'stock', 'instrument_id':'600009.SH', 'name':'暂无报价'}])
    missing_index = '000001.SH'
    market._reference()['indices'][missing_index].pop()
    choices = market_desk.research_choices(day)
    assert len(choices['items']) == 8
    assert [r['instrument_id'] for r in choices['items'][:4]] == [r['instrument_id'] for r in stocks[-1:-5:-1]]
    assert choices['items'][4]['change_pct'] is None
    assert market_desk.research_choices(day, '600002')['items'][0]['change_pct'] == -2
    assert market_desk.research_choices(day, '600009')['items'][0]['change_pct'] is None
    with pytest.raises(HTTPException):
        market_desk.instrument_window(day, '600009.SH', 'D')



@pytest.mark.parametrize("case", ['exact', 'future', 'other_id', 'unknown', 'replaced', 'damaged',
                                   'late', 'inverted', 'other_time', 'partial'])
def test_coverage_counts_require_exact_available_point(case):
    from hashlib import sha256
    import json
    from app.services import desk_coverage as coverage

    date, slot, identity = '2026-03-18', '0935', 'snapshot-1'
    observed = date + 'T09:35:30+08:00'
    point = dict(date=date, slot=slot, snapshot_id=identity, observed_at=observed,
                 available_at=date + 'T09:35:36+08:00')
    if case == 'other_time':
        point['observed_at'] = date + 'T09:35:34+08:00'
    counts = dict(topics_scanned=17, topics_comparable=13, amount_ok=True)
    if case == 'unknown':
        counts['topics_comparable'] = None
    if case == 'inverted':
        counts['topics_comparable'] = 18
    payload = json.dumps(dict(point=point, coverage=counts, state='available' if case != 'partial' else 'unknown'))
    now = int(coverage.sources.local_time(point['available_at']).timestamp() * 1000)
    row = dict(trade_date=date, slot=slot, source_id=identity, ordinal=0,
               recorded_at_ms=now + int(case == 'late'), available_at=point['available_at'],
               payload_json=payload, content_sha256=sha256(payload.encode()).hexdigest())
    if case == 'damaged':
        row['content_sha256'] = '0' * 64
    if case == 'replaced':
        row['source_id'] = 'other-source'
    result = coverage._mainline(row, date, slot, 'wrong' if case == 'other_id' else identity,
                                coverage.sources.local_time(observed), now - int(case == 'future'))
    if case == 'exact':
        assert result == dict(available_at=point['available_at'], topics_scanned=17, topics_comparable=13)
    else:
        assert 'topics_comparable' not in result and result['reason']
        if case not in ('partial', 'inverted', 'unknown'):
            assert 'available_at' not in result


@pytest.mark.parametrize("scope", ['dated', 'gap', 'future', 'replaced'])
def test_data_coverage_members_do_not_imply_index_coverage(quotes, monkeypatch, scope):
    from app.services import desk_coverage
    market, calendar = quotes
    day = calendar[-2]
    def members(module, selected, *_):
        assert module == 'sectors' and selected == day
        return ({'topics': [{'observed_date': date, 'instrument_ids': ['600000.SH']}
                            for date in calendar[-4:]]},
                {'selected_date_available': scope != 'gap',
                 'source_snapshot_day': calendar[-1] if scope == 'future' else day})
    def read(selected):
        assert selected == day
        if scope == 'replaced':
            monkeypatch.setattr(market, 'status', lambda: {'snapshot_id': 'updated'})
        return [{'slot': 'close', 'reason': 'missing'}]
    monkeypatch.setattr(market_service, 'resolve_reference', members)
    monkeypatch.setattr(desk_coverage, '_times', read)
    app = FastAPI()
    app.include_router(platform.router)
    with TestClient(app) as client:
        response = client.get('/api/v1/market/desk/coverage', params={'date': day})
        if scope == 'replaced':
            assert response.status_code == 409
            return
        assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
        result = response.json()
        assert result['date'] == day and result['snapshot_id'] == 'head'
        assert result['slots'] == [{'slot': 'close', 'reason': 'missing'}]
        if scope == 'dated':
            assert result['membership']['count'] == 3
            assert [r['date'] for r in result['membership']['dates']] == calendar[-4:-1][::-1]
        else:
            assert result['membership'].get('count') is None



def test_stock_topics_bind_to_exact_day_and_only_project_the_page(quotes, monkeypatch):
    from app.services import market_history

    _, days = quotes
    day, code = days[-2], '600001.SH'
    topic = dict(kind='concept', source='fuyao', name='消费', topic_id='one',
                 observed_date=days[-3], instrument_ids=[code, '600002.SH'])
    stored = [topic, dict(topic, name='融资融券'), dict(topic, kind='manual'),
              dict(topic, name='次日', observed_date=days[-1]), dict(topic, kind='industry', name='食品')]
    proof = dict(source_snapshot_id='archived', source_snapshot_day=day, selected_date_available=True)
    def resolve(kind, target, *_):
        assert (kind, target) == ('sectors', day)
        return {'topics': stored}, proof.copy()
    monkeypatch.setattr(market_history, 'resolve_reference', resolve)
    view = market_desk.stock_topics(day, code)
    assert view['membership_snapshot_id'] == 'archived' and view['membership_day'] == day
    assert len(view['items']) == 1
    row = view['items'][0]
    assert [v['name'] for v in row['industries']] == ['食品']
    assert [v['name'] for v in row['topics']] == ['消费']
    assert 'instrument_ids' not in row['topics'][0]
    for patch in ({'source_snapshot_day': days[-1]}, {'selected_date_available': False}):
        proof.update(patch)
        view = market_desk.stock_topics(day, code)
        assert view['state'] == 'unavailable' and not view['items'][0]['topics']


@pytest.mark.parametrize('symbols', ['', '000001.SH', '000001.SZ,000001.SZ', 'a', '886102.TI',
                                     ','.join(f'{i:06d}.SZ' for i in range(101))])
def test_stock_topic_page_rejects_wrong_symbols_before_resolving_day(symbols):
    with pytest.raises(HTTPException) as exc:
        market_desk.stock_topics('2026-06-08', symbols)
    assert exc.value.status_code == 422



@pytest.mark.parametrize('period', ['D', 'W', 'M'])
@pytest.mark.parametrize('verified', [True, False])
def test_compact_stock_basis_matches_complete_chart_and_keeps_raw_quote(quotes, monkeypatch, period, verified):
    market, days = quotes
    symbol, day = '600001.SH', days[-3]
    market._reference()['master'][symbol] = {'instrument_id': symbol, 'name': '测试股票', 'kind': 'stock'}
    rows = market.bars('000001.SH', day)
    action = dict(date=days[-12], dividend_per_share=2., per_share_bonus=0.1,
                  allotment_ratio=0., allotment_price=0.)
    monkeypatch.setattr(market, 'bars', lambda *_: rows)
    monkeypatch.setattr(market, 'actions', lambda symbol, end: [action] if verified else [action, action])
    raw = market_desk.instrument_window(day, symbol, period)
    data = market_desk.instrument_window(day, symbol, period, 'forward')
    full = market.chart(symbol, period, day, price_basis='forward', indicator_continuity='quotes')
    assert raw['quote'] == data['quote']
    assert data['requested_price_basis'] == 'forward'
    assert data['price_basis'] == ('forward_event_affine' if verified else 'none')
    assert data['adjustment']['anchor'] == day
    assert data['adjustment']['usable'] is verified
    assert data['bars'] == [{k: r[k] for k in market_desk.BAR_FIELDS if k in r} for r in full['bars'][-250:]]
    assert data['provisional_indicators'] == full['provisional_indicators']
    if verified:
        assert data['bars'][0]['close'] == pytest.approx((raw['bars'][0]['close'] - 2.) / 1.1)
        assert data['adjustment']['events_count'] == 1
        if period == 'D':
            assert data['bars'][-1]['close'] == raw['bars'][-1]['close']
            assert data['bars'][-1]['ma20'] != raw['bars'][-1]['ma20']
    else:
        assert data['adjustment']['reason'] and data['bars'] == raw['bars']


def test_instrument_window_rejects_invalid_basis_and_anchor(quotes, monkeypatch):
    market, days = quotes
    for basis in ('forward', 'invalid'):
        with pytest.raises(HTTPException) as err:
            market_desk.instrument_window(days[-1], '000001.SH', 'D', basis)
        assert err.value.status_code == 422
    symbol = '600001.SH'
    market._reference()['master'][symbol] = {'instrument_id': symbol, 'name': '测试股票', 'kind': 'stock'}
    rows = market.bars('000001.SH', days[-1])
    monkeypatch.setattr(market, 'bars', lambda *_: rows)
    monkeypatch.setattr(market, 'prices', lambda *_: (rows, dict(anchor=days[-2], usable=False)))
    with pytest.raises(HTTPException) as err:
        market_desk.instrument_window(days[-1], symbol, 'D', 'forward')
    assert err.value.status_code == 409



def test_explain_coverage_compares_identities_and_separates_unavailable_returns():
    day = '2026-04-08'
    master = {key: dict(instrument_id=key, kind='stock', list_date=day) for key in ('A', 'B', 'C', 'D', 'E')}
    master['C']['end_date'] = '2026-04-07'
    master['D']['list_date'] = '2026-04-09'
    master['E']['kind'] = 'index'
    master['A']['end_date'] = day
    a = dict(instrument_id='A', date=day, change_pct=0)
    extra = dict(instrument_id='C', date=day, change_pct=None, change_reason='corporate_action')
    # Counts alone match. One listed stock is missing, another is outside scope.
    check = market_desk._quote_check([a, extra], master, day)
    assert (check['expected'], check['matched'], check['missing'], check['outside']) == (2, 1, 1, 1)
    assert check['unavailable'] == 1
    assert [(v['instrument_id'], v['reason']) for v in check['issues']] == [
        ('B', 'no_quote'), ('C', 'outside'), ('C', 'corporate_action')]
    assert market_desk._quote_check([a, a], master, day) is None
    assert market_desk._quote_check([{**a, 'date': '2026-04-09'}], master, day) is None
    assert market_desk._quote_check([a], {}, day) is None
    big = {str(i): dict(instrument_id=str(i), list_date=day, kind='stock') for i in range(203)}
    capped = market_desk._quote_check([], big, day)
    assert capped['missing'] == 203 and capped['omitted'] == 3 and len(capped['issues']) == 200


@pytest.mark.parametrize('slot,scope', [('auction', 'requested'), ('0935', 'observed'), ('close', 'total')])
def test_archive_breadth_receipts_require_consistent_retained_counts(slot, scope):
    from app.services.desk_coverage import _quote_receipt

    def reading(**changes):
        breadth = {scope: 5, 'valid': 4, 'up': 2, 'flat': 1, 'down': 1, **changes}
        return _quote_receipt({'slot': slot, 'market_pulse': {'breadth': breadth}})

    assert reading() == dict(scope=scope, total=5, valid=4)
    for patch in [{scope: None}, {scope: 3}, {'down': True}, {'up': -1}, {'valid': 3}, {'flat': 1.0}]:
        assert reading(**patch) is None
    assert _quote_receipt({'slot': slot}) is None
