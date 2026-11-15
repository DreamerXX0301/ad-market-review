"""One dated feedback payload: multi-board detail, first-board summary only."""
import math


def _first_board_feedback(market, status, reference, day, indexed, previous):
    from app.services.stock_board_presentation import decorate_board_collections, retained_proof
    proof = retained_proof(reference, status.get('snapshot_id'))
    records = proof._records(previous, 'up') if previous else ()
    candidates = {}
    source_unknown = set()
    for record, *_ in records:
        entries = record.get('items')
        if not isinstance(entries,list) or record.get('date') not in (None,previous) or record.get('pool_kind') not in (None,'limitup'):
            continue
        for event in entries:
            if not isinstance(event,dict):
                continue
            symbol = event.get('thscode') or event.get('instrument_id')
            if not isinstance(symbol, str):
                continue
            raw = [event[key] for key in ('continue_day_cnt', 'board_count', 'board_num') if event.get(key) is not None]
            values = [value for value in raw if isinstance(value,(int,float)) and not isinstance(value,bool)
                      and math.isfinite(value) and value>=1 and value==int(value)]
            if len(values)!=len(raw) or not values:
                source_unknown.add(symbol)
            if 1 in values:
                row = indexed.get(symbol, {})
                candidates[symbol] = {**row, 'instrument_id': symbol, 'date': day, 'snapshot_id': status['snapshot_id'],
                                      'previous_board_count': 1, 'previous_board_date': previous}
    decorated = decorate_board_collections(market, status, day, reference, {'first': list(candidates.values())})['first'] if candidates else []
    first = []
    for row in decorated:
        presentation = row['board_presentation']
        height = presentation.get('previous_height', {})
        if height.get('state') != 'confirmed' or height.get('value') != 1:
            source_unknown.add(row['instrument_id'])
            continue
        source_unknown.discard(row['instrument_id'])
        change = row.get('change_pct')
        first.append({'instrument_id': row['instrument_id'], 'date': day, 'snapshot_id': status['snapshot_id'],
                      'previous_board_count': 1, 'previous_board_date': previous,
                      'change_pct': change if isinstance(change, (int, float)) and not isinstance(change, bool) and math.isfinite(change) else None,
                      'board_presentation': {key: presentation[key] for key in ('version', 'date', 'snapshot_id', 'instrument_id', 'previous_height')}})
    available = bool(records)
    coverage = {'previous_date': previous, 'source_available': available, 'confirmed_count': len(first),
                'unverified_count': len(source_unknown), 'state': 'ready' if available and not source_unknown else 'partial' if first else 'unknown',
                'scope': '昨日涨停池中明确标记且通过收盘证据核验的首板；仅加入概览，不加入连板明细。来源缺失或高度未核验不按零补齐。'}
    return {'first_board_feedback': first, 'first_board_feedback_coverage': coverage}


def feedback_view(market, status, reference, day, indexed, *, evidence=None):
    from app.services.market_service import prior_ladder_feedback
    from app.services.pane_read_cache import read_block
    from app.services.stock_board_presentation import HEIGHT_EVIDENCE_VERSION

    reader = getattr(market, 'calendar', None)
    calendar = (reader() or []) if callable(reader) else []
    position = calendar.index(day) if day in calendar else 0
    detail = prior_ladder_feedback(market, reference, day, indexed,
                                  **({'evidence': evidence} if evidence is not None else {})) if day in calendar else []
    previous = calendar[position - 1] if position else None
    first = read_block('emotion-first-board-facts', day, (evidence,HEIGHT_EVIDENCE_VERSION) if evidence is not None else None,
                       lambda: _first_board_feedback(market, status, reference, day, indexed, previous), market=market)
    return {'feedback': detail, **first}
