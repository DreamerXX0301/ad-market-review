"""Bind a model's stock-task route to actual user input and bounded tools.

The model supplies the semantic domain decision.  This module does not pretend
that a keyword list or JSON schema can prove that decision semantically correct.
It validates the provenance of that decision and its proposed read capabilities;
the control thread still enforces tool, source, cost and execution limits.
"""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import re

from app.services.ai_read_tools import tool_schemas
from app.services.ai_tool_budget import classify_tool

VERSION = 'ai-stock-scope-v4'
PLAN_VERSION = 'ai-stock-task-plan-v1'
ROUND_VERSION = 'ai-agent-round-v5'
DIAGNOSTIC_VERSION = 'ai-stock-plan-diagnostic-v1'
RESOURCE_PURPOSES = ('stock_research', 'market_review', 'stock_impact')
PURPOSES = (*RESOURCE_PURPOSES, 'concept', 'greeting', 'outside', 'clarify')
MAX_PLANNED_READS = 8
QUESTION_BINDING = 'user-turn-v1'
_CURRENT = 'current'
_WITH_PREVIOUS = 'current_and_previous'
ARGUMENT_KEYS = {
    'purpose', 'current_user_quote', 'context_user_quote', 'goal', 'reads',
    'web_query', 'web_reason',
}
REFERENCE_KEYS = (ARGUMENT_KEYS - {'current_user_quote', 'context_user_quote'}) | {'question_ref'}
OUTSIDE_REPLY = '我专注A股行情复盘和上市公司研究，可以分析股票、板块、经营财报及估值。'
OUTSIDE_ATTACHMENT_REPLY = '这份附件超出了我的分析范围。你可以发上市公司财报、公告或行情截图，我可以帮你解读。'
CLARIFY_REPLY = '你想了解A股的板块方向，还是某只股票？补充一下分析对象，我再继续。'
_LOCAL_ONLY = re.compile(r'本系统|本地(?:资料|数据)|系统数据|内部数据')
_NON_PORTABLE_SCHEMA_KEYS = frozenset(('minLength', 'maxLength', 'minItems', 'maxItems'))
_DIAGNOSTIC_STAGES = frozenset(('provider_plan', 'plan_validation', 'runtime_plan', 'tool_validation', 'ipc'))
_DIAGNOSTIC_CODES = frozenset((
    'first_call_count', 'first_call_name', 'call_id', 'arguments_json', 'arguments_object',
    'trusted_input', 'protocol', 'frozen_schema', 'plan_fields', 'purpose',
    'argument_type', 'argument_length', 'argument_fields', 'argument_enum',
    'current_quote', 'context_quote', 'reads_shape', 'read_shape', 'tool_not_frozen',
    'read_date', 'read_executor_arguments', 'web_pair', 'web_whitespace',
    'nonresource_reads', 'nonresource_web', 'goal_empty', 'receipt_not_completed',
    'plan_already_accepted', 'runtime_plan_rejected', 'ipc_rejected',
))
_DIAGNOSTIC_PATH = re.compile(
    r'(?:response\.output|response\.output\[\]\.name|response\.function_call\.(?:call_id|arguments)'
    r'|scope_input|round_protocol|tool_schemas|request\.(?:receipt|accepted_stock_plan)|ipc\.plan_stock'
    r'|args(?:\.(?:purpose|question_ref|current_user_quote|context_user_quote|goal|web_query|web_reason|reads))?'
    r'|args\.reads\[[0-7]\](?:\.(?:name|arguments)(?:\.(?:date|section|instrument_id|query|period|count|slot|as_of|scope))?)?'
    r'|tool(?:\.(?:name|arguments)(?:\.(?:date|section|instrument_id|query|period|count|slot|as_of|scope))?)?)'
)


def safe_diagnostic(value):
    """Private audit codes only: never preserve provider text, keys or values."""
    if (not isinstance(value, dict) or set(value) != {'stage', 'code', 'path'}
            or not isinstance(value['stage'], str) or value['stage'] not in _DIAGNOSTIC_STAGES
            or not isinstance(value['code'], str) or value['code'] not in _DIAGNOSTIC_CODES
            or not isinstance(value['path'], str) or not _DIAGNOSTIC_PATH.fullmatch(value['path'])):
        return None
    return {'version': DIAGNOSTIC_VERSION, **value}


def portable_schema(value):
    """Shared strict-tool subset; all omitted bounds are enforced by control."""
    if isinstance(value, dict):
        return {key: portable_schema(item) for key, item in value.items()
                if key not in _NON_PORTABLE_SCHEMA_KEYS}
    if isinstance(value, list):
        return [portable_schema(item) for item in value]
    return deepcopy(value)


