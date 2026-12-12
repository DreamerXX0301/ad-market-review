"""Bounded index projection for the desk. A close archive has its own identity."""
from math import isfinite

from fastapi import HTTPException

from app.analytics.chart_indicators import forming_period_indicators
from app.analytics.chart_session_distance import attach_chart_session_distance
from app.analytics.market import INDEX_NAMES, period_chart_bars
from app.core import connect, json_clean, now_ms
from app.services import market_service

QUOTES = ('close', 'change_pct', 'amount', 'amount_change', 'amount_previous_date',
          'amount_change_reason', 'source')
BAR_FIELDS = ('date', 'open', 'high', 'low', 'close', 'amount', 'change_pct',
              'ma5', 'ma10', 'ma20', 'ma30', 'ma60', 'ma250', 'macd_dif', 'macd_dea',
              'macd_hist', 'complete',
              'week_closed', 'month_closed', 'missing_market_sessions_before',
              'raw_open', 'raw_high', 'raw_low', 'raw_close',
              'volume', 'chart_high_change_pct', 'chart_low_change_pct',
              'chart_extreme_change_reference_date', 'chart_extreme_change_period',
              'price_continuity', 'corporate_action', 'corporate_action_coverage_known',
              'trading_days_to_as_of')


def _chart_tail(plotted, calendar, day):
    # Use the retained market calendar, including sessions without quotations.
    bars = [{key: row[key] for key in BAR_FIELDS if key in row} for row in plotted[-250:]]
    return attach_chart_session_distance({'bars': bars, 'as_of': day}, calendar)



def _close_id(day):
    # A historical close is not necessarily the current published head. Read
    # only its locator. The review reader reopens and verifies the full proof.
    from app.services.intraday_mainline import VERSION
    from app.services.intraday_mainline_sources import local_time
    with connect() as conn:
        row = conn.execute(
            """SELECT source_id,available_at,recorded_at_ms FROM intraday_mainline_frame
               WHERE version=? AND trade_date=? AND slot='close'""", (VERSION, day),
        ).fetchone()
    if row and row['source_id']:
        try:
            when = local_time(row['available_at'])
            if when.date().isoformat() == day and max(when.timestamp() * 1000, row['recorded_at_ms']) <= now_ms():
                return row['source_id']
        except (ValueError, TypeError, OverflowError):
            pass
    return None


def _valid_price(value):
    return isinstance(value, (float, int)) and not isinstance(value, bool) and isfinite(value) and value > 0


def _card(symbol, name, rows, quote, sessions):
    closes = {}
    for row in rows:
        key = row['date']
        value = row.get('close')
        closes[key] = value if key not in closes and _valid_price(value) else None
    day = sessions[-1]
    exact = (quote.get('date') == day and closes.get(day) is not None
             and quote.get('close') == closes[day])
    return {
        'instrument_id': symbol, 'name': name, 'date': day,
        **{key: quote.get(key) if exact else None for key in QUOTES},
        'reason': None if exact else '指定交易日缺少唯一可核验的指数报价',
        'trend': [{'date': dt, 'close': closes.get(dt)} for dt in sessions],
    }


