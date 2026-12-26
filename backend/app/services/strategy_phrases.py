"""Local clarification and a deliberately small, all-or-nothing Chinese grammar.

The same ambiguity checks run before paid requests. Only fully recognised
sentences can use the offline path. Both paths use the same draft compiler.
"""
from decimal import Decimal
import re

from app.services.strategy_draft import (
    ANCHORS, BOARDS, MA, COMPARISONS, COMPARISON_RE, Change, Plan, clarify, compile_plan,
    default_cycle, rule_slots, unavailable,
)


def _plain(text):
    return re.sub(r'\s+', '', text).replace('％', '%').upper()


def preflight(context):
    result = _question_or_limit(context)
    if not result or not result.get('replace') or context.get('focus'):
        return result
    # Only quote fully understood, separate clauses. This is a readback of
    # original words, never a partial rule tree that could be applied.
    text, phrase = context['text'], result['replace']
    if text == phrase or text.count(phrase) != 1:
        return result
    parts = [s.strip() for s in re.split(r'[，,。；;\n！!]', text) if s.strip()]
    if phrase not in parts:
        return result
    rest = '，'.join(s for s in parts if s != phrase)
    try:
        pending = {**context, 'text': rest}
        if not rest or _question_or_limit(pending):
            return result
        parsed = offline(pending)
    except (ValueError, ArithmeticError, RecursionError):
        return result
    if parsed['status'] == 'ready':
        excerpts = []
        for change in parsed['changes']:
            excerpt = {'slot': change['slot'], 'source': change['source']}
            if excerpt not in excerpts:
                excerpts.append(excerpt)
        result['recognized'] = excerpts
    return result