def _encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(',', ':'), allow_nan=False).encode()


def _trusted_input(request):
    """Only API/control-owned scope_input participates; never seed/page prose."""
    value = request.get('scope_input') if isinstance(request, dict) else None
    if not isinstance(value, dict):
        return None
    current = value.get('current_text')
    history = value.get('recent_user_texts', [])
    if (not isinstance(current, str) or not current.strip() or len(current) > 2000
            or not isinstance(history, list) or len(history) > 8
            or not all(isinstance(text, str) and text.strip() and len(text) <= 2000
                       for text in history)):
        return None
    focus = value.get('validated_stock_focus') or {}
    if not isinstance(focus, dict):
        return None
    canonical_focus = {}
    if focus:
        identifier, name = focus.get('instrument_id'), focus.get('name')
        if (not isinstance(identifier, str)
                or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)', identifier)
                or not isinstance(name, str) or not 1 <= len(name) <= 100):
            return None
        canonical_focus = {'instrument_id': identifier, 'name': name}
    return {'current_text': current, 'recent_user_texts': list(history),
            'validated_stock_focus': canonical_focus}


def scope_input_digest(request):
    trusted = _trusted_input(request)
    return hashlib.sha256(_encoded(trusted)).hexdigest() if trusted is not None else None


def pending_scope(request):
    trusted = _trusted_input(request)
    current = trusted['current_text'] if trusted else ''
    return {'version': VERSION, 'state': 'planning', 'resources_allowed': False,
            'purposes': [], 'authorized_user_messages': [],
            'validated_stock_focus': trusted['validated_stock_focus'] if trusted else {},
            'current_text': current, 'local_only': bool(_LOCAL_ONLY.search(current)),
            'scope_input_digest': scope_input_digest(request),
            'intent_plan_version': PLAN_VERSION}


def question_binding(scope_input):
    """Freeze the exact user turns. The worker may resolve a stock focus later."""
    turns = [scope_input['current_text'], scope_input['recent_user_texts']]
    return {'version': QUESTION_BINDING, 'turns_sha256': hashlib.sha256(_encoded(turns)).hexdigest()}


def _question_refs(trusted):
    return [_CURRENT, _WITH_PREVIOUS] if trusted['recent_user_texts'] else [_CURRENT]


def question_binding_error(request):
    """Check the saved selector contract before dispatch and again on acceptance."""
    protocol = request.get('round_protocol') or {}
    plan_schema = request.get('intent_plan_schema')
    params = plan_schema.get('parameters') if isinstance(plan_schema, dict) else None
    fields = params.get('properties') if isinstance(params, dict) else None
    rule = fields.get('question_ref') if isinstance(fields, dict) else None
    if 'question_binding' not in protocol:
        return ('protocol', 'round_protocol') if rule is not None else None
    trusted = _trusted_input(request)
    if (not trusted or protocol.get('version') != ROUND_VERSION
            or protocol['question_binding'] != question_binding(trusted)):
        return 'trusted_input', 'scope_input'
    if (not isinstance(rule, dict) or rule.get('type') != 'string'
            or rule.get('enum') != _question_refs(trusted)
            or params.get('required') != sorted(REFERENCE_KEYS) or set(fields) != REFERENCE_KEYS):
        return 'frozen_schema', 'args.question_ref'
    return None


