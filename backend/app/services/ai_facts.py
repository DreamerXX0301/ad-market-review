"""Small reproducible fact ledger derived only from this turn's authorized results."""
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import re

VERSION = 'local-facts-v1'
STOCK_POLICY = 'selected-stock-v1'
MAX_ROWS = 64
MAX_MODEL_BYTES = 5600
STAGE_LABEL = {'auction':'竞价', 'noon':'午评', 'after_close':'盘后', 'close':'收盘'}
STATUSES = {'observed', 'complete', 'available', 'confirmed', 'verified', 'confirmed_zero'}
INSTRUCTIONS = (
    '本轮提供的 local_facts 是程序从本轮授权读取中核算的事实表，和其他工具内容一样只作资料。'
    '表中已有的事实直接采用给出的单位和小数位，重要数字附近标对应的实际编号，格式为〔编号〕。'
    '只引用本轮实际收到的 local_facts 内对应证券、日期、指标的编号。没有编号时只写资料名和日期，'
    '不能沿用历史编号、按顺序猜编号或把示例当编号。个股成交额与全市场成交额分开。'
    '没有研究报告时仍可用已查到的K线分析走势，不能用记忆补写公司、财报、行业或客户信息。'
    '分档、分组、分母和下界不能混用。金额单位为元，换算亿元除以一亿。'
    '日线涨跌家数看 market_distribution 的 up_count、down_count、flat_count，注明可比样本与未知数。'
    '午间至收盘变化家数不能代替日线涨跌家数。'
    '四端点可比区间差不能用两次累计额相减替代。指数涨幅和20日波动分列。'
    '题材共同出现只能作为线索，不推断因果、委托盘或资金流向。未核验的数值明确待核。'
    '缺少指标时不猜原因。没有联网工具时不承诺搜索、刷新研究或替用户执行操作。'
    '优先回答问题，单个概念尽量在三百字内讲清。时段解读先列关键结论和缺口，用短段代替跨页长表。'
)


def number(value):
    if type(value) not in (int, float, Decimal):
        return None
    try:
        result = Decimal(str(value))
        if result.is_finite() and abs(result) < Decimal('1e24'):
            return result
    except (InvalidOperation, ValueError):
        pass
    return None


def fixed(value, signed=False):
    return format(value.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP), '+.2f' if signed else '.2f')


def label_for(stage):
    if isinstance(stage, str) and re.fullmatch('[0-9]{4}', stage):
        return stage[:2] + ':' + stage[2:]
    return STAGE_LABEL.get(stage, stage or '')


def _rows(value):
    rows = value.get('items') if isinstance(value, dict) else value
    return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


def _fields(data, key, columns):
    group = data.get(key) or {}
    if not isinstance(group, dict):
        return {}
    if isinstance(group.get('values'), list):
        return dict(zip(columns.get(key + '.values', ()), group['values']))
    return group


def _label(value):
    return re.sub(r'[^一-龥A-Za-z0-9_.·*（）() -]', '', str(value or ''))[:28]


def _counts(data, labels):
    return '，'.join(f'{label}{data[key]}' for key, label in labels if type(data.get(key)) is int)


