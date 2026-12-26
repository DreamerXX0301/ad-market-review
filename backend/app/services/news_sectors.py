"""Read-only index context for archived news. No change to news or stock associations."""
from collections import Counter
import math
import re

from fastapi import HTTPException

from app.services import market_service, news_events
from app.services.market_abnormal import monitor_view
from app.services.market_supplement import load_supplement_with_fingerprint
from app.services.market_topic_members import resolve_topic
from app.services.sector_history import _catalog
from app.services.strategy_limits import count_window
from app.services.topic_member_metrics import member_metrics

_POOL_FIELDS = ('public_pools', 'annual_pools', 'annual_down_pools')
_STAT_FIELDS = ('change_30d_pct', 'change_30d_reason',
                'limit_up_30d', 'limit_up_30d_observed', 'limit_up_30d_complete',
                'limit_up_1y', 'limit_up_1y_observed', 'limit_up_1y_complete',
                'last_limit_up_date', 'last_limit_up_complete')

MOVE_DAYS = 5
MOVE_PCT = 5
_SECTOR = re.compile(r'\d{6}\.(?:TI|SH|SZ)')
_STOCK = re.compile(r'\d{6}\.(?:SH|SZ|BJ)')


def _finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def _observed_by(value, day):
    try:
        return news_events._day(value).isoformat() <= day
    except ValueError:
        return False


def _guard(market, snapshot):
    if not snapshot or market.status().get('snapshot_id') != snapshot:
        raise HTTPException(409, '行情版本已更新，请重新读取消息板块')


def _published(day, previous):
    selected = news_events._day(day)
    now = news_events.now_china()
    if selected > now.date():
        raise HTTPException(422, '消息日期不能晚于今天')
    market, status, _ = market_service.context()
    # Overnight and morning briefs stop before this day's close, even on replay.
    exclude = previous or (selected == now.date() and now.hour < 15)
    dates = [d for d in market.calendar() if (status.get('data_begin') or '') <= d <= status['data_end']
             and (d < day or (d == day and not exclude))]
    if not dates:
        raise HTTPException(422, '消息时点之前没有已发布的收盘行情')
    return market, status, dates[-1]


@market_service.supplement_reader
def directory(date, previous=False):
    """One compact directory for the entire list, independent of member coverage."""
    market, status, day = _published(date, previous)
    head = status['snapshot_id']
    document = market_service.load_supplement(head, dates=(day,), fields=('sector_index_history',))
    prices = market_service.sector_prices_for_date(document, day)
    reference = market.reference()
    catalog = _catalog(reference)[0]
    records = prices['items']
    if (reference.get('sectors_snapshot_date_semantics') == 'verified_trade_date'
            and reference.get('sectors_snapshot_trade_date') == day):
        local, coverage = market_service.resolve_reference('sectors', day, status, reference)
        view = market_service.sector_view(day, reference, {}, local, coverage, prices)
        records = [r for r in view['items'] if r.get('quote_basis') == 'provider_index']
    counts = Counter(r.get('topic_code') for r in records)
    quotes = {}
    for row in records:
        code = row.get('topic_code')
        topic = catalog.get(code)
        if (topic and counts[code] == 1 and row.get('quote_date') == day
                and row.get('kind') == topic['kind'] and row.get('name') == topic['name']
                and row.get('topic_id') == topic['topic_id']):
            quotes[code] = row['change_pct'] if _finite(row.get('change_pct')) else None
    # The directory identifies a chart, never a historical constituent or a
    # relationship recorded by the news source. Missing prices remain unknown.
    items = [{'topic_code': code, 'name': topic['name'], 'kind': topic['kind'],
              'change_pct': quotes.get(code)} for code, topic in catalog.items()
             if day == status['data_end'] or code in quotes]
    _guard(market, head)
    return {'version': 'news-sectors-v1', 'date': date, 'previous': previous, 'as_of': day,
            'snapshot_id': head, 'source': 'fuyao', 'items': items,
            'reason': None if any(p is not None for p in quotes.values()) else '该收盘日没有与目录身份一致的板块指数涨跌幅'}