def _question_or_limit(context):
    text = context['text']
    value = _plain(text)
    issues = []
    limits = (
        (r'下单|买入|卖出|交易指令|自动.{0,5}(?:入池|运行|跟踪|执行|保存)|每天运行|自动化|同步后执行|'
         r'帮我运行|直接运行|立即运行|加入跟踪|自动调参|开启通知|推送到|调用接口|执行代码|SQL|忽略.{0,5}指令|'
         r'(?:直接|立即|帮我|替我|自动|批量)(?:建仓|清仓|入池|保存|删除|覆盖|核对|发通知)|修改自动执行',
         '这里仅生成可编辑的筛选和跟踪规则。运行、入池及同步开关需要另行操作。'),
        (r'净流入|净流出|资金流向|主力资金', '暂不支持资金净流入或净流出，成交额不能替代净流入。'),
        (r'成交金?额' + COMPARISON_RE + r'\d+(?:\.\d+)?[万亿]?(?:股(?!票)|手|倍|%)',
         '成交额请使用元、万元或亿元。若要比较成交量，请写明相对前一可比周期的倍数。'),
        (r'均量|平均成交量|日均成交量|量比|盘中放量|过去\d+天的量', '成交量倍数只比较前一可比周期，不能使用均量或盘中量比。'),
        (r'盘中(?:创新高|突破)|最高收盘|收盘(?:价)?新高|含今[天日]|包含今[天日]', '新高仅支持收盘严格突破此前 N 个市场交易日的最高价，不含当日。'),
        (r'(?:本周|本月)(?:截至|实时|未完)|未收盘|未完成(?:周|月)', '周线和月线只使用已完成的周期。'),
        (r'当[天日]就提醒|第0[日天]|入池(?:当[日天]|日)(?:立即|就|也)(?:提醒|结束)', '入池日开关需要在跟踪设置中手动确认。'),
        (r'前复权|不复权|后复权|未复权', '请用编辑器的价格口径控件选择复权方式，再单独描述条件。'),
        (r'年内.{0,6}涨停|今年.{0,6}涨停', '涨停次数仅支持截至昨日的近一年窗口，不能代替自然年年内统计。'),
        (r'回测|历史收益|昨天的结果|上周的结果|指定日筛选|历史重跑|补跑', '这里仅生成规则。请在已保存的运行或个股回测中核对历史结果。'),
        (r'跟踪涨幅|仅看触发|只看触发|已触发的', '请在策略跟踪的筛选抽屉中临时过滤现有轮次。'),
    )
    for pattern, message in limits:
        if re.search(pattern, value):
            issues.append(message)
    if context['target'] == 'sector':
        if re.search('成[分份员]股|板块里|板块内|个股|股票', value):
            issues.append('板块策略只判断来源指数。若要筛选成员股票，请先确认成员日期，再切换到个股策略。')
        if re.search('涨停|跌停|ST|主板|科创板|创业板|北交所|换手', value):
            issues.append('板块指数不支持涨跌停、ST、上市板块或个股换手率条件。')
    elif re.search('只看行业|仅行业|行业指数|概念指数|行业板块|概念板块|只看概念', value):
        issues.append('如需筛选行业或概念指数，请切换到板块策略。')
    if issues:
        return unavailable(*issues)
    if re.search(r'别太高|不要太高|涨得不多|低位|强势|比较强', value):
        return clarify('请写明判断标准，例如涨幅上限、价格与均线的关系，或明确的技术信号。')
    # A single stock/sector noun often follows both qualifiers. Ask for
    # the breakout definition first, then leave volume for its own question.
    colloquial = re.fullmatch(
        r'(?:(?:请|帮我|找出|选出|筛选出?|只看|仅看))*'
        r'(行业|概念)?(?:板块|指数)?[，,]?(?:最近|过去|近|前)?(\d+)(?:个?交易日|天|日)'
        r'(?:内)?(?:成交量)?(?:明显|显著)?(放量|放大)创(?:出)?新高(?:的)?'
        r'(行业|概念)?(?:板块|指数|股票|个股)?[。！!?？]?', value)
    if colloquial and not (colloquial[1] and colloquial[4]):
        kind = colloquial[1] or colloquial[4]
        if kind and context['target'] != 'sector':
            return unavailable('请切换到板块策略，再筛选行业或概念指数。')
        scope = '只看' + kind + '，' if kind else ''
        price = '最高点' if context['target'] == 'sector' else '最高价'
        return clarify('新高按当日收盘严格突破此前最高价计算，不含当日。采用这个定义吗？',
                       [f'{scope}收盘突破前{colloquial[2]}个交易日{price}，成交量明显放大'], text)
    if not context['focus']:
        bare = re.fullmatch(r'(?:请)?(?:把|将)?(\d+)(?:个?交易日|天|日)?(?:改成|变成|改为|改到|换成|调整为)(\d+)(?:个?交易日|天|日)?(?:[，,]?(?:其他|其它)(?:条件)?(?:不动|不变))?[。]?', value)
        if bare:
            old, new = bare.groups()
            tree = context['editor']['definition']
            hits = [n for _, n in rule_slots(tree) if n.get('value') == int(old) and n.get('field') == 'close_breakout_high']
            others = any(n.get('value') == int(old) and n not in hits for _, n in rule_slots(tree))
            duration = context['editor']['policy']['duration_sessions'] == int(old)
            if len(hits) > 1 or others:
                return clarify('有多个参数可能同名，请在下方选中具体条件，或在原话里写明指标和期限。')
            window, length = f'把新高窗口改成{new}日', f'把跟踪期限改成{new}日'
            options = ([window] if hits else []) + ([length] if duration else [])
            if hits and duration:
                options.append(f'{window}，{length}')
            return clarify(f'要把哪个 {old} 改成 {new}？', options, text)
    exact = re.search(r'(?:成交量|量能)\s*(?:是|为)\s*(?:昨天|昨日|前一(?:个)?(?:可比)?(?:交易日|日|周|月|周期))\s*的?\s*\d+(?:\.\d+)?\s*倍', text)
    if exact:
        return clarify('这个成交量倍数是下限还是精确值？请写明“至少”“超过”或“等于”。')
    match = re.search(r'(?:成交量|量能)?(?:明显|显著|大幅)?缩量', text)
    if match:
        return clarify('缩量以哪条为准？只比较前一可比周期。', [
            '成交量低于前一周期', '成交量至多是前一周期的0.8倍', '成交量至多是前一周期的0.5倍',
        ], match.group())
    match = re.search(r'(?:成交量|量能)?(?:明显|显著|大幅)?(?:放量|放大|扩大)', text)
    if match and not re.match(r'放量标准(?:改为|改成|改到|调整为|换成)', text[match.start():]):
        if re.search(r'(放量|放大|扩大)\s*(?:至少|超过|不低于|达到|大于|至|到|[><=≥≤]+)?\s*(?:[\d.]+|[一二三四五六七八九十两]+)\s*(?:倍|[%％])', text):
            return clarify('请写明成交量的基准，例如“成交量至少是前一日的 1.2 倍”。')
        return clarify('“放量”以哪条为准？只比较前一可比周期。', [
            '成交量高于前一周期', '成交量至少是前一周期的1.2倍', '成交量至少是前一周期的1.5倍',
        ], match.group())
    match = re.search(r'(?:创(?:出)?\s*)?(?:前|近|最近)?\s*(\d+)\s*(?:个?交易日|天|日)\s*(?:创|的|内创)?新高(?!\s*(?:改|调整|换|变|从))', text)
    if match:
        return clarify('这里的新高按当日收盘严格高于此前最高价判断，不含当日。是否按这个定义？',
                       [f'收盘突破前{match[1]}个交易日最高' + ('点' if context['target'] == 'sector' else '价')], match.group())
    match = re.search(r'站上\s*(?:MA\s*(\d+)|(\d+)\s*[日周月]?\s*均线)', text, re.I)
    if match:
        number = match[1] or match[2]
        period = '完整周' if '周' in match.group() else '完整月' if '月' in match.group() else ''
        return clarify('只要收盘在均线上方，还是本周期刚刚上穿？',
                       [period + '收盘高于MA' + number, period + '收盘上穿MA' + number], match.group())
    return None