def _amounts(data, columns, stage):
    turnover = data.get('turnover') or {}
    if not isinstance(turnover, dict):
        return
    for key, label, value, origin in (
        ('total', '累计成交额', turnover.get('amount'), turnover),
        ('cumulative', '较前交易日同档成交差', (turnover.get('amount_comparison') or {}).get('change_from_previous'),
         turnover.get('amount_comparison') or {}),
        ('interval', '较前日同区间成交差', _fields(data, 'interval_amount', columns).get('change_from_previous'),
         _fields(data, 'interval_amount', columns)),
    ):
        raw = number(value)
        if raw is None:
            continue
        if key != 'total':
            current, previous = number(origin.get('comparison_amount')), number(origin.get('previous_amount'))
            if current is not None and previous is not None and abs(current - previous - raw) > Decimal('0.01'):
                yield label, '可比额与差额不符，待核', {'kind':'inconsistent'}
                continue
        count = origin.get('comparable_count') if key != 'total' else origin.get('valid')
        suffix = f'，可比{count}只' if type(count) is int else ''
        other = origin.get('previous_comparable_count')
        attributes = {'kind':'amount', 'unit':'CNY', 'raw':str(raw), 'measure':key}
        if key == 'interval':
            baseline = label_for(data.get('baseline_slot'))
            label = (baseline + ' 至 ' + stage if baseline else '区间') + '四端点' + label
            # Keep one ID for the difference and its operands, even if the
            # two samples happen to have identical sizes.
            values = {'two': number(origin.get('amount')), 'four': current, 'previous': previous}
            attributes['interval_cny'] = {k: str(v) for k, v in values.items() if v is not None}
            attributes['interval_counts'] = {k: v for k, v in (('two', count), ('four', other)) if type(v) is int}
            if baseline:
                attributes['baseline'] = baseline

            def amount(value):
                return fixed(value / 100_000_000) + '亿元' if value is not None else '未知'

            two = f'{count}只' if type(count) is int else '只数未知'
            four = f'{other}只' if type(other) is int else '只数未知'
            suffix = (f'，当日两端点{two} {amount(values["two"])}，四端点{four}'
                      f' 当日{amount(current)}、前日{amount(previous)}')
        elif type(other) is int and other != count:
            suffix += f'，前日可比{other}只'
        yi = raw / 100_000_000
        display = fixed(yi, key != 'total') + '亿元' + suffix
        yield label, display, attributes


def _phase_facts(data, columns, stage):
    for fact in _amounts(data, columns, stage):
        yield fact
    breadth = _fields(data,'breadth',columns)
    value = _counts(breadth, (('up','涨'), ('down','跌'), ('flat','平'), ('valid','有效'), ('observed','观察'), ('unknown','未知')))
    if value:
        yield '涨跌家数', value, {'kind':'breadth'}
    if stage in ('09:35', '09:45', '10:00', '10:30', '11:00'):
        elapsed = (int(stage[:2]) - 9)*60 + int(stage[3:]) - 30
        yield '距开盘', f'{elapsed}分钟（按档位）', {'kind':'elapsed','minutes':elapsed}
    ladder = _fields(data,'ladder',columns) or data.get('height') or {}
    value = _counts(ladder, (('sealed_count','封板'), ('highest_board','已见最高板'), ('first_board_count','首板'), ('multi_board_count','连板')))
    if value:
        yield '梯队', value, {'kind':'ladder','coverage':ladder.get('height_state') or ladder.get('state') or 'unknown'}
    feedback = _fields(data, 'previous_limit_up_feedback', columns)
    value = _counts(feedback,(('total','总数'),('priced','有报价'),('promotion_count','晋级')))
    if value:
        yield '前日涨停队列', value, {'kind':'cohort', **{k:feedback[k] for k in ('total','priced','promotion_count')
                                                    if type(feedback.get(k)) is int}}
    for key, label in (('limit_up','涨停'), ('limit_break','炸板'), ('limit_down','跌停')):
        pool = (data.get('pools') or {}).get(key) or {}
        if pool:
            n = pool.get('count')
            state = pool.get('state')
            value = ('至少' if state not in STATUSES else '') + str(n) + '家' if type(n) is int else '未知'
            yield label, value, {'kind':'pool','coverage':state}


def _node_facts(data):
    for column in data.get('ladder_by_date') or ():
        peak = column.get('highest_observed')
        if type(peak) is not int:
            yield '普通主板高度', '未知', {'kind':'node','date':column.get('date')}
            continue
        leaders = [_label(row.get('name')) for row in _rows(column.get('leaders'))]
        value = f'{peak}板' + ('，' + '、'.join(leaders) if leaders else '')
        if column.get('coverage') != 'complete':
            value += '（仅已核验样本）'
        yield '普通主板已见最高', value, {'kind':'node', 'date':column.get('date'), 'peak':peak, 'leaders':leaders,
                                      'coverage':column.get('coverage')}
    peak = data.get('node_peak_followup') or {}
    for r in _rows(peak.get('feedback')):
        value = _counts(r,(('advanced','晋级'),('broken','断板'),('unknown','待核')))
        if value:
            yield f"节点日{peak['height']}板原队列{peak['count']}家", value, {
                'kind':'feedback','date':r.get('date'), 'advanced':r.get('advanced'), 'broken':r.get('broken')}


