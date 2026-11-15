"""Breadth remains a strict per-security comparison and builds once per generation."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from threading import Event
import pandas as pd
import pytest
from app.analytics.market import MarketData
from test_market_compact_reads import retained_market


def test_projection_preserves_gaps_actions_unknowns_and_excludes_beijing(retained_market, monkeypatch):
    root, days, _ = retained_market
    market=MarketData(root)
    frame=market._daily_frame().copy()
    # Include a Beijing stock, a Shanghai calendar gap, duplicate quote dates
    # and absent previous prices. None can become a cross-security comparison.
    beijing=frame.loc[frame.instrument_id=='000001.SZ'].copy()
    beijing['instrument_id']='920001.BJ';beijing['amount']=999999.
    frame=pd.concat([frame,beijing],ignore_index=True)
    frame=frame[~((frame.instrument_id=='688001.SH') & (frame.date==days[1]))].copy()
    frame.loc[(frame.instrument_id=='000001.SZ') & (frame.date==days[0]),'close']=float('nan')
    frame=pd.concat([frame,frame.iloc[[1]]],ignore_index=True).sort_values(['instrument_id','date'],kind='stable')
    before=frame.copy(deep=True)
    monkeypatch.setattr(market,'_daily_frame',lambda:frame)
    got=market.breadth_history()
    assert [r['observed'] for r in got]==[3,3,3]
    assert got[0]['up']==got[0]['down']==got[0]['flat']==0
    assert got[2]['unknown']==1  # 688001 has no strictly previous session.
    assert got[2]['up']==2
    assert all(r['amount']<999999 for r in got)
    assert market.breadth_history(days[1])==got[:2]
    got[0]['up']=999
    assert market.breadth_history()[0]['up']==0
    pd.testing.assert_frame_equal(frame,before)
    market.close()


def test_concurrent_cold_breadth_is_built_only_once(retained_market,monkeypatch):
    root,days,_=retained_market;market=MarketData(root)
    original=market._daily_frame;entered=Event();release=Event();calls=[]
    def delayed():
        calls.append(1);entered.set()
        assert release.wait(3)
        return original()
    monkeypatch.setattr(market,'_daily_frame',delayed)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first=pool.submit(market.breadth_history)
        assert entered.wait(2)
        second=pool.submit(market.breadth_history,days[-1])
        try:
            with pytest.raises(TimeoutError):second.result(timeout=.05)
        finally:release.set()
        assert first.result(timeout=3)==second.result(timeout=3)
    assert calls==[1]
    market.close()


def test_missing_company_action_file_leaves_breadth_prices_unknown(retained_market):
    root,_,_=retained_market
    (root/'published'/'fixture'/'corporate-actions.parquet').unlink()
    market=MarketData(root)
    result=market.breadth_history()
    assert result
    for row in result:
        assert (row['up'],row['down'],row['flat'],row['unknown'])==(0,0,0,3)
        assert row['observed']==3 and row['amount']==3000.
    market.close()


@pytest.mark.parametrize('invalid_close',[float('nan'),float('inf'),0.,-1.])
def test_invalid_close_is_unknown_on_both_sides_of_comparison(retained_market,monkeypatch,invalid_close):
    root,days,_=retained_market;market=MarketData(root)
    frame=market._daily_frame().copy()
    frame.loc[frame.instrument_id.eq('000001.SZ') & frame.date.eq(days[1]),'close']=invalid_close
    monkeypatch.setattr(market,'_daily_frame',lambda:frame)
    result=market.breadth_history()
    assert [(row['up'],row['unknown']) for row in result]==[(0,3),(1,2),(2,1)]
    assert all(row['up']+row['down']+row['flat']+row['unknown']==row['observed']==3
               and row['amount']==3000. for row in result)
    market.close()