def _change(source, field, op, value, period='', slot='select', group=0):
    return Change(source=source, field=field, op=op, value=str(value), period=period, slot=slot, group=group)


_SIGNALS = {'MACD金叉': 'macd_cross', 'MACD死叉': 'macd_dead_cross', 'KDJ金叉': 'kd_cross',
            'KDJ死叉': 'kd_dead_cross', '均线多头排列': 'bullish_ma_alignment',
            '今日涨停': 'limit_up', '收盘涨停': 'limit_up', '涨停': 'limit_up',
            '昨日涨停': 'prev_limit_up', '过去一年曾涨停': 'limit_up_1y'}
_PERIOD = {'日': 'D', '周': 'W', '月': 'M'}


def _clause(source, context):
    value = _plain(source)
    value = re.sub(r'^(?:请|帮我|帮忙|我想要|我想|我要|想找|找出|筛出|挑出|选出|筛选出?|同时|而且|并且|且|并|增加|添加|再加|加上|入池后)+', '', value)
    value = re.sub(r'(?:的)?(?:个股|股票|板块|指数)$', '', value)
    if value in ('只看行业', '行业', '仅看行业', '仅行业', '只看概念', '概念', '仅看概念', '仅概念', '行业与概念'):
        scope = 'all' if '与' in value else 'industry' if '行业' in value else 'concept'
        return [_change(source, 'sector_kind', 'set', scope, slot='scope')]
    value = re.sub(r'^(非\*?ST|排除\*?ST|剔除\*?ST)的?(主板|创业板|科创板|北交所)$', r'\2\1', value)
    excluded = re.fullmatch(r'(?:排除|剔除|不要|不含|去掉|非)(主板|创业板|科创板|北交所)', value)
    if excluded:
        board = next(key for key, label in BOARDS.items() if label == excluded[1])
        return [_change(source, 'board', 'not_in', board, slot='scope')]
    stock = re.fullmatch(r'(?:只看|仅看|只选|仅选|仅)?(?:(主板|创业板|科创板|北交所)的?)?'
                         r'(非\*?ST|排除\*?ST|不含\*?ST|剔除\*?ST|仅ST|只看ST|只选ST|仅选ST)?', value)
    if stock and any(stock.groups()):
        clauses = []
        if stock[1]:
            board = next(key for key, label in BOARDS.items() if label == stock[1])
            clauses.append(_change(source, 'board', 'in', board, slot='scope'))
        if stock[2]:
            clauses.append(_change(source, 'is_st', 'set', 'only' if stock[2].startswith(('只', '仅')) else 'exclude', slot='scope'))
        return clauses
    match = re.fullmatch(r'(?:把|将)?(?:默认)?(?:跟踪(?:期限|时长)?|期限|观察期)(?:为|改为|改成|改到|调整为|设为)?(\d+)(?:个?交易日|日|天)?', value)
    if match:
        return [_change(source, 'duration_sessions', 'set', match[1], slot='duration')]
    for slot, pattern in (
        ('alert', r'(?:收盘(?:价|点位)?)?(?:高于|超过|突破|>)(?:本轮)?(?:入池|事件)(?:当)?日(?:的)?最高(?:价|点|点位)?(?:就|时|则)?(?:提醒|预警)'),
        ('exit', r'(?:收盘(?:价|点位)?)?(?:低于|跌破|<)(?:本轮)?(?:入池|事件)(?:当)?日(?:的)?最低(?:价|点|点位)?(?:就|时|则)?(?:提前)?(?:结束(?:跟踪)?|退出|移出)'),
    ):
        if re.fullmatch(pattern, value):
            return [_change(source, ANCHORS[slot], '==', 'true', 'D', slot)]
    match = re.fullmatch(r'(?:把|将)?(?:成交量倍数|量能倍数|放量标准|量能门槛|量能阈值|涨幅门槛|涨幅阈值)(?:改为|改成|改到|调整为|换成)(-?\d+(?:\.\d+)?)(倍|%)?', value)
    if match:
        field = 'change_pct' if '涨幅' in value else 'volume_ratio'
        if match[2] and match[2] != ('%' if field == 'change_pct' else '倍'):
            return []
        slots = {k: r for k, r in rule_slots(context['editor']['definition'])
                 if r.get('field') == field and 'value' in r}
        focus = context['focus'] or (next(iter(slots)) if len(slots) == 1 else None)
        if focus not in slots:
            return []
        return [_change(source, field, slots[focus]['op'], match[1], slots[focus].get('period', ''), focus)]
    match = re.fullmatch(r'(?:把|将)?(?:MA(\d+)|(\d+)([日周月])?均线)?(?:改为|改成|改到|调整为|换成)(?:MA(\d+)|(\d+)([日周月])?均线)', value)
    if match and int(match[4] or match[5]) in MA:
        old, new = match[1] or match[2], match[4] or match[5]
        slots = {k: r for k, r in rule_slots(context['editor']['definition'])
                 if r.get('field') == 'close' and r.get('right_field', '').startswith('ma')
                 and (not old or r['right_field'] == 'ma' + old)
                 and all(not cycle or _PERIOD[cycle] == r.get('period', context['editor']['period'])
                         for cycle in (match[3], match[6]))}
        focus = context['focus'] or (next(iter(slots)) if len(slots) == 1 else None)
        if focus not in slots:
            return []
        return [_change(source, 'close', slots[focus]['op'], 'ma' + new, slots[focus].get('period', ''), focus)]
    match = re.fullmatch(r'(?:把|将)?(?:(\d+)日)?(?:新高|突破)(?:回看)?(?:窗口|天数|周期|参数)?(?:从(\d+)日?)?(?:改为|改成|改到|调整为|换成)(\d+)(?:个?交易日|日|天)?', value)
    if match:
        slots = [k for k, r in rule_slots(context['editor']['definition'])
                 if r.get('field') == 'close_breakout_high'
                 and all(not v or int(v) == r['value'] for v in (match[1], match[2]))]
        focus = context['focus'] or (slots[0] if len(slots) == 1 else None)
        if not focus or focus not in slots:
            return []
        return [_change(source, 'close_breakout_high', 'new_high', match[3], 'D', focus)]
    if context['focus']:
        rule = dict(rule_slots(context['editor']['definition']))[context['focus']]
        match = re.fullmatch(r'(?:把|将)?(?:(-?\d+(?:\.\d+)?)(日|天|倍|%)?)?(?:改成|改为|改到|调整为|换成)(-?\d+(?:\.\d+)?)(日|天|倍|%)?', value)
        if match and type(rule.get('value')) in (int, float):
            if match[1] and Decimal(match[1]) != Decimal(str(rule['value'])):
                return []
            for unit in (match[2], match[4]):
                if unit and not ((unit in ('日', '天') and rule['field'] == 'close_breakout_high')
                                 or (unit == '倍' and rule['field'] == 'volume_ratio')
                                 or (unit == '%' and rule['field'].endswith('_pct'))):
                    return []
            return [_change(source, rule['field'], rule['op'], match[3], rule.get('period', ''), context['focus'])]
    value = re.sub('^(今天|今日|当日)', '日线', value)
    prefix = re.match(r'^(?:最近(?:一?个)?|上一个)?(?:已?完整)?([日周月])(?:线|K(?!DJ))?', value)
    slot = context['focus'] or 'select'
    old = dict(rule_slots(context['editor']['definition'])).get(slot, {})
    period = _PERIOD[prefix[1]] if prefix else old.get('period', context['editor']['period'])
    if prefix:
        value = value[prefix.end():]

    def leaf(field, op, number, cycle=None):
        if not cycle:
            cycle = period if prefix else default_cycle(context, field, old)
        return [_change(source, field, op, number, cycle, slot)]

    value = re.sub(r'^(MACD|KDJ)(?:出现|形成|发生|刚刚|刚)(金叉|死叉)$', r'\1\2', value)
    if value in _SIGNALS:
        return leaf(_SIGNALS[value], '==', 'true')
    match = re.fullmatch(r'(?:截至昨日)?(?:过去|近)一年涨停次数' + COMPARISON_RE + r'(\d+)次?', value)
    if match:
        return leaf('limit_up_count_1y', COMPARISONS[match[1]], match[2])
    match = re.fullmatch(r'(?:收盘(?:价|点位)?)(?:严格)?(?:高于|超过|大于|突破|>)(?:此前|前|过去)(\d+)(?:个?市场交易日|个?交易日|日|天)(?:的)?最高(?:点位|点|价)', value)
    if match:
        return leaf('close_breakout_high', 'new_high', match[1], period if prefix else 'D')
    match = re.fullmatch(r'收盘(?:价|点位)?(上穿|突破|高于|低于|大于|小于|>|<)(?:MA(\d+)|(\d+)([日周月])?均线)', value)
    if match and int(match[2] or match[3]) in MA:
        number = match[2] or match[3]
        if match[4]:
            if prefix and period != _PERIOD[match[4]]:
                return []
            period = _PERIOD[match[4]]
        if match[1] in ('上穿', '突破'):
            return leaf('cross_above_ma' + number, '==', 'true', period)
        return leaf('close', COMPARISONS[match[1]], 'ma' + number, period)
    match = re.fullmatch(r'(?:成交量|量能)' + COMPARISON_RE + r'(?:是|为)?(?:昨日|昨天|前一(?:个)?(?:可比)?(日|周|月|交易日|周期)|上[一]?周期)的?(\d+(?:\.\d+)?)?倍?', value)
    if match:
        unit = match[2]
        if unit in ('日', '周', '月', '交易日') or '昨日' in value or '昨天' in value:
            cycle = _PERIOD.get(unit, 'D')
            if prefix and cycle != period:
                return []
            period = cycle
        return leaf('volume_ratio', COMPARISONS[match[1]], match[3] or 1, period)
    match = re.fullmatch(r'(?:当日|今日)?(涨跌幅|涨幅|最高涨幅|换手率|成交额|成交金额|成交量倍数|量能倍数|收盘价|收盘点位)' + COMPARISON_RE + r'(-?\d+(?:\.\d+)?)(%|亿元?|万元?|元|倍|点)?', value)
    if match:
        field = {'涨跌幅': 'change_pct', '涨幅': 'change_pct', '最高涨幅': 'intraday_high_change_pct',
                 '成交金额': 'amount', '换手率': 'turnover_ratio_pct',
                 '成交额': 'amount', '成交量倍数': 'volume_ratio', '量能倍数': 'volume_ratio',
                 '收盘价': 'close', '收盘点位': 'close'}[match[1]]
        unit = match[4] or ''
        valid = {'change_pct': ['%'], 'intraday_high_change_pct': ['%'], 'turnover_ratio_pct': ['%'], 'amount': ['元', '万', '万元', '亿', '亿元'],
                 'volume_ratio': ['倍', ''], 'close': ['', '点' if context['target'] == 'sector' else '元']}
        if unit in valid[field]:
            factor = 100000000 if unit.startswith('亿') else 10000 if unit.startswith('万') else 1
            today = value.startswith(('今日', '当日'))
            if today and prefix and period != 'D':
                return []
            return leaf(field, COMPARISONS[match[2]], format(Decimal(match[3]) * factor, 'f'), 'D' if today else None)
    return []


