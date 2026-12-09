"""Describe the prices that were observable at each retained five-minute snapshot."""
from app.services.noon_collection import finite


def _pct(price, reference):
    if finite(price) and price > 0 and finite(reference) and reference > 0:
        return (price / reference - 1) * 100
    return None


def _strength(price, opening, previous_close):
    if _pct(price, opening) is None or _pct(price, previous_close) is None:
        return None
    if price < min(opening, previous_close):
        return '低于开盘和昨收'
    if price > max(opening, previous_close):
        return '高于开盘和昨收'
    if price == previous_close:
        return '与昨收持平'
    if price == opening:
        return '与开盘持平'
    return '高于昨收、低于开盘' if price > previous_close else '低于昨收、高于开盘'


def _signed(value):
    return f'{value:+.2f}%' if abs(value) >= .005 else '0.00%'


_CROSSINGS = {
    'broken': '跌破冻结支撑', 'recovered': '重新站上冻结支撑', 'bounced': '触及冻结支撑后回升',
    'breakout': '突破冻结压力', 'failed_breakout': '突破后退回冻结压力下方', 'rejected': '触及冻结压力后回落',
}


def _line_evidence(observation):
    found = []
    for kind in ('resistance', 'support'):
        line = observation.get(kind)
        if line and line['state'] in _CROSSINGS:
            label = _CROSSINGS[line['state']]
            slot = line.get('evidence_slot')
            point = line.get('evidence_price')
            basis = {'official_low': '日低', 'official_high': '日高'}.get(line.get('evidence_basis'))
            witness = f'，{slot or basis} {point:.2f} 元' if (slot or basis) and finite(point) else ''
            found.append((label, f'{label} {line["price"]:.2f} 元{witness}'))
    return found


def describe_sample(row, observation, preceding):
    """Preceding holds at most five *adjacent, comparable* earlier observations."""
    price = row.get('price')
    result = dict(label='本档缺报价', detail=row.get('reason') or '未留存有效报价',
                  strength=None, step_pct=None, vs_open_pct=None, reference=None)
    if not finite(price) or price <= 0:
        return result
    prior = preceding[-1] if preceding else None
    step = _pct(price, prior['price']) if prior else None
    opening = row.get('open')
    vs_open = _pct(price, opening)
    change = row.get('change_pct')
    label = '本段首档'
    reference = None
    details = []
    crossings = _line_evidence(observation)
    if len(preceding) >= 2:
        low = min(point['price'] for point in preceding)
        high = max(point['price'] for point in preceding)
        state = 'above' if price > high else 'below' if price < low else 'inside'
        reference = {'basis': 'prior_samples', 'from_slot': preceding[0]['slot'],
                     'to_slot': prior['slot'], 'low': low, 'high': high, 'state': state}
        if state == 'above':
            label = '越过前段采样高点'
        elif state == 'below':
            label = '跌破前段采样低点'
        elif high == low == price:
            label = '连续留样持平'
        else:
            prices = [point['price'] for point in preceding] + [price]
            moves = [b - a for a, b in zip(prices, prices[1:]) if a != b]
            turns = sum(left * right < 0 for left, right in zip(moves, moves[1:]))
            label = ('区间内往返震荡' if turns >= 2 else '区间内折返' if turns else
                     '区间内回升' if step > 0 else '区间内回落' if step < 0 else '区间内持平')
        details.append(f'前 {len(preceding)} 档 {preceding[0]["slot"]}–{prior["slot"]} 报价 {low:.2f}–{high:.2f} 元')
    elif prior:
        label = '相邻留样走强' if step > 0 else '相邻留样走弱' if step < 0 else '相邻留样持平'
    if crossings:
        label = crossings[0][0]
        details[:0] = [text for _, text in crossings]
    if step is not None:
        details.append(f'较 {prior["slot"]} {_signed(step)}')
    if vs_open is not None:
        details.append(f'较开盘 {opening:.2f} 元 {_signed(vs_open)}')
    if finite(change):
        details.append(f'较昨收 {_signed(change)}')
    return dict(label=label, strength=_strength(price, opening, row.get('previous_close')),
                detail='，'.join(details) or f'本档报价 {price:.2f} 元',
                step_pct=step, vs_open_pct=vs_open, reference=reference)


