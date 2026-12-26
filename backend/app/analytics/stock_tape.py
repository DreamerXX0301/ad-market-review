"""Reconcile public stock observations against retained, unadjusted daily quotes."""
from datetime import date
from itertools import groupby
import math
import re
from urllib.parse import parse_qs, urlsplit

from app.adapters.stock_tape import LIMITS
from app.analytics.adjustments import action_plan

OHLC = ('open', 'high', 'low', 'close')
CHIP_DAYS = 210
DETAIL_FORMAT = 'eastmoney-minute-detail-v1'
ROLLING_FORMAT = 'eastmoney-closed-trends-v1'


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        n = float(value)
    except (ValueError, OverflowError):
        return None
    return n if math.isfinite(n) else None


def _raw_ok(row):
    if not row or row.get('price_basis') != 'none':
        return False
    if any(not isinstance(row.get(key), (int, float)) or (_number(row[key]) or 0) <= 0
           for key in (*OHLC, 'volume', 'amount')):
        return False
    return (row['low'] <= min(row['open'], row['close'])
            and row['high'] >= max(row['open'], row['close']))


def _rows(body, symbol, field, *, capacity=None):
    data = (body.get('data') if isinstance(body, dict) and type(body.get('rc')) is int
            and body['rc'] == 0 else None)
    line = field == 'intraday'
    key = 'trends' if line else 'klines'
    if not isinstance(data, dict) or not data.get(key):
        raise ValueError('东方财富未返回该窗口的行情，可能超出来源的滚动历史')
    if (data.get('code') != symbol[:6] or type(data.get('market')) is not int
            or data['market'] != int(symbol.endswith('.SH'))):
        raise ValueError('返回的证券代码或交易市场不符')
    lines = data[key]
    if not isinstance(lines, list) or len(lines) > LIMITS[field][1]:
        raise ValueError('返回条数或结构超出本次请求范围')
    if line:
        # A rolling feed can count the full capacity of its open last day.
        # The only callers that supply this bound also verify the exact
        # session prefix. Stored rows always require the actual count.
        total = data.get('trendsTotal')
        partial = capacity is not None and total == capacity and capacity - 241 < len(lines) < capacity
        if type(total) is not int or (total != len(lines) and not partial):
            raise ValueError('返回条数或结构超出本次请求范围')
    last = ''
    daily = field == 'chips'
    result = []
    for item in lines:
        cells = item.split(',') if isinstance(item, str) else []
        if len(cells) != (8 if line else 11) or not re.fullmatch(
                r'\d{4}-\d{2}-\d{2}' + ('' if daily else r' \d{2}:\d{2}'), cells[0]):
            raise ValueError('行情行格式或时间格式不符')
        stamp = cells[0]
        if stamp <= last:
            raise ValueError('行情时点重复或倒序')
        last = stamp
        o, c, h, low, hands, amount = map(_number, cells[1:7])
        # Older trend points have no reported open (often f52=0). A trend
        # is independent evidence and can never be promoted to OHLC bars.
        if line:
            o = None
        if (None in (c, h, low, hands, amount) or not 0 < low <= c <= h
                or (not line and (o is None or not low <= o <= h))
                or hands < 0 or not hands.is_integer() or amount < 0
                or hands > 10**11 or h > 10**6 or amount > 10**15):
            raise ValueError('行情价格、成交手数或成交额不符合原价口径')
        row = {'date': stamp[:10], 'open': o, 'high': h, 'low': low, 'close': c,
               'volume': int(hands) * 100, 'amount': amount}
        if daily:
            row['turnover_pct'] = _number(cells[10])
        else:
            row['time'] = stamp[11:]
        result.append(row)
    return result


def slots(step):
    return [f'{minute // 60:02d}:{minute % 60:02d}'
            for start in (570, 780) for minute in range(start + step, start + 121, step)]


def _matches(prices, raw):
    return all(abs(raw[key] - prices[key]) < 1e-6 for key in OHLC)


