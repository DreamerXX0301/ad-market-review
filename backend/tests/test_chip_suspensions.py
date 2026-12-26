"""A halt releases a chip slot only with dated evidence. Price history stays unchanged."""

import pytest

from app.adapters import baostock_public, free_turnover as feed, stock_tape as provider
from app.adapters.providers import ProviderError
from app.analytics import stock_turnover as store
from app.analytics.stock_tape import chip_dates, rate_days, rate_window
from app.core import atomic_json
from app.services import market_suspensions as archive, stock_tape as tape, stock_turnover as primary
from test_free_turnover import _sina, _sohu
from test_platform import isolated as isolated
from test_stock_prepare import enable, read
from test_stock_tape import DAY, SYMBOL, Market, consume, create, local as local, rates
from test_stock_turnover import advance, ready as ready, session


def halt(d):
    return [d, 'sz.000818', '10', '10', '10', '10', '', '', '3', '', '0']


def baostock_days(market, halted):
    return [halt(d) if d in halted else session(d)[0] for d in market.dates[-420:]]


def archived(first, last, **changes):
    item = dict(instrument_id=SYMBOL, start_date=first, end_date=last, state='suspended',
                full_session=True, source='exchange', source_url='https://www.szse.cn/test')
    archive._path().parent.mkdir(exist_ok=True, parents=True)
    atomic_json(archive._path(), {'version': archive.VERSION, 'items': [{**item, **changes}]})


def test_individual_halts_are_skipped_in_worker_and_readback_at_each_cursor(local, monkeypatch):
    market, client, calls = local
    days = market.dates
    halted = set(days[-75:-65] + days[-54:-51])
    for d in halted:
        del market.stock[d]
    enable(client)

    def history(start, *, symbol, end, daily):
        assert (start, symbol, end, daily) == (days[-420], SYMBOL, DAY, True)
        calls.append('history')
        return baostock_days(market, halted)

    def unavailable(*args, **kwargs):
        raise ProviderError('测试日线不可用')

    monkeypatch.setattr(provider, 'collect', unavailable)
    monkeypatch.setattr(baostock_public, 'collect', history)
    create(client, 'chips')
    assert consume()['status'] == 'succeeded'
    for offset, count in ((-76, 0), (-65, 10), (-51, 13), (-1, 13)):
        tape_data = read(client, days[offset])
        chips = tape_data['chips']
        assert chips['verified'] == chips['needed'] == 210 and chips['complete']
        assert chips['window_start'] == days[offset - 209 - count]
        assert chips['skipped_suspensions'] == count
        assert chips['days'][-1]['date'] == days[offset]
        skipped = [r for r in chips['days'] if r.get('suspended')]
        assert [r['date'] for r in skipped] == sorted(d for d in halted if d <= days[offset])
        assert all(r['source'] == 'BaoStock' and len(r['sha256']) == 64
                   and not r['needs_turnover'] and 'turnover_pct' not in r and 'close' not in r for r in skipped)
        assert 'chips' not in tape_data['opening']['missing']
        assert create(client, 'chips', date=days[offset]).json()['cache_hit']
    selected_halt = read(client, days[-52])
    assert not selected_halt['chips']['complete'] and not selected_halt['opening']['missing']
    assert selected_halt['chips']['window_start'] is None and '停牌' in selected_halt['chips']['reason']
    assert calls == ['history']


