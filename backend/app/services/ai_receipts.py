"""Public read-only projections for model dispatch, sources and forecast registration."""
from collections import Counter, defaultdict
import json

from app.services.ai_catalog import usd

_STAGES = ('planning','intermediate','search','final','tool')
_FORECAST = {
    'registered':'已登记本次次日判断',
    'not_requested':'本轮未申请登记预测',
    'not_eligible':'超出登记时点或未通过盘面授权核验',
    'missing_overview':'没有取得唯一有效的完整盘面资料',
    'no_card':'没有可核验的预测卡',
    'binding_changed':'收盘原榜或预测卡已变化',
    'invalid_format':'回答末行未通过预测格式校验',
    'duplicate':'同日同模型已有记录，未覆盖',
    'not_completed':'本轮尚未完整作答，未登记',
    'answer_review':'回答有待核内容，未登记',
    'unverified':'预测资料未通过核验，未登记',
    'unknown':'缺少本轮登记回执，可前往判断复核核对',
}
_ARGUMENT_HINTS = {
    'date':'日期', 'as_of':'反馈截止日', 'section':'盘面栏目', 'query':'查询条件',
    'period':'K 线周期', 'slot':'盘中时段', 'count':'K 线根数', 'instrument_id':'证券标识',
    'scope':'资料范围',
    'web_query':'网络查询', 'web_reason':'网络查询用途', 'reads':'资料清单', 'purpose':'研究用途',
}


def with_evidence_locations(interpretation):
    """Project only the stored tool's selector enums, never its free text.

    The interpretation can also be from an older or shortened archive. If a
    one-to-one mapping cannot be established, leave it as originally saved.
    """
    from app.services.ai_tool_budget import DETAIL_SECTIONS, INTRADAY_SLOTS, MARKET_SECTIONS, TREND_PERIODS
    source = interpretation.get('source_context')
    used = interpretation.get('used_context')
    if not isinstance(source, dict) or not isinstance(used, dict):
        return source
    results, calls = source.get('tool_results'), used.get('tool_calls')
    if (not isinstance(results, list) or not isinstance(calls, list)
            or not all(isinstance(r, dict) and isinstance(r.get('tool_name'), str) for r in results)
            or not all(isinstance(c, dict) and isinstance(c.get('name'), str) for c in calls)):
        return source
    local = [c for c in calls if c['name'] not in
             ('plan_stock_task', 'request_web_search', 'web_search')]
    items = [r for r in results if r['tool_name'] not in
             ('request_web_search', 'web_search')]
    if not items or [c.get('name') for c in local] != [r.get('tool_name') for r in items]:
        return source
    selectors = {
        'read_market_data': ('section', MARKET_SECTIONS),
        'read_market_detail': ('section', DETAIL_SECTIONS),
        'read_intraday_data': ('slot', INTRADAY_SLOTS),
        'read_stock_trend': ('period', TREND_PERIODS),
    }
    for call, item in zip(local, items):
        args = call.get('args')
        name = call.get('name')
        if (not isinstance(name, str) or name not in selectors or not isinstance(args, dict)
                or item.get('state') not in ('available', 'partial')):
            continue
        key, choices = selectors[name]
        value = args.get(key)
        if isinstance(value, str) and value in choices:
            item['proof'] = {key: value}
    return source


def source_summary(source):
    results = source.get('tool_results') or []
    counts = Counter()
    dates = set()
    for item in results:
        state = item.get('state')
        if state in ('not_read','scope_denied'):
            counts['not_read'] += 1
        elif state == 'reused':
            counts['reused'] += 1
        else:
            counts['queried'] += 1
            if item.get('ok') and (item.get('evidence') or state == 'available'):
                counts['read'] += 1
                if isinstance(item.get('date'), str):
                    dates.add(item['date'])
            if state not in ('available','completed') or item.get('gaps'):
                counts['with_gaps'] += 1
    return {**{key:counts[key] for key in ('queried','read','not_read','with_gaps','reused')},
            'dates':sorted(dates)}


