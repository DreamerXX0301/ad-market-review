"""Per-turn historical boundaries. Selection narrows existing read permissions only."""
from datetime import date, datetime, time
import re

from app.services.ai_tool_budget import INTRADAY_SLOTS
from app.services.sync_clock import CHINA

SLOTS = INTRADAY_SLOTS[1:]
STAGES = ('auction', *SLOTS[:5], 'noon', *SLOTS[5:], 'close')
_DAY = re.compile(r'(?<!\d)(\d{4})[ \t]*[-年/.][ \t]*(\d{1,2})[ \t]*[-月/.][ \t]*(\d{1,2})(?!\d)')
_SHORT_DAY = re.compile(r'(?<![\d./-])(\d{1,2})[ \t]*(?:月|/)[ \t]*(\d{1,2})(?!\d)')
_TODAY = re.compile(r'今天|今日|本日|现在(?!\s*(?:只看|仅看|改看|切换到|回看))')
_LATEST = re.compile('最新|最近|近期|上个交易日')
_SAME_DAY = re.compile(r'那天|那一天|同一天|同一交易日|沿用.{0,6}日期|刚才的交易日|还是当天')
PROMPT = ('本轮是历史回放。严格遵守 observation 中的交易日和截止档，只用获准的本地资料。'
          '档名为采集窗口，注明实际留存时刻。只依据已返回的证据，缺档、被排除、样本缩减分开写。'
          '后续价格、新闻、归因及事后反馈不得回填。不能用其他工具、联网或历史正文越过截止。'
          '同档首次可见不能当作首封，区间从实际基档算起，不能把观察时刻当作持续时长。'
          '区间成交额 amount 和 comparable_count 只代表当日两端点。跨日四端点用 comparison_amount、'
          'previous_amount 和 previous_comparable_count，差额用 change_from_previous。'
          '并列时写明“当日两端点…只成交…亿元；四端点…只，当日…亿元、前日…亿元，增加或减少…亿元”。'
          '缺失值标为未知，不倒推补齐。')
BRIEF = ('按问题选最重要的对照和反证，避免逐股、逐档抄表。常规复盘尽量在约 900 字内说完，'
         '追问只补充所问。用户明确要求展开时按需详细说明。')