@pytest.mark.parametrize('indexed', [False, True])
def test_daily_archive_rechecks_status_behind_an_old_lookup_and_detects_damage(ready, monkeypatch, indexed):
    market, client, calls = ready
    d = market.dates[-2]
    del market.stock[d]
    other = '600519.SH'
    monkeypatch.setattr(store, 'GROUP_SIZE', 3 if indexed else 20)

    def collect(day):
        calls.append(day)
        return [halt(day), [day, 'sh.600519', *session(day)[0][2:]]] if day == d else session(day)

    import pandas as pd

    def local_day(day):
        row = market.stock[day] if day != d else dict(market.stock[DAY], date=d, instrument_id=other)
        return pd.DataFrame([row])

    monkeypatch.setattr(market, 'stock_daily_for_turnover', local_day)
    monkeypatch.setattr(baostock_public, 'collect', collect)
    primary.create(market)
    for _ in range(3):
        advance()
    originals = primary.receipts(market.dates)
    assert bool(list(primary._lookups(originals))) is indexed
    assert store.read(SYMBOL, originals[d]) is None
    assert not primary.stock_rows(SYMBOL, [d])[0]
    assert store.suspended(SYMBOL, originals[d]) and not store.suspended(other, originals[d])
    assert not store.suspended('000818.SH', originals[d])
    before = read(client)['chips']
    assert before['skipped_suspensions'] == 1 and before['verified'] == 2
    assert before['days'][-2]['sha256'] == originals[d]['sha256']
    assert before['days'][-2]['suspended'] and 'turnover_pct' not in before['days'][-2]
    store._path(originals[d]['sha256']).write_bytes(b'damaged')
    after = read(client)['chips']
    assert after['skipped_suspensions'] == 0 and not after['days'][-2].get('suspended')
    assert 'reason' in after['days'][-2] and len(calls) == 3


@pytest.mark.parametrize('fault', ['absent', 'normal', 'shares', 'amount', 'turn', 'moved', 'bad-number', 'bad-price',
                                   'local-trade', 'action', 'unknown-action'])
def test_unexplained_or_contradictory_rows_keep_the_slot(fault):
    market = Market()
    d = market.dates[-2]
    if fault != 'local-trade':
        del market.stock[d]
    body = baostock_days(market, {d})
    if fault == 'absent':
        body.pop(-2)
    elif fault == 'bad-price':
        body[-2][2:6] = ['NaN'] * 4
    elif fault in ('normal', 'shares', 'amount', 'turn', 'moved', 'bad-number'):
        index = {'normal': 10, 'shares': 6, 'amount': 7, 'turn': 9, 'moved': 2, 'bad-number': 7}[fault]
        body[-2][index] = 'NaN' if fault == 'bad-number' else '1'
    elif fault == 'action':
        market.events = [dict(date=d, dividend_per_share=1, per_share_bonus=0,
                              allotment_ratio=0, allotment_price=0)]
    elif fault == 'unknown-action':
        market.stock[DAY]['corporate_action_coverage_known'] = False
    value = rate_window(body, SYMBOL, DAY, market.stock, market.dates, market.events,
                        window=[market.dates[-420], DAY, 420], baostock=True)
    assert value['verified'] == 209 and not value['complete']
    assert value['skipped_suspensions'] == int(fault == 'unknown-action')
    assert 'reason' in value['days'][-1 if fault == 'unknown-action' else -2]


def test_only_full_dated_archive_may_explain_local_absence_and_replacement_takes_effect(local, monkeypatch):
    market, client, _ = local
    d = market.dates[-9]
    del market.stock[d]
    body = rates(market)
    body['data']['klines'].pop(-9)
    monkeypatch.setattr(provider, 'collect', lambda *a, **kw: body)
    create(client, 'chips')
    assert consume()['status'] == 'partial'
    for changes in [dict(full_session=False), dict(instrument_id='600519.SH'),
                    dict(source_url='https://example.invalid/test'), dict(start_date=DAY)]:
        archived(d, d, **changes)
        assert read(client)['chips']['verified'] == 209
    archived(d, d)
    recovered = read(client)['chips']
    assert recovered['complete'] and recovered['window_start'] == market.dates[-211]
    assert recovered['days'][-9]['source'] == 'exchange'
    assert recovered['days'][-9]['source_url'] == 'https://www.szse.cn/test'
    archive._path().unlink()
    assert read(client)['chips']['verified'] == 209


