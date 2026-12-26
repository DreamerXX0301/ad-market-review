"""Conservative post-generation checks. Preserve original prose and citation offsets.

Completion of transport never certifies answers. Only deterministic checks
can flag conflicts. Unsupported reasoning stays visibly unverified.
"""
from collections import defaultdict
from datetime import datetime
from decimal import Decimal
import re

from app.services import ai_facts, ai_stock_facts

_REF = re.compile(r'[〔【\[]\s*(F[0-9]{1,4})\s*[〕】\]]')
# Keep the singleton grammar for old saved reviews. New answers also use
# ranges or an explicit list, with the same brackets and horizontal spacing as the UI.
_CITATION = re.compile(
    r'[〔【\[][^\S\r\n]*(F[0-9]{1,5})(?:[^\S\r\n]*[-–—至~～][^\S\r\n]*(F[0-9]{1,5})'
    r'|((?:[^\S\r\n]*[、,，][^\S\r\n]*F[0-9]{1,5}){1,63}))?[^\S\r\n]*[〕】\]]')
_CITATION_GROUP = re.compile(rf'{_CITATION.pattern}(?:[^\S\r\n]*{_CITATION.pattern})*')
_GROUPED = re.compile(r'(?<![\d.])\d{1,3}(?:[,，]\d{3})+(?=(?:\.\d+)?\s*(?:万亿|亿|万)?(?:元|股|手|家|只))')
_MONEY = re.compile(r'(?<![\d.])([+−-]?\d{1,10}(?:\.\d{1,8})?)\s*(万亿|亿|万)元')
_TIME = re.compile(r'(?<!\d)([01]\d|2[0-3])[:：]([0-5]\d)(?!\d)')
# A capture clock can include seconds. Keep just the two slot groups, and
# never start the first endpoint at the minutes of an HH:MM:SS timestamp.
_CAPTURE_TIME = re.compile(
    _TIME.pattern + r'(?:[:：][0-5]\d(?!\d|\.\d|\s*(?:只|家|股|手|元|万元|亿元|%|％)))?')
_SLOT_CLOCK = r'(?<!\d\d[:：])' + _CAPTURE_TIME.pattern
_HYPOTHESIS = re.compile('假设|可能|推测|若|如果|待核|无法|不能|不足以|不等于|不代表|不证明|不宜|未证实|缺乏|尚无|有待|暂无|未取得|未提供|没有证据')
_COUNT = r'(\d{1,5})\s*(?:只|家)'
# Read each phrase once. In particular, 未晋级 must not also match 晋级.
_COHORT_COUNT = re.compile(
    r'(?:' + _COUNT + r'\s*(?:股票)?(?:成功|确认|仍|继续|出现|已|均)?\s*)?'
    r'((?:未|没有?)(?:能|曾)?(?:成功)?\s*)?(晋级|续板|连板成功|断板)'
    r'(?:(?:的股票)?(?:有|为|共|达|约)?\s*' + _COUNT + r')?'
)
_LEVEL = r'([一二三四五六七八九十首]|[0-9]{1,2})(?:连)?板'
_CAUSAL = re.compile(r'带动了?|引发了?|推动了?|资金从.{1,18}流向|(?:直接|明确|确定|主要)导致|主力(?:资金)?(?:净流入|买入|出逃)|(?:买单|卖单|委托)集中|外溢至')
_OPEN_QUESTION = re.compile(
    r'(?:(?:是否|能否|可否)(?:继续|重新|率先|仍会|会)?|(?:哪[个些只](?:股票|个股|板块|方向|题材)|谁)(?:率先|在)?)$')
_WITHHELD = re.compile(r'不(?:据此)?(?:认定|确认)(?:封板或)?$')
_CAUSE_ALTERNATIVES = re.compile(
    r'(?:^|，)(?:((?:还|也|仍)?(?:可以?|需要?|应)?(?:观察|区分|核对|比较|判断)[^，]{0,20}?是)|即使([^，]{1,20})，)'
    r'([^，]{1,32}?)，?还是([^，]{1,32})(?=，|$)')
_PASSIVE_CAUSE = re.compile(r'(?:主要)?由(.{1,20})(?:带动|推动|引发)')
_REBUTTAL = re.compile(r'(?<![不未没])(?:反驳(?:的是)?|反对|推翻)“[^“”，]{1,80}”')
_PROHIBITED_PROMISE = re.compile(r'(?:我(?:可以|将|会|能|马上)|我来|接下来|稍后|先帮你|为你).{0,14}(?:联网|上网|搜索网络|查网|查询网页|补查公开)|(?:刷新|重新打开).{0,10}(?:自动|就能|即可).{0,8}(?:研究|报告)')
_COUNT_FRACTION = re.compile(r'(?<!\d)(\d{1,5})(\s*[家只])\s*[（(]\s*\1\s*/\s*\d{1,5}\s*[）)]')
_DATE = re.compile(r'(?<!\d)(?:(\d{4})(?:[-/]|[ \t]*年[ \t]*))?(\d{1,2})(?:[/-]|[ \t]*月[ \t]*)(\d{1,2})(?!\d)(?:[ \t]*日)?|今天|今日|本日')
_OBSERVATION_MARK = re.compile(
    _TIME.pattern + r'|竞价|午评|收盘(?!涨停)'
)
_SPECIFIC_AMOUNTS = {'instrument', 'daily_change', 'noon_close_delta', 'sector_delta'}


def _height(value):
    if value.isdigit():
        return int(value)
    return 1 if value == '首' else '零一二三四五六七八九十'.index(value)


def _dates(line, through):
    for match in _DATE.finditer(line):
        year, month, number = match.groups()
        if month is None:
            if through:
                yield match, through
            continue
        year = year or (through or '')[:4]
        try:
            # A leap year validates a bare month/day without assigning it a year.
            stamp = datetime(int(year or 2000), int(month), int(number))
        except ValueError:
            continue
        yield match, stamp.date().isoformat() if year else stamp.strftime('%m-%d')


