"""Compile bounded, annotated edits into an in-memory strategy. No I/O or execution."""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal
import json
import math
import re
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.domain import conditions, sector_conditions
from app.services import strategies


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)


class Universe(Strict):
    mode: Literal['all', 'in', 'not_in']
    boards: Annotated[list[Literal['main', 'chinext', 'star', 'beijing']], Field(max_length=4)]
    st: Literal['all', 'only', 'exclude']


class Policy(Strict):
    duration_sessions: int
    allow_entry_day_alerts: bool
    allow_entry_day_exits: bool
    alert_logic: Literal['OR', 'AND', 'ANY', 'ALL']
    exit_logic: Literal['OR', 'AND', 'ANY', 'ALL']
    alerts: Annotated[list[dict], Field(max_length=50)]
    exits: Annotated[list[dict], Field(max_length=50)]


class Editor(Strict):
    period: Literal['D', 'W', 'M']
    definition: dict
    policy: Policy
    universe: Universe | None = None
    sector_kind: Literal['all', 'industry', 'concept'] | None = None
    price_basis: Literal['none', 'forward'] | None = None


class DraftInput(Strict):
    target: Literal['stock', 'sector']
    text: Annotated[str, Field(min_length=1, max_length=1200)]
    base: Editor | None = None
    focus: Annotated[str | None, Field(pattern=r'^rule(?:\.[1-9]\d?){1,8}$')] = None


# All fields are required. Provider schema constrains the shape, never the meaning.
class Change(Strict):
    source: Annotated[str, Field(min_length=1, max_length=1200)]
    slot: Annotated[str, Field(min_length=1, max_length=40)]
    field: Annotated[str, Field(min_length=1, max_length=48)]
    op: Annotated[str, Field(min_length=1, max_length=32)]
    value: Annotated[str, Field(min_length=1, max_length=64)]
    period: Literal['D', 'W', 'M', '']
    group: Annotated[int, Field(ge=0, le=12)]


class Plan(Strict):
    status: Literal['ready', 'needs_clarification', 'unsupported']
    question: Annotated[str, Field(max_length=260)]
    options: Annotated[list[Annotated[str, Field(min_length=1, max_length=120)]], Field(max_length=4)]
    issues: Annotated[list[Annotated[str, Field(min_length=1, max_length=200)]], Field(max_length=10)]
    logic: Literal['all', 'any', 'keep']
    changes: Annotated[list[Change], Field(max_length=24)]


