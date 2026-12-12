"""Names and catalyst text from the selected frame's verified limit-up events only."""
from collections import defaultdict
from itertools import chain

from app.services import intraday_mainline as archive
from app.services import intraday_mainline_sources as sources
from app.services import review_height
from app.services.intraday_board_changes import _pools, sealed_heights


def _close(frame, point, source, selected):
    # read_frame_close already checked the immutable files. Bind its request-local
    # result to this exact frame again without reopening a second generation.
    binding = selected['source_binding']
    if (binding != source['close'] or source['sql_sha256'] != frame['source_sha256']
            or source['sha256'] != binding['content_sha256']
            or binding['date'] != point['date'] or selected['date'] != point['date']
            or binding['slot'] != 'close' or binding['snapshot_id'] != point['snapshot_id']
            or selected['generation'] != point['snapshot_id']
            or binding['collected_end_at'] != point['observed_at']
            or sources.local_time(binding['published_at']) > sources.local_time(point['available_at'])):
        raise ValueError('正式收盘归因来源与所选档不符')
    items = selected['pools']['limit_up']['items']
    up = {row['instrument_id']: row for row in items}
    if len(up) != len(items) or up.keys() & set(selected['conflicts']):
        raise ValueError('正式收盘涨停样本冲突')
    return selected['quotes'], up, {}


def _capture(conn, frame, point, source, selected):
    # Compact pool rows identify the seals but omit their reasons. Reopen only
    # the exact source body, never the previous-session feedback or next slot.
    record = sources.capture_record(conn, point['date'], point['slot'])
    if (not record or record['snapshot_id'] != point['snapshot_id']
            or record['content_sha256'] != frame['source_sha256']):
        raise ValueError('盘中归因原件不符')
    value, captured, proof = sources.capture_input(record)
    if captured != point or any(source.get(k) != v for k, v in proof.items()):
        raise ValueError('盘中归因原件时点或回执不符')
    quotes, heights, pools = selected
    original = _pools(value)
    up = original['limit_up'][0]
    if (up.keys() != pools['limit_up'][0].keys()
            or sealed_heights(value, quotes, pools=original) != heights):
        raise ValueError('盘中归因涨停池不符')
    # Comparison input is the source of the selected unadjusted quotes. Only
    # index sealed codes. Narrow ranked samples must not enlarge the pool.
    matching = {}
    for quote in value['comparison_input']['stocks']:
        code = quote.get('instrument_id')
        if code in up and code in quotes:
            if code in matching or quote != quotes[code]:
                raise ValueError('盘中归因报价不符')
            matching[code] = quote
    return matching, up, value


def _samples(value):
    for group in value.get('ladder', {}).get('groups', ()):
        for row in group.get('items', ()):
            count = group.get('board_count')
            if row.get('state') == 'sealed' and type(count) is int and row.get('board_count') == count:
                yield row, count
    sectors = ('strong_sectors', 'limit_up_sectors', 'wide_limit_up_sectors', 'index_only_sectors')
    for group in chain([value], *(value.get(key, ()) for key in sectors)):
        for row in group.get('sealed_stocks', ()):
            if row.get('limit_up_state') == 'sealed':
                yield row, row.get('continue_day_cnt')


def _add(values, text, maximum):
    if isinstance(text, str) and (text := text.strip()) and len(text) <= maximum and text.isprintable():
        values.add(text)


def facts(conn, frame, point, selected, seals):
    """Return optional, non-inferred evidence. Repeated samples must agree."""
    if not seals:
        return {}
    try:
        body, at = archive._frame_point(frame)
        if (point != at or frame['version'] != archive.VERSION
                or frame['ordinal'] != sources.SLOTS.index(point['slot'])
                or sources.local_time(point['observed_at']) > sources.local_time(point['available_at'])):
            return {}
        if point['slot'] == 'close':
            quotes, up, value = _close(frame, point, body['source'], selected)
        else:
            quotes, up, value = _capture(conn, frame, point, body['source'], selected)
        names, reasons = defaultdict(set), defaultdict(set)
        eligible = set()
        for code, seal in seals.items():
            if (code not in up or code not in quotes or code != seal['instrument_id']
                    or seal['change_pct'] != quotes[code].get('change_pct')):
                continue
            event = up[code]
            count = event.get('continue_day_cnt')
            if count is not None and (type(count) is not int or count != seal['height']):
                continue
            eligible.add(code)
            _add(names[code], event.get('name'), 100)
            _add(names[code], quotes[code].get('name'), 100)
            _add(reasons[code], event.get('limit_up_reason'), 240)
        if point['slot'] not in ('noon', 'close'):
            # The volume/sector rankings can supply missing names, never catalysts.
            boards = value.get('board_stocks', {}).values()
            for row in chain(value.get('stocks', ()), *(group.get('items', ()) for group in boards)):
                code = row.get('instrument_id')
                if code in eligible and row.get('change_pct') == quotes[code]['change_pct']:
                    _add(names[code], row.get('name'), 100)
            for row, count in _samples(value):
                code = row.get('instrument_id')
                if (code not in eligible or type(count) is not int or count != seals[code]['height']
                        or row.get('change_pct') != quotes[code]['change_pct']
                        or 'latest_price' in row and row['latest_price'] != quotes[code]['latest_price']):
                    continue
                _add(names[code], row.get('name'), 100)
                _add(reasons[code], row.get('source_reason'), 80)
        result = {}
        for code in eligible:
            names[code].discard(code)
            if len(names[code]) > 1:
                continue
            name = next(iter(names[code]), None)
            reason = next(iter(reasons[code])) if len(reasons[code]) == 1 else None
            if name or reason:
                result[code] = {'name': name, 'reason': reason}
        return result
    except (*review_height.UNVERIFIED, StopIteration):
        return {}