def _dated_parts(line, through):
    # Adjacent dates can have different cutoffs. Keep qualifiers like 计划 with their date.
    start, last, day = 0, 0, None
    for mark, current in _dates(line, through):
        if current != (day or through) and (
                day or _TIME.search(line, start, mark.start()) or _COHORT_COUNT.search(line, start, mark.start())):
            cut = line.rfind('，', start, mark.start()) + 1
            if cut <= last:
                cut = mark.start()
            yield line[start:cut], day or through
            start = cut
        day, last = current, mark.end()
    yield line[start:], day or through


def _cohort_overflow(line, rows):
    # A single figure or an ambiguous phrase cannot prove an overflow.
    promoted, other = set(), set()
    for before, negated, result, after in _COHORT_COUNT.findall(line):
        if bool(before) == bool(after) or (negated and result == '断板'):
            continue
        target = other if negated or result == '断板' else promoted
        target.add(int(before or after))
    if len(promoted) != 1 or len(other) != 1:
        return False
    totals = {int(n) for n in re.findall(_COUNT + r'\s*(?:昨日|昨天|昨|前日)(?:收盘)?涨停', line)}
    totals.update(int(n) for n in re.findall(
        r'(?:昨日|昨天|昨|前日)(?:收盘)?涨停(?:股|中|共|有|为|池)?\s*' + _COUNT, line))
    if not totals:
        totals = {row['total'] for row in rows if type(row.get('total')) is int}
    return len(totals) == 1 and promoted.pop() + other.pop() > totals.pop()


def _cohort_frames(line, through):
    # A timestamp may follow the denominator. Split only after a prior stage or count.
    for part, day in _dated_parts(line, through):
        start, stage = 0, None
        for mark in _OBSERVATION_MARK.finditer(part):
            current = mark.group().replace('：', ':')
            if current != stage and (stage or _COHORT_COUNT.search(part, start, mark.start())):
                yield part[start:mark.start()], day, stage
                start = mark.start()
            stage = current
        yield part[start:], day, stage


_DAY_CHANGE = re.compile(r'较\s*(?:上日|前日|昨日|上个?交易日|前一交易日|\d{1,4}\s*[-月/]\s*\d{1,2})|(?:缩量|放量)(?=\s*(?:约\s*)?[+−\d-])|成交差|较前|环比')
_PLAN_DAY = r'[（(]\s*(?:\d{4}-)?\d{1,2}-\d{1,2}(?:\s*周[一二三四五六日天])?\s*[）)]'
_CONDITION_TITLE = re.compile(
    r'(?:#{1,6}\s*)?(?P<bold>\*\*)?(?:[一二三四五六七八九十\d]+[、.]\s*)?下一交易日\s*'
    r'(?:(?:复核条件|验证条件|观察清单)\s*' + _PLAN_DAY +
    r'|' + _PLAN_DAY + r'\s*(?:复核条件|验证条件|观察清单))\s*[：:]?(?(bold)\*\*)'
)
# Capture time is metadata, not the market slot the amount refers to.
_CAPTURE_CLOCK = r'(?<!\d)(?:11[:：][3-5]\d|12[:：][0-5]\d)(?:[:：][0-5]\d)?(?!\d)'
_CAPTURE_WINDOW = re.compile(
    r'(?:留存时点|采集时间|采集时段|采集区间)\s*[:：]?\s*' + _CAPTURE_CLOCK +
    r'(?:\s*(?:至|[-~～–—])\s*' + _CAPTURE_CLOCK + r')?'
)
_MONITOR_CAPTURE = re.compile(
    r'历史监控于[\s*]*(?:\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*日\s*'
    + _TIME.pattern + r'(?::[0-5]\d)?[\s*]*留存')
_INTERVAL_ORIGIN = re.compile(
    r'(?:以|从|自)[\s*]*' + _SLOT_CLOCK + r'[\s*]*(?:实际)?(?:留存|采集)?(?:档位|时点|档)?\s*'
    r'(?:为(?:基准|基点|起点)|算起|起算|开始|起)')
# Optional quote before the provider label. Never span free text, dates or a second stock.
_MONITOR_QUOTE = (
    r'(?:当日\s*[+−-]?\d{1,4}(?:\.\d+)?\s*%\s*'
    r'(?:，\s*收盘\s*\d{1,6}(?:\.\d+)?\s*元|[（(](?:跌停，|涨停，)?'
    r'成交\s*\d{1,8}(?:\.\d+)?\s*亿元?(?:' + _REF.pattern + r')?[）)])?，\s*)?'
)


def _monitor_periods(results, observation):
    # The named issuer, disclosed event and exact range must all belong to the same record.
    # Remove only the range from the date check, leaving quotes and other dates intact.
    for name, symbol, event, start, end in ai_facts.monitor_periods(results, observation):
        identity = r'\s*[:：]\s*'
        if symbol:
            # A full code must match the recorded exchange even when the six digits agree.
            code = symbol[:6] + r'(?:' + re.escape(symbol[6:]) + r')?'
            identity += (r'|\s*[（(]' + code + r'[）)]\s*(?:[:：]\s*|' + _MONITOR_QUOTE +
                         r'(?:被?标|被列入)\s*["“]?)')
        first = str(start)
        if first[:4] == observation['through'][:4]:
            first = r'(?:' + first[:5] + r')?' + first[5:]
        yield re.compile(
            r'(?P<label>' + re.escape(name) + r'(?:' + identity + r')' + re.escape(event)
            + r'["”]?，\s*(?:监控期|观察起始))\s*' + first + r'\s*至\s*' + str(end)
            + r'(?=$|，\s*(?:当日|今日|本日|观察日|成交|收盘)|（供应商口径，非官方监管期限）(?:\*\*)?\s*$)'
        )