def _minute_day(rows, raw, step, *, line=False):
    expected = (['09:30'] if line else []) + slots(step)
    if [r['time'] for r in rows] != expected:
        raise ValueError(f'{step} 分钟时段缺失或错位，未补点（{len(rows)}/{len(expected)}）')
    return _reconcile_minutes(rows, raw, line=line)


def _reconcile_minutes(rows, raw, *, line=False):
    if not _raw_ok(raw):
        raise ValueError('缺少可比的本地未复权日行情')
    prices = {'open': rows[0]['close' if line else 'open'], 'close': rows[-1]['close'],
              'high': max(q['high'] for q in rows), 'low': min(q['low'] for q in rows)}
    if not _matches(prices, raw):
        raise ValueError('分钟汇总的开高低收与本地日线不一致')
    total_shares = sum(r['volume'] for r in rows)
    total_amount = math.fsum(r['amount'] for r in rows)
    # A single corrupted lot/amount can hide in otherwise matching daily
    # totals. Permit one rounded lot and a small provider breakdown difference.
    if (total_shares <= 0 or total_amount <= 0
            or any(max(r['amount'] / r['high'] - r['volume'],
                       r['volume'] - r['amount'] / r['low']) > max(100, r['volume'] * .005)
                   for r in rows)):
        raise ValueError('分钟成交手数、成交额与价格范围不一致')
    shares = total_shares - raw['volume']
    amount = round(total_amount - raw['amount'], 2)
    # The public feed rounds each bar to whole lots. Some native five-minute
    # bars include different trade breakdowns. Keep both deltas visible.
    if (abs(shares) > min(raw['volume'] * .05, max(len(rows) * 100, raw['volume'] * .005))
            or abs(amount) > max(2 * len(rows), raw['amount'] * .005)):
        raise ValueError('分钟累计股数或金额超出与日线对账的容差')
    return {'date': raw['date'], 'bars': [{k: v for k, v in r.items() if k != 'date'} for r in rows],
            'volume_delta': shares, 'amount_delta': amount, 'ohlc_match': True, 'line_only': line}


def _baostock_minutes(body, symbol):
    """Do not convert shares from BaoStock to rounded Eastmoney lots."""
    from app.adapters.baostock_public import MINUTE_FIELDS
    code = symbol[-2:].lower() + '.' + symbol[:6]
    if not isinstance(body, list) or not 0 < len(body) <= LIMITS['m5'][1]:
        raise ValueError('BaoStock 5 分钟窗口为空或长度异常')
    result, last = [], ''
    for cells in body:
        if (not isinstance(cells, list) or len(cells) != len(MINUTE_FIELDS)
                or cells[2] != code or cells[-1] != '3'
                or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', cells[0])
                or not re.fullmatch(r'[0-9]{12}00000', cells[1])
                or cells[1][:8] != cells[0].replace('-', '') or cells[1] <= last):
            raise ValueError('BaoStock 5 分钟日期、证券、次序或复权口径不符')
        last = cells[1]
        o, h, low, c, volume, amount = map(_number, cells[3:9])
        if (None in (o, h, low, c, volume, amount)
                or not 0 < low <= min(o, c) <= max(o, c) <= h <= 10**6
                or not volume.is_integer() or not 0 <= volume <= 10**13 or not 0 <= amount <= 10**15):
            raise ValueError('BaoStock 5 分钟原价或量额异常')
        result.append(dict(date=cells[0], time=last[8:10] + ':' + last[10:12],
                           open=o, high=h, low=low, close=c, volume=int(volume), amount=amount))
    return result