def _path_summary(quotes, low, high):
    first, last = quotes[0], quotes[-1]
    if first is last:
        return f'仅 {last["slot"]} 一档有效报价 {last["price"]:.2f} 元，走势仍待后续留样。'
    if not low or not high:
        return f'留样的报价来源或前收发生变化，末次有效报价为 {last["slot"]} 的 {last["price"]:.2f} 元。'
    start, end = first['price'], last['price']
    if high['price'] == low['price']:
        return f'{first["slot"]} 至 {last["slot"]} 的 {len(quotes)} 档有效报价均为 {end:.2f} 元。'
    low_first = low['slot'] < high['slot']
    earlier, later = (low, high) if low_first else (high, low)
    side, opposite = ('低', '高') if low_first else ('高', '低')
    if earlier['slot'] == first['slot']:
        start_label = f'首档 {first["slot"]} 的 {start:.2f} 元为采样最{side}价'
    else:
        start_label = f'{earlier["slot"]} 先见采样{side}点 {earlier["price"]:.2f} 元'
    continuous = all(row['reading']['previous_slot'] for row in quotes
                     if earlier['slot'] < row['slot'] <= later['slot'])
    if continuous:
        move = '随后回升至' if low_first else '随后回落至'
        turn_label = f'{move} {later["slot"]} 的 {later["price"]:.2f} 元'
    else:
        turn_label = f'{later["slot"]} 又见采样{opposite}点 {later["price"]:.2f} 元'
    if last['slot'] == later['slot']:
        finish = f'末档即留样{opposite}点'
    elif end == high['price'] or end == low['price']:
        edge = '高' if end == high['price'] else '低'
        finish = f'末档 {last["slot"]} 与上述{edge}点同价'
    else:
        position = (end - low['price']) / (high['price'] - low['price'])
        where = ('靠近采样低点' if position <= .25 else '靠近采样高点' if position >= .75 else
                 '从高点退回采样区间中部' if low_first else '高于低点、回到采样区间中部')
        finish = f'末档 {last["slot"]} 报 {end:.2f} 元，{where}'
    net = _pct(end, start)
    relation = (f'比首档高 {net:.2f}%' if net > 0 else
                f'比首档低 {-net:.2f}%' if net < 0 else '与首档持平')
    background = last['reading'].get('strength')
    return start_label + '，' + turn_label + '。' + finish + '，' + relation + ('，' + background if background else '') + '。'


def describe_path(records):
    valid = [r for r in records if r.get('reading') and finite(r['price']) and r['price'] > 0]
    segments = sum(r['reading']['previous_slot'] is None for r in valid)
    result = {'coverage': {'expected': len(records), 'observed': len(valid), 'segments': segments},
              'latest': None, 'sample_high': None, 'sample_low': None, 'points': [],
              'path_summary': '该股尚无有效五分钟留样'}
    if not valid:
        return result
    latest = valid[-1]
    result['latest'] = {**latest['reading'], 'slot': latest['slot'], 'price': latest['price']}
    candidates = {latest['slot']: latest, valid[0]['slot']: valid[0]}
    bases = {(r.get('source_id'), r.get('previous_close')) for r in valid}
    first_basis = valid[0].get('previous_close')
    if len(bases) == 1 and valid[0].get('source_id') and finite(first_basis) and first_basis > 0:
        for field, picker in [('sample_high', max), ('sample_low', min)]:
            point = picker(valid, key=lambda r: r['price'])
            result[field] = {'slot': point['slot'], 'price': point['price']}
            candidates[point['slot']] = point
    # Reserve space for the first and last sample and observed extremes, then
    # prefer confirmed line interactions and the largest adjacent moves.
    def rank(row):
        observed = row['reading']
        automatic_cross = any(ref['basis'] == 'automatic' and ref['state'] in
            ('breakout', 'broken', 'recovered', 'bounced', 'lost_breakout', 'rejected')
            for ref in observed.get('level_references', ()))
        return bool(_line_evidence(observed)) or automatic_cross, abs(observed['step_pct'])
    ranked = sorted((r for r in valid if r['reading']['step_pct'] is not None), key=rank, reverse=True)
    for row in ranked:
        if len(candidates) >= 6:
            break
        candidates[row['slot']] = row
    for slot, row in sorted(candidates.items()):
        roles = [name for key, name in [('sample_high', '采样最高'), ('sample_low', '采样最低')]
                 if result[key] and result[key]['slot'] == slot]
        label = ' · '.join([*roles, row['reading']['label']])
        result['points'].append({'slot': slot, 'price': row['price'], 'label': label,
                                 'detail': row['reading']['detail']})
    result['path_summary'] = _path_summary(valid, result['sample_low'], result['sample_high'])
    return result