def test_first_supplement_recognizes_evidence_even_without_any_prior_turnover(local, monkeypatch):
    market, client, hits = local
    d = market.dates[-2]
    del market.stock[d]
    archived(d, d)
    enable(client)
    before = read(client)
    assert not before['chips']['available'] and before['chips']['verified'] == 0
    assert before['chips']['days'][-2]['suspended'] and 'chips' in before['opening']['missing']
    fetched = []

    def sohu(symbol, dates, *, guard):
        fetched.extend(dates)
        return _sohu(dates)

    monkeypatch.setattr(feed, 'sohu', sohu)
    create(client, 'chips')
    assert consume()['status'] == 'succeeded'
    assert not hits and sorted(fetched) == [day for day in market.dates[-211:] if day != d]
    after = read(client)
    assert after['chips']['verified'] == 210 and after['chips']['skipped_suspensions'] == 1
    assert 'chips' not in after['opening']['missing']
    assert create(client, 'chips').json()['cache_hit']


@pytest.mark.parametrize('change', [{}, {'corporate_action_coverage_known': False}, {'low': 9}, {'amount': 1}])
def test_zero_volume_alone_does_not_release_a_slot_or_override_a_conflict(change):
    market = Market()
    d = market.dates[-2]
    market.stock[d].update(low=10, high=10, amount=0, volume=0)
    market.stock[d].update(change)
    rows = {stamp: dict(raw, turnover_pct=2.5) for stamp, raw in market.stock.items() if stamp != d}
    args = rows, SYMBOL, DAY, market.stock, market.dates, []
    assert rate_days(*args)['verified'] == 209
    with_proof = rate_days(*args, suspensions={d: {'source': 'exchange'}})
    assert with_proof['verified'] == (209 if change else 210)
    assert with_proof['skipped_suspensions'] == int(not change)


def test_extended_gap_drives_open_repair_without_fetching_halts_or_widening_request_budget(local, monkeypatch):
    from app.services.stock_rate_history import capture

    market, _, _ = local
    d, gap = market.dates[-2], market.dates[-211]
    del market.stock[d]
    rows = {stamp: dict(raw, turnover_pct=2.5) for stamp, raw in market.stock.items() if stamp != gap}
    cached = rate_days(rows, SYMBOL, DAY, market.stock, market.dates, [], suspensions={d: {'source': 'exchange'}})
    assert cached['verified'] == 209 and cached['window_start'] == gap
    context = (market.stock, market.dates)
    values = {k: {'complete': True} for k in tape.SCOPES['minutes']}
    assert tape._needs(market.dates, DAY, dict(values, chips=cached), set()) == ['chips']
    assert tape._windows('chips', cached, context, market, DAY) == [[gap, gap, 1]]
    calls = []
    for key, sample in [('sina', _sina), ('sohu', _sohu)]:
        def fetch(symbol, dates, *, guard, name=key, reply=sample):
            calls.append((name, dates))
            return reply(dates)
        monkeypatch.setattr(feed, key, fetch)
    params = tape._plan(market, SYMBOL, DAY, 'chips', turnover_policy=feed.HISTORY)
    proof, accepted, issue = capture('chip-test', params, market, context, cached, lambda: None)
    assert accepted == [gap] and proof['cross_checked'] == 1 and not issue
    assert calls == [('sina', [gap]), ('sohu', [gap])]
    evidence, count = tape.collect_fields('chip-test', params, market, {'chips': cached}, [],
                                          lambda: None, lambda *_: None)
    assert count == 1 and evidence['chips']['complete']
    assert calls[2:] == calls[:2]


def test_bounded_history_cannot_borrow_quotes_beyond_the_window_or_hide_unknowns():
    market = Market()
    # Even with more dates in the exchange calendar, keep the 420-session contract.
    assert len(chip_dates(market.dates, set(market.dates[-212:-1]))) == 209
    assert chip_dates(market.dates, {DAY}) == []
    d = market.dates[-2]
    rows = baostock_days(market, {d})
    del market.stock[d]
    rows[-2][6:8] = ['0', '0.0000']
    rows[-211][9] = ''
    chips = rate_window(rows, SYMBOL, DAY, market.stock, market.dates, [],
                        window=[market.dates[-420], DAY, 420], baostock=True)
    assert chips['verified'] == 209 and chips['skipped_suspensions'] == 1
    assert chips['days'][-211]['needs_turnover'] and chips['window_start'] == market.dates[-211]
