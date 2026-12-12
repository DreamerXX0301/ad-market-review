"""Synthetic same-slot evidence, no remote calls or runtime database."""
from copy import deepcopy
from datetime import datetime
import json

import pytest

from app.core import digest
from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import review_height, review_theme_sources as evidence
from test_intraday_board_changes import A, B, C, D, DAY, frame, raw_row
from test_review_focus import SHA, binding, point


def frozen(at, source):
    raw, checksum = archive._pack(dict(point=at, source=source), archive.MAX_FRAME)
    return dict(version=archive.VERSION, trade_date=DAY, slot=at['slot'], source_id=at['snapshot_id'],
                ordinal=sources.SLOTS.index(at['slot']), available_at=at['available_at'],
                source_sha256=source.get('sql_sha256', source['sha256']), payload_json=raw, content_sha256=checksum)


def capture(monkeypatch, value):
    noon = value['slot'] == 'noon'
    params = dict(operation='noon_snapshot' if noon else 'intraday_snapshot',
                  source_id='fuyao', version=value['version'], date=DAY, slot=value['slot'])
    row = dict(**raw_row(value), requested_by='manual', parameters_json=json.dumps(params),
               parameters_hash=digest(params), finished_at_ms=int(datetime.fromisoformat(
                   value['collected_end_at']).timestamp() * 1000))
    _, at, proof = sources.capture_input(row)
    original = frozen(at, proof)

    def retrieve(conn, day, slot):
        assert (day, slot) == (DAY, value['slot'])
        return row

    monkeypatch.setattr(sources, 'capture_record', retrieve)
    selected = sources.read_frame_slot(None, original, at, source=proof)
    seals, _ = review_height._seals(at, selected)
    return row, (None, original, at, selected, seals)


def opening():
    value = frame('1030', up=(A, B, C))
    for stock in value['stocks']:
        stock.pop('name')
    value['source_checks'].extend(dict(domain=k, state='accepted', response_sha256=SHA)
                                  for k in ('stocks_page_1', 'calendar'))
    row = dict(instrument_id=A, state='sealed', board_count=2, name='甲', change_pct=10., source_reason='旅游')
    value['ladder'] = {'groups': [dict(board_count=2, items=[row])]}
    value['strong_sectors'] = [dict(sealed_stocks=[
        dict(instrument_id=B, latest_price=11., change_pct=10., limit_up_state='sealed',
             name='乙', source_reason='机器人丝杠', continue_day_cnt=2)])]
    value['board_stocks'] = {'sector': {'items': [
        dict(instrument_id=C, change_pct=10., name='丙', source_reason='不可用的原因')]}}
    return value


def noon():
    value = frame('1030', up=(A,))
    start = DAY + 'T11:35:00+08:00'
    event = dict(instrument_id=A, continue_day_cnt=2, name='股票' + A, latest_price=11.,
                 change_pct=10.001, limit_up_reason='食品+零售')
    checks = [dict(domain=k, source='fuyao', state='received', sha256=SHA)
              for k in ['stocks_page_1', 'calendar', 'limit_up_page_1']]
    checks[-1].update(endpoint='/api/a-share/special-data/limit-up-pool',
                      source_timestamp=dict(state='observed', time=start))
    return dict(version='noon-snapshot-v1', date=DAY, slot='noon', id='noon-id', calendar={'verified': True},
                stocks=value['stocks'], collected_start_at=start, collected_end_at=DAY+'T11:35:30+08:00',
                sources=checks, events=dict(limit_up=dict(state='observed', count=1, items=[event])))


def close():
    at = point(DAY, 'close')
    proof = binding(DAY) | dict(published_at=at['available_at'])
    original = frozen(at, dict(close=proof, sha256=SHA, sql_sha256='f' * 64))
    items = [dict(instrument_id=A, name='甲', continue_day_cnt=2, limit_up_reason='商业航天')]
    selected = dict(source_binding=deepcopy(proof), date=DAY, generation=at['snapshot_id'],
                    quotes={A: dict(change_pct=None)}, pools=dict(limit_up=dict(state='observed', items=items)),
                    conflicts=[])
    seals, _ = review_height._seals(at, selected)
    return None, original, at, selected, seals