def _news_facts(summary):
    for key, label in (('archived_count','全日去重归档'),('included_count','本次实际提供')):
        if type(summary.get(key)) is int:
            yield label, str(summary[key])+'条', {'kind':'news', 'count':summary[key], 'period':key}
    for stage in _rows(summary.get('stages')):
        n, period = stage.get('archived_count'), stage.get('stage')
        if type(n) is int and period in STAGE_LABEL:
            yield STAGE_LABEL[period]+'归档', f"{n}条，本次提供{stage.get('included_count',0)}条", {
                'kind':'news','count':n,'period':period,'coverage':stage.get('status')}


def _day(value):
    if isinstance(value, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    return None


def overview_evidence(result):
    """Only structured modules observed on the selected day can supply extra comparisons."""
    if (result.get('ok') is not True or result.get('tool_name') != 'read_market_overview'
            or result.get('state') not in ('available', 'partial') or not _day(result.get('date'))):
        return
    modules = {m.get('module') for m in _rows((result.get('summary') or {}).get('modules'))
               if m.get('state') in ('available', 'partial')}
    for item in _rows(result.get('evidence')):
        if (item.get('kind') in modules and item.get('evidence_id') and isinstance(item.get('data'), dict)
                and (item.get('dates') or {}).get('trade_date') == result['date']):
            yield item['kind'], item['data'], item['evidence_id']


def monitor_periods(results, observation):
    """A recorded provider schedule is not a quote or an official regulatory expiry."""
    day = observation.get('through')
    if not day or observation.get('stage') or observation.get('cutoff_at'):
        return
    for result in results:
        if result.get('date') != day:
            continue
        for kind, data, _ in overview_evidence(result):
            if (kind != 'abnormal' or data.get('monitor_scope') != 'historical'
                    or data.get('monitor_observed_date') != day):
                continue
            try:
                fetched = datetime.fromisoformat(data.get('monitor_fetched_at'))
            except (TypeError, ValueError):
                continue
            if fetched.utcoffset() != timedelta(hours=8) or fetched.date().isoformat() != day:
                continue
            for stock in _rows(data.get('stocks')):
                start, end = _day(stock.get('start_date')), _day(stock.get('end_date'))
                name, event = stock.get('name'), stock.get('event_type')
                if (stock.get('observed_date') != day or stock.get('evidence_type') != 'provider_monitor'
                        or not start or not end or start > end or not name or not event
                        or not isinstance(name, str) or not isinstance(event, str)):
                    continue
                instrument = stock.get('instrument_id')
                symbol = instrument if isinstance(instrument, str) and re.fullmatch(
                    r'[0-9]{6}\.(?:SH|SZ|BJ)', instrument) else None
                yield name, symbol, event, start, end


def _overview_amounts(kind, data, day):
    """A turnover difference, sample amount and a market total have different denominators."""
    if kind == 'overview':
        turnover = data.get('turnover') or {}
        days = turnover.get('dates') or {}
        earlier = _day(turnover.get('amount_previous_date'))
        metric = (turnover.get('metrics') or {}).get('amount_change') or {}
        value = number(turnover.get('amount_change'))
        if (earlier and earlier < _day(day) and days.get('trade_date') == day
                and days.get('previous_date') == earlier.isoformat() and metric.get('unit') == 'CNY'
                and value is not None and value == number(metric.get('value'))):
            yield '收盘', f'较{earlier.isoformat()}成交差', value, {'measure': 'daily_change'}
    elif kind == 'auction':
        sample = (data.get('auction_brief') or {}).get('summary') or {}
        yield '竞价', '竞价样本成交额', sample.get('amount'), {'measure': 'sample'}
    elif kind == 'noon':
        amount = (data.get('noon_brief') or {}).get('amount') or {}
        yield '午评', '半日成交额', amount.get('value'), {'measure': 'total'}
    elif kind == 'intraday':
        for slot in _rows(data.get('slots')):
            if (slot.get('state') in ('available', 'partial', 'observed')
                    and slot.get('slot') in ('0935', '0945', '1000', '1030', '1100', '1330', '1400', '1430')):
                yield label_for(slot['slot']), '累计成交额', (slot.get('turnover') or {}).get('amount'), {'measure': 'total'}
    elif (kind == 'gainers' and (data.get('ranking') or {}).get('end') == day
          or kind == 'abnormal' and data.get('quote_as_of') == day
          or kind == 'indices'):
        for item in _rows(data.get('indices' if kind == 'indices' else 'stocks')):
            symbol = _label(item.get('instrument_id'))
            name = _label(item.get('name'))
            if symbol and name and (kind != 'indices' or item.get('date') == day):
                yield '收盘', f'{name}（{symbol}）成交额', item.get('amount'), {
                    'measure': 'instrument', 'symbol': symbol, 'name': name}


def close_publication(result, day):
    """Require both the market source binding and its declared observation cutoff."""
    if (result.get('tool_name') != 'read_market_data' or result.get('ok') is not True
            or result.get('state') not in ('available', 'partial') or result.get('date') != day):
        return None
    close = (result.get('source_bindings') or {}).get('closing_pools') or {}
    context = (result.get('summary') or {}).get('close_context') or {}
    if (close.get('date') != day or close.get('slot') != 'close'
            or close.get('collected_end_at') != day + 'T15:00:00+08:00'
            or close.get('collected_end_at') != context.get('cutoff_at')
            or close.get('published_at') != context.get('published_at')):
        return None
    try:
        published = datetime.fromisoformat(close.get('published_at'))
    except (TypeError, ValueError):
        return None
    if published.utcoffset() == timedelta(hours=8) and published.date().isoformat() == day:
        return published
    return None


def _sector_deltas(result, day):
    """A sector's observed interval amount must never validate a market total."""
    from app.services.ai_observation import SLOTS, STAGES
    for item in _rows(result.get('evidence')):
        kind, data = item.get('kind'), item.get('data')
        if (not isinstance(kind, str) or not kind.startswith('intraday:') or not isinstance(data, dict)
                or not item.get('evidence_id') or (item.get('dates') or {}).get('trade_date') != day):
            continue
        slot, baseline = kind.split(':', 1)[1], data.get('baseline_slot')
        if slot not in SLOTS or baseline not in STAGES or STAGES.index(baseline) >= STAGES.index(slot):
            continue
        for row in _rows(data.get('sector_samples')):
            symbol, name = _label(row.get('instrument_id')), _label(row.get('name'))
            raw = number(row.get('amount_delta'))
            if symbol and name and row.get('kind') in ('industry', 'concept') and raw is not None:
                yield {'kind':'amount', 'id':None, 'tool':result['tool_name'], 'stage':label_for(slot),
                       'baseline':label_for(baseline), 'name':name, 'symbol':symbol, 'unit':'CNY',
                       'raw':str(raw), 'measure':'sector_delta'}


def supplemental_amounts(results, day, amounts):
    """Check uncited totals without changing the ledger already sent to the model."""
    if not _day(day):
        return
    has_close = any(r['date'] == day and r['stage'] == '收盘' and r['measure'] == 'total' for r in amounts)
    for result in results:
        if (result.get('ok') is not True or result.get('date') != day
                or result.get('state') not in ('available', 'partial')):
            continue
        if result.get('tool_name') == 'read_intraday_data':
            yield from _sector_deltas(result, day)
            continue
        if not has_close and result.get('tool_name') == 'read_market_overview':
            # Some days have a published market aggregate without a closing pool snapshot.
            for kind, data, _ in overview_evidence(result):
                if kind != 'overview':
                    continue
                turnover = data.get('turnover') or {}
                metric = (turnover.get('metrics') or {}).get('amount') or {}
                value = number(turnover.get('amount'))
                if ((turnover.get('dates') or {}).get('trade_date') == day and metric.get('unit') == 'CNY'
                        and value is not None and value >= 0 and value == number(metric.get('value'))):
                    yield {'kind':'amount', 'id':None, 'tool':result['tool_name'], 'stage':'收盘',
                           'unit':'CNY', 'raw':str(value), 'measure':'total'}
        if result.get('tool_name') != 'read_market_data':
            continue
        for item in _rows(result.get('evidence')):
            kind, data = item.get('kind'), item.get('data')
            dates = item.get('dates')
            if (kind not in ('auction_brief', 'noon_brief', 'noon_close_brief') or not isinstance(data, dict)
                    or data.get('state') not in STATUSES | {'partial'} or not item.get('evidence_id')
                    or not isinstance(dates, dict)):
                continue
            try:
                key = 'noon_collected_end_at' if kind == 'noon_close_brief' else 'collected_end_at'
                collected = datetime.fromisoformat(dates.get(key))
            except (TypeError, ValueError):
                continue
            if collected.utcoffset() != timedelta(hours=8) or collected.date().isoformat() != day:
                continue
            sample = data.get('summary' if kind == 'auction_brief' else 'amount')
            if kind == 'noon_close_brief':
                if (not isinstance(sample, dict) or sample.get('state') not in STATUSES | {'partial'}
                        or type(sample.get('valid_count')) is not int or sample['valid_count'] <= 0
                        or not close_publication(result, day)):
                    continue
                delta = number(sample.get('delta'))
                if delta is not None and delta >= 0:
                    yield {'kind':'amount', 'id':None, 'tool':result['tool_name'], 'stage':'收盘',
                           'unit':'CNY', 'raw':str(delta), 'measure':'noon_close_delta'}
                continue
            if not isinstance(sample, dict) or type(sample.get('valid')) is not int or sample['valid'] <= 0:
                continue
            for stage, _, value, extra in _overview_amounts(kind.removesuffix('_brief'), {kind: data}, day):
                raw = number(value)
                if raw is not None and raw >= 0:
                    yield {'kind':'amount', 'id':None, 'tool':result['tool_name'], 'stage':stage,
                           'unit':'CNY', 'raw':str(raw), **extra}


def _add_overview_amounts(result, add):
    # Append after the original phase facts so their citation numbers remain stable.
    for kind, data, proof in overview_evidence(result):
        for stage, label, value, extra in _overview_amounts(kind, data, result['date']):
            raw = number(value)
            signed = extra['measure'] == 'daily_change'
            if raw is None or (not signed and raw < 0):
                continue
            display = fixed(raw / 100_000_000, signed) + '亿元'
            fields = {'kind': 'amount', 'unit': 'CNY', 'raw': str(raw), **extra}
            add([(label, display, fields)], stage, proof)


def _daily_breadth(data):
    """Publish only the three exact counts from a reconciled close-to-close sample."""
    keys = ('up_count', 'down_count', 'flat_count', 'sample_count', 'observed_count', 'unknown_count')
    values = [data.get(k) for k in keys]
    if not all(type(v) is int and v >= 0 for v in values):
        return
    up, down, flat, sample, total, unknown = values
    if sample and up + down + flat == sample and sample + unknown == total:
        yield '沪深京日线可比A股涨跌家数', (
            f'涨{up}，跌{down}，平{flat}，可比{sample}，观察{total}，未知{unknown}'
        ), {'kind':'breadth'}


def ledger(results, *, include_overview_amounts=True, include_stocks=True):
    """Stable reference IDs in execution order. Never interpret prose as evidence."""
    rows = []
    seen = set()
    previous = {}
    for result in results:
        if result.get('ok') is not True:
            continue
        day = result.get('date')
        summary = result.get('summary') or {}
        if not isinstance(summary, dict):
            continue
        columns = summary.get('phase_fact_columns') or {}

        def add(facts, stage='', evidence=None):
            for title, value, attributes in facts:
                if len(rows) >= MAX_ROWS:
                    return
                stamp = attributes.get('date') or day
                identity = (stamp, stage, title, value, evidence)
                if identity in seen:
                    continue
                seen.add(identity)
                rows.append({'id': f'F{len(rows)+1:02}', 'date':stamp, 'stage':stage, 'label':title,
                             'value':value, 'evidence_id':evidence, 'tool':result.get('tool_name'), **attributes})

        if include_stocks and result.get('tool_name') in ('read_stock_quote', 'read_stock_trend'):
            from app.services.ai_stock_facts import stock_rows
            for facts, proof in stock_rows(result):
                add(facts, evidence=proof)
        if result.get('tool_name')=='read_news_events':
            add(_news_facts(summary))
        for item in _rows(result.get('evidence')):
            data = item.get('data')
            if not isinstance(data,dict):
                continue
            kind, proof = str(item.get('kind') or ''), item.get('evidence_id')
            if kind == 'node_replay':
                add(_node_facts(data), evidence=proof)
            if kind.startswith('intraday:') or kind in ('closing_pools_brief','noon_brief','auction_brief'):
                stage = label_for(kind.split(':',1)[1]) if kind.startswith('intraday:') else {
                    'closing_pools_brief':'收盘','noon_brief':'午评','auction_brief':'竞价'}[kind]
                add(_phase_facts(data, columns, stage), stage, proof)
                for index in _rows(data.get('indices')):
                    pct, symbol = number(index.get('change_pct')), index.get('instrument_id')
                    if pct is None or not symbol:
                        continue
                    name = _label(index.get('name') or symbol)
                    prior = previous.get((day,symbol))
                    if prior and re.fullmatch(r'[0-9]{2}:[0-9]{2}',stage) and prior[0] != stage:
                        first, last = sorted([(stage,pct),prior])
                        delta = last[1] - first[1]
                        add([('同指数涨跌幅变化', name + ' ' + first[0] + '→' + last[0] + ' ' + fixed(delta,True) + '个百分点',
                              {'kind':'index_change','name':name,'direction':int(delta>0)-int(delta<0)})], stage, proof)
                    previous[day,symbol] = (stage,pct)
            if kind.startswith('index:'):
                for metric in _rows(result.get('metrics')):
                    if (proof in metric.get('evidence_ids', ()) and
                            str(metric.get('metric_id')).endswith(':index_20d_volatility_pct')):
                        value = number(metric.get('value'))
                        if value is not None:
                            name = _label(item.get('title'))
                            add([(name+' 20日波动',fixed(value)+'%',{'kind':'volatility','name':name,'raw':str(value)})], evidence=proof)
            for sector in _rows(data.get('sectors')):
                lower = sector.get('limit_up_observed_count')
                if type(lower) is int and (sector.get('limit_up_count') is None or sector.get('members_complete') is False):
                    add([(_label(sector.get('name'))+'涨停下界', f'至少{lower}家，无法确认全体排名',
                          {'kind':'lower_bound','count':lower,'coverage':'partial'})], evidence=proof)
            if kind=='close' and isinstance(data.get('closing_pools_brief'),dict):
                add(_phase_facts(data['closing_pools_brief'], {}, '收盘'), '收盘', proof)
        if include_overview_amounts:
            _add_overview_amounts(result, add)
        if result.get('state') in ('available', 'partial') and _day(day):
            if result.get('tool_name') == 'read_market_data':
                for item in _rows(result.get('evidence')):
                    if (item.get('kind') == 'market_distribution' and item.get('evidence_id')
                            and (item.get('dates') or {}).get('trade_date') == day and isinstance(item.get('data'), dict)):
                        add(_daily_breadth(item['data']), '收盘', item['evidence_id'])
            elif result.get('tool_name') == 'read_market_overview':
                for kind, data, proof in overview_evidence(result):
                    if kind == 'overview' and isinstance(data.get('market_distribution'), dict):
                        add(_daily_breadth(data['market_distribution']), '收盘', proof)
    return rows


def model_rows(results, *, include_stocks=True):
    docs = []
    remaining = MAX_MODEL_BYTES
    try:
        rows = ledger(results, include_stocks=include_stocks)
    except (ValueError, TypeError, AttributeError, KeyError, ArithmeticError, IndexError):
        # The control thread marks the answer as needing review when the
        # ledger cannot be formed. A malformed projection must not lose usage.
        return []
    for row in rows:
        line = ' '.join(str(s) for s in (row['id'], row['date'], row['stage'], row['label'], row['value']) if s)
        if row.get('coverage') and row['coverage'] not in STATUSES:
            line += '（覆盖未确认完整）'
        remaining -= len(line.encode()) + 4
        if remaining < 0:
            break
        docs.append(line)
    return docs