def _comparable_amounts(subject, clause, amounts, explicit, interval_prefix):
    """Return None only for an unspecified scope. A specified but missing scope stays empty."""
    if re.search(r'半日|午评|午间|午盘', subject):
        subject = _CAPTURE_WINDOW.sub('', subject)
    # A historical list's capture clock does not qualify the issuer's turnover.
    # Date and time boundaries are checked separately on the unmodified text.
    subject = _MONITOR_CAPTURE.sub('', subject)
    subject = re.sub(r'(?:非|不代表)全市场', '', subject)
    overview = any(r['tool'] == 'read_market_overview' for r in amounts)
    named = [r for r in amounts if r['measure'] == 'instrument'
             and (r['name'] and r['name'] in subject or r['symbol'] in subject
                  or re.search(r'(?<![\d.])' + re.escape(r['symbol'][:6]) + r'(?![.\d])', subject))]
    stages = {mark[0].replace('：', ':') for mark in _OBSERVATION_MARK.finditer(subject)}
    if not stages and re.search(r'半日|午间|午盘', subject):
        stages.add('午评')
    if named:
        if len(stages) > 1 and _OBSERVATION_MARK.search(clause):
            # A newly stated slot in the amount's own clause supersedes
            # contextual slots from preceding clauses.
            stages = {m[0].replace('：', ':') for m in _OBSERVATION_MARK.finditer(clause)}
        return [r for r in named if not stages or stages == {r['stage']}]
    baseline = _INTERVAL_ORIGIN.search(subject)
    if baseline and ('区间成交' in interval_prefix or _endpoint_sample(interval_prefix)):
        initial = f'{baseline[1]}:{baseline[2]}'
        targets = stages - {initial}
        return [r for r in amounts if r['measure'] == 'interval' and r.get('baseline') == initial
                and (not targets or targets == {r['stage']})]
    if (re.search(r'区间成交(?:额)?(?:增加|减少|变化)|成交(?:额)?增量', clause)
            and not re.search('全市场|两市|市场合计|同股|可核验', subject)):
        sectors = [r for r in amounts if r['measure'] == 'sector_delta'
                   and (r['name'] in subject or r['symbol'] in subject)]
        if sectors:
            comparable = [r for r in sectors if not stages or stages == {r['stage']}
                          or stages <= {r['baseline'], r['stage']} and ('较' + r['baseline']) in subject]
            return comparable if len({r['symbol'] for r in comparable}) == 1 else []
    if (stages <= {'收盘', '午评'} and re.search(r'(?:午间|午评|同股|可核验).{0,24}成交(?:额)?(?:增量|增加)', subject)
            and any(r['measure'] == 'noon_close_delta' for r in amounts)):
        return [r for r in amounts if r['measure'] == 'noon_close_delta']
    if (overview and _DAY_CHANGE.search(clause) and not _TIME.search(subject)
            and not re.search('区间|竞价|午评|半日|午间|午盘|同档', subject)):
        return [r for r in amounts if r['measure'] == 'daily_change']
    if overview and not stages and re.search(r'全市场|全日|全天', subject):
        stages.add('收盘')
    if stages == {'收盘'} and not re.search('市场|两市|合计|总成交|样本', subject):
        stock = [r for r in explicit if r['kind'] in ('stock_quote', 'stock_trend') and r['stage'] == '收盘']
        if re.search(r'收盘价?[\s*]*\d+(?:\.\d+)?[\s*]*元', subject) and not re.search(r'\b\d{6}\b', subject):
            stock.extend(r for r in explicit if r['measure'] == 'instrument' and r['kind'] == 'amount')
        if stock:
            return stock
    if stages:
        return [r for r in amounts if r['stage'] in stages and r['measure'] not in _SPECIFIC_AMOUNTS]
    if ('样本' in subject and not re.search(r'可比|同档|同批|区间|累计', subject)
            and any(r['measure'] == 'sample' for r in amounts)):
        return [r for r in amounts if r['measure'] == 'sample']
    return None


def _citation_ids(match):
    first, last, listed = match.groups()
    if match[0][-1] != {'〔':'〕', '【':'】', '[':']'}[match[0][0]]:
        return None
    if listed:
        ids = (first, *re.findall(r'F[0-9]{1,5}', listed))
        return ids if len(set(ids)) == len(ids) else ()
    if not last:
        return (first,)
    start, end = int(first[1:]), int(last[1:])
    if not 1 <= start <= end <= ai_facts.MAX_ROWS:
        return ()
    ids = tuple(f'F{n:02}' for n in range(start, end + 1))
    return ids if (ids[0], ids[-1]) == (first, last) else ()


def _check_citations(text, by_id, alert):
    references = set()
    names = {r['name'] for r in by_id.values() if r['kind'] in ('stock_quote', 'stock_trend') and r['name']}
    for clause in re.split('[。！？；\n]', text):
        start = 0
        for group in _CITATION_GROUP.finditer(clause):
            keys = {}
            for match in _CITATION.finditer(group[0]):
                ids = _citation_ids(match)
                if ids is None:
                    alert('reference_format', '引用的左右括号不匹配，请核对本轮资料。', (), False)
                elif not ids or any(key not in by_id for key in ids):
                    alert('reference', '回答引用了本轮事实表中不存在的编号或无效的编号范围。')
                else:
                    keys.update((k, by_id[k]) for k in ids)
            references.update(keys)
            selected = list(keys.values())
            if selected and (names or any(r['kind'] in ('stock_quote', 'stock_trend') for r in selected)):
                phrases = clause[start:group.start()].split('，')
                ai_stock_facts.check_citation(phrases[-1], selected, names, alert)
                # A sequence of bare stock readings may end in a single
                # cluster. Stop at prose, another asset or a previous citation.
                if len(selected) > 1 and all(r['kind'] in ('stock_quote', 'stock_trend') for r in selected):
                    for phrase in reversed(phrases[:-1]):
                        if ai_stock_facts.check_claim(phrase, selected[0], table_only=True) is None:
                            break
                        ai_stock_facts.check_citation(phrase, selected, names, alert)
            start = group.end()
    return references