def _hint(diagnostic):
    if not isinstance(diagnostic,dict):
        return None
    # Only the program's own labels may leave the private diagnostic record.
    key = str(diagnostic.get('path','')).rsplit('.',1)[-1]
    if key in ('question_ref', 'current_user_quote', 'context_user_quote'):
        return '模型未正确引用用户问题，系统已拦截该查询计划。无需改写原问题。'
    label = _ARGUMENT_HINTS.get(key,'查询计划')
    return f'模型给出的{label}未通过校验。可把日期、标的与要查的栏目分开写，核对后再发。'


def _usage(raw):
    value = json.loads(raw or '{}')
    fields = ('input_tokens','output_tokens','cached_tokens','cache_write_tokens','reasoning_tokens')
    return {k:value[k] for k in fields if type(value.get(k)) is int and value[k]>=0}


def _request(row):
    settled = row['cost_state']=='estimated' and row['cost_nusd'] is not None
    stage = row['phase']
    return {
        'ordinal':row['ordinal'], 'stage':stage if stage in _STAGES else 'unknown',
        'sent_at_ms':row['sent_at_ms'], 'finished_at_ms':row['finished_at_ms'],
        'state':row['state'], 'cost_state':'estimated' if settled else 'pending',
        'estimated_usd':usd(row['cost_nusd']) if settled else None,
        'reserved_usd':usd(row['reservation_nusd']), 'usage':_usage(row['usage_json']),
        'reason_code':row['reason_code'],
    }


def read(db, identifiers):
    """Two bounded queries per conversation. Never return credentials, request keys or raw plan fields."""
    ids = list(dict.fromkeys(key for key in identifiers if key))
    if not ids:
        return {}
    marks = ','.join('?' for _ in ids)
    receipts = defaultdict(list)
    for r in db.execute(f"""SELECT task_id,ordinal,sent_at_ms,finished_at_ms,state,cost_state,cost_nusd,
          reservation_nusd,usage_json,reason_code,json_extract(price_json,'$.request_stage') AS phase
          FROM ai_request_receipt WHERE task_id IN ({marks}) AND sent_at_ms IS NOT NULL ORDER BY task_id, ordinal""", ids):
        receipts[r['task_id']].append(_request(r))
    output = {}
    for row in db.execute(f"""SELECT task_id, state, sent_at_ms, reason_code, cost_state, cost_nusd, reservation_nusd,
        usage_json,finished_at_ms,json_extract(result_json,'$.forecast_status') AS forecast,
        json_extract(result_json,'$.agent_diagnostic') AS diagnostic,
        json_extract(result_json,'$.source_summary') AS source_summary,
        json_extract(result_json,'$.failed_stage') AS failed_stage,
        json_extract(result_json,'$.agent') AS agent
        FROM ai_task WHERE task_id IN ({marks}) AND operation='message'""", ids):
        task_id = row['task_id']
        requests = receipts[task_id]
        if not row['agent'] and not requests and row['sent_at_ms'] is not None:
            requests = [_request({**dict(row), 'ordinal':1,'phase':'unknown'})]
        status = row['forecast'] if row['forecast'] in _FORECAST else 'unknown'
        failure = row['failed_stage']
        if row['reason_code'] and not failure and row['sent_at_ms'] is None:
            failure = 'before_send'
        output[task_id] = {
            'sent_count':len(requests), 'pending_count':sum(r['cost_state']=='pending' for r in requests),
            'requests':requests, 'currency':'USD','provider_reconciled':False,
            'failed_stage':failure if failure in (*_STAGES,'before_send','validation','archive') else None,
            'hint':_hint(json.loads(row['diagnostic'] or 'null')) if row['reason_code']=='invalid_tool_arguments' else None,
            'materials':json.loads(row['source_summary'] or 'null'),
            'forecast':{'state':status,'message':_FORECAST[status]},
        }
    return output


def failed_stage(source, reason, sent):
    if not reason:
        return None
    if reason == 'archive_limit':
        return 'archive'
    if reason == 'invalid_tool_arguments':
        return 'validation'
    checks = source.get('input_checks') or []
    if checks:
        return checks[-1].get('stage')
    return None if sent else 'before_send'
