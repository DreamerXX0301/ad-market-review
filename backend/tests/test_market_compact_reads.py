"""Cold stock reads stay bounded; compact whole-market reads preserve evidence."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import shutil

import pandas as pd
import duckdb
import pytest

from app.analytics.market import MarketData
from app.services.sync_service import midnight_ms


@pytest.fixture
def retained_market(tmp_path):
    days = ['2026-01-05', '2026-01-06', '2026-01-07']
    symbols = ['000001.SZ', '600000.SH', '688001.SH']
    folder = tmp_path/'published'/'fixture'; folder.mkdir(parents=True)
    rows = [{'instrument_id': symbol, 'date': day, 'open': 10., 'high': 11., 'low': 9.,
             'close': 10.+i, 'volume': 100., 'amount': 1000., 'source': 'fixture', 'price_basis': 'none'}
            for symbol in symbols for i, day in enumerate(days)]
    # Keep valid OHLC while changing closes.
    for row in rows: row['high'] = row['close'] + 1
    pd.DataFrame(rows).to_parquet(folder/'daily.parquet', index=False)
    pd.DataFrame([{'thscode': '600000.SH', 'ex_date_ms': midnight_ms(days[1])},
                  {'thscode': '600000.SH', 'ex_date_ms': midnight_ms(days[1])}]).to_parquet(folder/'corporate-actions.parquet', index=False)
    reference = {'calendar': days, 'master': {s: {'kind': 'stock', 'name': s} for s in symbols},
                 'pool_history': {days[0]: {'limitup': [{'thscode': '600000.SH'}], 'coverage': {'limitup': {'complete': True}}},
                                  days[1]: {'limitup': [{'thscode': '000001.SZ'}], 'coverage': {'limitup': {'complete': False}}}},
                 'pool_trade_date': days[2], 'limitup': [], 'pool_coverage': {'limitup': {'complete': True}}}
    (folder/'reference.json').write_text(json.dumps(reference))
    head = {'snapshot_id': 'fixture', 'data_begin': days[0], 'data_end': days[-1]}
    (folder/'manifest.json').write_text(json.dumps({'summary': head}))
    (tmp_path/'published'/'market-head.json').write_text(json.dumps(head))
    return tmp_path, days, symbols


def test_cold_bars_are_bounded_and_match_cached_rows_including_evidence(retained_market, monkeypatch):
    root, days, symbols = retained_market
    market = MarketData(root)
    with monkeypatch.context() as patch:
        patch.setattr(market, '_daily_frame', lambda: pytest.fail('a stock chart must not load all securities'))
        cold = {s: market.bars(s) for s in symbols}
        assert market.bars(symbols[0], days[0]) == cold[symbols[0]][:1]
        assert market.bars('999999.SH') == []
        assert market._frame is None
    market._daily_frame()
    assert {s: market.bars(s) for s in symbols} == cold
    assert [r['limit_up'] for r in cold['600000.SH']] == [True, None, False]
    assert [r['limit_up'] for r in cold['000001.SZ']] == [False, True, False]
    assert [r['corporate_action'] for r in cold['600000.SH']] == [False, True, False]
    assert len(cold['600000.SH']) == 3  # Duplicate evidence cannot duplicate quotes.
    assert all(r['corporate_action_coverage_known'] is True for r in cold['600000.SH'])
    cold['600000.SH'][0]['close'] = -1
    assert market.bars('600000.SH')[0]['close'] == 10.


def test_compact_frame_keeps_date_filters_and_aggregations_compatible(retained_market):
    root, days, symbols = retained_market
    market = MarketData(root)
    frame = market._daily_frame()
    assert all('pyarrow' in str(frame[field].dtype) for field in ('instrument_id', 'date', 'limit_up'))
    assert frame.close.dtype == 'float64'
    # Arbitrary calendar bounds (including nontrading dates) keep string-date semantics.
    assert sum(len(v) for v in market.history_panel('2026-01-10', lookback=2).values()) == 6
    assert len(market.panel(days[-1])) == 3
    assert [r['amount'] for r in market.turnover_history()] == [3000.] * 3
    breadth = market.breadth_history()
    assert [r['up'] for r in breadth] == [0, 2, 3]  # Action day is excluded for 600000.SH.
    assert market._daily_frame() is frame


def test_fixed_generation_small_stock_cache_reuses_quotes_without_sharing_mutable_rows(retained_market,monkeypatch):
    root,days,symbols=retained_market;market=MarketData(root);original=market._read_daily_frame;calls=[]
    def read(head,symbol=None,as_of=None):
        calls.append((symbol,as_of));return original(head,symbol,as_of)
    monkeypatch.setattr(market,'_read_daily_frame',read)
    for period in ('D','W','M'):market.chart(symbols[0],period,days[-1])
    assert calls==[(symbols[0],days[-1])]
    rows=market.bars(symbols[0],days[-1]);rows[0]['close']=-100
    assert market.bars(symbols[0],days[-1])[0]['close']==10.
    for number in range(20):market.bars(f'{number+100000:06}.SH',days[-1])
    assert len(market._symbol_bars)==16 and market._frame is None


def test_scalar_reader_serializes_threads_and_releases_on_generation_switch(retained_market):
    root,days,symbols=retained_market;market=MarketData(root)
    expected={symbol:market.bars(symbol) for symbol in symbols}
    reader=market._daily_reader;spill=Path(market._daily_reader_spill.name)
    assert reader.execute("SELECT current_setting('enable_external_file_cache')").fetchone()==(False,)
    assert reader.execute("SELECT current_setting('parquet_metadata_cache')").fetchone()==(True,)
    requests=symbols*8
    with ThreadPoolExecutor(max_workers=8) as pool:
        results=list(pool.map(market.bars,requests))
    assert results==[expected[symbol] for symbol in requests]
    assert market._daily_reader is reader and market._frame is None
    next_folder=root/'published'/'next-fixture';shutil.copytree(root/'published'/'fixture',next_folder)
    frame=pd.read_parquet(next_folder/'daily.parquet');frame['close']+=.25
    frame.to_parquet(next_folder/'daily.parquet',index=False)
    head={'snapshot_id':'next-fixture','data_begin':days[0],'data_end':days[-1]}
    (root/'published'/'market-head.json').write_text(json.dumps(head))
    assert market.bars(symbols[0])[0]['close']==10.25
    assert not spill.exists() and market._daily_reader is not reader
    with pytest.raises(Exception,match='closed'):reader.execute('SELECT 1')
    new_reader=market._daily_reader;new_spill=Path(market._daily_reader_spill.name)
    market.close()
    assert market._daily_reader is None and not new_spill.exists()
    with pytest.raises(Exception,match='closed'):new_reader.execute('SELECT 1')


@pytest.mark.parametrize('partitioned',[False,True])
@pytest.mark.parametrize('day_index',[0,1,2])
def test_raw_batch_history_matches_native_parquet_before_and_after_frame(retained_market,monkeypatch,partitioned,day_index):
    """Reuse only requested cached rows, preserving the raw source projection."""
    import app.analytics.market as module
    from app.analytics.market_storage import write_partitions
    root,old_days,symbols=retained_market;folder=root/'published'/'fixture'
    days=['2025-12-31','2026-01-05','2026-02-02'];path=folder/'daily.parquet'
    frame=pd.read_parquet(path);frame['date']=frame.date.map(dict(zip(old_days,days)))
    # Additional nullable source columns must stay raw, including their order.
    frame['source_note']=[None,'','原始来源']*3
    frame['verified_source']=pd.array([True,None,False]*3,dtype='boolean')
    frame['source_revision']=pd.array([1,None,2]*3,dtype='Int32')
    frame.to_parquet(path,index=False)
    requested=[symbols[2],symbols[0],symbols[2],'999999.SH','000001.SH']
    selected_day=days[day_index]
    con=duckdb.connect(':memory:')
    try:
        native=con.execute('SELECT * FROM read_parquet(?) WHERE instrument_id IN (SELECT unnest(?)) AND date>=? AND date<=? ORDER BY instrument_id,date',[str(path),requested,selected_day,selected_day]).fetchdf().to_dict('records')
        if partitioned:
            con.read_parquet(str(path)).create_view('prices')
            files,_=write_partitions(con,'prices','daily.parquet',root/'published',folder,'fixture')
            path.unlink()
    finally:con.close()
    expected={symbol:[] for symbol in dict.fromkeys(requested)}
    for row in native:expected[row['instrument_id']].append(row)
    market=MarketData(root);resolutions=[];resolve=module.parquet_input
    def recorded(path,**scope):
        value=resolve(path,**scope);resolutions.append((scope,value));return value
    monkeypatch.setattr(module,'parquet_input',recorded)
    with monkeypatch.context() as patch:
        patch.setattr(market,'_daily_frame',lambda:pytest.fail('bounded history must not build a full frame'))
        assert market.history_for_instruments(requested,start=selected_day,end=selected_day)==expected
    assert market._frame is None and resolutions[-1][0]=={'start':selected_day,'end':selected_day}
    if partitioned:assert len(resolutions[-1][1])==1  # Requested month only, not all three months.
    cached=market._daily_frame()
    assert 'limit_up' in cached.columns and 'corporate_action' in cached.columns
    assert market._daily_columns==tuple(frame.columns)
    before=len(resolutions)
    with monkeypatch.context() as patch:
        patch.setattr(module.duckdb,'connect',lambda *args,**kwargs:pytest.fail('existing frame must not open another reader'))
        actual=market.history_for_instruments(requested,start=selected_day,end=selected_day)
        assert actual==expected
        assert list(actual)==list(expected)
        assert all(tuple(row)==tuple(frame.columns) for rows in actual.values() for row in rows)
        assert market.history_for_instruments(requested,start=days[-1],end=days[0])=={symbol:[] for symbol in expected}
    assert len(resolutions)==before+2  # Check source signatures, never scan Parquet rows.
    actual[symbols[0]][0]['close']=-1
    assert market.history_for_instruments([symbols[0]],start=days[-1])[symbols[0]][0]['close']>0
    market.close()


def test_cached_raw_history_reloads_changed_legacy_input_without_stale_rows(retained_market):
    root,days,symbols=retained_market;market=MarketData(root)
    market._daily_frame();assert market._daily_columns and market._frame_source_stamp
    path=root/'published'/'fixture'/'daily.parquet'
    frame=pd.read_parquet(path);frame['close']+=.25;frame.to_parquet(path,index=False)
    result=market.history_for_instruments([symbols[0]],start=days[-1],end=days[-1])
    assert result[symbols[0]][0]['close']==12.25
    assert market._frame is None and market._frame_source_stamp is None


@pytest.mark.parametrize('start,end',[(None,None),('2026-01-05','2026-01-05'),('2026-01-06','2026-01-06'),('2026-01-04','2026-01-06'),('2026-01-06',None),(None,'2026-01-06'),('2026-01-07','2026-01-05')])
def test_cached_batch_date_clipping_keeps_duplicate_boundaries_gaps_and_nulls(retained_market,start,end):
    root,days,symbols=retained_market;path=root/'published'/'fixture'/'daily.parquet'
    frame=pd.read_parquet(path)
    # One security has duplicate exact endpoints and a missing middle quote;
    # another has a legacy NULL date, which cannot satisfy a date comparison.
    duplicate=frame.loc[(frame.instrument_id==symbols[0])&(frame.date==days[0])]
    frame=frame.loc[~((frame.instrument_id==symbols[0])&(frame.date==days[1]))]
    null=frame.iloc[:1].copy();null['instrument_id']=symbols[1];null['date']=None
    pd.concat([frame,duplicate,null]).to_parquet(path,index=False)
    market=MarketData(root);requested=[symbols[1],symbols[0],'999999.SH']
    expected=market.history_for_instruments(requested,start=start,end=end)
    market._daily_frame()
    actual=market.history_for_instruments(requested,start=start,end=end)
    assert actual==expected
    market.close()


def test_cached_raw_null_inference_is_preserved_across_internal_batches(retained_market):
    root,days,_=retained_market;path=root/'published'/'fixture'/'daily.parquet'
    base=pd.read_parquet(path).iloc[0].to_dict();symbols=[f'{600001+number:06}.SH' for number in range(270)]
    rows=[{**base,'instrument_id':symbol,'note':None if number<256 else 'later batch'} for number,symbol in enumerate(symbols)]
    pd.DataFrame(rows).to_parquet(path,index=False)
    market=MarketData(root);expected=market.history_for_instruments(symbols,start=days[0],end=days[0])
    market._daily_frame();actual=market.history_for_instruments(symbols,start=days[0],end=days[0])
    assert actual==expected
    market.close()


@pytest.mark.parametrize('start,end',[(None,None),('2026-01-05','2026-01-05'),('2026-01-06','2026-01-06'),('2026-01-04','2026-01-06'),('2026-01-06',None),(None,'2026-01-06'),('2026-01-07','2026-01-05')])
def test_close_evidence_projection_preserves_duplicates_nulls_bounds_and_order(retained_market,monkeypatch,start,end):
    from app.core import json_clean
    root,days,symbols=retained_market;path=root/'published'/'fixture'/'daily.parquet'
    frame=pd.read_parquet(path)
    duplicate=frame.iloc[:1].copy();duplicate['close']=None
    null=frame.iloc[:1].copy();null['instrument_id']=symbols[1];null['date']=None
    pd.concat([frame,duplicate,null]).to_parquet(path,index=False)
    market=MarketData(root);requested=[symbols[1],symbols[0],symbols[1],'999999.SH']
    raw=market.history_for_instruments(requested,start=start,end=end)
    expected={symbol:[{key:row[key] for key in ('date','close')} for row in rows] for symbol,rows in raw.items()}
    with monkeypatch.context() as patch:
        patch.setattr(market,'_daily_frame',lambda:pytest.fail('a close proof cannot initialize the full market frame'))
        cold=market.closing_prices_for_instruments(requested,start=start,end=end)
    assert json_clean(cold)==json_clean(expected) and list(cold)==list(expected)
    market._daily_frame()
    with monkeypatch.context() as patch:
        patch.setattr(duckdb,'connect',lambda *_a,**_kw:pytest.fail('warm close evidence must reuse its verified frame'))
        native=pd.DataFrame.to_dict
        def projected(frame,*args,**kwargs):
            assert set(frame.columns)=={'instrument_id','date','close'},'unrelated history columns were materialized'
            return native(frame,*args,**kwargs)
        patch.setattr(pd.DataFrame,'to_dict',projected)
        warm=market.closing_prices_for_instruments(requested,start=start,end=end)
    assert json_clean(warm)==json_clean(expected) and list(warm)==list(expected)
    assert all(set(row)=={'date','close'} for rows in warm.values() for row in rows)
    market.close()


def test_close_evidence_bounds_batch_and_invalidates_changed_source(retained_market):
    root,days,symbols=retained_market;market=MarketData(root);market._daily_frame()
    with pytest.raises(ValueError,match='256'):
        market.closing_prices_for_instruments([f'{600000+i:06}.SH' for i in range(257)])
    assert market.closing_prices_for_instruments([])=={}
    path=root/'published'/'fixture'/'daily.parquet';frame=pd.read_parquet(path)
    frame['close']+=.25;frame.to_parquet(path,index=False)
    rows=market.closing_prices_for_instruments([symbols[0]],start=days[-1],end=days[-1])
    assert rows[symbols[0]]==[{'date':days[-1],'close':12.25}]
    assert market._frame is None and market._frame_source_stamp is None
    rows[symbols[0]][0]['close']=-1
    assert market.closing_prices_for_instruments([symbols[0]],start=days[-1],end=days[-1])[symbols[0]][0]['close']==12.25
    market.close()


@pytest.mark.parametrize('dtype', ['Int64', 'Float64'])
def test_close_evidence_keeps_native_nullable_numbers_after_warm_batch_gather(retained_market, dtype):
    from app.core import json_clean
    root,days,symbols=retained_market;path=root/'published'/'fixture'/'daily.parquet'
    frame=pd.read_parquet(path);frame['close']=frame['close'].astype(dtype)
    frame.loc[(frame.instrument_id==symbols[0])&(frame.date==days[0]),'close']=pd.NA
    frame.to_parquet(path,index=False)
    market=MarketData(root);requested=[symbols[1],symbols[0]]
    expected=market.closing_prices_for_instruments(requested)
    market._daily_frame()
    actual=market.closing_prices_for_instruments(requested)
    assert json_clean(actual)==json_clean(expected)
    assert type(actual[symbols[0]][1]['close']) is type(expected[symbols[0]][1]['close'])
    market.close()


def declared_condition_market(retained_market,partitioned=False):
    from app.analytics.market import hash_file
    from app.analytics.market_storage import write_partitions
    root,days,symbols=retained_market;folder=root/'published'/'fixture';files=[]
    if partitioned:
        con=duckdb.connect(':memory:')
        try:
            con.read_parquet(str(folder/'daily.parquet')).create_view('quotes')
            files,_=write_partitions(con,'quotes','daily.parquet',root/'published',folder,'fixture')
        finally:con.close()
        (folder/'daily.parquet').unlink()
    for name in (('corporate-actions.parquet','reference.json') if partitioned else ('daily.parquet','corporate-actions.parquet','reference.json')):
        path=folder/name
        files.append({'role':name,'path':str(path.relative_to(root)),'bytes':path.stat().st_size,'sha256':hash_file(path)})
    head={'snapshot_id':'fixture','data_begin':days[0],'data_end':days[-1],'files':files}
    (folder/'manifest.json').write_text(json.dumps({'summary':head}))
    (root/'published/market-head.json').write_text(json.dumps(head))
    return MarketData(root),files


@pytest.mark.parametrize('role',['daily.parquet','corporate-actions.parquet','reference.json'])
def test_condition_source_token_never_hides_warm_corruption_or_missing_evidence(retained_market,role):
    market,files=declared_condition_market(retained_market)
    first=market.verify_condition_sources();assert first and hash(first)
    assert market._frame is None and market.verify_condition_sources()==first
    record=next(row for row in files if row['role']==role);path=market.data_dir/record['path'];original=path.read_bytes()
    path.write_bytes(bytes([original[0]^1])+original[1:])
    with pytest.raises(ValueError,match='SHA'):market.verify_condition_sources()
    path.write_bytes(original)
    assert market.verify_condition_sources()!=first
    path.unlink()
    with pytest.raises((ValueError,OSError)):market.verify_condition_sources()
    market.close()


@pytest.mark.parametrize('partitioned',[False,True])
def test_condition_source_token_is_lightweight_checks_partitions_and_observes_replacement(retained_market,monkeypatch,partitioned):
    market,files=declared_condition_market(retained_market,partitioned)
    with monkeypatch.context() as patch:
        patch.setattr(duckdb,'connect',lambda *_a,**_kw:pytest.fail('source validation cannot open DuckDB'))
        patch.setattr(market,'_daily_frame',lambda:pytest.fail('source validation cannot materialize quotes'))
        first=market.verify_condition_sources()
        record=next(row for row in files if row['role'].startswith('daily-partition/')) if partitioned else next(row for row in files if row['role']=='daily.parquet')
        path=market.data_dir/record['path'];original=path.read_bytes();temporary=path.with_suffix('.replacement')
        temporary.write_bytes(original);temporary.replace(path)
        assert market.verify_condition_sources()!=first, 'same-generation replacement must invalidate a derived cache key'
        path.write_bytes(bytes([original[0]^1])+original[1:])
        with pytest.raises(ValueError,match='SHA'):market.verify_condition_sources()
    market.close()


def test_undeclared_legacy_condition_source_cannot_authorize_cache_probe(retained_market,monkeypatch):
    root,_,_=retained_market;market=MarketData(root)
    monkeypatch.setattr(market,'_daily_source',lambda *_:pytest.fail('legacy fallback should not issue a cache token'))
    assert market.verify_condition_sources() is None
    market.close()


def test_watchlist_warm_read_checks_actual_published_action_file(retained_market, monkeypatch):
    from app.services.tracking_quotes import watchlist_quotes

    _, days, symbols = retained_market
    market, files = declared_condition_market(retained_market, partitioned=True)
    symbol = symbols[1]
    first = watchlist_quotes(market, [symbol], days, days[-1])
    assert first[(symbol, days[-1])]['action_dates'] == (days[1], days[1])
    monkeypatch.setattr(market, 'history_for_instruments', lambda *a, **kw: pytest.fail('warm quote read'))
    monkeypatch.setattr(market, 'actions_for_instruments', lambda *a, **kw: pytest.fail('warm action read'))
    assert watchlist_quotes(market, [symbol], days, days[-1]) == first
    path = market.data_dir / next(row['path'] for row in files if row['role'] == 'corporate-actions.parquet')
    original = path.read_bytes()
    path.write_bytes(bytes([original[0] ^ 1]) + original[1:])
    unavailable = watchlist_quotes(market, [symbol], days, days[-1])[(symbol, days[-1])]
    assert unavailable['close'] is unavailable['change_pct'] is unavailable['action_dates'] is None
    assert '未通过核验' in unavailable['source_reason']
    market.close()


@pytest.mark.parametrize('position', [0, 1, 2])
def test_desk_session_projection_matches_dated_panel_without_warming_all_history(retained_market, position):
    root, days, symbols = retained_market
    market = MarketData(root)
    day = days[position]
    try:
        projected = market.sector_quotes(day)
        assert market._frame is None and market._panel_inputs is None and not market._panels
        records, totals = market.session_quotes(day)
        flags, same_totals = market.session_quotes(day, event_flags=True)
        with_reasons, explained_totals = market.session_quotes(day, explain_changes=True)
        assert explained_totals == totals
        assert [{k: v for k, v in r.items() if k != 'change_reason'} for r in with_reasons] == records
        assert all('change_reason' not in r for r in records)
        if position == 0:
            assert {r['change_reason'] for r in with_reasons} == {'calendar_start'}
        elif position == 1:
            assert 'change_reason' not in with_reasons[0]
            assert with_reasons[1]['change_reason'] == 'corporate_action'
        assert totals == same_totals and 'limit_up' not in records[0]
        assert market._frame is None and market._panel_inputs is None
        assert len(records) == len(symbols)
        assert [r['date'] for r in totals] == days[max(0, position - 1):position + 1]
        assert all(r['date'] == day for r in records)
        expected = market.panel(day)
        fields = ('date', 'instrument_id', 'name', 'open', 'high', 'low', 'close', 'volume',
                  'amount', 'price_basis', 'change_pct', 'limit_up', 'corporate_action',
                  'corporate_action_coverage_known')
        assert [[r[k] for k in fields] for r in projected] == [[r[k] for k in fields] for r in expected]
        assert all(r['price_continuity'] is (r['change_pct'] is not None) for r in projected)
        assert [row['limit_up'] for row in flags] == [row['limit_up'] for row in expected]
        assert records == [{key: row[key] for key in records[0]} for row in expected]
        assert totals == market.turnover_history(day)[-2:]
        if position == 1:
            assert records[1]['change_pct'] is None  # ex-day
            assert records[0]['change_pct'] == pytest.approx(10)
    finally:
        market.close()


def test_desk_projection_does_not_compare_a_suspension_gap_or_repeat_a_symbol(retained_market):
    root, days, symbols = retained_market
    path = root/'published'/'fixture'/'daily.parquet'
    raw = pd.read_parquet(path)
    selected = raw[(raw.instrument_id != symbols[0]) | (raw.date != days[1])]
    selected.to_parquet(path, index=False)
    market = MarketData(root)
    try:
        result, _ = market.session_quotes(days[-1], explain_changes=True)
        assert result[0]['change_pct'] is None
        assert result[0]['change_reason'] == 'no_previous'
        sector = market.sector_quotes(days[-1])
        assert sector[0]['change_pct'] is None and sector[0]['price_continuity'] is False
    finally:
        market.close()
    pd.concat([selected, selected.tail(1)]).to_parquet(path, index=False)
    market = MarketData(root)
    try:
        with pytest.raises(ValueError, match='重复报价'):
            market.session_quotes(days[-1])
        with pytest.raises(ValueError, match='重复报价'):
            market.sector_quotes(days[-1])
    finally:
        market.close()


@pytest.mark.parametrize('partitioned', [False, True])
def test_display_panel_reuses_verified_values_without_seeding_strict_inputs(retained_market, monkeypatch, partitioned):
    from app.services import market_display_panel as view, pane_read_cache as cache
    root, days, _ = retained_market
    original, files = declared_condition_market(retained_market, partitioned=partitioned)
    monkeypatch.setattr(cache, 'sqlite_path', lambda: root/'business'/'app.sqlite3')
    day = days[-1]
    expected = original.panel(day)
    totals = original.turnover_history(day)
    expected_history = (original.breadth_history(day), totals)
    original.close()
    source = MarketData(root, 'fixture')
    assert source.session_turnover(day) == totals[-2:]
    assert source._frame is None
    assert view.display_panel(source, source.status(), day) == expected
    assert view.emotion_histories(source, source.status(), day) == expected_history
    source.close()
    path = root/'business'/cache.VERSION/day/(view.BLOCK+'.json')
    assert path.is_file() and path.stat().st_size < cache.MAX_BLOCK_BYTES
    monkeypatch.setattr(cache, '_memory', type(cache._memory)())
    monkeypatch.setattr(cache, '_memory_bytes', 0)
    reader = MarketData(root, 'fixture')
    with monkeypatch.context() as patch:
        patch.setattr(reader, '_daily_frame', lambda: pytest.fail('must not load full history for display'))
        result = view.display_panel(reader, reader.status(), day)
        assert result == expected and reader._panel_inputs is None
        assert view.emotion_histories(reader, reader.status(), day) == expected_history
        result[0]['close'] = -1
        assert view.display_panel(reader, reader.status(), day) == expected
    assert reader.panel(day) == expected and reader._panel_inputs is not None
    reader.close()
    # A broken record forces normal computation even though the publication
    # and observation day are unchanged.
    path.write_text('bad')
    monkeypatch.setattr(cache, '_memory', type(cache._memory)())
    monkeypatch.setattr(cache, '_memory_bytes', 0)
    rebuilt = MarketData(root, 'fixture')
    assert view.display_panel(rebuilt, rebuilt.status(), day) == expected
    assert rebuilt._panel_inputs is not None
    rebuilt.close()
    actions = root / next(f['path'] for f in files if f['role'] == 'corporate-actions.parquet')
    actions.unlink()
    damaged = MarketData(root, 'fixture')
    assert view._evidence(damaged, damaged.status(), day) is None
    damaged.close()


def test_display_block_rejects_another_date_and_limits_expansion(monkeypatch):
    from app.services import market_display_panel as view
    day = '2026-01-05'
    quote = {'date': day, 'instrument_id': '000001.SZ', 'close': 10.0, 'volume': 100,
             'change_pct': None, 'ma20': None, 'price_continuity': False}
    encoded = view._pack([quote])
    assert view._unpack(encoded, day) == [quote]
    with pytest.raises(ValueError):
        view._unpack(encoded, '2026-01-06')
    with pytest.raises(ValueError):
        view._unpack(view._pack([quote, quote]), day)
    monkeypatch.setattr(view, 'MAX_RAW_BYTES', 32)
    with pytest.raises(ValueError):
        view._unpack(encoded, day)


def test_recent_amount_window_preserves_all_rows_without_loading_whole_market(retained_market, monkeypatch):
    root, days, _ = retained_market
    expected = MarketData(root)
    market = MarketData(root, 'fixture')
    try:
        dates = days[-2:]
        expected_rank = expected.amount_top10_history(dates)
        expected_amount = expected.turnover_history(days[-1])[-2:]
        monkeypatch.setattr(market, '_daily_frame', lambda: pytest.fail('unbounded overview read'))
        assert market.amount_top10_history(dates) == expected_rank
        assert market.session_turnover(days[-1]) == expected_amount
        assert market.amount_top10_history(['1900-01-01'])['days'] == {}
    finally:
        market.close()
        expected.close()