_ENDPOINT_SUFFIX = (
    r'\s*(?:[个份]\s*)?(?:端点|(?:端|时点|时间点|快照)(?=\s*(?:均|都)?(?:有报价|可比)))')
_ENDPOINT = re.compile(r'([两二四]|(?<!\d)[24])' + _ENDPOINT_SUFFIX + r'([^，。；]{0,48})$')
_SAME_DAY_PAIR = re.compile(
    r'(两|(?<!\d)2)档之?间(\s*(?:同日|当日)(?:[\s*]*\d{1,5}\s*[只家])?[\s*]*可比[^，。；]{0,32})$')
_PREVIOUS_DAY = r'(?:前日|昨日|前一日|前一交易日)'
_SLOT_INTERVAL = re.compile(_SLOT_CLOCK + r'\s*(?:至|到|[—–~～-])\s*' + _SLOT_CLOCK)
_OPERAND_LABEL = re.compile(
    r'(?:当日|今日|昨日|前日|则是|则为)?(?:同期|同区间|区间)?(?:共|合计)?(?:成交额?)?(?:为|约|为约)?')


def _endpoint_sample(text):
    # An interval may identify its population by the number of observations
    # or by the same-day securities comparable between two snapshots.
    return _ENDPOINT.search(text) or _SAME_DAY_PAIR.search(text)


def _interval_prefix(parts, index, prefix):
    """Join only contiguous slot, sample and amount labels, never an intervening subject."""
    if not index:
        return prefix
    prior = parts[index-1]
    label = re.sub(r'[\s*]', '', prefix)
    span = _SLOT_INTERVAL.match(label)
    if (_endpoint_sample(prior) and not _MONEY.search(prior)
            and _OPERAND_LABEL.fullmatch(label[span.end():] if span else label)):
        prefix = prior + prefix
        index -= 1
    if index and _endpoint_sample(prefix) and not _TIME.search(prefix):
        prior = parts[index-1].strip(' *')
        if _SLOT_INTERVAL.fullmatch(prior):
            prefix = prior + ' ' + prefix
    return prefix


def _interval_values(prefix, eligible, explicit, alert, previous):
    """Resolve a named operand, or a continuation of one verified interval."""
    if previous and re.fullmatch(r'[\s*]*(?:低于|高于)前一段约?[\s*]*', prefix):
        target = (previous['date'], previous.get('baseline'))
        eligible = [r for r in eligible if (r.get('date'), r['stage']) == target]
        prefix = '两端点区间成交'
    elif previous and re.fullmatch(r'[\s*]*(?:对照)?' + _PREVIOUS_DAY + r'(?:同期|同区间)?(?:为|约)?[\s*]*', prefix):
        eligible = [r for r in eligible if r['id'] == previous['id']]
        prefix = '四端点前日成交'
    elif previous and re.fullmatch(r'[\s*]*(?:比' + _PREVIOUS_DAY + r'同区间)?(减少|增加|多|少)约?[\s*]*', prefix):
        change = [r for r in eligible if r['id'] == previous['id']]
        if not change:
            alert('amount_scope', '区间变动与前一笔引用的档位不一致。', explicit)
        return change
    endpoint = _endpoint_sample(prefix)
    span = _SLOT_INTERVAL.search(prefix)
    if not endpoint and not (span and '成交' in prefix) and not re.search(r'区间成交|新增成交|这段成交', prefix):
        return None
    if re.search(r'差|(?<!比)较|减少|增加|多|少|放量|缩量', endpoint[2] if endpoint else prefix):
        return None
    rows = [r for r in eligible if r['measure'] == 'interval']
    if span:
        h1, m1, h2, m2 = span.groups()
        rows = [r for r in rows if r.get('baseline') == f'{h1}:{m1}' and r['stage'] == f'{h2}:{m2}']
    if not rows and not endpoint and not span:
        return None
    key = 'two'
    if endpoint and endpoint[1] in ('四', '4'):
        key = 'previous' if re.search(_PREVIOUS_DAY, endpoint[2]) else 'four'
    count = endpoint and re.search(r'(?<!\d)(\d{1,5})\s*[只家]', endpoint[2])
    if count:
        sample = 'two' if key == 'two' else 'four'
        known = [r for r in rows if sample in r.get('interval_counts', {})]
        rows = [r for r in known if r['interval_counts'][sample] == int(count[1])]
        if known and not rows:
            alert('amount_scope', '区间成交额的端点样本数量与来源不一致。', known)
            return []
    # A time range on its own does not say whether the author used the
    # two-slot sample or the smaller sample available on both days.
    fields = ('two', 'four') if span and not endpoint else (key,)
    comparable = [{**r, 'raw': r['interval_cny'][field]} for r in rows for field in fields
                  if field in r.get('interval_cny', {})]
    if not comparable:
        alert('amount_scope', '没有对应端点范围的区间成交额，请核对样本。', rows or explicit, bool(explicit))
    return comparable