def describe_close(close, reading, samples=(), previous_close=None):
    if reading['state'] != 'official':
        if reading['last_sample_slot']:
            detail = f'末次留样 {reading["last_sample_slot"]} 为 {reading["last_sample_price"]:.2f} 元，正式收盘待发布'
        else:
            detail = '尚无正式收盘和有效盘中留样'
        return dict(label='正式收盘待核', detail=detail, close_position_pct=None, from_high_pct=None)
    price = close['price']
    change = close.get('change_pct')
    label = ('收涨' if change > 0 else '收跌' if change < 0 else '平收') if finite(change) else '已收盘'
    details = [f'收 {price:.2f} 元']
    if finite(change):
        details.append(f'较昨收 {_signed(change)}')
    position, from_high = None, None
    if reading['high'] is not None:
        high, low = reading['high'], reading['low']
        opening = reading['open']
        if finite(previous_close) and previous_close > 0:
            start = '高开' if opening > previous_close else '低开' if opening < previous_close else '平开'
            end = '高收' if price > opening else '低收' if price < opening else '收平于开盘'
            label = start + end
        from_high = _pct(price, high)
        position = (price - low) / (high - low) * 100 if high > low else None
        if position is None:
            label = '全天同价收盘'
        else:
            where = '收在日高' if price == high else '收在日低' if price == low else (
                '收在日内区间上半部' if position > 50 else '收在日内区间下半部' if position < 50 else '收在区间中点')
            label += ' · ' + where
        details.extend([f'开 {reading["open"]:.2f} 元，较开盘 {_signed(reading["open_to_close_pct"])}',
                        f'日内 {low:.2f}–{high:.2f} 元'])
        if from_high < 0:
            details.append(f'距日高 {_signed(from_high)}')
    board = {'sealed': '收盘封住涨停', 'broken': '当日触及涨停、收盘未封住', 'limit_down': '收盘跌停'}.get(close.get('board_type'))
    if board:
        label = board + ' · ' + label
    interactions = _line_evidence(reading)
    if interactions:
        details.extend(text for _, text in interactions)
    elif len(samples) >= 2:
        floor = min(samples, key=lambda point: point['price'])
        ceiling = max(samples, key=lambda point: point['price'])
        if price > ceiling['price']:
            details.append(f'收盘高于采样最高 {ceiling["price"]:.2f} 元（{ceiling["slot"]}）')
        elif price < floor['price']:
            details.append(f'收盘低于采样最低 {floor["price"]:.2f} 元（{floor["slot"]}）')
        else:
            details.append(f'收盘落在留样区间 {floor["price"]:.2f}–{ceiling["price"]:.2f} 元内')
        if reading['support'] is None and reading['resistance'] is None:
            details.append('当日未留存可核验的手动支撑或压力线')
    return dict(label=label, detail='，'.join(details) + '。', close_position_pct=position, from_high_pct=from_high)
