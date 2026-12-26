"""Bound the serialized model input, including both layers of tool JSON escaping.

Only the outbound projection of local tool data may be compacted. The source,
instructions, questions, history, selected files and original audit stay intact.
"""
from itertools import groupby
import json
from app.services import ai_attachments as files

POLICY = 'evidence-input-v1'
_SAMPLE_LISTS = frozenset(('samples', 'examples', 'sample_rows', 'representatives', 'top_stocks',
                          'leaders', 'members', 'stocks', 'sample_stocks', 'stock_samples', 'news_samples'))
_PROTECTED = frozenset(('forecast_card', 'summary', 'source_bindings', 'gaps', 'metrics',
                        'source', 'sources', 'units', 'dates', 'scope', 'coverage', 'phase_fact_columns'))


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def _project(value, counts, samples, key='', depth=0):
    if key in _PROTECTED or depth > 24:
        return value
    if isinstance(value, dict):
        if (samples and isinstance(value.get('items'), list) and len(value['items']) > samples
                and ('returned_count' in value or 'sample_count' in value)):
            omitted = len(value['items']) - samples
            counts['omitted_rows'] += omitted
            value = {**value, 'items': value['items'][:samples], 'truncated': True,
                     'omitted_for_input_budget': omitted}
            if 'returned_count' in value:
                value['returned_count'] = samples
        return {k: _project(v, counts, samples, k, depth+1) for k, v in value.items()}
    if isinstance(value, list):
        if samples and key in _SAMPLE_LISTS and len(value) > samples:
            counts['omitted_rows'] += len(value) - samples
            value = value[:samples]
        rows = [_project(v, counts, samples, depth=depth+1) for v in value]
        # A column shape is lossless only when every row has the same fields.
        if (len(rows) > 1 and isinstance(rows[0], dict) and rows[0]
                and all(isinstance(r, dict) and r.keys() == rows[0].keys() for r in rows)):
            cols = list(rows[0])
            table = {'columns': cols, 'rows': [[r[k] for k in cols] for r in rows]}
            if len(encode(table)) + 32 < len(encode(rows)):
                counts['tables'] += 1
                return table
        return rows
    if samples and isinstance(value, str) and len(value.encode()) > 2048:
        # Never pass a cut-off quotation, number or JSON string as a fact.
        counts['omitted_texts'] += 1
        return '【长文本超出本次输入余量，内容未提供，不据此推断】'
    return value


def _common_fields(records):
    # JSON distinguishes false from zero. A plain Python equality check does not.
    shared = dict(records[0])
    for key, value in records[0].items():
        serialized = encode(value)
        if any(encode(row[key]) != serialized for row in records[1:]):
            del shared[key]
    return shared


def _tables(rows):
    """Factor consecutive records, retaining nulls, order and the full source IDs."""
    if not isinstance(rows, list) or not rows or any(not isinstance(r, dict) for r in rows):
        return rows, 0

    def signature(row):
        shared = {k: row[k] for k in ('reason', 'evidence_ids') if k in row}
        data = row.get('data')
        return tuple(sorted(row)), encode(shared), tuple(sorted(data)) if isinstance(data, dict) else None

    grouped = []
    count = 0
    for _, group in groupby(rows, signature):
        records = list(group)
        first = records[0]
        if len(records) < 2:
            grouped.extend(records)
            continue
        repeated = _common_fields(records)
        columns = [k for k in first if k not in repeated]
        table = {'common': repeated, 'columns': columns, 'rows': [[r[k] for k in columns] for r in records]}
        if 'data' in columns and isinstance(first['data'], dict):
            table['data_common'] = _common_fields([r['data'] for r in records])
            table['data_columns'] = [k for k in first['data'] if k not in table['data_common']]
            for row, record in zip(table['rows'], records):
                row[columns.index('data')] = [record['data'][k] for k in table['data_columns']]
        ids = repeated.get('evidence_ids')
        if ('metric_id' in columns and 'metric_id_suffix' not in first
                and isinstance(ids, list) and len(ids) == 1 and isinstance(ids[0], str)):
            prefix = ids[0] + ':'
            if all(isinstance(r['metric_id'], str) and r['metric_id'].startswith(prefix) for r in records):
                col = columns.index('metric_id')
                columns[col] = 'metric_id_suffix'
                table['metric_id_prefix'] = prefix
                for row in table['rows']:
                    row[col] = row[col][len(prefix):]
        if len(encode(table)) >= len(encode(records)):
            grouped.extend(records)
        else:
            grouped.append(table)
            count += 1
    return grouped, count


