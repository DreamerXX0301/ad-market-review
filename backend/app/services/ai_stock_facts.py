"""Bound per-turn equity references to the exact, already projected local evidence."""
from decimal import Decimal, ROUND_HALF_UP
import re

from app.core import digest
from app.services import ai_facts as facts


# Preserve the order of the four metrics emitted by _stock_quote, including
# when the spelling of a security differs between the tool request and reply.
METRICS = (
    ('close', '收盘价', 'CNY'), ('amount', '成交额', 'CNY'),
    ('volume', '成交量', '股'), ('change_pct', '涨跌幅', '%'),
)
PERIODS = {'D': '日K', 'W': '周K', 'M': '月K'}
PRICES = ('open', 'high', 'low', 'close')


def _price_fields(data):
    prices = {k: facts.number(data.get(k)) for k in PRICES}
    if any(p is None or p <= 0 for p in prices.values()):
        return {}
    if not (prices['low'] <= min(prices['open'], prices['close'])
            and max(prices['open'], prices['close']) <= prices['high']):
        return {}
    return {k: str(p) for k, p in prices.items()}


def _display(key, value):
    if key == 'change_pct':
        return facts.fixed(value, True) + '%'
    if key == 'amount' and value >= 100_000_000:
        return facts.fixed(value / 100_000_000) + '亿元'
    if key == 'volume':
        return facts.fixed(value / 10_000) + '万股' if value >= 10_000 else format(value, 'f') + '股'
    return facts.fixed(value) + '元'


def _values(row, identity, prefix, prices, keys, extra):
    for key, label, unit in METRICS:
        value = facts.number(row.get(key))
        if (key not in keys or value is None or key == 'close' and value <= 0
                or key in ('volume', 'amount') and value < 0):
            continue
        fields = {**identity, **extra, 'field': key, 'unit': unit, 'raw': str(value)}
        display = _display(key, value)
        if key == 'close' and prices:
            fields['prices'] = prices
            display += '，开/高/低 ' + '/'.join(facts.fixed(Decimal(prices[k])) for k in PRICES[:3]) + '元'
        yield prefix + label, display, fields


def _quote(result, item, data, identity, prefix):
    day, summary, proof = result['date'], result['summary'], item['evidence_id']
    if (summary.get('quote_available') is not True or summary.get('observation_phase') != 'completed_daily'
            or data.get('observation_phase') != 'completed_daily' or data.get('date') != day
            or item['dates'].get('trade_date') != day or summary.get('requested_date') != day):
        return
    # Compact tool replies carry their shared metadata in metric_defaults.
    defaults = summary.get('metric_defaults', {})
    units, valid = data['units'], set()
    metrics = result['metrics']
    if not isinstance(metrics, list) or len(metrics) != len(METRICS):
        return
    for metric, (key, _, unit) in zip(metrics, METRICS):
        if (metric.get('metric_id') != proof + ':' + key or metric.get('evidence_ids') != [proof]
                or metric.get('unit') != unit or units.get(key) != unit
                or metric.get('price_basis', defaults.get('price_basis')) != 'none'
                or metric.get('as_of', defaults.get('as_of')) != day
                or metric.get('dates', defaults.get('dates', {})).get('trade_date') != day
                or facts.number(metric.get('value')) != facts.number(data.get(key))):
            return
        valid.add(key)
    prices = _price_fields(data) if all(units.get(k) == 'CNY' for k in PRICES) else {}
    yield from _values(data, identity, prefix + '未复权日行情 · ', prices, valid, {})