def minute_detail(body, symbol, day, raw):
    """Read OHLC, volume and amount independently from an archived response.

    The same endpoint also carries historical lines with f52=0. They can
    never supply a candle. No open is inferred from a prior close or tick.
    """
    if not raw or raw.get('instrument_id') != symbol or raw.get('date') != day:
        raise ValueError('逐分钟明细与本地报价身份不符')
    rows = _rows(body, symbol, 'intraday')
    if rows[-1]['date'] != day or body.get('format') == ROLLING_FORMAT:
        raise ValueError('原件末日与逐分钟明细日期不符')
    selected = []
    for row, source in zip(rows, body['data']['trends'], strict=True):
        if row['date'] != day:
            continue
        opening = _number(source.split(',')[1])
        if opening is None or not row['low'] <= opening <= row['high']:
            raise ValueError('缺少真实逐分钟开盘价或开盘价超出当分钟范围')
        selected.append({**row, 'open': opening})
    # Check each source minute and the full daily totals before combining
    # the opening auction and the first continuous minute into the 09:31 bar.
    _minute_day(selected, raw, 1, line=True)
    auction, first = selected[:2]
    if (len({auction[k] for k in OHLC}) != 1 or auction['open'] != raw['open']
            or auction['volume'] <= 0 or auction['amount'] <= 0):
        raise ValueError('开盘竞价价格与日线不符')
    merged = {
        **first, 'open': auction['open'],
        'high': max(auction['high'], first['high']), 'low': min(auction['low'], first['low']),
        'volume': auction['volume'] + first['volume'],
        'amount': math.fsum((auction['amount'], first['amount'])),
    }
    verified = _minute_day([merged, *selected[2:]], raw, 1)
    return {**verified, 'format': DETAIL_FORMAT}


def _sina_minutes(body, symbol, *, single=None, study=False, trailing=False):
    from app.adapters.stock_extended import SOURCE, spec

    dates, query, rows = body['dates'], body['query'], body['rows']
    if (body['source'] != SOURCE or query != spec(symbol, query['datalen'], single=single is not None,
                                                  study=study, trailing=trailing)
            or single is not None and dates != [single]
            or not re.fullmatch('[a-f0-9]{64}', body['response_sha256'])
            or not isinstance(dates, list) or sorted(set(dates)) != dates
            or len(dates) * 48 > query['datalen'] or not isinstance(rows, list)
            or not 0 < len(rows) <= len(dates) * 48):
        raise ValueError('新浪财经 5 分钟股票或窗口不符')
    return _sina_rows(rows, dates, 5)


def _sina_rows(rows, dates, step):
    result, last = [], ''
    for row in rows:
        stamp = row['day']
        if (not re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00', stamp)
                or stamp[:10] not in dates or stamp <= last):
            raise ValueError(f'新浪财经 {step} 分钟时点不符')
        last = stamp
        o, h, low, c, volume, amount = (_number(row[k]) for k in (*OHLC, 'volume', 'amount'))
        if (None in (o, h, low, c, volume, amount)
                or not 0 < low <= min(o, c) <= max(o, c) <= h <= 10**6
                or not volume.is_integer() or not 0 <= volume <= 10**13 or not 0 <= amount <= 10**15):
            raise ValueError(f'新浪财经 {step} 分钟原价或量额异常')
        result.append(dict(date=stamp[:10], time=stamp[11:16], open=o, high=h, low=low, close=c,
                           volume=int(volume), amount=amount))
    return result