def test_slot_samples_can_enrich_but_never_enlarge_the_pool(monkeypatch):
    value = opening()
    row = value['strong_sectors'][0]['sealed_stocks'][0]
    value['sealed_stocks'] = [row, {**row, 'instrument_id': D}]
    value['relay_feedback'] = dict(prior_session=dict(items=[{**row, 'instrument_id': C}]))
    _, args = capture(monkeypatch, value)
    before = deepcopy(args)
    assert evidence.facts(*args) == {
        A: dict(name='甲', reason='旅游'), B: dict(name='乙', reason='机器人丝杠'), C: dict(name='丙', reason=None)}
    assert args == before
    assert evidence.facts(*args[:-1], {}) == {}
    assert set(evidence.facts(*args[:-1], {B: args[-1][B]})) == {B}


@pytest.mark.parametrize('fault', ['quote', 'height', 'state', 'price', 'wrong_name', 'conflict'])
def test_same_slot_catalyst_must_match_the_verified_seal(monkeypatch, fault):
    value = opening()
    row = value['strong_sectors'][0]['sealed_stocks'][0]
    if fault == 'quote':
        row['change_pct'] = 9.
    elif fault == 'height':
        row['continue_day_cnt'] = 3
    elif fault == 'state':
        row['limit_up_state'] = 'broken'
    elif fault == 'price':
        row['latest_price'] = 10.
    elif fault == 'wrong_name':
        value['sealed_stocks'] = [{**row, 'name': '另一只'}]
    else:
        value['wide_limit_up_sectors'] = [dict(sealed_stocks=[{**row, 'source_reason': '其他事件'}])]
    _, args = capture(monkeypatch, value)
    facts = evidence.facts(*args)
    assert facts[A]['reason'] == '旅游'
    assert facts.get(B) == (dict(name='乙', reason=None) if fault == 'conflict' else None)


@pytest.mark.parametrize('make', [opening, noon])
@pytest.mark.parametrize('fault', ['id', 'time', 'capture_sha', 'frame_sha', 'proof', 'quote', 'stamp'])
def test_no_fallback_from_other_slots_or_invalid_receipts(monkeypatch, make, fault):
    row, args = capture(monkeypatch, make())
    _, original, at, selected, _ = args
    assert evidence.facts(*args)[A]['reason'] == ('食品+零售' if at['slot'] == 'noon' else '旅游')
    if fault == 'id':
        row['snapshot_id'] += 'other'
    elif fault == 'time':
        row['finished_at_ms'] += 1000
    elif fault == 'capture_sha':
        row['payload_json'] += ' '
    elif fault == 'frame_sha':
        original['payload_json'] += ' '
    elif fault == 'proof':
        original['source_sha256'] = '0' * 64
    elif fault == 'quote':
        selected[0][A]['latest_price'] = 9.
    else:
        at['observed_at'] = at['observed_at'].replace(':30+', ':29+')
    assert evidence.facts(*args) == {}


@pytest.mark.parametrize('fault', ['generation', 'published', 'frame', 'conflict', 'seal'])
def test_close_uses_only_bound_official_event_text(fault):
    args = close()
    _, original, at, selected, seals = args
    assert evidence.facts(*args) == {A: dict(name='甲', reason='商业航天')}
    if fault == 'generation':
        selected['generation'] = 'other'
    elif fault == 'published':
        newer = selected['source_binding'] | dict(published_at=DAY + 'T17:10:00+08:00')
        selected['source_binding'] = newer
        original.update(frozen(at, dict(close=newer, sha256=SHA, sql_sha256='f' * 64)))
    elif fault == 'frame':
        original['source_sha256'] = '0' * 64
    elif fault == 'seal':
        seals[A]['height'] = 5
    else:
        selected['conflicts'] = [A]
    assert evidence.facts(*args) == {}