def _money(line, amounts, alert):
    single = len(_MONEY.findall(line)) == 1
    line = re.sub(r'(?<=元)(\**)\s*(?:、|对(?:比)?)(?=\s*' + _PREVIOUS_DAY + ')', r'\1，', line)
    if re.search(r'(?:四|4)' + _ENDPOINT_SUFFIX, line):
        # Compact two-day notation gives the current amount first, then
        # the prior-day value. Keep the two operands on the same fact.
        line = re.sub(r'(?<=元)(\**)\s*对\s*(?=\d)', r'\1，前日同期', line)
    parts = line.split('，')
    previous = None
    for index, clause in enumerate(parts):
        prior_interval, previous = previous, None
        matches = list(_MONEY.finditer(clause))
        for match in matches:
            # A citation to the total cannot pin the following change to the same fact.
            ref = _CITATION_GROUP.match(clause[match.end():].lstrip(' *'))
            cell = clause[:match.start()].rsplit('|', 1)[-1] + clause[match.start():].split('|', 1)[0]
            refs = _CITATION.finditer(ref[0] if ref else cell if len(matches) == 1 else '')
            ids = {key for token in refs for key in (_citation_ids(token) or ())}
            explicit = [r for r in amounts if r['id'] in ids]
            # A later stock name cannot qualify an earlier amount. Carry
            # a leading time or name only until a separately cited claim.
            subject = clause
            prefix = _interval_prefix(parts, index, clause[:match.start()])
            if index and (single or _endpoint_sample(prefix)):
                # Rankings often name the stock before several intervening
                # clauses (rank, price, daily move), then quote its turnover.
                prior = '，'.join(parts[:index])
                boundary = max((ref.end() for ref in _CITATION.finditer(prior)), default=0)
                if not single:
                    boundary = max(boundary, max((m.end() for m in _MONEY.finditer(prior)), default=0))
                prior = prior[boundary:]
                if re.search(r'全市场|两市合计|全体样本|盘前样本', clause):
                    # Retain “午评，全市场…” without carrying another
                    # security's label into the market total.
                    prior = ' '.join(m[0] for m in _OBSERVATION_MARK.finditer(prior))
                subject = prior + '，' + clause
            eligible = _comparable_amounts(subject, clause, amounts, explicit, prefix) if len(matches) == 1 else None
            if explicit:
                eligible = [r for r in explicit if eligible is None or r in eligible]
                if not eligible:
                    alert('amount_scope', '引用与这项成交金额的档位、证券或差额口径不一致。', explicit)
                    _compare_amount(match, clause, explicit, True, alert)
                    continue
            elif eligible is None:
                eligible = [r for r in amounts if r['measure'] not in _SPECIFIC_AMOUNTS]
            interval = _interval_values(prefix, eligible, explicit, alert, prior_interval)
            if interval is None:
                _compare_amount(match, clause, eligible, bool(explicit), alert)
            elif interval:
                matched = _compare_amount(match, clause, interval, bool(explicit) or len(interval) == 1, alert)
                if matched and len(matched) == 1 and len(matches) == 1:
                    previous = matched[0]


def _compare_amount(match, clause, eligible, explicit, alert):
    token, unit = match.groups()
    reported = Decimal(token.replace('−', '-'))
    scale = {'亿':Decimal(1),'万亿':Decimal(10000),'万':Decimal('0.0001')}[unit]
    tolerance = Decimal(1).scaleb(-len(token.partition('.')[2])) * scale * Decimal('0.51')
    reported *= scale
    values = [Decimal(row['raw']) / 100_000_000 for row in eligible]
    matched = [row for row, value in zip(eligible, values) if abs(abs(value) - abs(reported)) <= tolerance]
    if matched:
        # Positive magnitudes can describe a decrease. Check an explicit sign and
        # an unambiguous daily direction independently, without guessing from prose.
        signed = token.startswith(('+', '-', '−'))
        direction = re.search(r'(减少|缩量|增加|放量|多|少)\s*约?[\s*]*$', clause[:match.start()])
        if direction and all(r['measure'] in ('daily_change', 'interval', 'sector_delta') for r in eligible):
            implied = abs(reported) * (-1 if direction[1] in ('减少', '缩量', '少') else 1)
            if not any(abs(value-implied) <= tolerance for value in values):
                alert('amount_sign', '差额的正负方向与来源不一致。', eligible)
        if signed and not any(abs(value-reported) <= tolerance for value in values):
            alert('amount_sign', '差额的正负方向与来源不一致。', eligible)
        return matched
    if explicit or any(value and (Decimal('0.085') <= abs(reported/value) <= Decimal('0.115')
                                  or Decimal('8.5') <= abs(reported/value) <= Decimal('11.5'))
                       for value in values):
        alert('amount_unit', '金额或数量级与来源不符，请按表中元与亿元换算核对。', eligible)
    elif '成交' in clause or _DAY_CHANGE.search(clause):
        alert('amount_unmatched', '这项成交金额没有匹配到同档可比值。', eligible, False)


def _tentative_dates(results, through):
    for result in results:
        if (result.get('ok') is not True or result.get('tool_name') != 'read_news_events'
                or result.get('date') != through):
            continue
        for item in result.get('evidence') or ():
            if not isinstance(item, dict) or item.get('kind') != 'calendar_event':
                continue
            data, dates = item.get('data'), item.get('dates')
            if (isinstance(data, dict) and data.get('status') == 'tentative'
                    and isinstance(dates, dict) and dates.get('observation_date') == through
                    and isinstance(dates.get('event_date'), str)):
                yield dates['event_date']


_LADDER_CELL = re.compile(r'(?<=\|)\s*(\d{1,2})[:：](\d{2})\s*/\s*(\d+)\s*' + _REF.pattern + r'\s*(?=\|)')


def _keep_separate_claims(match):
    """Omit a comparison only if no independent claim occurs within either choice."""
    question, condition, first, second = match.groups()
    left, right = _PASSIVE_CAUSE.fullmatch(first), _PASSIVE_CAUSE.fullmatch(second)
    # “即使 …” needs two explicit alternatives. A contrast alone is not a question.
    if not (left or right) or (condition and not (left and right)):
        return match[0]
    if re.search(r'观察到|确认|证实|确实|确定是|就是', match[0]):
        return match[0]
    parts = question or condition, left[1] if left else first, right[1] if right else second
    if any(_CAUSAL.search(part) for part in parts):
        return match[0]
    return '，待区分'