def read(date, instrument_id, period):
    if instrument_id not in INDEX_NAMES or period not in ('D', 'W', 'M') or not date:
        raise HTTPException(422, '请选择已发布交易日、工作台指数和日、周或月周期')
    market, status, day = market_service.context(date)
    calendar = market.calendar()
    sessions = [dt for dt in calendar if dt <= day][-24:]
    if not sessions or sessions[-1] != day or calendar != sorted(set(calendar)):
        raise HTTPException(409, '指数交易日历无法核验，请刷新行情')
    reference = market.reference().get('indices', {})
    quotes = {row['instrument_id']: row for row in market.index_quotes(day)}
    indices, daily = [], []
    for symbol, name in INDEX_NAMES.items():
        rows = sorted((dict(r) for r in reference.get(symbol, []) if r['date'] <= day),
                      key=lambda row: row['date'])
        indices.append(_card(symbol, name, rows, quotes.get(symbol, {}), sessions))
        if symbol == instrument_id:
            daily = rows

    plotted, preview, reason = [], None, None
    continuity = 'quotes' if period == 'D' else 'market_sessions'
    if not daily:
        reason = '所选日期及之前没有已留存的指数价格'
    elif len({r['date'] for r in daily}) != len(daily):
        reason = '指数历史存在重复报价日期，无法绘制'
    else:
        rows, plotted, continuity = period_chart_bars(daily, calendar, day, period, continuity)
        preview = forming_period_indicators(rows, daily, calendar, day, period)
        if daily[-1]['date'] != day:
            reason = '所选交易日没有指数报价，图表仅显示此前实际留存的行情'
    if market.status().get('snapshot_id') != status['snapshot_id']:
        raise HTTPException(409, '行情已更新，请重新读取指数')
    return json_clean({
        'version': 'market-desk-v1', 'date': day, 'snapshot_id': status['snapshot_id'],
        'instrument_id': instrument_id, 'period': period, 'price_basis': 'none',
        'price_unit': '点', 'amount_unit': 'CNY', 'indicator_continuity': continuity,
        **_chart_tail(plotted, calendar, day), 'volume_unit': '股',
        'provisional_indicators': preview, 'reason': reason,
        'indices': indices, 'review_snapshot_id': _close_id(day),
    })


def _board_members(market, status, day, reference, document, items):
    """Only enrich selected index codes, never rank by constituent returns."""
    if not items:
        return
    local, coverage = market_service.resolve_reference('sectors', day, status, reference)
    if not coverage.get('selected_date_available') or coverage.get('source_snapshot_day') != day:
        return
    codes = {item['topic_code'] for item in items if item.get('topic_code')}
    topics = [topic for topic in local.get('topics', []) if topic.get('topic_code') in codes]
    # Never join through a reused code or an ambiguous identity.
    from collections import Counter
    identities = Counter(topic.get('topic_id') for topic in local.get('topics', []))
    code_counts = Counter(topic.get('topic_code') for topic in topics)
    topics = [topic for topic in topics if code_counts[topic['topic_code']] == 1
              and topic.get('topic_id') and identities[topic['topic_id']] == 1]
    if not topics:
        return
    try:
        quotes, _ = market.session_quotes(day, event_flags=True)
    except (KeyError, ValueError, OSError):
        # Without a proven quote frame, provider prices remain usable on their own.
        return
    if not quotes:
        return
    events = market_service.dated_events({**reference, '_supplement': document}, day)
    limit_ids = {v['thscode'] for v in events.get('limitup', []) if v.get('thscode')}
    indexed = {r['instrument_id']: (dict(r, limit_up=True) if r['instrument_id'] in limit_ids else r)
               for r in quotes if r.get('date') == day}
    selected = {**local, 'topics': topics}
    details = market_service.sector_view(day, reference, indexed, selected, coverage, {'items': items})
    by_code = {r['topic_code']: r for r in details['items'] if r.get('topic_code')}
    for row in items:
        member = by_code.get(row['topic_code'])
        if (not member or not member.get('members_available') or member.get('membership_snapshot_day') != day
                or member.get('membership_match_type') != 'source_topic_id'
                or member.get('membership_topic_id') != row.get('topic_id')
                or not member.get('membership_observed_date') or member['membership_observed_date'] > day):
            continue
        row.update({key: member.get(key) for key in
                    ('member_count', 'observed_count', 'up_count', 'limit_up_count', 'members_available',
                     'members_complete', 'member_quote_coverage_complete', 'membership_observed_date',
                     'membership_snapshot_day', 'source_snapshot_id', 'membership_topic_id', 'membership_match_type')})


