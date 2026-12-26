"""Transport views of verified intraday reads; the full read remains the default."""
from fastapi import HTTPException

from app.services import intraday_brief, intraday_service


ROTATION_COLUMNS = (
    'instrument_id', 'name', 'kind', 'change_pct', 'quote_source',
    'quote_basis', 'price_basis', 'currency', 'prev_close', 'latest_price',
    'change_pp', 'member_reference_sha256', 'member_list_complete', 'member_count',
    'limit_up_count_state', 'limit_up_count', 'has_stocks',
)
BOARD_LISTS = ('strong_sectors', 'limit_up_sectors', 'wide_limit_up_sectors', 'index_only_sectors')
HEADER_FIELDS = ('id', 'slot', 'date', 'trade_date', 'label', 'slot_label', 'quality',
                 'collected_start_at', 'collected_end_at', 'market_pulse')


def _rotation_rows(snapshot):
    rows = snapshot.get('rotation_sectors')
    if isinstance(rows, list):
        return rows
    if not snapshot.get('strength_coverage'):
        return snapshot.get('sectors') or []
    # Same list order and identity merge as the full-view UI fallback.
    combined = {}
    for key in BOARD_LISTS:
        for row in snapshot.get(key) or ():
            code = row.get('instrument_id')
            if not isinstance(code, str) or not code:
                continue
            previous = combined.get(code, {})
            same = all(previous.get(field) is None or row.get(field) is None or previous[field] == row[field]
                       for field in ('kind', 'quote_source', 'quote_basis'))
            combined[code] = {**(previous if same else {}), **row}
    return combined.values()


def _header(snapshot):
    header = {key: snapshot[key] for key in HEADER_FIELDS if key in snapshot}
    summary = snapshot.get('summary') or {}
    header['summary'] = {key: summary[key] for key in ('comparison_slot', 'reason', 'gaps') if key in summary}
    header['rotation_can_open_all'] = bool(snapshot.get('strength_coverage') or
                                           isinstance(snapshot.get('rotation_sectors'), list))
    header['rotation_rows'] = [
        [*(row.get(key) for key in ROTATION_COLUMNS[:-1]), isinstance(row.get('stocks'), list)]
        for row in _rotation_rows(snapshot)
    ]
    return header


def _sample_map(value):
    return {row['slot']: row for row in (*value['snapshots'], *value['anchors'])}


def _selected_default(value, samples):
    starts = {slot['key']: slot['start'] for slot in value.get('slots', ())}
    starts.update(noon=value.get('noon_scheduled_at') or '11:30', close='15:00')
    return max(
        (key for key in samples if key != 'auction'),
        key=lambda key: (starts.get(key) or (samples[key].get('collected_end_at') or '')[11:16], key),
        default=None,
    )


def _slot_detail(value, snapshot, read_context):
    from app.services.intraday_ladder_view import expanded_ladder

    snapshot = expanded_ladder(snapshot, read_context)
    source = next((brief for brief in value['briefs'] if brief['slot'] == snapshot['slot']), None)
    return {'date': value['date'], 'slot': snapshot['slot'], 'snapshot_id': snapshot['id'],
            'snapshot': snapshot, 'brief': source}


def _read_components(day, *, include_sections, requested_slot=None):
    read_context = {}
    request = {'requested_slot': requested_slot} if requested_slot else {}
    result = intraday_service.read_view(day, read_context=read_context, **request)
    options = {} if include_sections else {'include_sections': False}
    result.update(intraday_brief.read_brief_view(
        result['date'], snapshots=result['snapshots'], read_context=read_context, **options))
    if read_context.get('limited_slot') and (result['briefs'] or result['anchors']):
        # The worker published a brief between the two reads. Rebuild with
        # the full prefix and anchors before attaching its narrative.
        return _read_components(day, include_sections=include_sections)
    return result, read_context


def read_full(day):
    return _read_components(day, include_sections=True)[0]


def _prepare_brief(value, slot, read_context):
    from app.services.intraday_narrative import attach_sections

    briefs = [brief for brief in value['briefs'] if brief['slot'] == slot][:1]
    if briefs:
        attach_sections(value['date'], briefs, value['anchors'], value['snapshots'], read_context=read_context)


def read_frames(day):
    """Replay switcher needs identities only, never an unrelated initial detail."""
    value, _ = _read_components(day, include_sections=False)
    result = {'date': value['date'], 'view': 'frames'}
    for kind in ('snapshots', 'anchors'):
        result[kind] = [
            {key: row[key] for key in ('date', 'slot', 'id', 'collected_end_at')}
            for row in value[kind] if row.get('date') == value['date']
            and (kind == 'snapshots' or row.get('slot') == 'noon')
            and all(row.get(key) for key in ('slot', 'id', 'collected_end_at'))
        ]
    return result


def read_timeline(day):
    value, read_context = _read_components(day, include_sections=False)
    samples = _sample_map(value)
    selected = _selected_default(value, samples)
    if selected is not None:
        _prepare_brief(value, selected, read_context)
    return {
        **{key: item for key, item in value.items() if key not in ('snapshots', 'anchors', 'briefs')},
        'view': 'timeline',
        'rotation_columns': ROTATION_COLUMNS,
        'snapshots': [_header(row) for row in value['snapshots']],
        'anchors': [_header(row) for row in value['anchors']],
        'initial_slot': _slot_detail(value, samples[selected], read_context) if selected is not None else None,
    }


def read_slot(day, slot, snapshot_id):
    value, read_context = _read_components(day, include_sections=False, requested_slot=slot)
    snapshot = _sample_map(value).get(slot)
    if not snapshot or snapshot['id'] != snapshot_id or (snapshot.get('date') or snapshot.get('trade_date')) != day:
        raise HTTPException(409, '所选时段快照已失效或来源已变化，请刷新盘中时间线')
    _prepare_brief(value, slot, read_context)
    return _slot_detail(value, snapshot, read_context)