def _causal_claim(line, anchor, results):
    """A question or quoted headline must not excuse a separate causal assertion."""
    if not _CAUSAL.search(line):
        return False
    if '《' in line and anchor.get('news_context'):
        from app.services.ai_news_context import selected_headline_quotes
        for quote in selected_headline_quotes(anchor, results):
            line = line.replace(quote, '原文标题')
    line = _REBUTTAL.sub('', line)
    if '还是' in line:
        line = _CAUSE_ALTERNATIVES.sub(_keep_separate_claims, line)
    for clause in line.split('，'):
        if clause.strip() == '无高标带动':
            continue
        for verb in _CAUSAL.finditer(clause):
            before, after = clause[:verb.start()], clause[verb.end():]
            if _OPEN_QUESTION.search(before) or _WITHHELD.search(before):
                continue
            if (verb[0] == '带动' and before.endswith(('不是', '不是封板或'))
                    and after.startswith(('证据', '证明', '的证据', '的证明'))):
                continue
            return True
    return False


def _boundary_text(line, by_id, through, request_date, published):
    """Exclude only verified metadata from date/clock checks. Preserve other claims."""
    line = re.sub(r'(?:未使用|未采用|未引用|不含)\s*' + _TIME.pattern
                  + r'\s*(?:及以后|及之后|之后)?(?:资料|数据|行情)(?=，|$)', '', line)
    if request_date and '查询' in line:
        for mark, day in _dates(line, through):
            if day != request_date:
                continue
            before, after = line[:mark.start()], line[mark.end():]
            if (re.search(r'(?:^|，)\s*(?:本次)?资料查询日[为：:]?\s*$', before)
                    and after.strip() in ('', '（北京时间）', '(北京时间)')
                    or re.search(r'截至\s*$', before) and re.fullmatch(
                        r'\s*查询时，所选条目只有日程(?:，没有报告数值或实际发布时间)?\s*', after)):
                line = before + after
                break
    if '|' in line and '/' in line:
        def counts(match):
            total, first, multi, key = match.groups()
            row = by_id.get(key)
            if (row and row['kind'] == 'ladder' and row['date'] == through
                    and re.fullmatch(rf'封板{total}，(?:已见最高板\d+，)?首板{first}，连板{multi}', row['value'])):
                return '梯队'
            return match[0]
        line = _LADDER_CELL.sub(counts, line)
    if '收盘资料' in line and '发布' in line:
        for stamp in published:
            clock = stamp.strftime(r'%H:%M(?::%S)?')
            line = re.sub(r'收盘资料(?:虽?于)?\s*' + clock + r'\s*发布', '收盘资料发布', line)
    return line


def _boundaries(line, when, observation, alert, tentative=()):
    until = observation['through']
    if when and when > until:
        schedule = re.search('计划|预计|预测|公布日|日程|观察条件|明日验证', line)
        if when in tentative and re.search('暂定|预定|拟于', line):
            schedule = True
        if not schedule or re.search(r'(?:已经?|实际|正式|确认)(?:于.{0,16})?(?:公布|发布|披露|发生|收盘)', line):
            alert('later_day','回答涉及观察日之后的日期，请核对当时是否已知。')
    if re.search(r'(?:次日|翌日|第二天|次交易日|下一交易日).{0,6}(?:除息|除权|分红|开盘大涨|已收盘|跌停了|涨停了)',line):
        alert('later_event','回答把观察日之后的事件作为已知事实。')
    stage = observation.get('stage')
    if not stage or when and when < until:
        return
    cutoff = observation.get('cutoff_at')
    if cutoff:
        recorded = datetime.fromisoformat(cutoff)
        # A whole-second citation can round a fractional capture time. Do not
        # let that rounding admit the next minute or invent missing precision.
        second = (min(59, recorded.second + (recorded.microsecond >= 500_000))
                  if re.search(r'[T ]\d{2}:\d{2}:', cutoff) else 59)
        clock = f'{recorded:%H:%M}:{second:02d}'
    else:
        clock = {'auction':'09:29','noon':'11:30','close':'15:00'}.get(stage,ai_facts.label_for(stage)) + ':59'
    if not re.search('计划|后续验证|待验证|观察条件|预计|若到|届时|下一个|尚未|未到|次日|明日',line):
        if any(mark[0].replace('：', ':') > clock for mark in _CAPTURE_TIME.finditer(line)) or (
                stage != 'close' and re.search('(?:当天|今日|当日|本日)(?:正式)?收盘(?:价|确认|数据|涨停)',line)):
            alert('later_time','回答引用了晚于本轮截止档的时点或当日收盘信息。')


# Relative days end the previous claim. Inferring a trading day needs a calendar.
_NODE_DAY = re.compile(_DATE.pattern + r'|昨日|昨天|前日|前一日|次日|上一交易日|下一交易日')


def _node_heights(line, rows, through, alert):
    if '最高' not in line:
        return
    marks = list(_NODE_DAY.finditer(line))
    for i, mark in enumerate(marks):
        # A month/day without a year must refer to a unique ledger date.
        year_hint = through if mark[0] in ('今天', '今日', '本日') else None
        day = next((d for _, d in _dates(mark[0], year_hint)), None)
        if not day:
            continue
        same_day = [r for r in rows if r.get('date') and r['date'].endswith(day)]
        if len({r['date'] for r in same_day}) != 1:
            continue
        matched = [r for r in same_day if r.get('peak')]
        if len({r['peak'] for r in matched}) != 1:
            continue
        end = marks[i + 1].start() if i + 1 < len(marks) else len(line)
        phrase = line[mark.end():end]
        claims = re.findall(r'最高(?:板?[为是])?\s*' + _LEVEL, phrase)
        claims += re.findall(_LEVEL + r'[^，,。；\n]{0,15}(?:为|是)(?:当日|当天)?最高', phrase)
        peak = matched[0]['peak']
        complete = any(r.get('coverage') == 'complete' for r in matched)
        for claim in claims:
            height = _height(claim)
            if height == peak:
                continue
            if height > peak and not complete and not re.search('已见最高|已核验样本|已观察到的最高', phrase):
                alert('node_coverage', '该日只覆盖部分样本，无法核实更高的全市场板高。', matched, False)
            else:
                alert('node_height', '回答中的最高板与对应日期已核验的普通主板梯队不符。', matched)