def minute_window(body, symbol, day, field, daily, calendar, *, anchor=None, first=None, baostock=False,
                  sina=False, single=False, study=False, trailing=False):
    if (baostock or sina) and (field != 'm5' or not symbol.endswith(('.SH', '.SZ')) or baostock and sina):
        raise ValueError('仅沪深 5 分钟支持该来源')
    if study:
        from app.adapters.stock_extended import STUDY_DAYS
        if not sina or single or not set(body['dates']) <= set(calendar[-STUDY_DAYS:]):
            raise ValueError('指标历史日期不在预热范围内')
    if sina:
        rows = _sina_minutes(body, symbol, single=day if single else None, study=study, trailing=trailing)
    else:
        rows = _baostock_minutes(body, symbol) if baostock else _rows(body, symbol, field)
    step = LIMITS[field][0]
    line = field == 'intraday'
    # The point endpoint has a rolling date range and no end-date parameter.
    # Filter by the exact retained session. Ignore its latest preClose field.
    ceiling = anchor or day
    if not line and (any(row['date'] > ceiling for row in rows)
                     or (step == 1 and (ceiling != day or rows[0]['date'] != day))):
        raise ValueError(f'来源实际返回 {rows[-1]["date"]}，与观察日 {day} 不符，未采用')
    accepted, rejected = [], []
    limit = {'intraday': 5, 'm1': 1, 'm5': 20}[field]
    days = set(body['dates']) if study else set(calendar[-limit:])
    received = set()
    for stamp, group in groupby(rows, lambda r: r['date']):
        if stamp not in days or stamp > ceiling or (first and stamp < first):
            continue
        received.add(stamp)
        try:
            raw = daily.get(stamp)
            if raw and (raw.get('date') != stamp or raw.get('instrument_id') != symbol):
                raise ValueError('本地原价日期或证券身份不符')
            result = _minute_day(list(group), raw, step, line=line)
        except ValueError as error:
            rejected.append({'date': stamp, 'reason': str(error)})
            continue
        result['previous_close'] = previous_close(symbol, stamp, daily, calendar)
        accepted.append(result)
    if not accepted:
        raise ValueError(rejected[-1]['reason'] if rejected else '指定窗口没有可核验的分钟线')
    rejected.extend({'date': missing, 'reason': '未留存该日完整分钟柱'}
                    for missing in sorted(days - received))
    rejected.sort(key=lambda r: r['date'])
    complete = accepted[-1]['date'] == day and not rejected
    return {'available': True, 'complete': complete, 'sessions': accepted, 'line_only': line,
            'rejected': rejected, 'step': step, 'price_basis': 'none',
            'reason': None if complete else f'已核验 {len(accepted)}/{len(days)} 日，请按实际留存日期查看'}


def previous_close(symbol, stamp, daily, calendar):
    i = calendar.index(stamp)
    raw = daily[stamp]
    previous = daily.get(calendar[i - 1]) if i else None
    return previous['close'] if (
        _raw_ok(previous) and previous.get('instrument_id') == symbol
        and previous.get('date') == calendar[i - 1]
        and raw.get('corporate_action_coverage_known') is True
        and raw.get('corporate_action') is False
    ) else None


def rate_matches(raw, row):
    return (_raw_ok(raw) and row and row.get('date') == raw.get('date')
            and all(_number(row.get(k)) is not None for k in (*OHLC, 'volume', 'amount'))
            and row['volume'] > 0 and float(row['volume']).is_integer() and row['amount'] > 0
            and _matches(row, raw) and abs(raw['volume'] - row['volume']) <= 50
            and abs(raw['amount'] - row['amount']) <= max(1, raw['amount'] * 1e-6))


def needs_turnover(day):
    """The source gap flag survives changes in display text. Retain old cached rows."""
    if day.get('suspended') is True:
        return False
    if 'needs_turnover' in day:
        return day['needs_turnover'] is True
    return '换手' in (day.get('reason') or '')


def chip_dates(calendar, suspended):
    """Only confirmed halts release a slot. Unexplained gaps must stay in the sample."""
    if not calendar or calendar[-1] in suspended:
        return []  # Never label an earlier close as a suspended cursor's price.
    return [d for d in calendar[-LIMITS['chips'][1]:] if d not in suspended][-CHIP_DAYS:]


def suspended_dates(rows):
    return {row['date'] for row in rows if row.get('suspended') is True}


def _rate_issue(raw, row, symbol, event_days):
    if not _raw_ok(raw) or raw.get('instrument_id') != symbol:
        return '本地未复权报价、量额或证券身份不足', False
    if (raw.get('corporate_action_coverage_known') is not True
            or raw.get('corporate_action') is not (raw['date'] in event_days)):
        return '公司行动覆盖或除权事件未核实', False
    if not row:
        return '无来源换手率', True
    if not rate_matches(raw, row):
        return '换手率对应的原价、股数或成交额与本地日线不符', True
    if row['turnover_pct'] is None or not 0 <= row['turnover_pct'] <= 100:
        return '来源换手率无效或超出模型范围', True
    if not raw['low'] - 1e-6 <= raw['amount'] / raw['volume'] <= raw['high'] + 1e-6:
        return '成交均价在当日价格区间外', False
    return None, False


