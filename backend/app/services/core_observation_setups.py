"""Optional setup evidence from the worker's already loaded daily inputs."""
from statistics import median

from app.services.core_observation_auction import source_board_process
from app.services.stock_board_presentation import _height, down_state, source_height_events


def board_divergence(proof, candidate, calendar, raw_rows, actions):
    """Use a dated 4/5-board sequence and a pre-sequence normal-volume baseline."""
    basis = candidate['basis_date']
    idx = calendar.index(basis)
    if idx < 10:
        return None
    previous, earlier = calendar[idx - 1], calendar[idx - 2]
    rows = {row['date']: row for row in raw_rows}
    if len(rows) != len(raw_rows) or previous not in rows or earlier not in rows:
        return None
    symbol = candidate['instrument_id']
    sequence = []
    for day in (earlier, previous):
        row = rows[day]
        if not row['open'] == row['high'] == row['low'] == row['close']:
            return None
        up = proof._state(symbol, day, row)
        if up.get('state') is not True or down_state(proof, symbol, day, row, up).get('state') is True:
            return None
        height = _height(source_height_events(proof, symbol, day), symbol, day, row, True)['value']
        process = source_board_process(proof, symbol, day, row,
                                       {'date': day, 'board_type': 'sealed', 'price': row['close']})
        if height is None or process['open_count'] != 0:
            return None
        sequence.append({'date': day, 'height': height, 'price': row['close'], 'open_count': 0})
    height = sequence[-1]['height']
    if height not in (4, 5) or sequence[0]['height'] != height - 1:
        return None
    board = candidate['board_status']
    process = candidate['board_process']
    quote = candidate.get('quote')
    open_count = process.get('open_count')
    pulled_back = quote and quote['high'] > quote['close']
    if board['state'] not in ('sealed', 'broken', 'none', 'limit_down') or not (
            board['state'] == 'broken' or (open_count or 0) > 0 or pulled_back):
        return None
    baseline = calendar[idx - height - 5:idx - height]
    if (len(baseline) != 5 or any(day not in rows for day in baseline) or not quote
            or actions is None or any(baseline[0] <= action['date'] <= basis for action in actions)):
        return None
    normal = []
    for day in baseline:
        row = rows[day]
        if row['high'] <= row['low']:
            continue
        up = proof._state(symbol, day, row)
        if up.get('state') is False and down_state(proof, symbol, day, row, up).get('state') is False:
            normal.append({'date': day, 'volume_shares': row['volume']})
    if len(normal) < 3:
        return None
    ratio = quote['volume'] / median(row['volume_shares'] for row in normal)
    if ratio <= 1:
        return None
    return {'kind': 'board_divergence', 'label': f'前段{height}连板 · 一字段后放量分歧',
            'basis_date': basis, 'one_price_days': sequence, 'baseline_dates': baseline, 'normal_days': normal,
            'normal_volume_ratio': ratio, 'volume_shares': quote['volume'], 'board_state': board['state'],
            'open_count': open_count, 'high_to_close_pct': (1 - quote['close'] / quote['high']) * 100 if pulled_back else None}


def pullback_levels(candidate, basis):
    """Read only retained formation dates, price levels and the daily outcome."""
    analysis = candidate.get('analysis') or {}
    quality = candidate.get('history_quality') or {}
    quote = candidate.get('quote') or {}
    if analysis.get('basis_date') != basis or quality.get('comparable') is not True or quality.get('anchor') != basis:
        return None
    levels = {level.get('scope'): level for level in analysis.get('falsification', []) if level.get('price')}
    pressure, defense = levels.get('突破'), levels.get('结构')
    if not pressure or not defense or not pressure['reference_date'] < defense['reference_date'] <= basis:
        return None
    history = [row for row in candidate.get('history', []) if pressure['reference_date'] < row['date'] <= basis]
    if len(history) < 2 or any(pressure['reference_date'] < day <= basis for day in quality.get('missing_market_dates', [])):
        return None
    if not defense['price'] < pressure['price'] or quote['close'] < defense['price']:
        return None
    return {'kind': 'pullback_levels', 'label': '前高与回撤防守',
            'pressure': {'price': pressure['price'], 'date': pressure['reference_date']},
            'defense': {'price': defense['price'], 'date': defense['reference_date']},
            'breakout_status': '依据日收盘已高于前高' if quote['close'] > pressure['price'] else '依据日收盘仍在前高或以下'}
