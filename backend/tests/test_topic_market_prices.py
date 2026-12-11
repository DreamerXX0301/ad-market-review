"""Keep directory prices on exact source endpoints, including on cache hits."""
from hashlib import sha256
import json
from math import sin
import os

import pytest

from app.services import sector_charts as charts, sector_strategies as strategies
from app.services import topic_market_prices as prices
from app.services.sector_history import _catalog, normalize_sector_history
from app.services.market_supplement import SupplementCache
from test_platform import isolated
from test_sector_charts import CODE, DAY
from test_sector_strategies import cached, workspace


def metrics(workspace, range_start=None, day=DAY):
    market = workspace.market
    identity = _catalog(market.reference())[0][CODE]
    return prices.index_metrics(market, market.status(), market.calendar(), day, range_start,
                                {CODE: identity})[CODE]


def close(index):
    return 100 + sin(index/4)*5 + index*.01


def test_exact_baselines_cold_chart_and_warm_memo_revalidate_original_bytes(workspace, monkeypatch):
    result = cached(workspace)
    day_index = workspace.market.calendar().index(DAY)
    by_price = metrics(workspace, DAY)
    for field, offset in (('daily_return_pct', 1), ('return_7d_pct', 7), ('return_30d_pct', 30),
                          ('range_return_pct', 1)):
        assert by_price[field] == pytest.approx((close(day_index)/close(day_index-offset)-1)*100)
    assert not by_price['price_reasons']
    start = workspace.market.calendar()[day_index-6]
    with monkeypatch.context() as patch:
        patch.setattr(charts, '_read_chart_cache', lambda *args, **kw: pytest.fail('reuse warmed exact points'))
        assert metrics(workspace, start)['range_return_pct'] == pytest.approx(by_price['return_7d_pct'])

    raw = charts._root()/result['record']['raw_artifact']
    before = raw.stat()
    raw.write_bytes(b' '*before.st_size)
    os.utime(raw, ns=(before.st_atime_ns, before.st_mtime_ns))
    damaged = metrics(workspace)
    assert damaged['daily_return_pct'] is None and damaged['return_30d_pct'] is None
    assert set(damaged['price_reasons']) == {'daily_return_pct', 'return_7d_pct', 'return_30d_pct'}


def test_day_file_reuses_signed_previous_endpoint_and_detects_conflict_with_chart(workspace, monkeypatch):
    market = workspace.market
    days = market.calendar()
    identity = _catalog(market.reference())[0][CODE]
    start, base = days[-7], days[-8]
    raw_prices = workspace.adapter.request('/source-fixture', {'thscode': CODE,
        'start': charts._midnight(days[-2]), 'end': charts._midnight(DAY)})
    raw_prices['data']['item'][-1]['close_price'] += .5
    daily_row = normalize_sector_history(raw_prices, identity, DAY, days[-2])
    from app.services import sector_history as history
    doc = {'target_date': DAY, 'sector_index_history': {DAY: {'date': DAY, 'source': 'fuyao',
           'normalization_version': history.NORMALIZATION_VERSION, 'items': [daily_row],
           'coverage': {'expected_previous_date': days[-2]}}}}
    calls = []

    def load(snapshot_id, *, dates, fields):
        calls.append((snapshot_id, dates, fields))
        return doc

    monkeypatch.setattr(prices, 'load_supplement', load)
    from_day_file = metrics(workspace, DAY)
    assert from_day_file['daily_return_pct'] == daily_row['change_pct']
    assert from_day_file['range_return_pct'] == daily_row['change_pct']
    assert from_day_file['return_7d_pct'] is None
    assert len(calls) == 1 and set(calls[0][1]) == {DAY, days[-2], base, days[-31]}

    cached(workspace)
    conflicting = metrics(workspace, start)
    assert conflicting['daily_return_pct'] is None and conflicting['range_return_pct'] is None
    assert '冲突' in conflicting['price_reasons']['return_7d_pct']


def test_day_only_never_replays_charts_and_marks_unresolved_daily_return(workspace, monkeypatch):
    market = workspace.market
    calendar = market.calendar()
    ident = _catalog(market.reference())[0][CODE]
    cached(workspace)
    monkeypatch.setattr(prices, '_chart_points', lambda *args: pytest.fail('day reads must not replay charts'))

    def read():
        return prices.index_metrics(market, market.status(), calendar, DAY, None, {CODE: ident}, day_only=True)[CODE]

    missing = read()
    assert missing['daily_return_pct'] is None and missing['daily_return_pending']
    assert 'return_7d_pct' not in missing
    prior = calendar[-2]
    source = workspace.adapter.request('/source-fixture', {'thscode': CODE,
        'start': charts._midnight(prior), 'end': charts._midnight(DAY)})
    row = normalize_sector_history(source, ident, DAY, prior)
    monkeypatch.setattr(prices, '_supplement_dates', lambda *args: {DAY: [row]})
    early = read()
    assert early['daily_return_pct'] == row['change_pct'] and not early['daily_return_pending']