def output_schema():
    # Inline the one non-recursive nested type for both Responses providers.
    schema = Plan.model_json_schema()
    change = schema.pop('$defs')['Change']
    schema['properties']['changes']['items'] = change

    def clean(node):
        if isinstance(node, dict):
            return {k: clean(v) for k, v in node.items() if k not in
                    ('title', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum')}
        if isinstance(node, list):
            return [clean(v) for v in node]
        return node
    return clean(schema)


def unavailable(*issues):
    return {'status': 'unsupported', 'issues': list(issues)}


def clarify(question, options=(), replace=''):
    return {'status': 'needs_clarification', 'question': question,
            'options': list(options), 'replace': replace}


class DraftProblem(ValueError):
    """Only application-owned Chinese messages may be published."""


MA = (5, 10, 20, 30, 60, 250)
PRICES = {'open', 'close', 'high', 'low', *(f'ma{x}' for x in MA)}
FAMILIES = (PRICES, {'kdj_k', 'kdj_d'}, {'macd_dif', 'macd_dea', 'macd_hist'})
COMMON = {
    'open', 'close', 'high', 'low', 'change_pct', 'intraday_high_change_pct',
    'amount', 'volume_ratio', 'macd_dif', 'macd_dea', 'macd_hist', 'kdj_k', 'kdj_d',
    'macd_cross', 'kd_cross', 'macd_dead_cross', 'kd_dead_cross',
    'bullish_ma_alignment', 'close_breakout_high', 'higher_lows',
    *(f'cross_above_ma{x}' for x in MA),
}
STOCK = {'limit_up', 'prev_limit_up', 'limit_up_1y', 'limit_up_count_1y', 'turnover_ratio_pct'}
ANCHORS = {'alert': 'close_above_entry_high', 'exit': 'close_below_entry_low'}
BOARDS = {'main': '主板', 'chinext': '创业板', 'star': '科创板', 'beijing': '北交所'}


COMPARISONS = {
    '高于': '>', '大于': '>', '超过': '>', '低于': '<', '小于': '<', '少于': '<',
    '至少': '>=', '达到': '>=', '不低于': '>=', '大于等于': '>=', '不少于': '>=',
    '至多': '<=', '不超过': '<=', '不高于': '<=', '小于等于': '<=', '等于': '==',
    '不得低于': '>=', '不得超过': '<=', '不小于': '>=', '不大于': '<=', '超出': '>',
    '不等于': '!=', '未超过': '<=', '≠': '!=', '!=': '!=', '==': '==',
    '≥': '>=', '≤': '<=', '=': '==', '>': '>', '<': '<', '>=': '>=', '<=': '<=',
}
COMPARISON_RE = '(' + '|'.join(sorted(COMPARISONS, key=len, reverse=True)) + ')'


def default_cycle(context, field, original):
    if (context['target'] == 'stock' and field in conditions.DAILY_ONLY_FIELDS
            or context['target'] == 'sector' and sector_conditions.FIELDS.get(field, {}).get('fixed_period') == 'D'):
        return 'D'
    return (original or {}).get('period', context['editor']['period'])


def catalogue(target):
    sector = target == 'sector'
    registry = sector_conditions if sector else conditions
    allowed = COMMON if sector else COMMON | STOCK
    return {name: spec for name, spec in registry.FIELDS.items() if name in allowed
            and not spec.get('tracking_only') and not spec.get('alerts_only')}


def writer_fields(specs, target):
    """Both visual editors use the same eligibility as the compiler."""
    allowed = catalogue(target)
    return [{**row, 'draft_editable': row['field'] in allowed,
             'draft_right_fields': sorted({right for family in FAMILIES if row['field'] in family
                                            for right in family if right != row['field']})
             if row['field'] in allowed else []} for row in specs]


def group_of(tree):
    return 'any' if 'any' in tree else 'all'


def rule_slots(tree, parent='rule'):
    """Number only existing leaves. Insertions never renumber an edit target."""
    if 'all' in tree or 'any' in tree:
        for pos, child in enumerate(tree[group_of(tree)], 1):
            yield from rule_slots(child, f'{parent}.{pos}')
    else:
        yield parent, tree


def editable(rule, target):
    return (rule.get('field') in catalogue(target)
            and (not rule.get('right_field') or any(
                {rule['field'], rule['right_field']} <= family for family in FAMILIES)))


def _check_policy(editor, target):
    if target == 'sector':
        return sector_conditions.policy_normalized(editor['policy'], editor['period'])
    policy = strategies.policy_normalized(editor['policy'])
    # The stock level-pruning policy is a separate, untouched editor setting.
    policy.pop('level_prune')
    return policy


def _validated(tree, editor, target):
    if target == 'sector':
        return sector_conditions.validate(tree, editor['period'])
    result = conditions.validate(tree)
    if conditions.names(result) & {'trading_age', 'tracking_change_pct', 'close_below_entry',
                                   'close_above_entry_high', 'close_below_entry_low'}:
        raise DraftProblem('入池后的跟踪状态不能用来筛选个股。')
    return result


def prepare(body: DraftInput):
    target = body.target
    text = body.text.strip()
    if not text or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', text):
        raise DraftProblem('请用文字说明希望筛选的范围和条件。')
    if re.search(r'\b(?:sk-[\w-]{12,}|Bearer\s+\S+|(?:api[_ -]?key|密钥)\s*[:=：])', text, re.I):
        raise DraftProblem('请移除疑似凭据，再填写策略描述。')
    if body.base is None:
        scope = ({'sector_kind': 'all'} if target == 'sector' else
                 {'price_basis': 'forward', 'universe': {'mode': 'all', 'boards': [], 'st': 'all'}})
        editor = dict(period='D', definition={'all': []}, policy={}, **scope)
    else:
        editor = body.base.model_dump(exclude_none=True)
        try:
            if len(json.dumps(editor, ensure_ascii=False, allow_nan=False).encode()) > 32 * 1024:
                raise DraftProblem('当前草稿过大，请使用可视化编辑。')
            if target == 'sector':
                if set(editor) != {'period', 'sector_kind', 'definition', 'policy'}:
                    raise DraftProblem('请核对板块范围，不能混用个股配置。')
            else:
                if set(editor) != {'period', 'universe', 'price_basis', 'definition', 'policy'}:
                    raise DraftProblem('请核对个股范围与价格口径。')
                universe = editor['universe']
                if universe['mode'] != 'all' and not universe['boards']:
                    raise DraftProblem('请先选定上市板块。')
                if len(set(universe['boards'])) != len(universe['boards']):
                    raise DraftProblem('上市板块不能重复。')
            tree = editor['definition']
            if tree not in ({'all': []}, {'any': []}):
                if not ('all' in tree or 'any' in tree) or _validated(tree, editor, target) != tree:
                    raise DraftProblem('请先在可视化编辑器中核对原条件，避免转换时丢失设置。')
            if _check_policy(editor, target) != editor['policy']:
                raise DraftProblem('现有提醒或结束规则无法无损保留，请手动编辑。')
        except DraftProblem:
            raise
        except (HTTPException, TypeError, ValueError, KeyError, OverflowError, RecursionError) as exc:
            raise DraftProblem('请先核对当前编辑器内的条件、周期和跟踪期限。') from exc
    editor['policy'] = _check_policy(editor, target)
    if body.focus:
        leaf = dict(rule_slots(editor['definition'])).get(body.focus, {})
        if not editable(leaf, target):
            raise DraftProblem('这条条件暂时只能在可视化编辑器中修改。')
    return {'target': target, 'text': text, 'editor': editor, 'focus': body.focus,
            'editing': body.base is not None}


def _leaf(change, target, old=None):
    name = change.field
    spec = catalogue(target).get(name)
    if not spec or change.op not in spec['operators']:
        raise DraftProblem('所选对象不支持这项条件或比较方式，请在条件列表中核对。')
    period = change.period or (old or {}).get('period')
    if not period and not old:
        raise DraftProblem('请明确每一条筛选条件的周期。')
    rule = {'field': name, 'op': change.op}
    if period:
        rule['period'] = period
    if spec['type'] == 'boolean':
        if change.value not in ('true', 'false') or change.op != '==':
            raise DraftProblem('信号条件只能明确设置为成立或不成立。')
        rule['value'] = change.value == 'true'
    elif re.fullmatch(r'-?\d{1,16}(?:\.\d{1,8})?', change.value):
        decimal = Decimal(change.value)
        value = int(decimal) if decimal == decimal.to_integral_value() else float(decimal)
        if not math.isfinite(value) or abs(value) > 9_007_199_254_740_991:
            raise DraftProblem('数值超出可安全编辑的范围。')
        if name in PRICES | {'amount', 'volume_ratio', 'turnover_ratio_pct'} and value < 0:
            raise DraftProblem('价格、成交额、成交量倍数与换手率不能为负值。')
        rule['value'] = value
    elif name != change.value and any({name, change.value} <= family for family in FAMILIES):
        rule['right_field'] = change.value
    else:
        raise DraftProblem('只能比较同一周期、同一量纲的字段，请核对单位和阈值。')
    return rule


def _scope(change, editor, target):
    field, value = change.field, change.value
    if change.period or change.group:
        raise DraftProblem('范围和期限不能带有信号周期或分组。')
    if change.slot == 'duration' and field == 'duration_sessions' and change.op == 'set':
        if not re.fullmatch(r'[1-9]\d{0,2}', value) or int(value) > (750 if target == 'sector' else 250):
            raise DraftProblem('板块跟踪期限为 1 至 750 个交易日。' if target == 'sector'
                               else '个股跟踪期限为 1 至 250 个交易日。')
        old = editor['policy'][field]
        editor['policy'][field] = int(value)
        return old, int(value)
    if change.slot == 'scope':
        if target == 'sector' and field == 'sector_kind' and change.op == 'set' and value in ('industry', 'concept', 'all'):
            old = editor[field]
            editor[field] = value
            return old, value
        if target == 'stock':
            universe = editor['universe']
            old = deepcopy(universe)
            if field == 'board' and change.op in ('in', 'not_in', 'all'):
                boards = [] if change.op == 'all' and value == 'all' else value.split(',')
                if (not set(boards) <= BOARDS.keys() or len(set(boards)) != len(boards)
                        or (change.op == 'all') != (not boards)):
                    raise DraftProblem('请核对主板、创业板、科创板与北交所范围。')
                universe.update(mode=change.op, boards=boards)
                return old, deepcopy(universe)
            if field == 'is_st' and change.op == 'set' and value in ('only', 'exclude', 'all'):
                universe['st'] = value
                return old, deepcopy(universe)
    raise DraftProblem('这项范围或跟踪设置不能用于当前策略。')


def _validate_selection(editor, target):
    tree = editor['definition']
    if target == 'stock':
        scope = editor['universe']
        limits = []
        if scope['mode'] != 'all':
            limits.append({'field': 'board', 'op': scope['mode'], 'value': scope['boards']})
        if scope['st'] != 'all':
            limits.append({'field': 'is_st', 'op': '==', 'value': scope['st'] == 'only'})
        if limits:
            tree = {'all': limits + ([tree] if tree[group_of(tree)] else [])}
    if not tree[group_of(tree)]:
        raise DraftProblem('请再描述至少一条可用于筛选的条件。')
    _validated(tree, editor, target)
    _check_policy(editor, target)


def _coverage(text, changes):
    # Every quoted fragment must exist verbatim. Ignore only grammar around
    # annotated spans, never silently discard an unrecognised remaining clause.
    covered = [False] * len(text)
    for change in changes:
        source = change.source.strip()
        if not source or source not in text:
            raise DraftProblem('建议引用了原话中不存在的内容，请将要求分成短句。')
        start = text.index(source)
        covered[start:start + len(source)] = [True] * len(source)
    for fragment in re.split(r'\0+', ''.join('\0' if used else ch for used, ch in zip(covered, text))):
        fragment = re.sub(r'[\s，。！、；,;:：.()（）“”"？?]+', '', fragment)
        fragment = re.sub(r'其他(?:条件)?(?:不变|不动)|请帮我|帮我|筛选出?|选出|找出|只要|要求|希望|我要|'
                          r'个股策略|板块策略|股票|个股|板块|策略|同时|并且|或者|还要|满足|条件|然后|'
                          r'加入|增加|添加|改成|换成|改为|改到|的|和|与|且|或|并|把|将|为', '', fragment)
        if fragment:
            raise DraftProblem(f'还有原话没有对应规则「{fragment[:42]}」，请补充或改写后再试。')


# A model may quote the whole sentence for several edits. Do not let a
# valid JSON object or a matching quote authorize an unmentioned threshold.
_FIELD_HINTS = {
    'amount': '成交额|成交金额|交易额|交易金额',
    'volume_ratio': '成交量|放量|缩量|量能|倍量',
    'change_pct': '涨幅|涨跌|涨了|涨超|跌幅|上涨|下跌|涨超过|涨到',
    'intraday_high_change_pct': '最高涨幅|最大涨幅|盘中涨幅',
    'turnover_ratio_pct': '换手',
    'higher_lows': '低点抬高|底部抬高|底比底高',
    'close_breakout_high': '新高|最高点|最高价|前高|高点|突破(?:回看)?(?:窗口|天数|周期|参数)',
    'bullish_ma_alignment': '多头排列',
    'board': '主板|创业板|科创板|北交所|上市板块|所有板|全部板',
    'is_st': r'st|风险警示',
    'sector_kind': '行业|概念|全部板块|不限板块',
    'close': '收盘|均线|ma[0-9]|点位|股价|价格|报收',
    'open': '开盘|高开|低开',
    'high': '最高|高点',
    'low': '最低|低点',
}


def _number_evidence(source, field):
    # Use decimal input as written. Only explicitly supported comparisons
    # may imply the constants one or zero.
    source = source.replace('％', '%')
    for raw, unit in re.findall(r'(-?\d+(?:\.\d+)?)(亿|万|%|倍|元|点)?', source):
        if field == 'amount':
            yield Decimal(raw) * {'万': 10000, '亿': 100000000}.get(unit, 1)
        elif field == 'volume_ratio' and unit == '%':
            yield Decimal(raw) / 100
        elif unit not in ('亿', '万'):
            yield Decimal(raw)
    if field == 'volume_ratio' and re.search('前一|上个|昨日|昨天|上周|上月|上一', source):
        yield Decimal(1)
    if field.endswith('_pct') and re.search('为正|为负|翻红|翻绿|正涨幅|负涨幅', source):
        yield Decimal(0)


def _guard_period(context, c, original, source):
    if not original and c.slot != 'select':
        return
    # A focused edit keeps the leaf's own cycle. A bare period in a new
    # condition inherits the existing editor setting unless the field is daily.
    explicit = set()
    if re.search(r'完整周|周线|周k|周均线|前一周(?!期)|上周|每周|星期|礼拜|周收盘|周涨幅|周macd|^周', source):
        explicit.add('W')
    if re.search(r'完整月|月线|月k|月均线|前一月|上月|每月|月收盘|月涨幅|月macd|^月', source):
        explicit.add('M')
    if re.search(r'日线|日k|日均线|前一日|当日|今日|今天|昨日|昨天|日收盘|日涨幅|日macd|^日', source):
        explicit.add('D')
    cycle = c.period or (original or {}).get('period', context['editor']['period'])
    if ((explicit and explicit != {cycle})
            or (not explicit and cycle != default_cycle(context, c.field, original))):
        raise DraftProblem('周期和原话不一致，请逐条写明日线、完整周或完整月。')


def _guard_comparison(c, original, source):
    if c.op not in ('>', '>=', '<', '<=', '==', '!=') or c.value in ('true', 'false'):
        return
    directions = {COMPARISONS[token] for token in re.findall(COMPARISON_RE, source)}
    if directions and directions != {c.op}:
        raise DraftProblem('比较方向或等号与原话不一致，请将每个阈值分别写明。')
    if not directions and original and c.field == original.get('field') and c.op != original['op']:
        raise DraftProblem('修改阈值需要保留原来的比较方向。')
    if c.field in PRICES and re.search(r'ma\d+|\d+[日周月]?均线', source) and not c.value.startswith('ma'):
        raise DraftProblem('均线参数不能直接作为价格阈值，请核对条件两侧。')


def _guard_change(context, c, original, focused):
    source = re.sub(r'\s+', '', c.source).lower()
    field = c.field
    same = original and original.get('field') == field
    targeted = same and focused
    _guard_period(context, c, original, source)
    _guard_comparison(c, original, source)
    if not targeted:
        hint = _FIELD_HINTS.get(field)
        if field.startswith('macd_'):
            hint = 'macd|dif|dea'
        elif field.startswith(('kd_', 'kdj_')):
            hint = 'kdj|k线|d线|k值|d值'
        elif 'limit_up' in field:
            hint = '涨停'
        elif field.startswith('cross_above_ma'):
            hint = '上穿|突破|穿越'
        if hint and not re.search(hint, source):
            raise DraftProblem('建议中出现原话没有指明的字段，请用短句逐条核对。')
    if original and not focused:
        if not same:
            raise DraftProblem('替换条件类型前，请先在编辑器选中原条件。')
        if not re.search('改|调|换|变|设|提高|降低|放宽|收紧|缩短|延长|增至|降至', source):
            raise DraftProblem('覆盖原条件需要明确说明如何修改，或先选中该条件。')
    if field == 'board' and c.op != 'all':
        if any(BOARDS.get(key, '\0') not in source for key in c.value.split(',')):
            raise DraftProblem('上市板块范围中出现了原话未指定的板块。')
        exclude = re.search(r'(?:排除|剔除|不要|不含|去掉|非)(?:主板|创业板|科创板|北交所)', source)
        if bool(exclude) != (c.op == 'not_in'):
            raise DraftProblem('请明确上市板块的包含或排除关系。')
    if field == 'sector_kind':
        if c.value == 'all':
            if not ('行业' in source and '概念' in source or re.search('全部板块|不限板块', source)):
                raise DraftProblem('取消板块分类限制需要明确指定。')
        elif (('行业' if c.value == 'industry' else '概念') not in source
                or re.search('排除|不含|剔除|不要|去掉|不看', source)):
            raise DraftProblem('板块分类与原话不一致。')
    if field == 'is_st':
        exclude = re.search(r'(?:非|排除|剔除|去掉|不要|不含|不选|过滤)\*?st', source)
        only = re.search(r'(?:只|仅|限定|专)(?:看|选|含|保留|筛选)?\*?st', source)
        if bool(exclude) != (c.value == 'exclude') or bool(only) != (c.value == 'only'):
            raise DraftProblem('请明确是否排除或只选 ST。')
    if field in ANCHORS.values():
        high = field == ANCHORS['alert']
        directions = {COMPARISONS[token] for token in re.findall(COMPARISON_RE, source)}
        if (directions and directions != {'>' if high else '<'}
                or not re.search('高于|突破|超过|大于|>' if high else '低于|跌破|小于|<', source)):
            raise DraftProblem('请核对收盘与入池日高低点的比较方向，等于时不触发。')
        if not re.search('入池|事件日|加入日', source) or not re.search('最高|高点' if high else '最低|低点', source):
            raise DraftProblem('请明确以入池日的最高点或最低点为基准。')
    if field.endswith('_cross'):
        negative = '死叉' if 'dead' not in field else '金叉'
        positive = '金叉' if 'dead' not in field else '死叉'
        if negative in source and positive not in source:
            raise DraftProblem('金叉或死叉的方向与原话不一致。')
    if field in ('limit_up_1y', 'limit_up_count_1y') and not targeted and not re.search('一年|1年', source):
        raise DraftProblem('请明确要求使用截至昨日的近一年涨停窗口。')
    if field in ('prev_limit_up', 'limit_up') and re.search('(?:过去|近)(?:一|1)年', source):
        raise DraftProblem('近一年涨停记录不能用当日或昨日涨停代替。')
    if field == 'prev_limit_up' and not re.search('昨|前一|上个交易日', source):
        raise DraftProblem('昨日涨停需要原话明确指定。')
    if field == 'limit_up' and re.search('昨[日天]涨停', source) and not re.search('今[日天]涨停', source):
        raise DraftProblem('昨日涨停不能改成当日涨停。')
    if c.value == 'false' and not re.search('不|没|无|非|未|排除|剔除|否|去掉', source):
        raise DraftProblem('取反条件缺少原话依据。')
    if c.value == 'true' and re.search(r'(?:未|不|无|没有|非|排除|剔除)(?:出现|发生|发生过|曾)?(?:涨停|金叉|死叉|上穿|突破)', source):
        raise DraftProblem('原话指定了排除信号，请核对条件方向。')
    if re.fullmatch(r'-?\d{1,16}(?:\.\d{1,8})?', c.value):
        if Decimal(c.value) not in _number_evidence(source, field):
            raise DraftProblem('参数没有原话中的数字依据，请用阿拉伯数字写明阈值和单位。')
    ma = re.fullmatch(r'(?:cross_above_)?ma(\d+)', field) or re.fullmatch(r'ma(\d+)', c.value)
    if ma and ma[1] not in re.findall(r'\d+', source) and not (same and
            (original.get('right_field') == c.value or field.startswith('cross_above_ma'))):
        raise DraftProblem('均线周期与原话不一致。')


def _guard_intent(context, changes):
    text = re.sub(r'\s+', '', context['text']).lower()
    names = {c.field for c in changes}
    existing = dict(rule_slots(context['editor']['definition']))
    for pattern, required in (
        (r'st|风险警示', {'is_st'}),
        (r'主板|创业板|科创板|北交所', {'board'}),
        (r'行业|概念', {'sector_kind'}),
        (r'放量|成交量|缩量|量能', {'volume_ratio'}),
        (r'创新高|新高|突破(?:此前|前|过去)?\d+(?:个?市场交易日|个?交易日|天|日)(?:的)?最高', {'close_breakout_high'}),
        (r'涨停', {'limit_up', 'prev_limit_up', 'limit_up_1y', 'limit_up_count_1y'}),
        (r'macd|dif|dea', {'macd_cross', 'macd_dead_cross', 'macd_dif', 'macd_dea', 'macd_hist'}),
        (r'kdj', {'kd_cross', 'kd_dead_cross', 'kdj_k', 'kdj_d'}),
        (r'提醒|预警', {'close_above_entry_high'}),
        (r'结束|入池.{0,16}(?:退出|移出)', {'close_below_entry_low'}),
        (r'(?:跟踪(?:期限|时长)?|期限|观察期)(?:为|改为|改成|改到|调整为|设为)?\d+', {'duration_sessions'}),
        (r'成交额|成交金额|交易额|交易金额', {'amount'}),
        (r'换手', {'turnover_ratio_pct'}),
        (r'涨幅|涨跌幅', {'change_pct', 'intraday_high_change_pct'}),
    ):
        if re.search(pattern, text) and not names & required:
            raise DraftProblem('有一项原话未对应到可执行的条件，请逐项补全。')
    if context['focus'] and (len(changes) != 1 or changes[0].slot != context['focus']):
        raise DraftProblem('当前只修改选中的一条规则，不能同时改变范围、期限或其他条件。')
    if (not context['focus'] and
            any(c.slot in existing and sum(r.get('field') == c.field for r in existing.values()) > 1 for c in changes)):
        raise DraftProblem('多条原条件使用相同指标，请先选中具体条件。')
    if existing and re.search('改成|改为|改到|调整为|换成|其他不', text) and not re.search('加|新增|补充', text):
        if any(c.slot == 'select' for c in changes):
            raise DraftProblem('这次修改没有指向原条件，请点选要修改的那一条。')
    for c in changes:
        source = re.sub(r'\s+', '', c.source).lower()
        _guard_change(context, c, existing.get(c.slot), context['focus'] == c.slot)
        if c.slot in ANCHORS and not re.search('提醒|预警' if c.slot == 'alert' else '结束|退出|移出', source):
            raise DraftProblem('提醒和结束需要原话明确指定。')
        if c.field == 'duration_sessions' and not re.search('跟踪|期限|观察期', source):
            raise DraftProblem('请明确这是跟踪期限，还是信号的回看窗口。')
        if c.field == 'board' and any(label in source and key not in c.value.split(',')
                                      for key, label in BOARDS.items()):
            raise DraftProblem('上市板块范围与原话不一致。')
        if c.slot in existing and re.search('其他不|其它不|只改', text):
            if existing[c.slot].get('field') != c.field:
                raise DraftProblem('仅修改参数时需保留原条件类型。')


def _compile(context, plan):
    target = context['target']
    editor = deepcopy(context['editor'])
    tree = editor['definition']
    logic = group_of(tree)
    items = tree[logic]
    if plan.logic != 'keep' and plan.logic != logic:
        if items:
            raise DraftProblem('请在可视化编辑器内确认全部或任意满足，避免改变已有条件的关系。')
        logic = plan.logic
        tree = editor['definition'] = {logic: items}
    if not plan.changes or plan.issues or plan.options or plan.question.strip():
        raise DraftProblem('还有要求未处理，暂不能应用。')
    _coverage(context['text'], plan.changes)
    _guard_intent(context, plan.changes)
    slots = dict(rule_slots(tree))
    nested = {}
    taken = set()
    diff = []
    for c in plan.changes:
        key = c.slot + ('.' + c.field if c.slot == 'scope' else '')
        if c.slot != 'select' and key in taken:
            raise DraftProblem('同一个位置出现多次修改，请合并要求后再试。')
        taken.add(key)
        if c.slot != 'select' and c.group:
            raise DraftProblem('局部修改不能重新分组。')
        before = None
        if c.slot == 'select':
            after = _leaf(c, target)
            container = items
            if c.group:
                if c.group not in nested:
                    nested[c.group] = []
                    items.append({'any' if logic == 'all' else 'all': nested[c.group]})
                container = nested[c.group]
            if after in container:
                raise DraftProblem('这条筛选条件已存在，请直接选中它修改。')
            container.append(after)
        elif c.slot in slots:
            original = slots[c.slot]
            if not editable(original, target):
                raise DraftProblem('原条件受保护，请在可视化编辑器中单独调整。')
            before = original.copy()
            after = _leaf(c, target, before)
            if before.get('period') is None and after.get('period') == editor['period']:
                after.pop('period')
            original.clear()
            original.update(after)
        elif c.slot in ANCHORS:
            if c.field != ANCHORS[c.slot] or c.period != 'D' or c.op != '==' or c.value != 'true':
                raise DraftProblem('目前仅支持收盘高于入池日最高点提醒、低于入池日最低点提前结束。')
            after = {'field': c.field, 'op': '==', 'value': True, 'period': 'D'}
            rules = editor['policy'][c.slot + 's']
            if any(n.get('field') == c.field for item in rules for _, n in rule_slots(item)):
                raise DraftProblem('原跟踪设置中已有同类条件，请在政策编辑器中核对。')
            rules.append(after)
        else:
            before, after = _scope(c, editor, target)
        if before != after:
            diff.append({'slot': c.slot, 'source': c.source, 'field': c.field,
                         'before': before, 'after': after, 'group': c.group})
    if not diff:
        raise DraftProblem('这与当前草稿一致，没有需要应用的改动。')
    if any(len(group) < 2 for group in nested.values()):
        raise DraftProblem('请明确条件之间的“且”和“或”。')
    if len([c for c in plan.changes if c.slot == 'select']) >= 2:
        says_any = bool(re.search(r'或(?:者)?|任一|任选|任意|其中之一|至少一', context['text']))
        if says_any != (logic == 'any' or bool(nested)):
            raise DraftProblem('建议没有保留原话中的“且”和“或”，请确认条件分组。')
    _validate_selection(editor, target)
    return {'status': 'ready', 'candidate': editor, 'changes': diff, 'target': target,
            'duration_specified': 'duration' in taken}


def compile_plan(context, output):
    plan = Plan.model_validate(output)
    if plan.status != 'ready':
        if plan.changes:
            raise ValueError('invalid_output')
        if plan.status == 'needs_clarification' and plan.question.strip():
            return clarify(plan.question, plan.options)
        if plan.status == 'unsupported' and plan.issues:
            return unavailable(*plan.issues)
        raise ValueError('invalid_output')
    try:
        return _compile(context, plan)
    except DraftProblem as exc:
        return unavailable(str(exc))
    except (HTTPException, ValueError, KeyError, TypeError, OverflowError):
        return unavailable('条件、周期或参数未通过引擎校验。新高窗口为 1 至 750 个市场交易日，日线事件仅用日 K。')
