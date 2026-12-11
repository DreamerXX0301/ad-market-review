"""Only contemporaneous, comparable original inputs can qualify a five-minute price reference."""
from copy import deepcopy
from datetime import datetime
import sqlite3

import pytest

from app.core import digest, dumps
from app.services import core_observation_manual_sample_levels as sample
from app.services.core_observation_manual_reading import describe_path


DAY = '2026-12-09'
BASIS = '2026-12-08'
SYMBOL = '600001.SH'
HEAD = {'market_snapshot_id': 'market-original', 'primary_snapshot_id': 'daily-original', 'business_date': BASIS}
PLAN = {'head': HEAD, 'prior_days': [BASIS], 'date': DAY}
PRIOR = dict(low=8, high=12, close=10, price_basis='none', source_id=HEAD['market_snapshot_id'],
             basis_date=BASIS, published_at=BASIS+'T18:00:00+08:00')
ZONES = {SYMBOL: [('support', '自动水平支撑区', 9, 9.2), ('resistance', '自动水平压力区', 10.8, 11)]}


def stamp(time):
    return int(datetime.fromisoformat(f'{DAY}T{time}:00+08:00').timestamp() * 1000)


PROOF = {'saved': {SYMBOL: {'previous_close': 10}}, 'head': HEAD, 'slot': '09:30', 'batch': 'monitor-first',
         'available_at_ms': stamp('09:33'), 'revision': 1, 'rules': {}}


def row(slot, price):
    return dict(slot=slot, price=price, previous_close=10, source_id='fuyao', price_basis='none',
                instrument_id=SYMBOL, sampled_at=f'{DAY}T{slot}:05+08:00')


def read(current, history=(), proof=PROOF):
    refs = sample.references(current, PRIOR, PLAN, proof, ZONES, history[-1] if history else None)
    result = {'label': '相邻档', 'tone': 'unknown', 'detail': '先前留样',
              'previous_slot': history[-1]['slot'] if history else None,
              'step_pct': (current['price'] / history[-1]['price'] - 1) * 100 if history else None}
    sample.describe(current, history, result, refs, manual_interaction=False)
    current['reading'] = result
    return result


def test_stable_original_zone_needed_on_both_sides_of_breakout_and_support_loss():
    first = row('09:35', 10.6)
    read(first)
    above = row('09:40', 11.1)
    result = read(above, [first], {**PROOF, 'batch':'monitor-later'})
    assert (result['label'], result['tone']) == ('突破自动水平压力区', 'positive')
    assert '09:35 10.60 → 09:40 11.10' in result['detail'] and '10.80–11.00' in result['detail']
    assert result['level_references'][1]['batch_id'] == 'monitor-later'
    fallen = read(row('09:45', 8.8), [above])
    assert (fallen['label'], fallen['tone']) == ('跌破自动水平支撑区', 'negative')
    tested = read(row('09:45', 10.9), [above])
    assert (tested['label'], tested['tone']) == ('回到自动水平压力区', 'info')
    # No continuous same-source predecessor after a gap or a lunch break.
    assert not any(r['interaction'] for r in read(row('13:00', 11.2))['level_references'])
    # Bounds with the same numbers but a different frozen rule are fresh references.
    result = read(row('09:40', 11.1), [first], {**PROOF, 'revision': 2})
    assert all(r['interaction'] is None for r in result['level_references'])


def test_bounded_oscillation_requires_two_turns_inside_same_known_zone_pair():
    prices = [9.9, 10.3, 10.1, 10.4]
    rows = []
    for slot, price in zip(('09:35','09:40','09:45','09:50'), prices):
        current = row(slot,price)
        result = read(current,rows)
        rows.append(current)
    assert result['label'] == '支撑与压力之间震荡' and result['tone'] == 'info' and '两度折返' in result['detail']
    assert read(row('09:55',10.6),rows)['label'] == '相邻档'
    assert read(row('09:55',10.1),rows, {**PROOF, 'revision':2})['label'] == '相邻档'


@pytest.mark.parametrize('change', [{'price_basis':'adjusted'}, {'previous_close': 9.8}, {'source_id':'other'},
                                    {'sampled_at':None}, {'sampled_at':DAY+'T09:40:00'}])
def test_incomparable_samples_have_no_automatic_or_previous_day_interpretations(change):
    assert sample.references({**row('09:40',10), **change}, PRIOR, PLAN, PROOF, ZONES, None) == []


def test_later_authorization_or_missing_replay_only_allows_previously_published_high_low():
    point = row('09:35', 12.1)
    for proof in (None, {**PROOF, 'available_at_ms': stamp('10:00')}, {**PROOF, 'head':{**HEAD, 'primary_snapshot_id':'other'}},
                  {**PROOF,'saved':{}}, {**PROOF,'saved':{SYMBOL:{'previous_close':9.9}}}):
        refs = sample.references(point, PRIOR, PLAN, proof, ZONES, None)
        assert [(r['label'],r['basis']) for r in refs] == [('昨低','previous_session'),('昨高','previous_session')]
        assert all('压力' not in r['detail'] and '支撑' not in r['detail'] for r in refs)
    future = {**PRIOR, 'published_at':DAY+'T18:00:00+08:00'}
    assert sample.references(point,future,PLAN,PROOF,ZONES,None) == []
    assert sample.references(point,None,PLAN,PROOF,ZONES,None) == []