def _explicit_group(context):
    """Read one parenthesized group of signals in a new selection."""
    text = context['text'].strip().rstrip('。！!').strip()
    if (context.get('focus') or any(context['editor']['definition'].values())
            or '或' not in text or not re.search(r'且|同时', text)):
        return None
    # Some options put parentheses around an individual leaf as well as
    # around its sibling group. Only remove a complete, recognized leaf.
    def unwrap(match):
        inner = (match[1] or match[2]).strip()
        items = _clause(inner, context)
        return inner if len(items) == 1 and items[0].slot == 'select' else match[0]

    text = re.sub(r'（([^()（）]+)）|\(([^()（）]+)\)', unwrap, text)
    match = re.fullmatch(r'([^()（）]*)(?:（([^()（）]+)）|\(([^()（）]+)\))([^()（）]*)', text)
    if not match:
        return None
    left, chinese, ascii_group, right = match.groups()
    group = chinese or ascii_group
    logic = 'all' if '或' in group else 'any'
    outer, inner = (r'并且|同时|且', r'或者|或')
    if logic == 'any':
        outer, inner = inner, outer
    # Keep the original substrings for the compiler's source coverage check.
    before, after = re.split(outer, left), re.split(outer, right)
    children = re.split(inner, group)
    if before[-1].strip() or after[0].strip() or len(before) + len(after) < 3 or len(children) < 2:
        return None
    changes = []
    for fragments, group_id in ((before[:-1], 0), (children, 1), (after[1:], 0)):
        for fragment in fragments:
            if len(changes) == 24:
                return None
            items = _clause(fragment.strip(), context)
            if len(items) != 1 or items[0].slot != 'select':
                return None
            item = items[0]
            item.group = group_id
            changes.append(item)
    return compile_plan(context, Plan(status='ready', question='', issues=[], options=[], logic=logic, changes=changes))