def _compare(line, group, observation, alert):
    if group['amount']:
        _money(line,group['amount'],alert)
    if group['elapsed'] and ('半小时' in line or '分钟' in line) and '开盘' in line:
        stage = ai_facts.label_for(observation.get('stage'))
        for row in group['elapsed']:
            if row['stage'] not in line and (row['stage'] != stage or _TIME.search(line)):
                continue
            if ('半小时' in line and row['minutes'] != 30 or any(int(n) != row['minutes'] for n in
                    re.findall(r'开盘(?:后|以来|至今|仅|已|约)?\s*(\d{1,3})\s*分钟',line))):
                alert('elapsed','档位距开盘的时间与交易时钟不符。',[row])
    if group['index_change'] and re.search('均(?:在)?收窄|全部收窄|都收窄',line):
        values = [r for r in group['index_change'] if r['direction']>0 and
                  not re.search('除.{0,7}'+re.escape(r['name'])+'.{0,2}外',line)]
        if values:
            alert('index_change','至少一项可比指数的涨跌幅变化方向与表述不符。',values)
    if group['volatility'] and '波动' in line and re.search('最大|最高|居首|排第一',line):
        rows = group['volatility']
        best = max(Decimal(r['raw']) for r in rows)
        for row in rows:
            if not row['name'] or Decimal(row['raw']) >= best:
                continue
            name = re.escape(row['name'])
            if re.search(name+r'[^，,、。；\n]{0,25}(?:最大|最高|居首|排第一)|(?:最大|最高|居首|排第一)(?:的)?(?:是|为)?'+name,line):
                alert('volatility_rank','波动排序与同口径指数值不符。',rows)
    if group['lower_bound'] and ('涨停' in line or '封板' in line) and re.search('前[二三两23]|最多|排名第一|居首',line):
        alert('bounded_rank','存在仅有下界的分组，无法确认全体排名。',group['lower_bound'])
    for row in group['news']:
        label = {'after_close':'盘后','auction':'竞价','noon':'午间','archived_count':'全日'}.get(row['period'])
        if label and any(int(n) != row['count'] for n in re.findall(
                label+r'(?:归档|收录|汇总|共计|共|合计|总计|有|消息|快讯|为|条目|：|[\s*]){0,6}(\d{1,5})\s*条',line)):
            alert('news_window','全日、分档归档数和实际发送条数混用。',group['news'])
    if '晋级' in line or '续板' in line or '连板成功' in line:
        for phrase, day, stage in _cohort_frames(line, observation.get('through')):
            related = [r for r in group['cohort'] if (not day or r['date'] == day)
                       and (not stage or r['stage'] == stage)]
            if _cohort_overflow(phrase, related):
                alert('cohort_total', '同一批次的晋级和未晋级家数之和超过了总数。', related)
                break
    if group['node']:
        for start, finish in re.findall(_LEVEL+r'(?:直接|成功|次日|再)?(?:升至|晋级|升|到|进|→)(?:至|为)?'+_LEVEL,line):
            if _height(finish) != _height(start)+1 and not re.search('多日|连续[二三四五六\\d]天|历经',line):
                alert('promotion','单日晋级不能跨越多个板高，断板后须重新计数。',group['node'])
        _node_heights(line, group['node'], observation.get('through'), alert)