def _trend(result, item, data, identity, prefix):
    day, summary, period = result['date'], result['summary'], data.get('period')
    bars, columns = data['bars'], data['bar_columns']
    if (period not in PERIODS or summary.get('period') != period
            or summary.get('price_basis') != 'none' or summary.get('instrument_id') != identity['symbol']
            or item['dates'].get('observation_date') != day or data.get('observation_date') != day
            or data.get('units') != {'price': 'CNY', 'volume': '股', 'amount': 'CNY'}
            or not isinstance(bars, list) or not 0 < len(bars) <= 60
            or not isinstance(columns, (list, tuple)) or len(set(columns)) != len(columns)
            or tuple(columns[:8]) != ('date', *PRICES, 'volume', 'amount', 'change_pct')
            or data.get('returned_bars') != len(bars) or not len(bars) <= data['requested_bars'] <= 60
            or any(not isinstance(bar, list) or len(bar) != len(columns) or not facts._day(bar[0]) for bar in bars)
            or any(a[0] >= b[0] for a, b in zip(bars, bars[1:])) or bars[-1][0] > day
            or data['first_bar_date'] != bars[0][0] or data['last_bar_date'] != bars[-1][0]):
        return
    # Only project actual bars. Never compute a period return from two
    # unadjusted endpoints, fill a missing day, or promote an unfinished bar.
    for index in (-1, 0) if len(bars) > 1 else (-1,):
        row = dict(zip(columns, bars[index]))
        note = '末根' if index == -1 else '首根'
        if period != 'D' and row.get('complete') is not True:
            note += '（完整性未确认）'
        label = prefix + '未复权' + PERIODS[period] + f' {len(bars)}根 · ' + note
        keys = {'close', 'volume', 'amount'} if index == -1 else {'close'}
        if period == 'D' and index == -1:
            keys.add('change_pct')
        extra = {'date': row['date'], 'period': period, 'observation_date': day}
        yield from _values(row, identity, label, _price_fields(row), keys, extra)
    indicators = data.get('recent_indicators') or []
    if indicators and indicators[-1].get('date') == bars[-1][0]:
        for key in ('ma5', 'ma10', 'ma20'):
            value = facts.number(indicators[-1].get(key))
            if value is not None and value > 0:
                yield (prefix + '未复权' + PERIODS[period] + ' ' + key.upper(), facts.fixed(value) + '元',
                       {**identity, 'field': key, 'period': period, 'unit': 'CNY', 'raw': str(value),
                        'date': bars[-1][0], 'observation_date': day})


def stock_rows(result):
    """Only accept the exact one-stock envelope. A research report is a different source."""
    try:
        kind = {'read_stock_quote': 'stock_quote', 'read_stock_trend': 'stock_trend'}[result['tool_name']]
        day, summary = result['date'], result['summary']
        item, = result['evidence']
        proof, data, instrument = item['evidence_id'], item['data'], summary['instrument']
        symbol = data['instrument_id']
        if (result.get('ok') is not True or result.get('state') not in ('available', 'partial')
                or not facts._day(day) or item['kind'] != kind or not item.get('source')
                or not result['source_bindings'].get('published_detail')
                or proof != 'read:' + day + ':' + digest(result['source_bindings'])[:8] + ':' + kind
                or summary.get('identity_state') != 'resolved' or data.get('price_basis') != 'none'
                or not re.fullmatch(r'[0-9]{6}\.(?:SH|SZ|BJ)', symbol) or symbol != instrument['instrument_id']
                or instrument.get('kind', 'stock') not in ('stock', 'equity', 'a_share', 'A')
                or data.get('name') != instrument.get('name')):
            return
        name = facts._label(data.get('name'))
        identity = {'kind': kind, 'symbol': symbol, 'name': name}
        project = _quote if kind == 'stock_quote' else _trend
        values = list(project(result, item, data, identity, f'{name} {symbol} '))
        if values:
            yield values, proof
    except (KeyError, ValueError, TypeError, AttributeError, IndexError, ArithmeticError):
        return


# Match explicit, adjacent readings only. A forecast, an inferred ratio or a
# separate sentence must not be treated as an observed raw quote.
_NUMBER = r'[+\-−]?[0-9]{1,18}(?:\.[0-9]{1,10})?'
_CLAIM = re.compile(
    r'(?P<field>收盘价?|开盘价?|最高价?|最低价?|成交额|成交量|涨跌幅|涨幅|跌幅|MA(?:5|10|20))'
    r'(?:为|是|约|约为|[:：]| )?(?P<value>' + _NUMBER + r')(?P<unit>万亿|亿|万)?(?P<base>元|股|%|％|手)$', re.I)