@pytest.mark.parametrize('rules_version', sample.review.CONFIRMED_VERSIONS)
def test_original_run_time_scope_disabled_and_running_are_preserved_in_live_and_historical_reads(monkeypatch, rules_version):
    connection = sqlite3.connect(':memory:')
    connection.row_factory = sqlite3.Row
    for pragma in ('foreign_keys=ON','recursive_triggers=ON','busy_timeout=5000'):
        connection.execute('PRAGMA '+pragma)
    connection.executescript('''
        CREATE TABLE job(job_id TEXT, created_at_ms INTEGER, parameters_json TEXT, parameters_hash TEXT);
        CREATE TABLE intraday_monitor_batch(batch_id TEXT,job_id TEXT,trade_date TEXT,slot_key TEXT,status TEXT,
            valid_count INTEGER,purged_at_ms INTEGER,completed_at_ms INTEGER,manifest_json TEXT);
        CREATE TABLE intraday_monitor_baseline(trade_date TEXT,market_snapshot_id TEXT,instrument_id TEXT,baseline_json TEXT);
    ''')
    connection.execute('INSERT INTO intraday_monitor_baseline VALUES(?,?,?,?)',
                       (DAY, HEAD['market_snapshot_id'], SYMBOL, dumps({'previous_close':10,'rules_version':rules_version})))
    dates = [BASIS, DAY]
    for slot, finished, members, auto in [('09:30','09:34',[],True), ('09:40','09:46',[SYMBOL],True),
                                          ('10:00','10:01',[SYMBOL],False), ('10:10','10:11',[SYMBOL],True)]:
        params = dict(operation='intraday_monitor', batch_id=slot, head=HEAD, date=DAY, slot_key=slot,
                      universe=[{'instrument_id':s} for s in members], config={'automatic_enabled':auto,'revision':1},
                      rules_version=rules_version)
        manifest = dict(HEAD, calendar=dates,publication_state='published')
        connection.execute('INSERT INTO job VALUES(?,?,?,?)',(slot,stamp(slot),dumps(params),digest(params)))
        connection.execute('INSERT INTO intraday_monitor_batch VALUES(?,?,?,?,?,?,?,?,?)',
                           (slot,slot,DAY,slot,'partial',1,None,stamp(finished),dumps(manifest)))
    batches = {s:(dict(status='partial',completed_at_ms=stamp(s)+10000),dict(PLAN,scheduled_at_ms=stamp(s),
                   members=[{'instrument_id':SYMBOL}])) for s in ['09:35','09:45','09:50','09:55','10:05','10:15']}
    parse = sample.review.receipt_input
    parsed = []
    def counted(*args):
        parsed.append(args[2])
        return parse(*args)
    monkeypatch.setattr(sample.review, 'receipt_input', counted)
    live = sample.inputs(connection, DAY, batches, stamp('09:53'))
    later = sample.inputs(connection, DAY, batches, stamp('15:00'))
    assert list(live) == ['09:50'] and live['09:50'] == later['09:50']
    assert list(later) == ['09:50','09:55','10:15']
    assert later['09:50']['available_at_ms'] == stamp('09:46')
    calls = []
    monkeypatch.setattr(sample.review,'replay_levels',lambda proof:calls.append(proof['batch']) or ZONES)
    assert sample.replay(later) == {'09:40':ZONES, '10:10':ZONES} and calls == ['09:40']
    invalid = deepcopy(later['10:15'])
    invalid['rules'] = {SYMBOL:{'revision':2}}
    sample.replay({**later,'10:15':invalid})
    assert calls == ['09:40','09:40','10:10']
    parsed.clear()
    query = []
    connection.set_trace_callback(lambda sql: query.append(sql))
    assert sample.inputs(connection,DAY,batches,stamp('15:00')) == later
    assert parsed == [] and len(query) == 3
    connection.set_trace_callback(None)
    # Same ID and claimed signature with altered original bytes must miss.
    raw = connection.execute("SELECT parameters_json FROM job WHERE job_id='10:10'").fetchone()[0]
    connection.execute("UPDATE job SET parameters_json=replace(parameters_json,'true','false') WHERE job_id='10:10'")
    assert '10:15' not in sample.inputs(connection,DAY,batches,stamp('15:00'))
    assert parsed == ['10:10']
    connection.execute("UPDATE job SET parameters_json=? WHERE job_id='10:10'",(raw,))
    connection.execute("""UPDATE intraday_monitor_baseline SET baseline_json=json_set(baseline_json,'$.previous_close',9.9)""")
    refreshed = sample.inputs(connection,DAY,batches,stamp('15:00'))
    assert refreshed['10:15']['saved'][SYMBOL]['previous_close'] == 9.9
    other_version = next(v for v in sample.review.CONFIRMED_VERSIONS if v != rules_version)
    connection.execute("""UPDATE intraday_monitor_baseline SET baseline_json=json_set(baseline_json,'$.rules_version',?)""",
                       (other_version,))
    assert sample.inputs(connection, DAY, batches, stamp('15:00'))['10:15']['saved'] == {}
    moved = deepcopy(batches)
    for _,plan in moved.values():
        plan['members'] = [{'instrument_id':'other'}]
    assert sample.inputs(connection,DAY,moved,stamp('15:00')) == {}
    connection.execute("UPDATE intraday_monitor_batch SET status='running',completed_at_ms=NULL WHERE batch_id='10:10'")
    assert '10:15' not in sample.inputs(connection,DAY,batches,stamp('15:00'))
    connection.close()


def test_evidence_points_prioritize_verified_small_crossing_over_larger_unspecific_moves():
    slots = [f"{m // 60:02d}:{m % 60:02d}" for m in range(600,635,5)]
    rows=[]
    for slot,price in zip(slots,[9.3,10.95,11.01,13,11.3,12.7,12.5]):
        point=row(slot,price)
        read(point,rows)
        rows.append(point)
    path=describe_path(rows)
    times=[r['slot'] for r in path['points']]
    assert times == sorted(times) and '10:10' in times
    assert '突破自动水平压力区' in next(r['label'] for r in path['points'] if r['slot']=='10:10')