@market_service.supplement_reader
def sectors(date, *, members=False):
    """Source index prices are independent of optional exact-day breadth."""
    if not date:
        raise HTTPException(422, '请选择已发布交易日')
    market, status, day = market_service.context(date)
    document = market_service.load_supplement(
        status['snapshot_id'], dates=(day,),
        fields=market_service._SECTOR_SUPPLEMENT_FIELDS if members else ('sector_index_history',),
    )
    prices = market_service.sector_prices_for_date(document, day)
    rows = [r for r in prices['items'] if r.get('quote_date') == day]
    # Older publications may also carry verified same-day provider quotes.
    # Only consult their selected-day reference when this generation has them.
    reference = market.reference()
    if (reference.get('sectors_snapshot_date_semantics') == 'verified_trade_date'
            and reference.get('sectors_snapshot_trade_date') == day):
        local, coverage = market_service.resolve_reference('sectors', day, status, reference)
        view = market_service.sector_view(day, reference, {}, local, coverage, prices)
        rows = [r for r in view['items'] if r.get('quote_basis') == 'provider_index'
                and r.get('quote_date') == day and market_service.number(r.get('change_pct'))]
    fields = ('topic_id', 'topic_code', 'name', 'kind', 'change_pct', 'amount', 'amount_reason', 'quote_date')
    if members:
        fields += ('close',)
    items = []
    for kind in ('concept', 'industry'):
        ranked = sorted((r for r in rows if r['kind'] == kind), key=lambda r: r['change_pct'], reverse=True)
        for row in ranked[:10]:
            items.append({**{key: row.get(key) for key in fields}, 'quote_basis': 'provider_index',
                          'quote_source': row.get('source') or row.get('quote_source'),
                          'member_lookup': {'topic_id': row.get('topic_id'), 'kind': kind}})
    if members:
        _board_members(market, status, day, reference, document, items)
    if market.status().get('snapshot_id') != status['snapshot_id']:
        raise HTTPException(409, '行情已更新，请重新读取板块')
    return json_clean({
        'version': 'market-desk-sectors-v1', 'snapshot_id': status['snapshot_id'], 'date': day,
        'amount_unit': 'CNY', 'items': items,
        'reason': None if items else document.get('failure_reason') or prices.get('unavailable_reason')
                  or '所选日没有已核验的来源板块指数',
    })


def _quote_check(rows, master, day):
    """Use a set difference, never an inferred suspension or a net row count.

    Price coverage is restricted to the known listed universe. Comparability
    is checked for every actual bar, including prices outside that universe.
    """
    expected = {key for key, row in master.items() if row.get('kind') == 'stock'
                and row.get('instrument_id') == key and row.get('list_date') and row['list_date'] <= day
                and (not row.get('end_date') or row['end_date'] >= day)}
    by_id = {r['instrument_id']: r for r in rows}
    if not expected or len(by_id) != len(rows) or any(r.get('date') != day for r in rows):
        return None
    absent = expected - by_id.keys()
    unmatched = by_id.keys() - expected
    issues = []
    def append(code, reason):
        record = by_id.get(code) or master.get(code, {})
        issues.append(dict(instrument_id=code, name=record.get('name') or code, reason=reason))
    for code in sorted(absent):
        append(code, 'no_quote')
    for code in sorted(unmatched):
        append(code, 'outside')
    unavailable = 0
    for code, row in sorted(by_id.items()):
        if not market_service.number(row.get('change_pct')):
            unavailable += 1
            append(code, row.get('change_reason') or 'not_comparable')
    return {'expected': len(expected), 'matched': len(expected) - len(absent),
            'missing': len(absent), 'outside': len(unmatched), 'unavailable': unavailable,
            'issues': issues[:200], 'omitted': max(0, len(issues) - 200)}