def review(text, results, anchor, web_used=False, *, include_stocks=True, request_date=None):
    """Return labels and bounded references only, never excerpts or model arguments."""
    rows = ai_facts.ledger(results, include_stocks=include_stocks)
    observation = anchor.get('observation') or {}
    published = []
    if observation.get('stage') == 'close' and observation.get('through'):
        published = [dt for r in results if (dt := ai_facts.close_publication(r, observation['through']))]
    tentative = set(_tentative_dates(results, observation.get('through')))
    periods = list(_monitor_periods(results, observation))
    by_kind = defaultdict(list)
    by_id = {}
    for row in rows:
        by_kind[row['kind']].append(row)
        by_id[row['id']] = row
    issues = {}

    def alert(code, message, related=(), conflict=True):
        issues.setdefault(code, {'code':code, 'message':message, 'level':'conflict' if conflict else 'review',
                                 'fact_ids':[r['id'] for r in related[:8] if r['id']]})

    if by_kind['inconsistent']:
        alert('input_conflict','源数据差额无法对账，保留待核。',by_kind['inconsistent'])
    by_kind['amount'].extend(ai_facts.supplemental_amounts(results, observation.get('through'), by_kind['amount']))
    if include_stocks:
        # Normalize grouped quantities only in the checking copy. Do this
        # before the Chinese comma is used as a clause boundary.
        text = _GROUPED.sub(lambda m: m[0].replace(',', '').replace('，', ''), text)
        # “value。〔F01〕Next claim” still cites the preceding statement.
        # Move the separator in the checking copy only, never in the answer.
        text = re.sub(r'([。！？])(' + _CITATION_GROUP.pattern + ')', r'\2\1', text)
        text = _CITATION.sub(lambda m: m[0].replace('，', '、').replace(',', '、'), text)
        # A bold sector heading may end with a stop inside the emphasis.
        # Keep its verified name with the immediately following sector clause.
        for name in {r['name'] for r in by_kind['amount'] if r.get('measure') == 'sector_delta'}:
            text = re.sub(r'(\*\*' + re.escape(name) + r'：[^。！？；\n*]{1,24})。(\*\*板块)', r'\1，\2', text)
        references = _check_citations(text, by_id, alert)
    else:
        references = set(_REF.findall(text))
    if by_kind['stock_quote'] or by_kind['stock_trend']:
        # A single turn can include both the market overview and one stock.
        # Let existing name/ID/slot matching see that stock's amount, without
        # ever using it to prove the market total, sample or daily difference.
        if by_kind['amount']:
            for item in (*by_kind['stock_quote'], *by_kind['stock_trend']):
                if item['field'] == 'amount':
                    stage = '收盘' if item.get('period', 'D') == 'D' else ''
                    by_kind['amount'].append({**item, 'measure': 'instrument', 'stage': stage})
    if references - set(by_id):
        alert('reference','回答引用了本轮事实表中不存在的编号。')
    for line in re.split('[。！？；\\n]', text):
        if not line.strip() or line.startswith('次日同轮 '):
            continue
        for segment in (line[i:i+450] for i in range(0,len(line),450)):
            if not web_used and _PROHIBITED_PROMISE.search(segment) and not _HYPOTHESIS.search(segment):
                alert('capability','本轮没有实际联网或执行此操作，回答中的补查承诺不可用。')
            # A disclaimer elsewhere in the sentence must not cancel a
            # measurable conflict. Keep the denominator across adjacent clauses.
            segment = re.sub(r'\d{1,3}(?:,\d{3})+(?=(?:\.\d+)?\s*(?:万亿|亿|万)元)',
                             lambda m: m[0].replace(',', ''), segment)
            factual = '，'.join(part for part in re.split(r'[，,]',segment) if not _HYPOTHESIS.search(part))
            if not factual:
                continue
            # Only the checking copy drops repeated count ratios such as 11 家（11/20）.
            factual = _COUNT_FRACTION.sub(r'\1\2 ', factual)
            if observation and not _CONDITION_TITLE.fullmatch(line.strip()):
                dated_text = _boundary_text(factual, by_id, observation['through'], request_date, published)
                if '监控期' in dated_text or '观察起始' in dated_text:
                    for period in periods:
                        dated_text = period.sub(r'\g<label>', dated_text)
                for dated, day in _dated_parts(dated_text, observation['through']):
                    _boundaries(dated, day, observation, alert, tentative)
            _compare(factual,by_kind,observation,alert)
            if results and _causal_claim(factual, anchor, results):
                alert('causal','共同出现或价格变化不足以证实因果、委托盘或资金流向。',(),False)
            if observation.get('stage'):
                # A heading can name the missing evidence and then restate only a snapshot.
                seen = re.sub(r'新入池(?:个股|股票)的(?:实际)?首封时间(?:和先后)?\**[：:]\s*'
                              r'(?=(?:资料不足|未知|未留存|' + _TIME.pattern + r'\s*新入池)\s*(?:，|$))',
                              '', factual)
                if re.search(r'(?:首见|首次出现|新入池|第一次看见)'
                             r'(?:(?!并非|不是|并不意味着|不能视为|不等同于)[^，]){0,15}'
                             r'(?:首封|首次封板)', seen):
                    alert('first_seen','首次留存或新入池不等于首次封板。')
            if re.search(r'(?:MA\s*250|250日均线).{0,16}(?:不足250|不到250|历史不够|样本不足)',factual,re.I):
                alert('indicator_history','本次未返回指标不等于历史预热不足。',(),False)
    gaps = sum(len(r.get('gaps') or ()) for r in results)
    state = ('conflict' if any(r['level']=='conflict' for r in issues.values()) else
             'review' if issues else 'limited' if gaps or any(r.get('state') in ('partial','unknown','not_read','error') for r in results)
             else 'linked' if references and rows else 'unverified')
    return {'version':ai_facts.VERSION, 'state':state, 'facts':rows, 'issues':list(issues.values()),
            'referenced_ids':sorted(references.intersection(by_id)), 'gap_count':gaps}


_READBACK_CODES = {'amount_unit', 'amount_scope', 'amount_unmatched', 'later_day', 'causal'}


def recheck_archived(text, context):
    """Display-only projection of a saved local full review. Never reread the market.

    An older ledger may predate the extra overview amounts. Accept only an exact
    reconstruction of that ledger with identical reference IDs and no changed
    prefix. A shortened or malformed receipt keeps its original warning.
    """
    if not isinstance(context, dict) or not isinstance(text, str) or not text.strip():
        return None
    try:
        old = context.get('answer_review') or {}
        if (old.get('version') != ai_facts.VERSION or old.get('state') not in ('conflict', 'review')
                or not isinstance(old.get('issues'), list) or not old['issues']
                or any(item.get('code') not in _READBACK_CODES | {'reference'} for item in old['issues'])):
            return None
        anchor = context['page_anchor']
        day = anchor['as_of']
        observation = anchor['observation']
        web = context.get('web', {})
        if (anchor['kind'] != 'market' or anchor['market_scope'] != 'full_review'
                or not day or day != observation['through'] or observation.get('stage')
                or observation.get('cutoff_at') or not isinstance(web, dict)
                or web.get('used', False) is not False or web.get('search_call_count', 0) != 0):
            return None
        results = context['tool_results']
        if any(item['code'] == 'reference' for item in old['issues']):
            if (not isinstance(results, list) or not 1 <= len(results) <= 4
                    or any(stamp != day for _, stamp in _dates(text, day))):
                return None
            checked = review(text, results, anchor)
            return ai_stock_facts.archived_quote(text, context, checked, _REF)
        if (not isinstance(results, list) or not results or any(
                r.get('date') != day or r.get('tool_name') in ('request_web_search', 'web_search')
                for r in results) or not any(next(ai_facts.overview_evidence(r), None) for r in results)):
            return None
        facts = old['facts']
        current = review(text, results, anchor, include_stocks=False)
        if (current['issues'] or current['state'] not in ('limited', 'linked', 'unverified')
                or not isinstance(facts, list) or not facts or facts != current['facts'][:len(facts)]
                or old['referenced_ids'] != current['referenced_ids']
                or old['gap_count'] != current['gap_count']):
            return None
        if len(facts) != len(current['facts']) and facts != ai_facts.ledger(results, include_overview_amounts=False, include_stocks=False):
            return None
        return {'policy': 'full-review-recheck-v1', 'state': current['state']}
    except (ValueError, TypeError, AttributeError, KeyError, ArithmeticError, IndexError):
        return None