def test_worker_reuses_validated_points_and_bypasses_disposable_cache_damage(workspace, monkeypatch):
    market = workspace.market
    cached(workspace)
    plan = charts.plan_sector_chart(market, CODE, DAY)
    verified = charts.collect_sector_chart(market, plan, workspace.adapter)
    warmed = strategies.prewarm_collected_sector(market, plan, verified)
    assert warmed['persistent']
    with strategies._SUMMARY_LOCK:
        strategies._SUMMARIES.clear()
    with monkeypatch.context() as patch:
        patch.setattr(charts, '_read_chart_cache', lambda *args, **kw: pytest.fail('worker points already verified'))
        assert metrics(workspace, DAY)['return_30d_pct'] is not None

    _, content, receipt = strategies._summary_paths(strategies._summary_scope(plan, market.calendar()))
    saved = json.loads(content.read_bytes())
    saved['entry']['recent_closes'][DAY] = 1
    mutated = json.dumps(saved).encode()
    content.write_bytes(mutated)
    proof = json.loads(receipt.read_bytes())
    receipt.write_text(json.dumps({**proof, 'bytes': len(mutated), 'sha256': sha256(mutated).hexdigest()}))
    expected = (close(len(market.calendar()) - 1)/close(len(market.calendar()) - 31)-1)*100
    assert metrics(workspace)['return_30d_pct'] == pytest.approx(expected)


def test_exact_old_endpoints_use_short_accepted_prefix_before_latest_chain(workspace, monkeypatch):
    market = workspace.market
    calendar = market.calendar()
    cached(workspace)
    anchor = calendar[-25]
    plan = charts.plan_sector_chart(market, CODE, anchor)
    charts.collect_sector_chart(market, plan, workspace.adapter)
    identity = _catalog(market.reference())[0][CODE]
    point_dates = (DAY, calendar[-8])
    days = {}
    for date in point_dates:
        prior = calendar[calendar.index(date)-1]
        pair = workspace.adapter.request('/source-fixture', {'thscode': CODE,
            'start': charts._midnight(prior), 'end': charts._midnight(date)})
        days[date] = [normalize_sector_history(pair, identity, date, prior)]
    monkeypatch.setattr(prices, '_supplement_dates', lambda *args: days)
    reads = []
    original = charts._read_cached

    def track(plan, *args, **kwargs):
        reads.append(plan['as_of'])
        return original(plan, *args, **kwargs)

    monkeypatch.setattr(charts, '_read_cached', track)
    view = metrics(workspace)
    assert view['return_30d_pct'] == pytest.approx((close(len(calendar)-1)/close(len(calendar)-31)-1)*100)
    assert metrics(workspace, DAY)['range_return_pct'] == view['daily_return_pct']
    assert reads == [anchor]


def test_id_conflict_in_accepted_chart_is_unknown_without_altering_the_chart_view(workspace):
    market = workspace.market
    cached(workspace)
    catalog = market.ref['concept_catalog'].pop()
    market.ref['industry_catalog'].append(catalog)
    assert charts.read_sector_chart(market, CODE, DAY)['available'] is True
    assert metrics(workspace)['daily_return_pct'] is None


def test_cold_close_reader_matches_full_replay_and_rechecks_both_artifacts(workspace, monkeypatch):
    accepted = cached(workspace)
    market = workspace.market
    calendar = market.calendar()
    plan = charts.plan_sector_chart(market, CODE, DAY)
    days = set(calendar[-31:])
    dates_by_stamp = {charts._midnight(day): day for day in calendar}
    full = charts._read_cached(plan, calendar, verify_identity=True)
    with monkeypatch.context() as patch:
        patch.setattr(charts, '_replay_record', lambda *args, **kwargs: pytest.fail('standalone receipt needs no full reconstruction'))
        points = charts.read_cached_closes(plan, calendar, dates_by_stamp, days)
    assert points.points == {row['date']: row['close'] for row in full[0]['bars'] if row['date'] in days}
    assert points.view_evidence == full.view_evidence

    normalized = charts._root()/accepted['artifact']
    previous = normalized.stat()
    normalized.write_bytes(b' '*previous.st_size)
    os.utime(normalized, ns=(previous.st_atime_ns, previous.st_mtime_ns))
    with pytest.raises(ValueError, match='SHA'):
        charts._revalidate_view(points.view_evidence)
    with pytest.raises(ValueError, match='SHA'):
        charts.read_cached_closes(plan, calendar, dates_by_stamp, days)


@pytest.mark.parametrize('damage,error', [
    ('remote_ohlc', 'OHLC'), ('remote_duplicate', '重复日线'),
    ('remote_code', '行代码'), ('non_midnight', '窗口外'), ('anchor_missing', '所选交易日日K'),
])
def test_cold_close_reader_verifies_rows_outside_projection(workspace, damage, error):
    accepted = cached(workspace)
    market = workspace.market
    calendar = market.calendar()
    plan = charts.plan_sector_chart(market, CODE, DAY)
    raw = json.loads((charts._root()/accepted['record']['raw_artifact']).read_bytes())
    rows = raw['data']['item']
    if damage == 'remote_ohlc':
        rows[0]['high_price'] = rows[0]['close_price'] / 10
    elif damage == 'remote_duplicate':
        rows.append(rows[0].copy())
    elif damage == 'remote_code':
        rows[0]['thscode'] = '886002.TI'
    elif damage == 'non_midnight':
        rows[0]['date_ms'] += 1
    else:
        rows.pop()
    # Publish fixture bytes with matching SHAs to exercise semantic validation.
    SupplementCache(charts._root()).accept('fuyao', 'sector-chart', charts._cache_key(plan),
                                           plan['request_signature'], accepted['record'], raw)
    dates_by_stamp = {charts._midnight(day): day for day in calendar}
    days = set(calendar[-31:-1])
    with pytest.raises(ValueError, match=error):
        charts._read_cached(plan, calendar, verify_identity=True)
    with pytest.raises(ValueError, match=error):
        charts.read_cached_closes(plan, calendar, dates_by_stamp, days)