@market_service.supplement_reader
def summary(date, *, explain=False):
    """The first viewport has no need for historical ladder or membership joins."""
    from app.analytics.amount_rank import ranked_amount_rows
    from app.services.market_amount import amount_change_metadata

    if not date:
        raise HTTPException(422, '请选择已发布交易日')
    market, status, day = market_service.context(date)
    try:
        rows, totals = market.session_quotes(day, explain_changes=True) if explain else market.session_quotes(day)
    except (KeyError, ValueError, OSError) as exc:
        raise HTTPException(409, '所选交易日的日行情证明无法核验') from exc
    if not rows:
        raise HTTPException(409, '所选交易日没有股票日行情')
    reference = market.reference()
    reference = {**reference, '_supplement': market_service.load_supplement(
        status['snapshot_id'], fields=market_service._POOL_SUPPLEMENT_FIELDS, dates=(day,),
    )}
    events = market_service.dated_events(reference, day)
    stocks = [row for row in rows if row['instrument_id'].endswith(('.SH', '.SZ', '.BJ'))]
    valid = [row['amount'] for row in stocks if market_service.number(row.get('amount'))
             and not isinstance(row.get('amount'), bool) and row['amount'] >= 0]
    amount = sum(valid) if valid else None
    comparison = amount_change_metadata(amount if len(valid) == len(stocks) else None,
                                        day, market.calendar(), totals)
    change = sorted((row for row in rows if market_service.number(row.get('change_pct'))),
                    key=lambda row: row['change_pct'], reverse=True)
    if market.status().get('snapshot_id') != status['snapshot_id']:
        raise HTTPException(409, '行情已更新，请重新读取市场广度')
    return json_clean({
        'version': 'market-desk-summary-v1', 'date': day, 'snapshot_id': status['snapshot_id'],
        'amount_unit': 'CNY', 'price_basis': 'none', 'total_amount': amount, **comparison,
        'amount_scope': '沪深京已留存A股股票成交额', 'amount_unknown': len(stocks) - len(valid),
        'breadth': market_service._breadth(market, rows, day),
        **({'quote_check': _quote_check(rows, reference.get('master', {}), day)} if explain else {}),
        'limit_up_count': len(events['limitup']) if 'limitup' in events else None,
        'limit_down_count': len(events['limitdown']) if 'limitdown' in events else None,
        'broken_count': len(events['breakpool']) if 'breakpool' in events else None,
        'top_amount': ranked_amount_rows(rows, 10), 'top_gainers': change[:10],
    })

def sector_window(date, topic_code, period, window):
    """Slice only after normal, offline verification and indicator warm-up."""
    from app.services.sector_charts import read_sector_chart

    if not date or not topic_code or period not in ('D', 'W', 'M') or window not in (20, 250):
        raise HTTPException(422, '请选择已发布交易日、明确的板块代码及支持的周期与窗口')
    if window == 20 and period != 'D':
        raise HTTPException(422, '板块对比仅支持日线')
    market, status, day = market_service.context(date)
    try:
        chart = read_sector_chart(market, topic_code, day, period)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if (not status.get('snapshot_id') or chart.get('snapshot_id') != status['snapshot_id']
            or market.status().get('snapshot_id') != status['snapshot_id']
            or chart.get('instrument', {}).get('instrument_id') != topic_code
            or chart.get('as_of') != day or chart.get('period') != period
            or chart.get('price_basis') != 'none' or chart.get('amount_unit') != 'CNY'
            or chart.get('price_unit') != '点'):
        raise HTTPException(409, '板块、日期或行情版本不一致，请重新读取')
    compare = window == 20
    rows = chart['bars'][-window:] if chart['available'] else []
    dates = [row['date'] for row in rows]
    if dates != sorted(set(dates)) or (dates and dates[-1] > day):
        raise HTTPException(409, '板块报价日期重复或晚于观察日')
    reason = chart.get('unavailable_reason')
    if compare and rows:
        expected = [dt for dt in market.calendar() if dt <= day][-20:]
        if len(rows) != 20 or dates != expected or dates[-1] != day or not all(
                _valid_price(row.get('close')) for row in rows):
            reason = '近20个交易日的收盘报价不齐，无法绘制同一窗口的走势'
            rows = []
    fields = ('date', 'close') if compare else BAR_FIELDS
    return json_clean({
        'version': 'sector-window-v1', 'instrument_id': topic_code, 'date': day, 'as_of': day,
        'snapshot_id': status['snapshot_id'], 'period': period, 'window': window,
        'price_basis': 'none', 'amount_unit': 'CNY', 'price_unit': '点',
        'bars': [{key: row[key] for key in fields if key in row} for row in rows],
        **({} if compare else {'volume_unit': chart.get('volume_unit'),
                                'trading_day_distance': chart.get('trading_day_distance')}),
        'provisional_indicators': None if compare else chart.get('provisional_indicators'),
        'reason': reason, 'cache_as_of': chart.get('cache_as_of'),
        'coverage_notice': (chart.get('coverage') or {}).get('notice'),
    })



