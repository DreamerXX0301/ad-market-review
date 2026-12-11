"""Closing interpretations bind prior-session sources and never promote a mutable baseline alone."""
from copy import deepcopy

import pytest

from app.core import digest
from app.services import core_observation_manual_levels as review
from app.services.intraday_monitor_rules import VERSION
from test_intraday_monitor_levels import freeze, history


@pytest.mark.parametrize('rules_version', review.CONFIRMED_VERSIONS)
def test_only_matching_corroborated_levels_survive_a_changed_saved_cache_or_risk_anchor(rules_version):
    rows, days = history()
    original = freeze(rows, days)
    saved = deepcopy(original)
    saved.update(configuration_signature=digest(None), rules_version=rules_version)
    levels = review._checked_levels(saved, original, None)
    assert [kind for kind, label, low, high in levels if label.startswith('自动水平')] == ['support', 'resistance']
    assert any(kind == 'risk' for kind, *_ in levels)
    saved['levels'][0]['evidence']['window_end'] = '2030-01-01'
    saved['monitoring_baseline']['risk_anchor']['as_of'] = days[-2]
    reduced = review._checked_levels(saved, original, None)
    assert not any(kind == 'risk' or label == levels[0][1] for kind, label, *_ in reduced)
    saved['configuration_signature'] = digest({'revision': 2})
    assert review._checked_levels(saved, original, None) == []


def test_close_explains_pressure_zone_contact_separately_from_previous_session_high_and_low():
    prior = {'source_id': 'market-original', 'basis_date': '2026-12-08', 'high': 10, 'low': 8.8, 'close': 8.93}
    raw = {'open': 9.5, 'high': 9.5, 'low': 9.04, 'latest_price': 9.07, 'prev_close': 8.93,
           'price_basis': 'none', 'source': 'fuyao'}
    close = {'price': 9.07}
    levels = [('resistance', '自动水平压力区', 9.42, 9.56), ('support', '自动水平支撑区', 8.42, 8.53)]
    proof = {'head': {'market_snapshot_id': prior['source_id']}, 'batch': 'original-monitor'}
    refs = review.close_references(close, raw, prior, levels, proof)
    assert [(r['kind'], r['basis'], r['state']) for r in refs] == [
        ('resistance', 'automatic', 'closed_below'), ('support', 'automatic', 'above_all_day')]
    assert '日高 9.50 元进入区间' in refs[0]['detail'] and '9.07 元退回下沿以下' in refs[0]['detail']
    assert refs[0]['batch_id'] == 'original-monitor' and '5.98%' in refs[1]['detail']
    for invalid in ({'prev_close': None}, {'prev_close': 8.89}, {'source': 'other'}, {'price_basis': 'adjusted'}, {'high': 9.05}):
        assert review.close_references(close, {**raw, **invalid}, prior, levels, proof) == []
    proof['head']['market_snapshot_id'] = 'market-other'
    refs = review.close_references(close, raw, prior, levels, proof)
    assert {r['label'] for r in refs} == {'昨高参照', '昨低参照'}
    assert all(r['basis'] == 'previous_session' and 'batch_id' not in r for r in refs)


@pytest.mark.parametrize('low,high,close,state', [
    (10.2,11,10.4,'above_all_day'), (8,9,8.5,'below_all_day'), (9.7,10.3,10.1,'closed_above'),
    (9,10,9.6,'closed_below'), (9.72,10,9.8,'closed_inside')])
def test_interaction_from_exact_ohlc_never_assigns_a_touch_time(low, high, close, state):
    ref = review._compare('support', '自动水平支撑区', 9.7, 9.9, {'low':low,'high':high,'latest_price':close})
    assert ref['state'] == state
    assert 'time' not in ref and '止跌确认' not in ref['detail']


def test_replay_checks_original_release_time_actions_and_source_again_on_cache_hit(tmp_path, monkeypatch):
    from datetime import date, timedelta
    from hashlib import sha256
    import json

    from test_intraday_monitor_levels import SYMBOL
    rows, days = history()
    day = (date.fromisoformat(days[-1]) + timedelta(days=1)).isoformat()
    origin = tmp_path / 'market-old'
    origin.mkdir()
    metadata = {'source': 'fuyao', 'price_basis': 'none', 'data_end': days[-1], 'snapshot_id': origin.name}
    manifest = origin / 'manifest.json'
    def publish(at):
        manifest.write_text(json.dumps({'summary': metadata, 'published_at': at}))
    publish(days[-1] + 'T17:00:00+08:00')
    sha = sha256(b'fixture').hexdigest()
    part = tmp_path / 'market-objects' / 'daily' / sha[:2] / (sha + '.parquet')
    part.parent.mkdir(parents=True)
    part.write_bytes(b'fixture')
    prices = {(r['date'],SYMBOL):r for r in rows}
    source_reads = []
    def read_prices(root, generation, summary, wanted, *, symbols):
        source_reads.append((generation,list(symbols)))
        review.verify_immutable_file(part, sha, 7)
        return prices, 'manifest-sha', {d:sha for d in wanted}
    monkeypatch.setattr(review,'published_dir',lambda:tmp_path)
    monkeypatch.setattr(review,'_file',lambda *args:(manifest, 'descriptor-sha'))
    monkeypatch.setattr(review,'_prices',read_prices)
    actions = {SYMBOL: set()}
    monkeypatch.setattr(review,'_action_days',lambda *args:(actions, 'action-sha'))
    saved = freeze(rows, days)
    saved.update(configuration_signature=digest(None), rules_version=VERSION)
    proof = {'saved':{SYMBOL:saved},'rules':{},'day':day,'dates':days + [day], 'batch':'one',
             'head':{'market_snapshot_id':origin.name,'primary_snapshot_id':'daily-old','business_date':days[-1]}}
    valid = review.replay_levels(proof)
    assert len(valid[SYMBOL]) >= 2
    assert review.replay_levels(proof) == valid and len(source_reads) == 1
    publish(day + 'T10:05:00+08:00')
    assert review.replay_levels(proof) == {}
    publish(days[-1] + 'T17:00:00+08:00')
    actions[SYMBOL].add(day)
    assert review.replay_levels({**proof,'batch':'two'}) == {}
    actions[SYMBOL].clear()
    part.write_bytes(b'tamper!')
    assert review.replay_levels(proof) == {} and len(source_reads) == 3