def schema(request=None):
    """One semantic plan can propose the ordinary strict read-tool arguments."""
    read_branches = []
    schemas = request.get('tool_schemas') if request else None
    if schemas is None:
        schemas = tool_schemas()
    for tool in schemas:
        read_branches.append({
            'type': 'object', 'additionalProperties': False,
            'description': tool.get('description', ''),
            'properties': {'name': {'type': 'string', 'enum': [tool['name']]},
                           'arguments': portable_schema(tool['parameters'])},
            'required': ['name', 'arguments'],
        })
    trusted = _trusted_input(request)
    references = 'question_binding' in ((request or {}).get('round_protocol') or {})
    if references:
        if trusted is None or request['round_protocol']['question_binding'] != question_binding(trusted):
            raise ValueError('invalid_question_binding')
        question_fields = {'question_ref': {
            'type': 'string', 'enum': _question_refs(trusted),
            'description': '用current引用本轮。确需承接历史时仅可选择声明的最近一轮。',
        }}
        instructions = '用question_ref引用真实问题，禁止复写问题原文。独立提问或切换话题用current。'
    else:
        question_fields = {
            'current_user_quote': {'type': 'string', 'description': '整条当前真实用户问题，不超过2000字'},
            'context_user_quote': {'type': 'string', 'description': '空串或最近一条真实用户问题，不超过2000字'},
        }
        if trusted is not None:
            question_fields['current_user_quote']['enum'] = [trusted['current_text']]
            history = trusted['recent_user_texts']
            question_fields['context_user_quote']['enum'] = ['', *history[-1:]]
        instructions = ('current_user_quote逐字复制整条当前问题；context_user_quote只可逐字复制最近一条真实用户问题，'
                        '不需要继承时为空串。')
    result = {
        'type': 'function', 'name': 'plan_stock_task', 'strict': True,
        'description': (
            '结合当前真实用户问题及最近真实用户上下文，判断是否为A股盘面、上市公司研究或对股票的影响，'
            '并在同一次计划中提出需要的只读资料。语义判断不要求用户重复股票关键词；'
            '正常次日观察方向、财务指标和承接追问都可属于股票任务。'
            '不能从页面锚点或助手话术借用用户意图，不能跳过最近用户新话题。'
            f'{instructions}明确跑题用outside，真正缺分析对象才用clarify；'
            'outside/clarify/concept/greeting不提出资料读取或联网。'
            'goal仅描述研究目标，不赋予额外权限；reads仅使用声明的只读工具。'
            '资料预算仍由程序执行层控制，不存在交易、写库、SQL或文件操作能力。'
        ),
        'parameters': {
            'type': 'object', 'additionalProperties': False,
            'properties': {
                'purpose': {'type': 'string', 'enum': list(PURPOSES)},
                **question_fields,
                'goal': {'type': 'string', 'description': '简短研究目标，不超过1000字；不是额外授权'},
                'reads': {'type': 'array', 'items': {'anyOf': read_branches},
                          'description': '最多8项计划。真正资料执行仍受3份实质/2次可用性/共5次约束'},
                'web_query': {'type': 'string', 'description': '不联网时为空串，否则不超过1000字'},
                'web_reason': {'type': 'string', 'description': '不联网时为空串，否则不超过1000字'},
            },
            'required': sorted(REFERENCE_KEYS if references else ARGUMENT_KEYS),
        },
    }
    return result


def _invalid():
    return {'_error': 'invalid_tool_arguments'}


def _frozen_tools(request):
    """Never widen a saved round merely because today's tool catalog grew."""
    tools = request.get('tool_schemas')
    if not isinstance(tools, list) or not 1 <= len(tools) <= 16:
        return None
    result = {}
    for tool in tools:
        if (not isinstance(tool, dict) or tool.get('type') != 'function'
                or not isinstance(tool.get('name'), str) or tool['name'] in result
                or not isinstance(tool.get('parameters'), dict)):
            return None
        parameters = tool['parameters']
        properties, required = parameters.get('properties'), parameters.get('required')
        if (parameters.get('type') != 'object' or parameters.get('additionalProperties') is not False
                or not isinstance(properties, dict) or not isinstance(required, list)
                or not all(isinstance(name, str) for name in required)
                or len(required) != len(set(required)) or set(required) != set(properties)):
            return None
        # Current read tools deliberately accept flat string-only arguments.
        # More expressive future schemas need an explicit validator revision.
        if not all(isinstance(item, dict) and item.get('type') == 'string'
                   for item in properties.values()):
            return None
        result[tool['name']] = parameters
    return result


def _matches_frozen_arguments(args, parameters):
    if set(args) != set(parameters['required']):
        return False
    for name, value in args.items():
        rule = parameters['properties'][name]
        if (not isinstance(value, str)
                or 'enum' in rule and value not in rule['enum']
                or 'minLength' in rule and len(value) < rule['minLength']
                or 'maxLength' in rule and len(value) > rule['maxLength']):
            return False
    return True


def classify_frozen_read(request, name, args, *, diagnostic=None):
    """Validate every execution against its saved capability, including v4.

    A later model request is not covered by the initial plan's argument check.
    Check both the frozen schema and today's concrete executor before IO;
    neither the catalog nor a changed enum can widen a saved round.
    """
    declared = _frozen_tools(request) if isinstance(request, dict) else None
    def invalid(code, path):
        if isinstance(diagnostic, dict):diagnostic.update(code=code, path=path)
        raise ValueError('invalid_tool_arguments')
    if declared is None:invalid('frozen_schema', 'arguments')
    if not isinstance(name, str) or name not in declared:invalid('tool_not_frozen', 'name')
    if not isinstance(args, dict) or set(args) != set(declared[name]['required']):
        invalid('argument_fields', 'arguments')
    for key, rule in declared[name]['properties'].items():
        value = args[key]
        path = 'arguments.' + key if key in ('date', 'section', 'instrument_id', 'query', 'period', 'count', 'slot', 'as_of', 'scope') else 'arguments'
        if not isinstance(value, str):invalid('argument_type', path)
        if 'enum' in rule and value not in rule['enum']:invalid('argument_enum', path)
        if ('minLength' in rule and len(value) < rule['minLength']
                or 'maxLength' in rule and len(value) > rule['maxLength']):
            invalid('argument_length', path)
    try:return classify_tool(name, args)
    except (ValueError, TypeError):
        if 'date' in args and not (name == 'read_stock_trend' and args['date'] == 'latest'):
            try:classify_tool('check_data_availability', {'date': args['date']})
            except (ValueError, TypeError):invalid('read_date', 'arguments.date')
        invalid('read_executor_arguments', 'arguments')


