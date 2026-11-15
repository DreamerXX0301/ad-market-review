"""Optional lossless column transport; chart calculations and raw sources stay unchanged."""
import json

from app.core import json_clean

VERSION = 'chart-bars-columns-v1'
DICTIONARY_VERSION = 'chart-bars-columns-v2'


def _dictionary_column(column):
    """Only repeated JSON cells are interned; prices, dates and unknowns are unchanged."""
    if not any(isinstance(cell, (dict, list)) or isinstance(cell, str) and len(cell) >= 24 for cell in column):
        return column
    encoded = [json.dumps(cell, ensure_ascii=False, sort_keys=True,
                          separators=(',', ':'), allow_nan=False) for cell in column]
    lookup, values, indices = {}, [], []
    for cell, token in zip(column, encoded):
        if token not in lookup:
            lookup[token] = len(values)
            values.append(cell)
        indices.append(lookup[token])
    if len(values) == len(column):
        return column
    packed = {'values': values, 'indices': indices}
    raw_size = sum(len(token) for token in encoded) + len(column) + 1
    packed_size = len(json.dumps(packed, ensure_ascii=False, separators=(',', ':'), allow_nan=False))
    # Small repeated numeric columns already compress well. Dictionary overhead
    # is justified only by a substantial reduction in JSON text and parsing.
    return packed if raw_size >= 512 and packed_size < raw_size * .75 else column


def chart_payload(value, encoding='rows'):
    value = json_clean(value)
    if encoding not in ('columns-v1', 'columns-v2'): return value
    bars = value.get('bars')
    if not isinstance(bars, list) or any(not isinstance(row, dict) for row in bars): return value
    fields = sorted({field for row in bars for field in row})
    missing = {field: [i for i, row in enumerate(bars) if field not in row] for field in fields}
    columns = [[row.get(field) for row in bars] for field in fields]
    if encoding == 'columns-v2':
        columns = [_dictionary_column(column) for column in columns]
    return {**{key: item for key, item in value.items() if key != 'bars'},
            'bars_columnar': {'version': DICTIONARY_VERSION if encoding == 'columns-v2' else VERSION,
                'count': len(bars), 'fields': fields, 'columns': columns,
                'missing': {field: indices for field, indices in missing.items() if indices}}}
