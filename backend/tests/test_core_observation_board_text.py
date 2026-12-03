"""Core cards reuse retained source descriptions without inferring N/M history."""
import pytest

from app.services import core_observation_worker as worker
from app.services.stock_board_presentation import retained_proof
from test_core_observation import env, add, _local_sources, BASE
from test_workspace import ws

SYMBOL = '003001.SZ'
DAY = '2026-10-23'
QUOTE = {'date':DAY, 'open':10, 'high':11, 'low':10, 'close':11, 'volume':100, 'price_basis':'none'}
CLOSE = {'date':DAY, 'price':11, 'board_type':'sealed', 'board_count':2}


def event(text='5天4板', **changes):
    return {'thscode':SYMBOL, 'date':DAY, 'last_price':11, 'continue_day_text':text, **changes}


def proof(rows=None, **changes):
    record = {'date':DAY, 'pool_kind':'limitup', 'items':rows if rows is not None else [event()], **changes}
    return retained_proof({'_supplement':{'snapshot_id':'fixture', 'annual_pools':{DAY:record}}}, 'fixture')


def test_retained_text_is_independent_of_continuous_height_without_extra_source_io(monkeypatch):
    from app.services import strategy_limits
    monkeypatch.setattr(strategy_limits, 'load_supplement', lambda *_a,**_k:pytest.fail('no supplement reload'))
    value = worker._source_board_text(proof(), SYMBOL, DAY, QUOTE, CLOSE)
    assert value['label']=='5天4板' and value['state']=='reported'
    assert value['window_sessions']==5 and value['limit_up_count']==4
    assert CLOSE['board_count']==2 and value['source_date']==DAY
    assert value['source_path']=='annual_pools.'+DAY


@pytest.mark.parametrize('changes', [
    {'date':'2026-10-22'}, {'pool_kind':'limitdown'},
    {'trade_date':'2099-01-01'}, {'quarantine':[{'thscode':SYMBOL}]},
    {'rejected_codes':[SYMBOL[:6]]},
])
def test_wrong_or_quarantined_parent_record_cannot_supply_text(changes):
    assert worker._source_board_text(proof(**changes), SYMBOL, DAY, QUOTE, CLOSE)['state']=='unknown'


@pytest.mark.parametrize('changes', [
    {'thscode':'003002.SZ'}, {'date':'2026-10-22'}, {'last_price':12},
    {'continue_day_text':None}, {'continue_day_text':'5天6板'},
])
def test_original_event_identity_date_price_and_text_remain_required(changes):
    assert worker._source_board_text(proof([event(**changes)]), SYMBOL, DAY, QUOTE, CLOSE)['state']=='unknown'


def test_text_conflict_unsealed_missing_quote_and_unwarmed_reference_stay_unknown():
    assert worker._source_board_text(proof([event(),event('6天4板')]),SYMBOL,DAY,QUOTE,CLOSE)['state']=='conflict'
    for current,closing in ((QUOTE,{**CLOSE,'board_type':'broken'}),
                            ({**QUOTE,'volume':0},CLOSE), (None,CLOSE),
                            (QUOTE,{**CLOSE,'price':12}), (QUOTE,{**CLOSE,'date':'2026-10-22'})):
        value=worker._source_board_text(proof(),SYMBOL,DAY,current,closing)
        assert value['state']=='unknown' and value['label'] is None
    value=worker._source_board_text(None,SYMBOL,DAY,QUOTE,CLOSE)
    assert value['state']=='unknown' and value['source_path'] is None and '同源日期参照缺失' in value['reason']


def test_default_worker_projection_preserves_source_text_and_frozen_source_closure(env, monkeypatch):
    from app.services import intraday_monitor_metadata as metadata, intraday_monitor_close, strategy_limits
    market,client,day,head=env
    add(env,SYMBOL);_local_sources(env,monkeypatch,with_actions=True)
    previous=metadata._member_statistics
    def statistics(*args,**kwargs):
        facts,master,view,_reference=previous(*args,**kwargs)
        return facts,master,view,{'pool_history':{day:{'limitup':[event(date=day)]}}}
    monkeypatch.setattr(metadata,'_member_statistics',statistics)
    monkeypatch.setattr(strategy_limits,'load_supplement',lambda *_a,**_k:pytest.fail('no supplement reload'))
    monkeypatch.setattr(intraday_monitor_close,'read_monitor_close',lambda *_a,**_k:{
        'date':day,'generation':head['market_snapshot_id'],'published_at':day+'T16:00:00+08:00',
        'quotes':{SYMBOL:{'latest_price':11,'change_pct':10}},'boards':{SYMBOL:('sealed',2)},
        'conflicts':set(),'all_pools_complete':True})
    worker.prepare_core_observation(market,head,guard=lambda:None)
    result=client.get(BASE).json()
    board=result['candidates'][0]['board_status']
    assert board['state']=='sealed' and board['consecutive']==2
    assert board['source_text']['label']=='5天4板' and board['source_text']['source_date']==day
    assert board['source_text']['source_path']=='reference.pool_history.'+day+'.limitup'
    assert result['source']['board_source_text_version']==worker.BOARD_SOURCE_TEXT_VERSION