_OHL = re.compile(r'开盘价?/最高价?/最低价?[:：]?(' + _NUMBER + ')/(' + _NUMBER + ')/(' + _NUMBER + ')元$')
_FIELDS = {'收盘': 'close', '开盘': 'open', '最高': 'high', '最低': 'low', '成交额': 'amount',
           '成交量': 'volume', '涨跌幅': 'change_pct', '涨幅': 'change_pct', '跌幅': 'change_pct'}
_SCALE = {None: 1, '万': 10_000, '亿': 100_000_000, '万亿': 1_000_000_000_000}
_CODE = re.compile(r'(?<![\d.])([0-9]{6})(?:\.(SH|SZ|BJ))?(?!\d)', re.I)
_LITERAL_DATE = re.compile(r'(?<!\d)([0-9]{4}-[0-9]{2}-[0-9]{2})(?!\d)')


# An abbreviated Chinese month and day are comparable without guessing the
# year. A bare numeric ratio (e.g. 11/20) is not an explicit date.
_STOCK_DATE = re.compile(r'(?<![\d.])(?:(\d{4})[-年/](\d{1,2})[-月/]|(\d{1,2})月)(\d{1,2})(?!\d)日?')


def _equal(token, raw, scale=1):
    reported = Decimal(token.replace('−', '-'))
    actual = Decimal(raw) / scale
    # Coarse rounding is never permission to turn a nonzero figure into zero.
    if not reported and actual:
        return False
    return actual.quantize(Decimal(1).scaleb(reported.as_tuple().exponent), rounding=ROUND_HALF_UP) == reported


def _reading(clause, table_only=False):
    """Extract only an explicit reading directly before its reference."""
    # Preserve a token boundary between a six-digit ticker and a date
    # even when only a Markdown cell separator or whitespace divides them.
    spaced = re.sub(r'[\s*|`]+', ' ', clause).strip()
    compact = re.sub(r'(?<!\d) | (?!\d)', '', spaced)
    match = _CLAIM.search(compact) or _OHL.search(compact)
    if not match:
        return None
    prefix = compact[:match.start()]
    if table_only:
        if prefix not in ('', '当日', '同日', '本日', '日'):
            return None
    elif re.search(r'假设|如果|可能|预期|目标|明日|不代表|待核|若|预计|预测|参考|前日|昨日|前收|(?:周|月)均', prefix):
        return None
    return prefix, match


def check_claim(clause, fact, *, table_only=False):
    """True/False for explicit readings, None for prose we cannot adjudicate."""
    reading = _reading(clause, table_only)
    if not reading:
        return None
    prefix, match = reading
    symbols = {code + ('.' + suffix.upper() if suffix else '') for code, suffix in _CODE.findall(prefix)}
    dates = {f"{year or fact['date'][:4]}-{int(month or short_month):02}-{int(day):02}"
             for year, month, short_month, day in _STOCK_DATE.findall(prefix)}
    if len(symbols) > 1 or len(dates) > 1:
        return None
    if re.search('全市场|沪深两市|两市合计|全体样本|盘前样本', prefix):
        return False
    if symbols - {fact['symbol'], fact['symbol'][:6]} or dates - {fact['date']}:
        return False
    prices = fact.get('prices', {})
    if match.re == _OHL:
        return (fact['field'] == 'close' and bool(prices)
                and all(_equal(token, prices[key]) for token, key in zip(match.groups(), PRICES)))
    field, token, unit, base = match.groups()
    key = _FIELDS.get(field.rstrip('价'), field.lower())
    if key != fact['field'] and key not in prices:
        return False
    if base.replace('％', '%') != {'CNY': '元'}.get(fact['unit'], fact['unit']):
        return False
    if unit and key not in ('amount', 'volume'):
        return False
    if field == '跌幅' and not token.startswith(('-', '−', '+')):
        token = '-' + token
    return _equal(token, prices.get(key, fact['raw']), _SCALE[unit])