def valid_day(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def _dates(text, anchor):
    values = set()
    for match in _DAY.finditer(text):
        try:
            values.add(date(*map(int, match.groups())).isoformat())
        except ValueError:
            pass
    if valid_day(anchor):
        for match in _SHORT_DAY.finditer(_DAY.sub('', text)):
            try:
                values.add(date(int(anchor[:4]), *map(int, match.groups())).isoformat())
            except ValueError:
                pass
    return sorted(values)


def selection(anchor, text, today, *, history=()):
    """Use explicit comparison dates; never reinterpret a relative day as a past one."""
    observed = anchor.get('as_of')
    stage = anchor.get('market_stage')
    days = _dates(text, observed)
    if stage:
        return {'through': observed, 'stage': stage,
                'comparison_days': [d for d in days if d < observed]}
    if _TODAY.search(text) or (not days and '现在' in text):
        if not days:
            return {}
        days = sorted({today, *days})
    if days:
        return {'through': max(days), 'comparison_days': days[:-1]}
    if (valid_day(observed) and not anchor.get('use_latest') and _SAME_DAY.search(text)
            and not _LATEST.search(text) and not re.search('昨天|昨日|前天|前日|明天|次日|次交易日|上一交易日', text)):
        # “刚才那天” can continue a historical selection after a reload.
        # A comparison, a failed turn or an assistant's date alone cannot pick a day.
        last = next((item for item in reversed(history) if item['role'] == 'user'), {})
        prior = last.get('observed_through')
        question = last.get('text') or ''
        if valid_day(prior) and prior < observed:
            dates = _dates(question, observed)
            if dates == [prior] or not dates and _SAME_DAY.search(question):
                return {'through': prior, 'comparison_days': []}
    if (valid_day(observed) and not anchor.get('use_latest') and
            (anchor.get('report_id') or anchor.get('market_scope') or anchor.get('news_context') or anchor.get('index_id')
             or anchor.get('kind') == 'stock' and not _LATEST.search(text))):
        return {'through': observed, 'comparison_days': []}
    return {}


def comparison_followup(anchor, text, questions):
    """Only name dates the user just compared, never dates from an assistant answer."""
    if (not questions or anchor.get('market_stage') or not _SAME_DAY.search(text)
            or _TODAY.search(text) or _LATEST.search(text) or _dates(text, anchor.get('as_of'))):
        return []
    days = _dates(questions[-1], anchor.get('as_of'))
    return days if len(days) > 1 else []


def shifted_earlier(observation, anchor, history):
    """Do not feed a later assistant answer into an earlier point-in-time request."""
    until = observation.get('through')
    if not until:
        return False
    if valid_day(anchor) and anchor > until:
        return True
    if any(valid_day(row.get('observed_through')) and row['observed_through'] > until for row in history):
        return True
    return any(day > until for item in history for day in _dates(item.get('text') or '', anchor))


def _full_review_history(day, history):
    """Keep a same-day review's opening before a dated schedule or later observation."""
    kept = []
    for row in history:
        if (row.get('observed_through') != day or row.get('attachments') or row.get('used_files')
                or row.get('role') not in ('user', 'assistant')):
            return []
        text = row.get('text') or ''
        lines = text.splitlines(keepends=True)
        for i, line in enumerate(lines):
            if not any(stamp > day for stamp in _dates(line, day)):
                continue
            # Never excerpt a user instruction or stitch disjoint answer fragments together.
            if row['role'] == 'user':
                return []
            prefix = ''.join(lines[:i]).rstrip()
            if prefix:
                kept.append({**row, 'text': prefix + '\n【后文已按观察日省略】', 'date_excerpt': True})
            break
        else:
            kept.append(row)
    return kept


def history_for_observation(anchor, history):
    """Only a verified same-cutoff suffix may survive a move to an earlier day."""
    boundary = anchor['observation']
    day = anchor.get('as_of')
    if not shifted_earlier(boundary, day, history):
        return history
    until = boundary['through']
    if valid_day(day) and until < day:
        # The page date stays put after a user switches days. Do not drop
        # the new conversation every time that earlier date is repeated.
        start = len(history)
        for row in reversed(history):
            if row.get('observed_through') != until or shifted_earlier(boundary, until, [row]):
                break
            start -= 1
        while start < len(history) and history[start]['role'] != 'user':
            start += 1
        return history[start:]
    if (valid_day(day) and until == day and anchor.get('market_scope') == 'full_review'
            and not boundary.get('stage') and not boundary.get('cutoff_at')):
        return _full_review_history(day, history)
    # A scheduled event can be later than its publication. Drop the answer
    # mentioning that later date without forgetting the user's subject.
    if ((anchor.get('news_context') or {}).get('kind') != 'event'
            or boundary.get('through') != day):
        return []
    questions = [row for row in history if row['role'] == 'user']
    if shifted_earlier(boundary, day, questions):
        return []
    return [row for row in history if row['role'] == 'user'
            or not shifted_earlier(boundary, day, [row])]


def planned_reads(request, reads, scope):
    anchor = request.get('page_anchor') or {}
    stage = anchor.get('market_stage')
    if not (stage and scope.get('resources_allowed') and scope.get('semantic_purpose') == 'market_review'):
        return reads
    day = anchor['as_of']

    def market(section):
        return {'name': 'read_market_data', 'arguments': {'date': day, 'section': section}}

    def intraday(slot):
        return {'name': 'read_intraday_data', 'arguments': {'date': day, 'slot': slot, 'query': ''}}

    # Always obtain the target on its own. A cumulative read cannot use up
    # the quota or omit the requested stage. Noon and close already contain
    # their verified prefixes from a single retained source.
    primary = [intraday(stage)] if stage in SLOTS else [market(stage)]
    if request.get('initial_market_stage_read') and stage in SLOTS:
        primary.append(market('auction'))
        if stage != '0935':
            primary.append(intraday('0935' if stage == '0945' else 'all'))
    for read in reads:
        if read not in primary:
            primary.append(read)
    return primary


def _day(request, args):
    day = args.get('date')
    if day == 'today':
        return request['request_time']['request_date_bj']
    return day or request['page_anchor'].get('as_of')


def stock_trend_day(anchor):
    """A single selected session, never a snapshot head or a stage boundary."""
    limit = anchor.get('observation') or {}
    day = limit.get('through')
    if (valid_day(day) and day == anchor.get('as_of') and not anchor.get('use_latest')
            and not anchor.get('market_stage') and not limit.get('stage') and not limit.get('cutoff_at')
            and not limit.get('comparison_days')):
        return day
    return None


def read_arguments(request, name, args):
    """Resolve only an authorized relative trend before budgeting and reading.

    Do not relax excluded(): an unbound latest, an explicit today and a
    replay with a time of day must keep their original checks at both layers.
    """
    from app.services.ai_facts import STOCK_POLICY
    protocol = request.get('round_protocol') or {}
    if (name == 'read_stock_trend' and args.get('date') == 'latest'
            and protocol.get('version') == 'ai-agent-round-v5' and protocol.get('stock_policy') == STOCK_POLICY):
        day = stock_trend_day(request.get('page_anchor') or {})
        today = (request.get('request_time') or {}).get('request_date_bj')
        if day and valid_day(today) and day <= today:
            return {**args, 'date': day}
    return args


def excluded(request, name, args):
    """Called after capability, schema and domain validation, for every read."""
    anchor = request.get('page_anchor') or {}
    boundary = anchor.get('observation') or {}
    until = boundary.get('through')
    if not until:
        return False
    day = _day(request, args)
    if name == 'read_stock_research' and not boundary.get('stage'):
        return False  # SQL and the projected report are checked independently.
    if day == 'latest':
        # A published daily head can be the same day's close, even when
        # the requested observation is an earlier slot on that very day.
        return bool(boundary.get('stage')) or until < request['request_time']['request_date_bj']
    if not valid_day(day) or day > until or (args.get('as_of') or '') > until:
        return True
    stage = boundary.get('stage')
    if not stage:
        return False
    if day < until:
        return (day not in boundary['comparison_days'] or (args.get('as_of') or '') >= until
                or name in ('read_stock_research', 'read_market_overview', 'read_news_events'))
    if name == 'read_market_data':
        return args['section'] != (stage if stage in ('noon', 'close') else 'auction')
    if name == 'read_intraday_data' and stage in SLOTS:
        return args['slot'] != 'all' and SLOTS.index(args['slot']) > SLOTS.index(stage)
    # Daily quotes, final pools, news, availability and other all-day tools
    # cannot promise point-in-time semantics. Report a gap, never substitute.
    return True


def gap(name, observation):
    from app.services.ai_read_tools import _gap, _result
    result = _result(name, observation['through'])
    result.update(ok=False, state='not_read', reason_code='observation_cutoff')
    reason = '此项资料超出本轮日期或时点，或无法核验当时是否可见，未读取。'
    _gap(result, 'observation_cutoff', reason, 'not_read')
    result['summary'] = {'notice': reason, 'observation': observation}
    return result


def stage_cutoff(anchor):
    observation = anchor.get('observation') or {}
    stage = observation.get('stage')
    if not stage:
        return None
    actual = observation.get('cutoff_at')
    if actual:
        return datetime.fromisoformat(actual)
    if stage in SLOTS:
        clock = time(int(stage[:2]), int(stage[2:]))
        return datetime.combine(date.fromisoformat(observation['through']), clock, CHINA)
    return None


def remember_cutoff(anchor, result):
    """Freeze the verified target's own collection time before any further read."""
    observation = anchor.get('observation') or {}
    stage = observation.get('stage')
    if not stage or observation.get('cutoff_at') or result.get('date') != observation['through']:
        return
    candidate = (result.get('summary', {}).get(stage + '_context') or {}).get('cutoff_at')
    for item in result.get('evidence', []):
        if item.get('kind') in ('intraday:' + stage, stage + '_brief'):
            candidate = (item.get('dates') or {}).get('collected_end_at') or candidate
    if stage == 'auction':
        phase = (result.get('summary', {}).get('phases') or {}).get('auction') or {}
        candidate = (phase.get('capture_window') or {}).get('collected_end_at') or candidate
    if candidate:
        try:
            clock = datetime.fromisoformat(candidate)
            if clock.tzinfo and clock.astimezone(CHINA).date().isoformat() == observation['through']:
                observation['cutoff_at'] = clock.astimezone(CHINA).isoformat()
        except (ValueError, TypeError):
            pass

def intraday_options(anchor, day, slot):
    if anchor.get('as_of') != day or anchor.get('market_stage') not in SLOTS:
        return {}
    stage = anchor['market_stage']
    if slot == stage:
        # The requested immutable frame is itself the reference. Its worker
        # finished timestamp can be slightly after its collected_end_at.
        return {'strict_window': True}
    options = {'cutoff': stage_cutoff(anchor), 'strict_window': True}
    if slot == 'all':
        options['allowed_slots'] = SLOTS[:max(1, SLOTS.index(stage))]
    return options


def limit_auction(result, day, anchor, selected, heads):
    """Expose neither future stage identities nor 10:00 opening comparisons."""
    from app.services.ai_read_tools import _add_blocks
    phase = result['summary']['phases']['auction']
    result['summary']['phases'] = {'auction': phase}
    metadata = selected.get('auction') or {}
    source = metadata.get('source')
    cutoff = stage_cutoff(anchor)
    if anchor.get('market_stage') == 'auction':
        cutoff = datetime.combine(date.fromisoformat(day), time(9, 29, 59, 999999), CHINA)
    _add_blocks(result, day, selected, ('auction',), cutoff=cutoff, include_auction_opening=False)
    keys = {item.get('kind') for item in result['evidence']}
    keep = {'auction'} if 'auction_brief' in keys else set()
    if 'auction_discovery_brief' in keys:
        keep.add('auction_discovery')
    result['source_bindings']['intraday'] = ({source: {k: v for k, v in heads[source].items()
                                                     if k in keep and v}} if source and keep else {})
    result['source'] = [source] if source and keep else []
    if not keep and metadata:
        phase.update(phase_state='not_collected', capture_window=None, source_ids={},
                     reason='截至本轮时点没有允许使用的竞价原文，不补入后来留存的记录。')


def projected_result(result, anchor):
    """Last boundary check on the projected fields, independent of the tool lane."""
    limit = anchor.get('observation') or {}
    day = limit.get('through')
    if not day:
        return result
    actual = result.get('date')
    if valid_day(actual) and (actual > day or
            (actual == day and limit.get('stage') and result['tool_name'] not in ('read_market_data', 'read_intraday_data'))):
        return gap(result['tool_name'], limit)
    summary = result.get('summary')
    if isinstance(summary, dict):
        if (summary.get('latest_completed_date') or '') > day:
            summary.pop('latest_completed_date')
        if limit.get('stage'):
            summary.pop('now', None)
    return result