def _baostock_rates(body, symbol, first, day):
    from app.adapters.baostock_public import DAY_FIELDS
    from app.analytics.stock_turnover import halt_record

    if (not isinstance(body, list) or not 0 < len(body) <= LIMITS['chips'][1]
            or not symbol.endswith(('.SH', '.SZ')) or not first):
        raise ValueError('BaoStock 个股换手窗口无效')
    expected = symbol[-2:].lower() + '.' + symbol[:6]
    rates, previous = {}, ''
    for cells in body:
        if (not isinstance(cells, list) or len(cells) != len(DAY_FIELDS)
                or any(not isinstance(c, str) or len(c) > 48 for c in cells)
                or cells[1] != expected or cells[8] != '3' or cells[10] not in ('0', '1')
                or not first <= cells[0] <= day or cells[0] <= previous
                or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', cells[0])):
            raise ValueError('BaoStock 换手证券、日期或复权口径不符')
        previous = cells[0]
        if cells[10] == '1':
            row = dict(zip((*OHLC, 'volume', 'amount'), map(_number, cells[2:8]), strict=True))
            rates[previous] = dict(row, date=previous, turnover_pct=_number(cells[9]))
        elif halt_record(dict(zip(DAY_FIELDS, cells, strict=True))):
            rates[previous] = dict(date=previous, suspended=True, source='BaoStock')
    return rates


def rate_rows(body, symbol, day, *, baostock=False, first=None):
    if baostock:
        return _baostock_rates(body, symbol, first, day)
    rows = _rows(body, symbol, 'chips')
    if rows[-1]['date'] > day:
        raise ValueError('日换手率窗口含观察日之后的记录')
    return {r['date']: r for r in rows}


def rate_window(body, symbol, day, daily, calendar, actions, *, baostock=False, window=None,
                suspensions=None):
    first, last = (window[:2] if window else (None, day))
    rows = rate_rows(body, symbol, last, baostock=baostock, first=first)
    if first:
        rows = {d: r for d, r in rows.items() if d >= first}
    return rate_days(rows, symbol, day, daily, calendar, actions, suspensions=suspensions)


def _untraded(raw, symbol, stamp):
    return raw is None or (
        raw.get('instrument_id') == symbol and raw.get('date') == stamp and raw.get('price_basis') == 'none'
        and _number(raw.get('volume')) == _number(raw.get('amount')) == 0
        and raw.get('corporate_action_coverage_known') is True and raw.get('corporate_action') is False
        and len({_number(raw.get(k)) for k in OHLC}) == 1 and _number(raw.get('close')) is not None
    )


def rate_days(rates, symbol, day, daily, calendar, actions, *, suspensions=None, keep_halts=False):
    window = calendar[-LIMITS['chips'][1]:]
    # Keep one prior close for the first action. Ignore events preceding the
    # window and isolate unresolved actions only where they affect a cursor.
    plan = action_plan([daily[d] for d in calendar[-421:] if d in daily],
                       actions, day, calendar)
    events = {e['date']: e for e in plan['events']}
    if any(q.get('date') is None for q in plan['quarantined']):
        raise ValueError('除权日期无法定位，暂不能测算')
    invalid = {q['date'] for q in plan['quarantined']}
    action_dates = invalid | events.keys() | set(plan['before_window_ignored'])
    suspensions = suspensions or {}
    result = []
    for stamp in window:
        raw, row = daily.get(stamp), rates.get(stamp)
        halt = suspensions.get(stamp)
        if row and row.get('suspended') is True:
            halt, row = row, None
        if halt and stamp not in action_dates and row is None and _untraded(raw, symbol, stamp):
            result.append({'date': stamp, 'suspended': True, 'source': halt['source'],
                           **{k: halt[k] for k in ('sha256', 'source_url') if k in halt},
                           'reason': '已核实全天停牌', 'needs_turnover': False})
            continue
        reason, missing = _rate_issue(raw, row, symbol, events)
        if halt:
            reason, missing = '停牌记录与行情或公司行动不一致，待核验', False
        if stamp in invalid:
            reason, missing = '公司行动无法核验', False
        if reason:
            result.append({'date': stamp, 'reason': reason, 'needs_turnover': missing})
            continue
        record = {'date': stamp, 'low': raw['low'], 'high': raw['high'], 'close': raw['close'],
                  'vwap': raw['amount'] / raw['volume'], 'turnover_pct': row['turnover_pct']}
        if row.get('source'):
            record['source'] = row['source']
        if row.get('confirmed_by'):
            record['confirmed_by'] = row['confirmed_by']
        if stamp in events:
            e = events[stamp]
            record['action'] = {'offset': e['rights_price'] * e['rights'] - e['cash'],
                                'divisor': 1 + e['bonus'] + e['rights']}
        result.append(record)
    suspended = suspended_dates(result)
    selected = chip_dates(window, suspended)
    usable = {r['date'] for r in result if 'reason' not in r}
    valid = len(usable.intersection(selected))
    skipped = sum(d >= selected[0] for d in suspended) if len(selected) == CHIP_DAYS else len(suspended)
    # A cold local read can already explain the halt before the first rate
    # is fetched. Do not accept a new rate object on that evidence alone.
    if not usable and not (keep_halts and suspended):
        raise ValueError('逐日换手未能与本地日线对账。' + result[-1]['reason'])
    return {'available': bool(usable), 'complete': valid == CHIP_DAYS, 'days': result,
            'needed': CHIP_DAYS, 'verified': valid,
            'skipped_suspensions': skipped if selected else 0,
            'window_start': selected[0] if selected else None,
            'reason': ('选中日全天停牌，无法测算当日筹码' if day in suspended else
                       None if valid == CHIP_DAYS else f'光标末日有 {valid}/{CHIP_DAYS} 个可核验交易日')}


def notice_window(body, symbol, spec):
    if not isinstance(body, dict) or not isinstance(body.get('items'), list):
        raise ValueError('巨潮公告缺少列表')
    coverage = body.get('coverage') or {}
    if not isinstance(coverage, dict):
        raise ValueError('巨潮公告缺少覆盖回执')
    items, seen = [], set()
    for row in body['items']:
        key = row.get('announcement_id') if isinstance(row, dict) else None
        if (not isinstance(key, str) or not re.fullmatch('[0-9]{1,30}', key) or key in seen
                or row.get('instrument_id') != symbol
                or not isinstance(row.get('title'), str) or not row['title'].strip()
                or row.get('source') != 'cninfo' or row.get('official_document') is not True
                or not isinstance(row.get('url'), str)
                or not row['url'].startswith('https://www.cninfo.com.cn/new/disclosure/detail?')
                or urlsplit(row['url']).netloc != 'www.cninfo.com.cn'
                or not isinstance(row.get('published_date'), str)
                or not spec['start'] <= row['published_date'] <= spec['end']
                or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', row['published_date'])
                or date.fromisoformat(row['published_date']).isoformat() != row['published_date']):
            raise ValueError('公告证券、日期或原文地址未通过核验')
        query = parse_qs(urlsplit(row['url']).query, keep_blank_values=True)
        if (query.get('stockCode') != [symbol[:6]] or query.get('announcementId') != [key]
                or query.get('announcementTime') != [row['published_date']]):
            raise ValueError('巨潮公告原文地址的证券、日期或公告编号不符')
        seen.add(key)
        items.append({k: row[k] for k in ('title', 'published_date', 'url', 'announcement_id')})
    if (len(items) > 60 or coverage.get('accepted_count') != len(items)
            or coverage.get('requested_start') != spec['start'] or coverage.get('requested_end') != spec['end']):
        raise ValueError('公告份数或日期范围未通过核验')
    complete = coverage.get('complete') is True
    return {'items': items, 'available': True, 'complete': complete, 'start': spec['start'],
            'end': spec['end'], 'reason': None if complete else '公告分页不完整，仅列出已核验的公告'}