def _project_result(result, samples):
    counts = {'tables': 0, 'omitted_rows': 0, 'omitted_texts': 0}
    # Quota gaps repeat a long instruction and a private copy of the same
    # limits. The model needs each call's identity, date, state and reason.
    if result.get('state') == 'not_read' and result.get('reason_code') == 'tool_budget_exhausted':
        result.pop('budget', None)
        result['summary'] = '额度用尽，未读取。请用已读资料作答，不推断缺档。'
        counts['compact_gaps'] = 1
        return counts
    for item in result.get('evidence') or []:
        if not isinstance(item, dict) or 'data' not in item:
            continue
        item['data'] = _project(item['data'], counts, samples)
    # Only local data leaves the process in this form. A separate note is
    # necessary even if no samples were omitted: nulls are still unknown.
    grouped = 0
    for key in ('metrics', 'gaps', 'evidence'):
        if result.get(key):
            result[key], tables = _tables(result[key])
            grouped += tables
    counts['tables'] += grouped
    if any(counts.values()):
        note = 'columns 与 rows 按序对应。省略的是样本或长文本，不能据此重算总数。'
        if grouped:
            note += ('common 是组内每行相同的字段。data 列同理合并 data_common 和 data_columns。'
                     'metric_id_prefix 与 metric_id_suffix 拼成完整编号。null 仍未知。')
        result['input_projection'] = {**counts, 'note': note}
    return counts


def _project_item(item, samples):
    if item.get('type') != 'function_call_output' or not isinstance(item.get('output'), str):
        return item, None
    try:
        body = json.loads(item['output'])
    except ValueError:
        return item, None
    if not isinstance(body, dict):
        return item, None
    sources = ([v['result'] for v in body['tool_results'] if isinstance(v, dict) and isinstance(v.get('result'), dict)]
               if isinstance(body.get('tool_results'), list) else [body])
    totals = {'tables': 0, 'omitted_rows': 0, 'omitted_texts': 0, 'compact_gaps': 0}
    for source in sources:
        changes = _project_result(source, samples)
        for k, n in changes.items():
            totals[k] += n
    candidate = {**item, 'output': encode(body)}
    if not any(totals.values()) or len(encode(candidate).encode()) >= len(encode(item).encode()):
        return item, None
    return candidate, totals


def measure(payload, limit, *, compact=False, allow_omission=True):
    """Return a fresh wire payload when necessary and a bounded, text-free receipt."""
    original = size = files.text_payload_bytes(payload)
    report = {'original_bytes': original, 'input_bytes': original, 'limit_bytes': limit}
    if compact and size > limit:
        initial = payload['input']
        for samples in ((0, 5, 1) if allow_omission else (0,)):
            projected = [_project_item(item, samples) for item in initial]
            counts = [stats for _, stats in projected if stats]
            if not counts:
                continue
            candidate = {**payload, 'input': [item for item, _ in projected]}
            n = files.text_payload_bytes(candidate)
            if n < size:
                payload, size = candidate, n
                report.update(input_bytes=size, **{k: sum(d[k] for d in counts) for k in counts[0]})
            if size <= limit:
                break
    report['fits'] = size <= limit and len(encode(payload).encode()) <= files.MAX_MEDIA_WIRE_BYTES
    return payload, report