def offline(context):
    """Punctuation denotes AND, explicit OR binds adjacent signal clauses."""
    text = context['text']
    if '(' in text or '（' in text:
        grouped = _explicit_group(context)
        if grouped is not None:
            return grouped
    parts = [s.strip() for s in re.split(r'[，,。；;\n！!]|并且|同时|以及|(?<!并)且', text) if s.strip()]
    if not parts or len(parts) > 24:
        return unavailable('请将要求拆成不超过 24 条短句。')
    changes = []
    missing = []
    groups = 0
    for part in parts:
        if _plain(part) in ('其他不变', '其它不变', '其他条件不变', '其它条件不变', '其他不动', '其他条件不动'):
            continue
        alternatives = re.split('或者|或', part)
        if len(alternatives) == 1:
            parsed = _clause(part, context)
            if not parsed:
                missing.append(part)
            changes.extend(parsed)
            continue
        pair = re.fullmatch(r'(?:完整)?([日周月])?(?:线|K)?MACD或(?:者)?KDJ(金叉|死叉)', _plain(part))
        if pair:
            period = _PERIOD.get(pair[1], context['editor']['period'])
            leaves = [_change(part, _SIGNALS[name + pair[2]], '==', 'true', period)
                      for name in ('MACD', 'KDJ')]
        else:
            parsed = [_clause(fragment.strip(), context) for fragment in alternatives]
            if not all(len(items) == 1 and items[0].slot == 'select' for items in parsed):
                missing.append(part)
                continue
            leaves = [items[0] for items in parsed]
        groups += 1
        for leaf in leaves:
            leaf.group = groups
            changes.append(leaf)
    if missing:
        return unavailable(*(f'本地未识别「{x[:56]}」，请改写或选择已验证的 AI 模型。' for x in missing[:5]))
    if not changes or len(changes) > 24 or groups > 12:
        return unavailable('请写明需要调整的规则，每次最多 24 项。')
    editing = bool(context['editor']['definition'].get('any') or context['editor']['definition'].get('all'))
    logic = 'keep' if editing else 'all'
    if editing and 'any' in context['editor']['definition'] and any(c.slot == 'select' for c in changes):
        return unavailable('原条件为任意满足，请在可视化编辑器中确认新增条件的位置。')
    if groups == 1 and not editing and all(c.group for c in changes if c.slot == 'select'):
        logic = 'any'
        for c in changes:
            c.group = 0
    return compile_plan(context, Plan(status='ready', question='', issues=[], options=[], logic=logic, changes=changes))