def research_choices(date, query=''):
    """Original instrument-only search plus a dated quote, with no sector join."""
    from app.analytics.amount_rank import ranked_amount_rows
    from app.services.unified_search import search

    market, status, day = market_service.context(date)
    text = query.strip()
    matches = search(query, 9, market, include_sectors=False)['items'] if text else None
    items = []
    if matches is None or matches:
        try:
            stocks, _ = market.session_quotes(day)
        except (KeyError, OSError, ValueError) as exc:
            raise HTTPException(409, '未能核验研究观察日的相邻交易日报价') from exc
        stocks = [r for r in stocks if r.get('date') == day]
        prices = {r['instrument_id']: r for r in stocks}
        quotes = {r['instrument_id']: r for r in market.index_quotes(day)}
        indices = market.reference().get('indices', {})
        for code, name in INDEX_NAMES.items():
            prices[code] = _card(code, name, indices.get(code, ()), quotes.get(code, {}), [day])
        if matches is None:
            matches = [dict(instrument_id=r['instrument_id'], name=r['name'], kind='stock')
                       for r in ranked_amount_rows(stocks, 4)]
            matches.extend(dict(instrument_id=code, name=name, kind='index')
                           for code, name in INDEX_NAMES.items())
        for match in matches:
            row = prices.get(match['instrument_id'], {})
            items.append({**match, 'date': day, 'change_pct': row.get('change_pct'),
                          'reason': None if row.get('change_pct') is not None else
                          row.get('reason') or '缺少可比较的当日与前一交易日报价'})
    if market.status().get('snapshot_id') != status['snapshot_id']:
        raise HTTPException(409, '行情已更新，请重新选择研究标的')
    return json_clean({'version': 'research-choices-v1', 'query': text, 'date': day,
                       'snapshot_id': status['snapshot_id'], 'items': items})


def instrument_window(date, instrument_id, period, price_basis='none'):
    """Compute the compact chart on the selected basis, leaving the quote as traded."""
    from app.services.chart_read_cache import instrument_projection

    if not date or period not in ('D', 'W', 'M'):
        raise HTTPException(422, '请指定已发布交易日及日、周或月周期')
    market, status, day = market_service.context(date)

    if price_basis not in ('none', 'forward'):
        raise HTTPException(422, '请选择未复权或本地前复权')

    def build():
        master = market.reference().get('master', {})
        item = master.get(instrument_id)
        if not item or item.get('instrument_id', instrument_id) != instrument_id:
            raise HTTPException(404, '未找到已留存的股票或指数身份')
        kind = item.get('kind', item.get('asset_type', 'stock'))
        if kind not in ('stock', 'equity', 'a_share', 'A', 'index'):
            raise HTTPException(422, '个股研究行情仅接受股票或指数')
        index = kind == 'index'
        if index and price_basis != 'none':
            raise HTTPException(422, '指数只展示实际点位，不使用个股复权')
        calendar = market.calendar()
        raw = market.bars(instrument_id, day)
        dates = [r['date'] for r in raw]
        if (day not in calendar or calendar != sorted(set(calendar)) or
                dates != sorted(set(dates)) or (dates and dates[-1] > day)):
            raise HTTPException(409, '所选证券的历史报价顺序或截止日无法核验')
        actual, daily, adjustment = 'none', raw, None
        if price_basis == 'forward':
            # Adjust the whole daily series before aggregating and warming the
            # indicators. A partial event chain cannot be spliced onto raw bars.
            converted, plan = market.prices(instrument_id, day, 'forward')
            if (plan.get('anchor') != day or [r.get('date') for r in converted] != dates
                    or not isinstance(plan.get('usable'), bool)):
                raise HTTPException(409, '复权锚点或历史报价日期与所选证券不匹配')
            if plan['usable']:
                if (plan.get('price_basis') != 'forward_event_affine'
                        or any(r.get('adjustment_anchor') != day or r.get('raw_close') != source['close']
                               for r, source in zip(converted, raw))):
                    raise HTTPException(409, '无法核对本地前复权价格来源')
                actual, daily = 'forward_event_affine', converted
            adjustment = {k: plan.get(k) for k in
                          ('usable', 'anchor', 'events_count', 'model', 'version', 'reason')}
            if not plan['usable'] and not adjustment['reason']:
                adjustment['reason'] = '无法核对公司行动，保留未复权价格'
        plotted, preview, quote = [], None, None
        continuity = 'quotes' if period == 'D' else 'market_sessions'
        if daily:
            source, plotted, continuity = period_chart_bars(daily, calendar, day, period, continuity)
            preview = forming_period_indicators(source, daily, calendar, day, period, stock=not index)
            if daily[-1]['date'] == day:
                # A W/M candle's change and turnover must never replace today's quote.
                if index:
                    current = next((r for r in market.index_quotes(day)
                                    if r['instrument_id'] == instrument_id and r['date'] == day), {})
                else:
                    current = raw[-1]
                quote = {key: current.get(key) for key in ('date', 'close', 'amount', 'source')}
                if index:
                    quote['change_pct'] = current.get('change_pct')
        if market.status().get('snapshot_id') != status['snapshot_id']:
            raise HTTPException(409, '行情已更新，请重新读取研究行情')
        return json_clean({
            'version': 'instrument-window-v1', 'date': day, 'snapshot_id': status['snapshot_id'],
            'instrument_id': instrument_id, 'name': item.get('name'), 'kind': 'index' if index else 'stock',
            'period': period, 'requested_price_basis': price_basis, 'price_basis': actual,
            'adjustment': adjustment, 'price_unit': '点' if index else '元',
            'amount_unit': 'CNY', 'indicator_continuity': continuity, 'volume_unit': '股',
            **_chart_tail(plotted, calendar, day),
            'provisional_indicators': preview, 'quote': quote,
            'reason': None if quote else '观察日缺少已发布报价，图表只显示当日及之前的实际记录',
        })

    return instrument_projection(market, status, day, ('instrument-window-v1', instrument_id, period, price_basis), build)



