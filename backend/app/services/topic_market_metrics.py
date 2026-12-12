"""A dated source-index and close-limit projection for the editable topic directory."""
from hashlib import sha256

from app.core import connect, get_market, published_dir
from app.services.sector_history import MAX_CODES, _catalog, _day
from app.services.supplement_access import supplement_reader
from app.services.workspace_common import fail, rows


MAX_RANGE_SESSIONS = 30
DAY_FIELDS = (
    'daily_return_pct',
    'daily_limit_up_count', 'daily_limit_up_observed_count', 'daily_limit_up_reason',
    'membership_observed_date', 'membership_snapshot_day',
)
PERIOD_FIELDS = ('return_7d_pct', 'return_30d_pct')
RANGE_FIELDS = (
    'range_return_pct', 'range_limit_up_count', 'range_limit_up_observed_count',
    'range_limit_up_reason', 'range_complete_days', 'range_first_missing_date',
)


def _session_range(calendar, status, as_of, range_start):
    day = _day(as_of if as_of is not None else status['data_end'])
    start = day if range_start is None else _day(range_start)
    try:
        for value in calendar:
            _day(value)
    except ValueError:
        fail('已发布市场交易日历未通过核验，请刷新后重试', 409)
    if not calendar or any(a >= b for a, b in zip(calendar, calendar[1:])):
        fail('已发布市场交易日历未通过核验，请刷新后重试', 409)
    try:
        first, last = calendar.index(start), calendar.index(day)
    except ValueError:
        fail('题材统计日期须为已发布的完成市场交易日')
    if day > status['data_end'] or status.get('data_begin') and start < status['data_begin']:
        fail('题材统计日期超出已发布行情范围')
    if first > last or last - first >= MAX_RANGE_SESSIONS:
        fail('题材区间须按日期正序选择，含首尾最多 30 个市场交易日')
    return day, calendar[first:last + 1]


def _directory():
    with connect() as connection:
        return rows(connection, '''SELECT t.topic_id, t.origin, t.provider_topic_key, p.provider_code
           FROM topic AS t LEFT JOIN provider_connection AS p ON p.connection_id = t.connection_id
           WHERE EXISTS (SELECT 1 FROM topic_revision AS r WHERE r.topic_id = t.topic_id)
           ORDER BY t.topic_id''')


def _bind_directory(directory, catalog):
    """Resolve an explicit source ID or source code, independently of the editable name."""
    by_key = {key: item for code, item in catalog.items() for key in (code, item['topic_id'])}
    output = []
    identities = {}
    for topic in directory:
        source = topic['provider_code'] if topic['origin'] == 'provider' else None
        item = by_key.get(topic['provider_topic_key']) if source == 'fuyao' else None
        reason = None
        if item:
            identities[item['topic_code']] = item
        elif topic['origin'] == 'manual':
            reason = '人工题材没有可核验的来源板块指数和历史来源成员'
        else:
            reason = '题材没有唯一可核验的同源板块代码'
        output.append({'topic_id': topic['topic_id'], 'topic_code': item['topic_code'] if item else None,
                       'source': source, 'identity_reason': reason})
    if len(identities) > MAX_CODES:
        fail('已关联板块超过批量核验容量', 409)
    return output, identities


def _supplement_head():
    # The atomic head can advance even while a shared retention read lease is
    # held. Compare the small head around both projections to avoid mixing it.
    path = published_dir() / 'market-supplement' / 'head.json'
    try:
        with path.open('rb') as stream:
            return stream.read(65537)
    except FileNotFoundError:
        return None


@supplement_reader
def read_topic_market_metrics(as_of=None, range_start=None, snapshot_id=None, *, view='full', revision=None):
    from app.services.topic_market_limits import limit_metrics
    from app.services.topic_market_prices import index_metrics

    market = get_market()
    status = market.status()
    generation = status.get('snapshot_id')
    if not (generation and status.get('ready') and status.get('data_end')):
        fail('尚无已发布行情，请先在数据中心初始化', 409)
    changed = '已发布行情或盘面补充版本变化，请刷新题材目录'
    if snapshot_id is not None and snapshot_id != generation:
        fail(changed, 409)
    day_only = view == 'day'
    if view not in ('day', '7d', 'full'):
        fail('不支持的板块行情视图')
    if view != 'full' and range_start is not None:
        fail('当日和近七日视图只接受观察日，请通过完整行情查看日期区间')
    calendar = market.calendar()
    day, days = _session_range(calendar, status, as_of, range_start)
    supplement_head = _supplement_head()
    read_revision = sha256(supplement_head or b'').hexdigest()
    if revision is not None and revision != read_revision:
        fail(changed, 409)
    catalog, *_ = _catalog(market.reference())
    directory, identities = _bind_directory(_directory(), catalog)
    prices = index_metrics(market, status, calendar, day, range_start, identities,
                           day_only=day_only, include_30d=view == 'full') if identities else {}
    limits = limit_metrics(market, status, days, identities) if identities else {}
    if get_market().status().get('snapshot_id') != generation or _supplement_head() != supplement_head:
        fail(changed, 409)

    fields = DAY_FIELDS + {
        'day': ('daily_return_pending',),
        '7d': ('return_7d_pct',),
        'full': PERIOD_FIELDS,
    }[view]
    if range_start is not None:
        fields += RANGE_FIELDS
    for row in directory:
        code = row['topic_code']
        price = prices.get(code, {})
        events = limits.get(code, {})
        metrics = {**price, **events}
        row.update({key: metrics.get(key) for key in fields})
        row['price_reasons'] = price.get('price_reasons', {})
        if range_start is not None:
            row['range_expected_days'] = len(days)
    result = {'date': day, 'snapshot_id': generation, 'range_start': range_start,
              'range_expected_days': len(days) if range_start is not None else None,
              'items': directory, 'total': len(directory)}
    if view != 'full' or revision is not None:
        result['revision'] = read_revision
    return result