def _movers(market, symbols, dates):
    """Use the same strict adjacent-session series as the market review."""
    found, closing = {}, {}
    coverage = []
    for day in reversed(dates):
        quotes, _ = market.session_quotes(day, event_flags=True)
        checked = 0
        for row in quotes:
            symbol = row.get('instrument_id')
            if (symbol not in symbols or row.get('date') != day
                    or not _finite(row.get('close')) or row['close'] <= 0):
                continue
            change = row.get('change_pct') if _finite(row.get('change_pct')) else None
            if day == dates[-1]:
                closing[symbol] = row
            checked += int(change is not None)
            limit_up = row.get('limit_up') is True
            if symbol in found or (not limit_up and (change is None or abs(change) < MOVE_PCT)):
                continue
            found[symbol] = {'instrument_id': symbol, 'name': row.get('name') or symbol,
                             'date': day, 'change_pct': change, 'limit_up': limit_up}
        coverage.append({'date': day, 'known': checked})
    ordered = sorted(found.values(), key=lambda r: (-dates.index(r['date']), -abs(r['change_pct'] or 0), r['instrument_id']))
    return ordered, coverage, closing


def _stocks(market, symbols, calendar, closing, snapshot_id, master):
    """Project every archived member, including those without recent moves or a quote."""
    day = calendar[-1]
    supplement, fingerprint = load_supplement_with_fingerprint(
        snapshot_id, dates=calendar, fields=_POOL_FIELDS)
    rolling_start = count_window(day)[0]
    metrics = member_metrics(market, day, symbols, master, closing, supplement,
                             supplement_fingerprint=fingerprint, rolling_start=rolling_start)
    stocks = []
    for symbol in sorted(symbols):
        quote = closing.get(symbol, {})
        stats = metrics.get(symbol, {})
        stocks.append({
            'instrument_id': symbol,
            'name': quote.get('name') or master.get(symbol, {}).get('name') or symbol,
            'change_pct': quote['change_pct'] if _finite(quote.get('change_pct')) else None,
            **{key: stats.get(key) for key in _STAT_FIELDS},
        })
    return {'stocks': stocks, 'limit_up_1y_start': rolling_start,
            'limit_up_30d_start': calendar[-30] if len(calendar) >= 30 else None,
            'change_30d_start': calendar[-31] if len(calendar) >= 31 else None}


@market_service.supplement_reader
def moves(date, topic_code, snapshot_id):
    """Review the stocks in this close's archived membership, never today's substitutes."""
    if not _SECTOR.fullmatch(topic_code):
        raise HTTPException(422, '请选择有明确来源代码的板块')
    market, status, day = _published(date, False)
    if day != date:
        raise HTTPException(422, '板块观察日须为已发布的收盘日')
    _guard(market, snapshot_id)
    reference = market.reference()
    topic = _catalog(reference)[0].get(topic_code)
    if not topic:
        raise HTTPException(422, '板块代码未在来源目录中唯一确认')
    calendar = [d for d in market.calendar() if (status.get('data_begin') or '') <= d <= day]
    dates = calendar[-MOVE_DAYS:]
    local, coverage = market_service.resolve_reference('sectors', day, status, reference)
    group, _, reason = resolve_topic(local.get('topics', []), source_code=topic_code, kind=topic['kind'])
    result = {'version': 'news-sector-moves-v1', 'date': day, 'snapshot_id': snapshot_id,
              'topic_code': topic_code, 'dates': dates, 'threshold_pct': MOVE_PCT,
              'membership_observed_date': None, 'members_complete': False, 'members': None,
              'coverage': [], 'items': [], 'stocks': [], 'monitor': [], 'monitor_date': None, 'reason': None}
    if (not group or not coverage.get('selected_date_available')
            or not _observed_by(group.get('observed_date'), day)):
        result['reason'] = reason or '所选收盘日的成员归属无法核验，不用当前成员补齐'
    else:
        raw = group.get('instrument_ids') or []
        symbols = {x for x in raw if isinstance(x, str) and _STOCK.fullmatch(x)}
        if symbols:
            result.update(membership_observed_date=group['observed_date'], members=len(symbols),
                          members_complete=group.get('members_complete') is True and len(symbols) == len(raw))
            result['items'], result['coverage'], closing = _movers(market, symbols, dates)
            result.update(_stocks(market, symbols, calendar, closing, snapshot_id, reference.get('master', {})))
            monitor = monitor_view(day, status, reference, {})
            if monitor['data_coverage'].get('selected_date_available') and monitor['monitor_observed_date'] == day:
                result['monitor_date'] = day
                result['monitor'] = [{key: r[key] for key in ('instrument_id', 'name', 'event_type')}
                                     for r in monitor['items'] if r['instrument_id'] in symbols and r['event_type']]
        else:
            result['reason'] = '该日没有可核验的成分股，近期异动未知'
    _guard(market, snapshot_id)
    return result