def stock_topics(date, symbols):
    """One page of dated classifications. No current fallback for an earlier close."""
    import re
    from app.services.market_rank_distribution import _memberships, _trading_attribute

    codes = symbols.split(',')
    if (not date or not 1 <= len(codes) <= 100 or len(set(codes)) != len(codes)
            or any(not re.fullmatch(r'[0-9]{6}\.(SH|SZ|BJ)', code) or code in INDEX_NAMES for code in codes)):
        raise HTTPException(422, '需要交易日和至多 100 个不重复的个股代码')
    market, status, day = market_service.context(date)
    reference = market.reference()
    rows = [{'instrument_id': code} for code in codes]
    memberships, context = _memberships(market, status, reference, day, rows,
                                        include_classifications=day != status['data_end'])
    if market.status().get('snapshot_id') != status.get('snapshot_id'):
        raise HTTPException(409, '行情已更新，请重新读取当日行业和题材')
    current = context['state'] == 'current_business_partial'
    ready = (context['state'] == 'dated_partial' or current) and context.get('snapshot_day') == day
    for item in rows:
        stock_tags = memberships.get(item['instrument_id'], ()) if ready else ()
        grouped = {'industries': [], 'topics': []}
        seen = set()
        for tag in stock_tags:
            key = tag['kind'], tag['name']
            if key in seen or _trading_attribute(tag) or (not current and tag['kind'] == 'manual'):
                continue
            seen.add(key)
            bucket = 'industries' if tag['kind'] == 'industry' else 'topics'
            grouped[bucket].append({name: tag.get(name) for name in
                                    ('kind', 'name', 'topic_id', 'source', 'source_observed_date')})
        for bucket in grouped.values():
            bucket.sort(key=lambda tag: (tag['kind'] != 'manual', tag['name'], tag['topic_id']))
        item.update(topics_observed_date=day, industries=grouped['industries'][:8], topics=grouped['topics'][:20],
                    omitted_count=max(0, len(grouped['industries']) - 8) + max(0, len(grouped['topics']) - 20))
    return {'version': 'stock-topic-page-v1', 'date': day, 'snapshot_id': status['snapshot_id'],
            'membership_snapshot_id': context.get('snapshot_id'), 'membership_day': context.get('snapshot_day'),
            'state': context['state'] if ready else 'unavailable', 'scope': context.get('scope'), 'items': rows}