def canonical_plan(request, args):
    """Accept only lossless spellings of values already in the frozen enum.

    Never infer an omitted field, a date, a purpose, a quote, or a tool.
    """
    if ((request.get('round_protocol') or {}).get('input_policy') != 'evidence-input-v1'
            or not isinstance(args, dict) or not isinstance(args.get('reads'), list)
            or len(args['reads']) > MAX_PLANNED_READS):
        return args
    reads = []
    for read in args['reads']:
        if not isinstance(read, dict) or not isinstance(read.get('arguments'), dict):
            return args
        values = read['arguments']
        slot = values.get('slot')
        if (read.get('name') == 'read_intraday_data' and isinstance(slot, str)
                and re.fullmatch(r'[0-9]{2}:[0-9]{2}', slot)):
            values = {**values, 'slot':slot.replace(':', '')}
        if read.get('name') == 'read_stock_trend' and type(values.get('count')) is int:
            values = {**values, 'count':str(values['count'])}
        reads.append({**read, 'arguments':values})
    return {**args, 'reads':reads}


def validate_plan(request, args, *, diagnostic=None):
    """Validate route provenance and proposed capabilities, without doing IO."""
    if isinstance(diagnostic, dict):diagnostic.clear()
    def invalid(code, path):
        if isinstance(diagnostic, dict):
            diagnostic.update(stage='plan_validation', code=code, path=path)
        return _invalid()
    trusted = _trusted_input(request)
    protocol = request.get('round_protocol') if isinstance(request, dict) else None
    declared = _frozen_tools(request) if isinstance(request, dict) else None
    if trusted is None:return invalid('trusted_input', 'scope_input')
    if not isinstance(protocol, dict) or protocol.get('version') != ROUND_VERSION:
        return invalid('protocol', 'round_protocol')
    if declared is None:return invalid('frozen_schema', 'tool_schemas')
    args = canonical_plan(request, args)
    error = question_binding_error(request)
    if error:
        return invalid(*error)
    references = 'question_binding' in protocol
    expected = REFERENCE_KEYS if references else ARGUMENT_KEYS
    if not isinstance(args, dict) or set(args) != expected:
        return invalid('plan_fields', 'args')
    purpose = args['purpose']
    if not isinstance(purpose, str) or purpose not in PURPOSES:
        return invalid('purpose', 'args.purpose')
    limits = {'goal': 1000, 'web_query': 1000, 'web_reason': 1000}
    if not references:
        limits.update(current_user_quote=2000, context_user_quote=2000)
    for key, maximum in limits.items():
        if not isinstance(args[key], str):return invalid('argument_type', 'args.' + key)
        if len(args[key]) > maximum:return invalid('argument_length', 'args.' + key)
    history = trusted['recent_user_texts']
    if references:
        # Only control can resolve a selector against these exact user turns.
        if args['question_ref'] not in _question_refs(trusted):
            return invalid('argument_enum', 'args.question_ref')
        current = trusted['current_text']
        previous = history[-1] if args['question_ref'] == _WITH_PREVIOUS else ''
    else:
        current, previous = args['current_user_quote'], args['context_user_quote']
        if current != trusted['current_text']:
            return invalid('current_quote', 'args.current_user_quote')
    # This terminal decision grants no resources. A new attachment's text
    # must not turn a valid refusal into an error or become a historical quote.
    outside_attachment = purpose == 'outside' and request.get('attachment_planner_source') == 'current'
    if outside_attachment:
        previous = ''
    if previous and (not history or previous != history[-1]):
        return invalid('context_quote', 'args.context_user_quote')
    reads = args['reads']
    if not isinstance(reads, list) or len(reads) > MAX_PLANNED_READS:
        return invalid('reads_shape', 'args.reads')
    checked_reads = []
    for index, read in enumerate(reads):
        path = 'args.reads[' + str(index) + ']'
        if (not isinstance(read, dict) or set(read) != {'name', 'arguments'}
                or not isinstance(read['name'], str) or read['name'] not in declared
                or not isinstance(read['arguments'], dict)):
            return invalid('read_shape', path)
        read_diagnostic = {}
        try:
            classify_frozen_read(request, read['name'], read['arguments'], diagnostic=read_diagnostic)
        except (ValueError, TypeError):
            return invalid(read_diagnostic.get('code', 'read_executor_arguments'),
                           path + '.' + read_diagnostic.get('path', 'arguments'))
        checked_reads.append(deepcopy(read))
    query, reason = args['web_query'], args['web_reason']
    if bool(query.strip()) != bool(reason.strip()):
        return invalid('web_pair', 'args.web_reason' if query.strip() else 'args.web_query')
    if (query and not query.strip()) or (reason and not reason.strip()):
        return invalid('web_whitespace', 'args.web_query' if query and not query.strip() else 'args.web_reason')
    is_resource_task = purpose in RESOURCE_PURPOSES
    if not is_resource_task and reads:return invalid('nonresource_reads', 'args.reads')
    if not is_resource_task and (query or reason):return invalid('nonresource_web', 'args.web_query')
    if is_resource_task and not args['goal'].strip():
        return invalid('goal_empty', 'args.goal')
    basis = [current, *([previous] if previous else [])]
    # A saved break point is not new permission to search the web. In
    # particular the planner can legitimately leave context_user_quote empty.
    local_only = (request.get('local_sources_only') is True or bool(request.get('continue_from_message_id'))
                  or bool((request.get('page_anchor') or {}).get('market_stage'))
                  or any(_LOCAL_ONLY.search(text) for text in basis))
    scope = {
        'version': VERSION, 'state': 'allowed' if is_resource_task else purpose,
        'resources_allowed': is_resource_task,
        'purposes': [purpose] if is_resource_task else [],
        'authorized_user_messages': basis if is_resource_task else [],
        'validated_stock_focus': trusted['validated_stock_focus'],
        'current_text': current, 'local_only': local_only,
        'scope_input_digest': scope_input_digest(request),
        'intent_plan_version': PLAN_VERSION, 'semantic_purpose': purpose,
        'goal': args['goal'],
        'capability_schema_digest': hashlib.sha256(_encoded(request['tool_schemas'])).hexdigest(),
    }
    accepted = deepcopy(args)
    if references:
        accepted['question_ref'] = _WITH_PREVIOUS if previous else _CURRENT
    else:
        accepted['context_user_quote'] = previous
    scope['intent_plan_digest'] = hashlib.sha256(_encoded(accepted)).hexdigest()
    web_plan = None
    if query and not local_only:
        web_plan = {'query': query, 'reason': reason, 'purpose': purpose,
                    'user_quote': current}
    reply = CLARIFY_REPLY if purpose == 'clarify' else ''
    if reply:
        from app.services.ai_observation import comparison_followup
        anchor = request.get('page_anchor') or {}
        days = comparison_followup(anchor, current, history)
        if days:
            reply = '上一问包含' + ('、'.join(days) if len(days) <= 3 else '多个日期') + '。想核对哪一天？'
        elif trusted['validated_stock_focus']:
            focus = trusted['validated_stock_focus']
            reply = f"当前已核对 {focus['name']}（{focus['instrument_id']}）。想看这只股票的走势、经营数据，还是更换研究对象？"
        elif (anchor.get('news_context') or {}).get('kind') == 'day':
            reply = '想核对哪条消息或哪个主题？请补充标题、关键词或涉及的股票，我再按已收录的资料核对。'
    return {'ok': True, 'scope': scope, 'reads': checked_reads,
            'web_plan': web_plan,
            'web_blocked_by_local_only': bool(query and local_only),
            'reply': OUTSIDE_ATTACHMENT_REPLY if outside_attachment
                     else OUTSIDE_REPLY if purpose == 'outside'
                     else reply,
            'accepted_plan': accepted}


def accepted_scope(request):
    """Only a control-accepted plan still bound to identical user input grants IO."""
    protocol = request.get('round_protocol') if isinstance(request, dict) else None
    if not isinstance(protocol, dict) or protocol.get('version') != ROUND_VERSION:
        return pending_scope(request)
    result = validate_plan(request, request.get('accepted_stock_plan'))
    stored = request.get('semantic_scope')
    if result.get('ok') is not True or stored != result['scope']:
        return pending_scope(request)
    return deepcopy(result['scope'])