def check_citation(phrase, selected, names, alert):
    """A range is one source group. Check a direct reading against the group,
    without making the other referenced fields individually prove that value.
    """
    if selected and all(row['kind'] == 'amount' for row in selected):
        reading = _reading(phrase)
        if reading:
            prefix, match = reading
            if ('个股' in prefix or any(name in prefix for name in names) or _CODE.search(prefix)) and (
                    match.re == _OHL or match['field'] != '成交额'):
                alert('stock_quote', '个股价格、涨跌幅或成交量不能引用成交金额。', selected)
        return
    if not selected or any(row['kind'] not in ('stock_quote', 'stock_trend') for row in selected):
        return
    named = {name for name in names if name in phrase}
    for row in selected:
        matched = check_claim(phrase, row)
        if matched is None or matched and (not named or row['name'] in named):
            return
    alert('stock_quote', '所引个股的证券、日期、指标、数值或单位不符。', selected)


def archived_quote(text, context, current, reference):
    """Reconcile an unnumbered quote table only if every cell is provable.

    These IDs were not issued to the old model. Show that distinction in the
    read-only projection; never promote the original reply into trusted history.
    """
    old, page, results = context['answer_review'], context['page_anchor'], context['tool_results']
    day, rows = page['as_of'], current['facts']
    if (old.get('state') != 'conflict' or old['facts'] != [] or old['referenced_ids'] != []
            or len(old['issues']) != 1 or old['issues'][0].get('level') != 'conflict'
            or old['issues'][0].get('fact_ids') != [] or old['gap_count'] != current['gap_count']
            or current['issues'] or len(rows) != 4 or any(r['kind'] != 'stock_quote' for r in rows)
            or len({r['evidence_id'] for r in rows}) != 1 or not 1 <= len(results) <= 4
            or page['observation'].get('comparison_days') or page.get('market_stage')
            or page.get('instrument_id') not in (None, rows[0]['symbol'])):
        return None
    symbol, name = rows[0]['symbol'], rows[0]['name']
    if (not name or name not in text or not _CODE.search(text)
            or any(code != symbol[:6] or suffix and suffix.upper() != symbol[7:] for code, suffix in _CODE.findall(text))
            or set(_LITERAL_DATE.findall(text)) != {day}):
        return None
    if sum(r['tool_name'] == 'read_stock_quote' for r in results) != 1:
        return None
    for result in results:
        if result['tool_name'] == 'read_stock_quote':
            if (result['date'] != day or result['state'] != 'available' or result['gaps']
                    or not rows[0].get('prices')):
                return None
        elif (result['tool_name'] not in ('read_stock_research', 'read_stock_trend')
              or result['state'] not in ('unknown', 'not_read') or result['date'] not in (None, day)
              or result.get('metrics') != [] or result.get('evidence') != [] or not result.get('gaps')
              or result['summary'].get('requested_instrument') not in (None, symbol, symbol[:6], name)
              or (result['summary'].get('observation') or {}).get('through') not in (None, day)):
            return None
    by_id = {r['id']: r for r in rows}
    # Require the original labels, quantities, units and the metric order.
    # Do not invent a source for an arbitrary ID or a sentence outside the table.
    found = set()
    for line in text.splitlines():
        if not re.search(r'(?<![A-Za-z0-9])F[0-9]', line):
            continue
        match = reference.search(line)
        if (not match or match[1] not in by_id or line[match.end():].strip(' *|') or '|' not in line
                or check_claim(line[:match.start()], by_id[match[1]], table_only=True) is not True):
            return None
        if not _OHL.search(re.sub(r'[\s*|`]', '', line[:match.start()])):
            found.add(match[1])
    if found != set(by_id) or current['referenced_ids'] != sorted(found):
        return None
    return {'policy': 'stock-quote-recheck-v1', 'state': 'limited', 'facts': rows,
            'referenced_ids': current['referenced_ids']}
